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
import type { ReasoningResult, SectionRecord, SessionRecord, SessionsResult } from "./contracts.js";
import {
  barFor,
  type CardIcons,
  estimatedPosition,
  gaugeImage,
  levelColor,
  scrollDistance,
  scrollOffset,
  sectionMessageImage,
  sectionWheelImage,
  slotKeyImage,
  type SlotText,
  slotText,
} from "./drawing.js";

const SESSION_POLL_MS = 3_000;
// While T3 hides its thread list the keys are dimmed; looking more often lights them soon after it is back.
const STALE_POLL_MS = 1_000;
// A press marks its key as the open thread at once; polls that started before T3 caught up
// must not move the marker back.
const ACTIVE_HOLD_MS = 2_000;
// Reading the composer is a cached lookup in the bridge's window helper, so the dial can follow
// changes made in T3 itself almost immediately.
const REASONING_POLL_MS = 1_000;
// Choosing a section can expand a group in T3's sidebar, so a turn waits this long for the next one:
// a spin past three groups opens only the last.
const SECTION_SETTLE_MS = 300;
// Titles too long for a key scroll left (see drawing.ts), redrawn every frame.
const SCROLL_FRAME_MS = 100;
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
  /** T3 is hiding its thread list, so the keys show the last threads, dimmed. */
  #stale = false;
  #activeId: string | null = null;
  #activeHeldUntil = 0;
  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<void> | null = null;
  /** When each slot's current long title started scrolling, so a new title starts from its beginning. */
  readonly #scrollSince = new Map<number, { readonly line: string; readonly at: number }>();
  /** Redraws scrolling titles and flashing bars; runs only while a key has one. */
  #frameTimer: NodeJS.Timeout | null = null;
  #framing = false;
  /** Told about every read of T3's sidebar; null means the bridge did not answer. */
  readonly #watchers = new Map<string, (result: SessionsResult | null) => void>();

  watch(id: string, watcher: (result: SessionsResult | null) => void): void {
    this.#watchers.set(id, watcher);
    this.#start();
  }

  unwatch(id: string): void {
    this.#watchers.delete(id);
    this.#stopWhenUnused();
  }

  subscribe(slot: number, id: string, target: KeyTarget): void {
    const targets = this.#subscribers.get(slot) ?? new Map<string, KeyTarget>();
    targets.set(id, target);
    this.#subscribers.set(slot, targets);
    // The key's text is part of its image; Stream Deck's own title would be drawn over it.
    void target.setTitle("");
    this.#start();
  }

  unsubscribe(slot: number, id: string): void {
    this.#subscribers.get(slot)?.delete(id);
    this.#drawnImages.delete(id);
    this.#stopWhenUnused();
  }

  #start(): void {
    if (!this.#timer) this.#poll();
    void this.refresh();
  }

  #poll(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = setInterval(() => void this.refresh(), this.#stale ? STALE_POLL_MS : SESSION_POLL_MS);
  }

  #stopWhenUnused(): void {
    const drawing = [...this.#subscribers.values()].some((targets) => targets.size > 0);
    if (!drawing) this.#setAnimating(false);
    if (drawing || this.#watchers.size > 0 || !this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = null;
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

  /** A read that starts now, not one already on its way that may still show the old section. */
  async refreshAgain(): Promise<void> {
    await this.#inFlight;
    await this.refresh();
  }

  async #update(): Promise<void> {
    let read: SessionsResult | null = null;
    try {
      const result = await requestBridge<SessionsResult>(["sessions", "--json", "--slots", "--images"]);
      read = result;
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
    const stale = read?.stale ?? false;
    if (stale !== this.#stale) {
      this.#stale = stale;
      if (this.#timer) this.#poll();
    }
    for (const watcher of this.#watchers.values()) watcher(read);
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
      const image = slotKeyImage(text, offset, this.#icons.get(slot) ?? null, lit, this.#stale);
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
 * Owns what the Section dial shows. A turn moves the wheel at once; the keys and T3's sidebar follow
 * when the dial rests.
 */
class SectionController {
  readonly #subscribers = new Map<string, FeedbackTarget>();
  #sections: readonly SectionRecord[] = [];
  #selected: string | null = null;
  /** A section the user turned to that the keys do not show yet. */
  #target: string | null = null;
  #offline = false;
  #stale = false;
  #settle: NodeJS.Timeout | null = null;
  #queue = Promise.resolve();
  #drawn = "";

  subscribe(id: string, target: FeedbackTarget): void {
    this.#subscribers.set(id, target);
    this.#drawn = "";
    poller.watch(id, (result) => this.#update(result));
  }

  unsubscribe(id: string): void {
    this.#subscribers.delete(id);
    poller.unwatch(id);
  }

  async rotate(ticks: number, target: FeedbackTarget): Promise<void> {
    const index = this.#sections.findIndex((section) => section.id === (this.#target ?? this.#selected));
    // T3 cannot open a group while it hides its thread list.
    if (index < 0 || this.#stale) return target.showAlert();
    await this.#choose(this.#sections[Math.min(this.#sections.length - 1, Math.max(0, index + ticks))]!.id, SECTION_SETTLE_MS, target);
  }

  /** Back to the inbox, which is always the first section. */
  async press(target: FeedbackTarget): Promise<void> {
    const inbox = this.#sections[0];
    if (!inbox || this.#stale) return target.showAlert();
    await this.#choose(inbox.id, 0, target);
  }

  async #choose(id: string, delayMs: number, target: FeedbackTarget): Promise<void> {
    this.#target = id;
    if (this.#settle) clearTimeout(this.#settle);
    this.#settle = setTimeout(() => {
      this.#settle = null;
      this.#queue = this.#queue.then(() => this.#apply(target));
    }, delayMs);
    await this.#draw();
  }

  async #apply(target: FeedbackTarget): Promise<void> {
    const wanted = this.#target;
    if (wanted === null) return;
    try {
      if (wanted !== this.#selected) {
        await requestBridge(["section", wanted]);
        await poller.refreshAgain();
      }
    } catch {
      await target.showAlert();
    }
    // A turn made meanwhile has its own apply coming.
    if (this.#target === wanted) this.#target = null;
    await this.#draw();
  }

  #update(result: SessionsResult | null): void {
    this.#offline = result === null;
    this.#stale = result?.stale ?? false;
    this.#sections = result?.sections ?? [];
    this.#selected = result?.section ?? null;
    void this.#draw();
  }

  async #draw(): Promise<void> {
    const shown = this.#sections.some((section) => section.id === this.#target) ? this.#target : this.#selected;
    const strip = this.#offline ? sectionMessageImage("Offline")
      : shown === null ? sectionMessageImage("No T3 window")
      : this.#sections.length === 0 ? sectionMessageImage("List hidden")
      : sectionWheelImage(this.#sections, shown, this.#stale ? "stale" : shown !== this.#selected ? "pending" : undefined);
    if (strip === this.#drawn) return;
    this.#drawn = strip;
    await Promise.all([...this.#subscribers.values()].map((target) => target.setFeedback({ strip })));
  }
}

const sections = new SectionController();

/**
 * Owns what the Reasoning dial shows. Turns draw the new level at once and T3 catches up behind
 * them: only the latest level the user dialed to is sent, so a fast spin becomes one change.
 */
class ReasoningController {
  readonly #subscribers = new Map<string, FeedbackTarget>();
  #timer: NodeJS.Timeout | null = null;
  #pollInFlight: Promise<void> | null = null;
  /** The last state T3 confirmed. Kept while T3 shows a page without a composer, such as Settings. */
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
    await this.#draw(level, "pending");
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
      await this.#show(result);
    } catch {
      if (this.#applying || this.#target !== null) return;
      this.#confirmed = null;
      await this.#draw("Offline");
    }
  }

  async #accept(result: ReasoningResult, target: FeedbackTarget): Promise<void> {
    await this.#show(result);
    if (result.outcome === "rejected") await target.showAlert();
  }

  /** With no composer in view, the last confirmed level stays up, dimmed, until the composer returns. */
  async #show(result: ReasoningResult): Promise<void> {
    if (result.model === null) {
      await this.#draw(this.#confirmed?.display ?? "–", "stale");
      return;
    }
    this.#confirmed = mergeLevels(result);
    await this.#draw(this.#confirmed.display);
  }

  async #fail(target: FeedbackTarget): Promise<void> {
    this.#confirmed = null;
    await this.#draw("Offline");
    await target.showAlert();
  }

  /** `pending` dims a level the user dialed to until T3 confirms it; `stale` dims the whole strip. */
  async #draw(level: string, dim?: "pending" | "stale"): Promise<void> {
    const levels = this.#confirmed?.levels ?? null;
    const index = levels ? levels.indexOf(level) : -1;
    const position = levels && index >= 0 ? index / Math.max(1, levels.length - 1) : estimatedPosition(level);
    const opacity = dim ? (0.5 as const) : (1 as const);
    const payload = {
      gauge: gaugeImage(position, levelColor(level), dim !== undefined),
      model: { value: this.#confirmed?.model ?? "Reasoning", opacity: dim === "stale" ? opacity : (1 as const) },
      value: { value: level === "Extra High" ? "XHigh" : level, opacity },
    };
    await Promise.all([...this.#subscribers.values()].map((target) => target.setFeedback(payload)));
  }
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
    if (!event.action.isKey()) return;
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
@action({ UUID: "com.patrick.agentctrl.open-workflows" })
class OpenWorkflows extends CommandAction { readonly command = ["workflows"]; }
@action({ UUID: "com.patrick.agentctrl.section" })
class SectionDial extends SingletonAction {
  override onWillAppear(event: WillAppearEvent): void {
    if (!event.action.isDial()) return;
    sections.subscribe(event.action.id, event.action);
  }

  override onWillDisappear(event: WillDisappearEvent): void {
    sections.unsubscribe(event.action.id);
  }

  override async onDialRotate(event: DialRotateEvent): Promise<void> {
    if (event.payload.ticks === 0) return;
    await sections.rotate(event.payload.ticks, event.action);
  }

  override async onDialDown(event: DialDownEvent): Promise<void> {
    await sections.press(event.action);
  }
}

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

streamDeck.actions.registerAction(new SessionSlot1());
streamDeck.actions.registerAction(new SessionSlot2());
streamDeck.actions.registerAction(new SessionSlot3());
streamDeck.actions.registerAction(new SessionSlot4());
streamDeck.actions.registerAction(new FocusT3());
streamDeck.actions.registerAction(new LaunchT3());
streamDeck.actions.registerAction(new NewSession());
streamDeck.actions.registerAction(new OpenWorkflows());
streamDeck.actions.registerAction(new SectionDial());
streamDeck.actions.registerAction(new ReasoningDial());
streamDeck.connect();
