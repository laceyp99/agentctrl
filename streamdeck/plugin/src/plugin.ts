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
// Titles too long for a key scroll left, redrawn every frame, holding at the start and the end so
// each end can be read.
const SCROLL_FRAME_MS = 100;
const SCROLL_PX_PER_S = 60;
const SCROLL_HOLD_START_MS = 2_000;
const SCROLL_HOLD_END_MS = 1_500;
// A thread waiting on you flashes its bar: on for most of each second, then off. Every waiting key
// flashes in step.
const FLASH_PERIOD_MS = 1_000;
const FLASH_ON_MS = 600;

interface KeyTarget {
  setTitle(title: string): Promise<void>;
  setImage(image: string): Promise<void>;
}

interface FeedbackTarget {
  showAlert(): Promise<void>;
  setFeedback(payload: FeedbackPayload): Promise<void>;
}

interface CardIcons {
  readonly project: string | null;
  readonly provider: string | null;
}

/** Draws the four session keys. Each key is one image with its text, so its layout is exact. */
class SessionPoller {
  readonly #subscribers = new Map<number, Map<string, KeyTarget>>();
  readonly #sessions = new Map<number, SessionRecord>();
  readonly #icons = new Map<number, CardIcons>();
  /** Slots whose thread finished a run since it was last opened in T3. */
  readonly #unread = new Set<number>();
  /** The image each key last got, so polls only send images that changed. */
  readonly #drawnImages = new Map<string, string>();
  #offline = false;
  #activeId: string | null = null;
  #activeHeldUntil = 0;
  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<void> | null = null;
  /** When each slot's current long title started scrolling, so a new title starts from its beginning. */
  readonly #scrollSince = new Map<number, { readonly line: string; readonly at: number }>();
  /** Redraws scrolling titles and flashing bars; runs only while a key has one. */
  #frameTimer: NodeJS.Timeout | null = null;
  #framing = false;

  subscribe(slot: number, id: string, target: KeyTarget): void {
    const targets = this.#subscribers.get(slot) ?? new Map<string, KeyTarget>();
    targets.set(id, target);
    this.#subscribers.set(slot, targets);
    // The key's text is part of its image; Stream Deck's own title would be drawn over it.
    void target.setTitle("");
    if (!this.#timer) this.#timer = setInterval(() => void this.refresh(), SESSION_POLL_MS);
    void this.refresh();
  }

  unsubscribe(slot: number, id: string): void {
    this.#subscribers.get(slot)?.delete(id);
    this.#drawnImages.delete(id);
    if ([...this.#subscribers.values()].every((targets) => targets.size === 0) && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
      this.#setAnimating(false);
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
      this.#offline = false;
      this.#sessions.clear();
      this.#icons.clear();
      this.#unread.clear();
      for (const entry of result.slots) {
        if (entry.unread) this.#unread.add(entry.slot);
        this.#sessions.set(entry.slot, entry.session);
        this.#icons.set(entry.slot, { project: entry.projectIcon ?? null, provider: entry.providerIcon ?? null });
      }
      if (Date.now() >= this.#activeHeldUntil) this.#activeId = result.activeSessionId;
    } catch {
      this.#offline = true;
      this.#sessions.clear();
      this.#icons.clear();
      this.#unread.clear();
    }
    await this.#draw();
  }

  async #draw(): Promise<void> {
    const now = Date.now();
    let animating = false;
    for (const [slot, targets] of this.#subscribers) {
      if (targets.size === 0) continue;
      const session = this.#sessions.get(slot);
      const active = session !== undefined && session.id === this.#activeId;
      const text: SlotText = this.#offline ? { top: "agentctrl", title: "Offline" }
        : session ? slotText(session)
        : { top: `Slot ${slot}`, title: "Empty" };
      const distance = scrollDistance(text.title);
      let offset = 0;
      if (distance > 0) {
        animating = true;
        let since = this.#scrollSince.get(slot);
        if (since?.line !== text.title) {
          since = { line: text.title, at: now };
          this.#scrollSince.set(slot, since);
        }
        offset = scrollOffset(distance, now - since.at);
      } else {
        this.#scrollSince.delete(slot);
      }
      const bar = session ? barFor(session, active, this.#unread.has(slot)) : null;
      if (bar?.flash) animating = true;
      const lit = bar && (!bar.flash || now % FLASH_PERIOD_MS < FLASH_ON_MS) ? bar.color : null;
      const image = slotKeyImage(text, offset, this.#icons.get(slot) ?? null, lit);
      await Promise.all([...targets].map(([id, target]) => this.#drawImage(id, target, image)));
    }
    this.#setAnimating(animating);
  }

  /** Frames repeat often but only changed images are sent, so a flash costs two sends a second. */
  #setAnimating(on: boolean): void {
    if (on && !this.#frameTimer) {
      this.#frameTimer = setInterval(() => {
        // A slow frame is skipped rather than queued behind.
        if (this.#framing) return;
        this.#framing = true;
        void this.#draw().finally(() => { this.#framing = false; });
      }, SCROLL_FRAME_MS);
    } else if (!on && this.#frameTimer) {
      clearInterval(this.#frameTimer);
      this.#frameTimer = null;
    }
  }

  async #drawImage(id: string, target: KeyTarget, image: string): Promise<void> {
    if (this.#drawnImages.get(id) === image) return;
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
    const position = levels && index >= 0 ? index / Math.max(1, levels.length - 1) : estimatedPosition(level);
    const payload = {
      gauge: gaugeImage(position, levelColor(level), pending),
      model: this.#confirmed?.model ?? "Reasoning",
      value: { value: level === "Extra High" ? "XHigh" : level, opacity: pending ? (0.5 as const) : (1 as const) },
    };
    await Promise.all([...this.#subscribers.values()].map((target) => target.setFeedback(payload)));
  }
}

const GAUGE_TRACK = "#44403c";

/**
 * Where a level sits on the gauge before the model's own levels are known (T3 lists them only
 * while its picker is open). T3 orders every level None, Minimal, Low, Medium, High, Extra High,
 * Max, Ultra; most models span Low to Max, so that span fills the arc and the rest clamp to its ends.
 */
function estimatedPosition(level: string): number | null {
  const rank = ["low", "medium", "high", "extra high", "max"];
  const name = level.toLowerCase().replace(/^xhigh$/, "extra high");
  if (/^(none|minimal)$/.test(name)) return 0;
  if (name === "ultra") return 1;
  const index = rank.indexOf(name);
  return index >= 0 ? index / (rank.length - 1) : null;
}

/** Green for light levels, orange for High, red for Extra High and Max, purple for Ultra. */
function levelColor(level: string): string {
  if (/ultra/i.test(level)) return "#a855f7";
  if (/extra|xhigh|max/i.test(level)) return "#dc2626";
  if (/high/i.test(level)) return "#fb923c";
  return "#4ade80";
}

/**
 * The dial's arc gauge, 80 x 80: a 240-degree track from lower left over the top to lower right,
 * filled up to the level's place among the model's levels, with a needle pointing at it, both in
 * the level's color. With no position it shows the empty track.
 */
function gaugeImage(position: number | null, color: string, pending: boolean): string {
  const center = { x: 40, y: 46 };
  const point = (degrees: number, radius: number) => {
    const radians = (degrees * Math.PI) / 180;
    return `${(center.x + radius * Math.cos(radians)).toFixed(2)} ${(center.y - radius * Math.sin(radians)).toFixed(2)}`;
  };
  const stroke = (paint: string, width: number) => `fill="none" stroke="${paint}" stroke-width="${width}" stroke-linecap="round"`;
  let svg = `<path d="M${point(210, 30)} A30 30 0 1 1 ${point(-30, 30)}" ${stroke(GAUGE_TRACK, 7)}/>`;
  if (position !== null) {
    const angle = 210 - 240 * position;
    const fill = position > 0
      ? `<path d="M${point(210, 30)} A30 30 0 ${240 * position > 180 ? 1 : 0} 1 ${point(angle, 30)}" ${stroke(color, 7)}/>`
      : "";
    svg += `<g opacity="${pending ? 0.5 : 1}">${fill}<path d="M${point(angle, 0)} L${point(angle, 18)}" ${stroke(color, 6)}/><circle cx="${center.x}" cy="${center.y}" r="6" fill="${color}"/></g>`;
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
    // The open-thread bar moving here is the success signal; a checkmark would cover the key's text.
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

@action({ UUID: "com.patrick.agentctrl.session-slot-1" })
class SessionSlot1 extends SessionSlotAction { constructor() { super(1); } }
@action({ UUID: "com.patrick.agentctrl.session-slot-2" })
class SessionSlot2 extends SessionSlotAction { constructor() { super(2); } }
@action({ UUID: "com.patrick.agentctrl.session-slot-3" })
class SessionSlot3 extends SessionSlotAction { constructor() { super(3); } }
@action({ UUID: "com.patrick.agentctrl.session-slot-4" })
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

@action({ UUID: "com.patrick.agentctrl.focus-t3" })
class FocusT3 extends CommandAction { readonly command = ["focus", "t3"]; }
@action({ UUID: "com.patrick.agentctrl.launch-t3" })
class LaunchT3 extends CommandAction { readonly command = ["launch", "t3"]; }
@action({ UUID: "com.patrick.agentctrl.new-session" })
class NewSession extends CommandAction { readonly command = ["new"]; }
@action({ UUID: "com.patrick.agentctrl.workspace" })
class OpenWorkspace extends CommandAction { readonly command = ["workspace", "open"]; }

@action({ UUID: "com.patrick.agentctrl.reasoning" })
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

interface SlotText {
  /** Line one: the project, cut to fit. */
  readonly top: string;
  /** Line two: the title in full, which scrolls when it does not fit. */
  readonly title: string;
}

function slotText(session: SessionRecord): SlotText {
  // "owner/repo" projects keep the repository name; the icon already says which project it is.
  const project = session.project.slice(session.project.lastIndexOf("/") + 1);
  return { top: fitLine(project), title: session.title.replace(/\s+/g, " ").trim() };
}

interface Bar {
  readonly color: string;
  readonly flash: boolean;
}

/**
 * One bar says the most useful thing about a thread, in this order: it failed, it waits on you,
 * T3 has it open, it finished and you have not opened it, it is running. Idle threads get none.
 * Failed and waiting beat open because you may be looking at another app.
 */
function barFor(session: SessionRecord, active: boolean, unread: boolean): Bar | null {
  if (session.state === "failed" || session.state === "blocked") return { color: FAILED_ACCENT, flash: false };
  if (session.state === "waiting") return { color: WAITING_ACCENT, flash: true };
  if (active) return { color: ACTIVE_ACCENT, flash: false };
  if (unread) return { color: UNREAD_ACCENT, flash: false };
  if (session.state === "running") return { color: RUNNING_ACCENT, flash: false };
  return null;
}

/** How far a title must move for its end to show; 0 when it fits. */
function scrollDistance(title: string): number {
  if (fitLine(title) === title) return 0;
  return Math.ceil(textPx(title) - (KEY_PX - 2 * TEXT_MARGIN_PX));
}

/** The title's offset at a moment in its cycle: hold, scroll to the end, hold, start over. */
function scrollOffset(distance: number, elapsedMs: number): number {
  const travelMs = (distance / SCROLL_PX_PER_S) * 1000;
  const moment = elapsedMs % (SCROLL_HOLD_START_MS + travelMs + SCROLL_HOLD_END_MS);
  return Math.round(Math.min(distance, Math.max(0, ((moment - SCROLL_HOLD_START_MS) * SCROLL_PX_PER_S) / 1000)));
}

// T3's accent on the open thread's card, drawn on the open thread's key too.
const ACTIVE_ACCENT = "#c99b65";
// The green of T3's Completed label, for threads with a result not seen yet.
const UNREAD_ACCENT = "#34d399";
const FAILED_ACCENT = "#ef4444";
const WAITING_ACCENT = "#facc15";
const RUNNING_ACCENT = "#60a5fa";
// The card glyph shown until a key has the card's own project icon.
const CARD_GLYPH = `<rect x="6" y="12" width="68" height="56" rx="10" fill="none" stroke="#a8a29e" stroke-width="6"/><path d="M20 32h28M20 48h40" stroke="#a8a29e" stroke-width="6" stroke-linecap="round"/>`;

/**
 * A session key, 144 x 144 on black: an optional colored bar along the whole top edge, which the
 * key's rounded corners trim to its shape; below it the card's project icon top left (48 px) and
 * provider icon top right (34 px), centered on one line; then the two text lines. The text sits well above the bottom
 * edge so it stays readable when the deck is seen from an angle.
 */
function slotKeyImage(slot: SlotText, offset: number, icons: CardIcons | null, bar: string | null): string {
  const parts = ['<rect width="144" height="144" fill="#000"/>'];
  if (bar) parts.push(`<rect width="144" height="6" fill="${bar}"/>`);
  parts.push(icons?.project
    ? `<image x="14" y="17" width="48" height="48" xlink:href="data:image/png;base64,${icons.project}"/>`
    : `<g transform="translate(14 17) scale(.6)">${CARD_GLYPH}</g>`);
  if (icons?.provider) parts.push(`<image x="96" y="24" width="34" height="34" xlink:href="data:image/png;base64,${icons.provider}"/>`);
  const text = (x: number, y: number, anchor: "middle" | "start", color: string, value: string) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial, sans-serif" font-weight="bold" font-size="${KEY_FONT_PX}" fill="${color}">${escapeXml(value)}</text>`;
  parts.push(text(72, 93, "middle", "#d6d3d1", slot.top));
  if (scrollDistance(slot.title) === 0) {
    parts.push(text(72, 121, "middle", "#ffffff", slot.title));
  } else {
    // The title slides under black edges, which stand in for a clip path that Stream Deck's SVG
    // renderer may not support.
    parts.push(
      text(TEXT_MARGIN_PX - offset, 121, "start", "#ffffff", slot.title),
      `<rect x="0" y="100" width="${TEXT_MARGIN_PX}" height="32" fill="#000"/>`,
      `<rect x="${KEY_PX - TEXT_MARGIN_PX}" y="100" width="${TEXT_MARGIN_PX}" height="32" fill="#000"/>`,
    );
  }
  const document = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 144 144">${parts.join("")}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(document).toString("base64")}`;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Lines are fitted by width, not character count, and cut without an ellipsis, which costs as
// much width as two letters. The keys use bold 24 px Arial with 8 px margins: 128 px is 5.3 em,
// and bold runs about 10% wider than the regular widths below, so 4.7 em leaves a margin.
const KEY_FONT_PX = 24;
const LINE_WIDTH_EM = 4.7;
const KEY_PX = 144;
const TEXT_MARGIN_PX = 8;
// Bold Arial runs about 10% wider than the regular widths below.
const BOLD_SCALE = 1.1;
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
  // Symbols such as ● ◆ ✓ ▶ come from a symbol font and run wide; so do most other scripts.
  return 900;
}

/** A line's drawn width in key pixels, from the Arial widths. */
function textPx(value: string): number {
  let width = 0;
  for (const character of value) width += charWidth(character);
  return (width / 1000) * KEY_FONT_PX * BOLD_SCALE;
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
