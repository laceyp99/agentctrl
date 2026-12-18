import streamDeck, {
  action,
  type DialDownEvent,
  type DialRotateEvent,
  type FeedbackPayload,
  type KeyDownEvent,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
} from "@elgato/streamdeck";

import { requestBridge } from "./bridge.js";
import type { ReasoningResult, SessionRecord, SessionsResult } from "./contracts.js";

const SESSION_POLL_MS = 3_000;
// A press marks its key as the open thread at once; polls that started before T3 caught up
// must not move the marker back.
const ACTIVE_HOLD_MS = 2_000;
// Reading the composer is a cached lookup in the bridge's window helper, so the dial can follow
// changes made in T3 itself almost immediately.
const REASONING_POLL_MS = 1_000;

interface KeyTarget {
  setTitle(title: string): Promise<void>;
  /** No image restores the manifest's default. */
  setImage(image?: string): Promise<void>;
}

interface FeedbackTarget {
  showAlert(): Promise<void>;
  setFeedback(payload: FeedbackPayload): Promise<void>;
}

class SessionPoller {
  readonly #subscribers = new Map<number, Map<string, KeyTarget>>();
  readonly #sessions = new Map<number, SessionRecord>();
  readonly #images = new Map<number, string>();
  /** The image each key last got, so polls only send images that changed. */
  readonly #drawnImages = new Map<string, string | undefined>();
  #activeId: string | null = null;
  #activeHeldUntil = 0;
  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<void> | null = null;

  subscribe(slot: number, id: string, target: KeyTarget): void {
    const targets = this.#subscribers.get(slot) ?? new Map<string, KeyTarget>();
    targets.set(id, target);
    this.#subscribers.set(slot, targets);
    if (!this.#timer) this.#timer = setInterval(() => void this.refresh(), SESSION_POLL_MS);
    void this.refresh();
  }

  unsubscribe(slot: number, id: string): void {
    this.#subscribers.get(slot)?.delete(id);
    this.#drawnImages.delete(id);
    if ([...this.#subscribers.values()].every((targets) => targets.size === 0) && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  /** The session the key for this slot is showing, so a press opens exactly that thread. */
  sessionFor(slot: number): SessionRecord | undefined {
    return this.#sessions.get(slot);
  }

  /** Moves the open-thread marker to a pressed key before T3 has finished switching. */
  async markActive(sessionId: string): Promise<void> {
    this.#activeId = sessionId;
    this.#activeHeldUntil = Date.now() + ACTIVE_HOLD_MS;
    await this.#draw();
  }

  refresh(): Promise<void> {
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#update().finally(() => { this.#inFlight = null; });
    return this.#inFlight;
  }

  async #update(): Promise<void> {
    try {
      const result = await requestBridge<SessionsResult>(["sessions", "--json", "--images"]);
      this.#sessions.clear();
      this.#images.clear();
      for (const entry of result.slots) {
        this.#sessions.set(entry.slot, entry.session);
        if (entry.image) this.#images.set(entry.slot, `data:image/png;base64,${entry.image}`);
      }
      if (Date.now() >= this.#activeHeldUntil) this.#activeId = result.activeSessionId;
      await this.#draw();
    } catch {
      this.#sessions.clear();
      this.#images.clear();
      await Promise.all([...this.#subscribers.values()].flatMap((targets) =>
        [...targets].map(([id, target]) => Promise.all([target.setTitle("agentctl\nOffline"), this.#drawImage(id, target, undefined)])),
      ));
    }
  }

  async #draw(): Promise<void> {
    for (const [slot, targets] of this.#subscribers) {
      const session = this.#sessions.get(slot);
      const title = session ? slotTitle(session, session.id === this.#activeId) : `${slot}\nEmpty`;
      const image = this.#images.get(slot);
      await Promise.all([...targets].map(([id, target]) => Promise.all([target.setTitle(title), this.#drawImage(id, target, image)])));
    }
  }

  async #drawImage(id: string, target: KeyTarget, image: string | undefined): Promise<void> {
    if (this.#drawnImages.has(id) && this.#drawnImages.get(id) === image) return;
    this.#drawnImages.set(id, image);
    await target.setImage(image);
  }
}

const poller = new SessionPoller();

/**
 * Owns what the Reasoning dial shows. Turns draw the new level at once and T3 catches up behind
 * them: only the latest level the user dialed to is sent, so a fast spin becomes one change.
 */
class ReasoningController {
  readonly #subscribers = new Map<string, FeedbackTarget>();
  #timer: NodeJS.Timeout | null = null;
  #pollInFlight: Promise<void> | null = null;
  /** The last state T3 confirmed. */
  #confirmed: ReasoningResult | null = null;
  /** A level the user dialed to that T3 has not confirmed yet. */
  #target: string | null = null;
  #applying = false;
  #relativeQueue = Promise.resolve();

  subscribe(id: string, target: FeedbackTarget): void {
    this.#subscribers.set(id, target);
    if (!this.#timer) this.#timer = setInterval(() => void this.refresh(), REASONING_POLL_MS);
    void this.refresh();
  }

  unsubscribe(id: string): void {
    this.#subscribers.delete(id);
    if (this.#subscribers.size === 0 && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  refresh(): Promise<void> {
    if (this.#pollInFlight) return this.#pollInFlight;
    this.#pollInFlight = this.#poll().finally(() => { this.#pollInFlight = null; });
    return this.#pollInFlight;
  }

  rotate(ticks: number, target: FeedbackTarget): Promise<void> {
    const levels = this.#confirmed?.levels;
    const base = this.#target ?? this.#confirmed?.effective ?? null;
    const index = levels && base ? levels.indexOf(base) : -1;
    if (!levels || index < 0) {
      // Until T3's picker has been opened for this model, the levels are unknown: step once
      // through the bridge, which also teaches the dial the model's levels.
      return this.#relative(ticks > 0 ? "up" : "down", target);
    }
    return this.#dialTo(levels[Math.min(levels.length - 1, Math.max(0, index + ticks))]!, target);
  }

  press(target: FeedbackTarget): Promise<void> {
    const fallback = this.#confirmed?.defaultLevel;
    return fallback ? this.#dialTo(fallback, target) : this.#relative("press", target);
  }

  async #dialTo(level: string, target: FeedbackTarget): Promise<void> {
    this.#target = level;
    await this.#draw(level, true);
    if (this.#applying) return;
    this.#applying = true;
    try {
      while (this.#target !== null) {
        const wanted: string = this.#target;
        const result = await requestBridge<ReasoningResult>(["reasoning", "set", wanted]);
        if (this.#target !== wanted) continue;
        this.#target = null;
        await this.#accept(result, target);
      }
    } catch {
      this.#target = null;
      await this.#fail(target);
    } finally {
      this.#applying = false;
    }
  }

  #relative(operation: "up" | "down" | "press", target: FeedbackTarget): Promise<void> {
    const queued = this.#relativeQueue.then(async () => {
      try {
        await this.#accept(await requestBridge<ReasoningResult>(["reasoning", operation]), target);
      } catch {
        await this.#fail(target);
      }
    });
    this.#relativeQueue = queued;
    return queued;
  }

  async #poll(): Promise<void> {
    try {
      const result = await requestBridge<ReasoningResult>(["reasoning", "get"]);
      // A turn in progress owns the display until T3 confirms it.
      if (this.#applying || this.#target !== null) return;
      this.#confirmed = mergeLevels(result);
      await this.#draw(this.#confirmed.display);
    } catch {
      if (this.#applying || this.#target !== null) return;
      this.#confirmed = null;
      await this.#draw("Unknown");
    }
  }

  async #accept(result: ReasoningResult, target: FeedbackTarget): Promise<void> {
    this.#confirmed = mergeLevels(result);
    await this.#draw(this.#confirmed.display);
    if (result.outcome === "rejected") await target.showAlert();
  }

  async #fail(target: FeedbackTarget): Promise<void> {
    this.#confirmed = null;
    await this.#draw("Unknown");
    await target.showAlert();
  }

  /** `pending` dims a level the user dialed to until T3 confirms it. */
  async #draw(level: string, pending = false): Promise<void> {
    const levels = this.#confirmed?.levels ?? null;
    const index = levels ? levels.indexOf(level) : -1;
    const position = levels && index >= 0 ? index / Math.max(1, levels.length - 1) : null;
    const payload = {
      gauge: gaugeImage(position, pending),
      model: this.#confirmed?.model ?? "Reasoning",
      value: { value: level === "Extra High" ? "XHigh" : level, opacity: pending ? (0.5 as const) : (1 as const) },
    };
    await Promise.all([...this.#subscribers.values()].map((target) => target.setFeedback(payload)));
  }
}

const GAUGE_COLOR = "#c4a7ff";

/**
 * The dial's arc gauge, 80 x 80: a 240-degree track from lower left over the top to lower right,
 * filled up to the level's place among the model's levels, with a needle pointing at it. With
 * the levels still unknown it shows the empty track.
 */
function gaugeImage(position: number | null, pending: boolean): string {
  const center = { x: 40, y: 46 };
  const point = (degrees: number, radius: number) => {
    const radians = (degrees * Math.PI) / 180;
    return `${(center.x + radius * Math.cos(radians)).toFixed(2)} ${(center.y - radius * Math.sin(radians)).toFixed(2)}`;
  };
  const stroke = (width: number) => `fill="none" stroke="${GAUGE_COLOR}" stroke-width="${width}" stroke-linecap="round"`;
  let svg = `<path d="M${point(210, 30)} A30 30 0 1 1 ${point(-30, 30)}" ${stroke(7)} opacity=".35"/>`;
  if (position !== null) {
    const angle = 210 - 240 * position;
    const fill = position > 0
      ? `<path d="M${point(210, 30)} A30 30 0 ${240 * position > 180 ? 1 : 0} 1 ${point(angle, 30)}" ${stroke(7)}/>`
      : "";
    svg += `<g opacity="${pending ? 0.5 : 1}">${fill}<path d="M${point(angle, 0)} L${point(angle, 18)}" ${stroke(6)}/><circle cx="${center.x}" cy="${center.y}" r="6" fill="${GAUGE_COLOR}"/></g>`;
  }
  const document = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="80" height="80">${svg}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(document).toString("base64")}`;
}

/**
 * Levels per model, remembered for the life of the plugin. T3 only reveals them while its picker
 * is open, so after one turn on a model every later turn can be drawn before T3 confirms it.
 */
const knownLevels = new Map<string, Pick<ReasoningResult, "levels" | "defaultLevel">>();

function mergeLevels(next: ReasoningResult): ReasoningResult {
  if (!next.model) return next;
  if (next.levels) {
    knownLevels.set(next.model, { levels: next.levels, defaultLevel: next.defaultLevel });
    return next;
  }
  const known = knownLevels.get(next.model);
  return known ? { ...next, ...known } : next;
}

const reasoning = new ReasoningController();

abstract class SessionSlotAction extends SingletonAction {
  readonly #slot: number;
  constructor(slot: number) {
    super();
    this.#slot = slot;
  }

  override onWillAppear(event: WillAppearEvent): void {
    poller.subscribe(this.#slot, event.action.id, event.action);
  }

  override onWillDisappear(event: WillDisappearEvent): void {
    poller.unsubscribe(this.#slot, event.action.id);
  }

  override async onKeyDown(event: KeyDownEvent): Promise<void> {
    const session = poller.sessionFor(this.#slot);
    if (!session) {
      await event.action.showAlert();
      return;
    }
    // The "●" moving to this key is the success signal; a checkmark would cover the key's text.
    await poller.markActive(session.id);
    try {
      await requestBridge(["open-session", session.id]);
    } catch {
      await event.action.showAlert();
    } finally {
      // The opened thread may use another model, and its row may have moved.
      void reasoning.refresh();
      void poller.refresh();
    }
  }
}

@action({ UUID: "com.patrick.agentctl.session-slot-1" })
class SessionSlot1 extends SessionSlotAction { constructor() { super(1); } }
@action({ UUID: "com.patrick.agentctl.session-slot-2" })
class SessionSlot2 extends SessionSlotAction { constructor() { super(2); } }
@action({ UUID: "com.patrick.agentctl.session-slot-3" })
class SessionSlot3 extends SessionSlotAction { constructor() { super(3); } }
@action({ UUID: "com.patrick.agentctl.session-slot-4" })
class SessionSlot4 extends SessionSlotAction { constructor() { super(4); } }

abstract class CommandAction extends SingletonAction {
  abstract readonly command: readonly string[];
  override async onKeyDown(event: KeyDownEvent): Promise<void> {
    try {
      await requestBridge(this.command);
      await event.action.showOk();
    } catch {
      await event.action.showAlert();
    } finally {
      void poller.refresh();
    }
  }
}

@action({ UUID: "com.patrick.agentctl.focus-t3" })
class FocusT3 extends CommandAction { readonly command = ["focus", "t3"]; }
@action({ UUID: "com.patrick.agentctl.launch-t3" })
class LaunchT3 extends CommandAction { readonly command = ["launch", "t3"]; }
@action({ UUID: "com.patrick.agentctl.new-session" })
class NewSession extends CommandAction { readonly command = ["new"]; }
@action({ UUID: "com.patrick.agentctl.workspace" })
class OpenWorkspace extends CommandAction { readonly command = ["workspace", "open"]; }

@action({ UUID: "com.patrick.agentctl.reasoning" })
class ReasoningDial extends SingletonAction {
  override onWillAppear(event: WillAppearEvent): void {
    if (!event.action.isDial()) return;
    reasoning.subscribe(event.action.id, event.action);
  }

  override onWillDisappear(event: WillDisappearEvent): void {
    reasoning.unsubscribe(event.action.id);
  }

  override async onDialRotate(event: DialRotateEvent): Promise<void> {
    if (event.payload.ticks === 0) return;
    await reasoning.rotate(event.payload.ticks, event.action);
  }

  override async onDialDown(event: DialDownEvent): Promise<void> {
    await reasoning.press(event.action);
  }
}

/**
 * Line one: project, with "●" when T3 is showing this thread. Line two: state mark and thread
 * title, which tells apart threads of one project. The key image above holds the card's project
 * and provider icons, so the title sits at the bottom of the key.
 */
function slotTitle(session: SessionRecord, active: boolean): string {
  // "owner/repo" projects keep the repository name; the icon already says which project it is.
  const project = session.project.slice(session.project.lastIndexOf("/") + 1);
  return `${fitLine(active ? `● ${project}` : project)}\n${fitLine(`${session.pinned ? "◆" : stateGlyph(session.state)} ${session.title}`)}`;
}

// Stream Deck centers each title line and cuts off both ends of a line wider than the key, so
// lines are fitted by width, not by character count. At the default 12 pt size a key shows about
// 5.1 em of text (an em is the font size); 4.7 leaves a margin. Lines are cut without an ellipsis,
// which costs as much width as two letters.
const LINE_WIDTH_EM = 4.7;
// Arial advance widths in thousandths of an em for printable ASCII, space through "~".
const ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

function charWidth(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  if (code >= 32 && code <= 126) return ASCII_WIDTHS[code - 32] ?? 556;
  if (character === "·") return 278;
  if (character === "×") return 584;
  // Marks such as ● ◆ ✓ ▶ come from a symbol font and run wide; so do most other scripts.
  return 900;
}

function fitLine(value: string): string {
  let width = 0;
  let line = "";
  for (const character of value.replace(/\s+/g, " ").trim()) {
    width += charWidth(character);
    if (width > LINE_WIDTH_EM * 1000) break;
    line += character;
  }
  return line.trimEnd();
}

function stateGlyph(state: string): string {
  return { waiting: "!", blocked: "×", running: "▶", completed: "✓", failed: "×", idle: "·" }[state] ?? "?";
}

streamDeck.actions.registerAction(new SessionSlot1());
streamDeck.actions.registerAction(new SessionSlot2());
streamDeck.actions.registerAction(new SessionSlot3());
streamDeck.actions.registerAction(new SessionSlot4());
streamDeck.actions.registerAction(new FocusT3());
streamDeck.actions.registerAction(new LaunchT3());
streamDeck.actions.registerAction(new NewSession());
streamDeck.actions.registerAction(new OpenWorkspace());
streamDeck.actions.registerAction(new ReasoningDial());
streamDeck.connect();
