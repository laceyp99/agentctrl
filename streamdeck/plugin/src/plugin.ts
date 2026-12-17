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

const POLL_INTERVAL_MS = 3_000;

interface TitleTarget {
  setTitle(title: string): Promise<void>;
}

interface FeedbackTarget {
  showAlert(): Promise<void>;
  setFeedback(payload: FeedbackPayload): Promise<void>;
}

class SessionPoller {
  readonly #subscribers = new Map<number, Map<string, TitleTarget>>();
  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<void> | null = null;

  subscribe(slot: number, id: string, target: TitleTarget): void {
    const targets = this.#subscribers.get(slot) ?? new Map<string, TitleTarget>();
    targets.set(id, target);
    this.#subscribers.set(slot, targets);
    if (!this.#timer) this.#timer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS);
    void this.refresh();
  }

  unsubscribe(slot: number, id: string): void {
    this.#subscribers.get(slot)?.delete(id);
    if ([...this.#subscribers.values()].every((targets) => targets.size === 0) && this.#timer) {
      clearInterval(this.#timer);
      this.#timer = null;
    }
  }

  refresh(): Promise<void> {
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#update().finally(() => { this.#inFlight = null; });
    return this.#inFlight;
  }

  async #update(): Promise<void> {
    try {
      const result = await requestBridge<SessionsResult>(["sessions", "--json"]);
      for (const [slot, targets] of this.#subscribers) {
        const entry = result.slots.find((candidate) => candidate.slot === slot);
        const title = entry ? slotTitle(entry.session, entry.pinned) : `${slot}\nEmpty`;
        await Promise.all([...targets.values()].map((target) => target.setTitle(title)));
      }
    } catch {
      await Promise.all([...this.#subscribers.values()].flatMap((targets) =>
        [...targets.values()].map((target) => target.setTitle("agentctl\nOffline")),
      ));
    }
  }
}

const poller = new SessionPoller();

class ReasoningPoller {
  readonly #subscribers = new Map<string, FeedbackTarget>();
  #timer: NodeJS.Timeout | null = null;
  #inFlight: Promise<void> | null = null;

  subscribe(id: string, target: FeedbackTarget): void {
    this.#subscribers.set(id, target);
    if (!this.#timer) this.#timer = setInterval(() => void this.refresh(), POLL_INTERVAL_MS);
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
    if (this.#inFlight) return this.#inFlight;
    this.#inFlight = this.#update().finally(() => { this.#inFlight = null; });
    return this.#inFlight;
  }

  async show(result: ReasoningResult): Promise<void> {
    await Promise.all([...this.#subscribers.values()].map((target) => (
      target.setFeedback({ title: "Reasoning", value: reasoningValue(result) })
    )));
  }

  async #update(): Promise<void> {
    try {
      const result = await requestBridge<ReasoningResult>(["reasoning", "get"]);
      await this.show(result);
    } catch {
      await Promise.all([...this.#subscribers.values()].map((target) => (
        target.setFeedback({ title: "Reasoning", value: "Unknown" })
      )));
    }
  }
}

const reasoningPoller = new ReasoningPoller();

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
    try {
      await requestBridge(["session-slot", String(this.#slot), "open"]);
      await event.action.showOk();
    } catch {
      await event.action.showAlert();
    } finally {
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

@action({ UUID: "com.patrick.agentctl.focus-pi" })
class FocusPi extends CommandAction { readonly command = ["focus", "pi"]; }
@action({ UUID: "com.patrick.agentctl.focus-t3" })
class FocusT3 extends CommandAction { readonly command = ["focus", "t3"]; }
@action({ UUID: "com.patrick.agentctl.launch-t3" })
class LaunchT3 extends CommandAction { readonly command = ["launch", "t3"]; }
@action({ UUID: "com.patrick.agentctl.focus-claude" })
class FocusClaude extends CommandAction { readonly command = ["focus", "claude"]; }
@action({ UUID: "com.patrick.agentctl.new-session" })
class NewSession extends CommandAction { readonly command = ["new"]; }
@action({ UUID: "com.patrick.agentctl.workspace" })
class OpenWorkspace extends CommandAction { readonly command = ["workspace", "open"]; }

@action({ UUID: "com.patrick.agentctl.reasoning" })
class ReasoningDial extends SingletonAction {
  #operationQueue = Promise.resolve();

  override onWillAppear(event: WillAppearEvent): void {
    if (!event.action.isDial()) return;
    reasoningPoller.subscribe(event.action.id, event.action);
  }

  override onWillDisappear(event: WillDisappearEvent): void {
    reasoningPoller.unsubscribe(event.action.id);
  }

  override async onDialRotate(event: DialRotateEvent): Promise<void> {
    const direction = event.payload.ticks > 0 ? "up" : "down";
    const steps = Math.min(3, Math.max(1, Math.abs(event.payload.ticks)));
    await this.#enqueue(event.action, direction, steps);
  }

  override async onDialDown(event: DialDownEvent): Promise<void> {
    await this.#enqueue(event.action, "press", 1);
  }

  async #enqueue(target: FeedbackTarget, operation: "up" | "down" | "press", steps: number): Promise<void> {
    const queued = this.#operationQueue.then(() => this.#apply(target, operation, steps));
    this.#operationQueue = queued.catch(() => undefined);
    await queued;
  }

  async #apply(target: FeedbackTarget, operation: "up" | "down" | "press", steps: number): Promise<void> {
    try {
      let result: ReasoningResult | null = null;
      for (let index = 0; index < steps; index += 1) {
        result = await requestBridge<ReasoningResult>(["reasoning", operation]);
      }
      if (!result) return;
      await reasoningPoller.show(result);
      if (result.outcome !== "applied") await target.showAlert();
    } catch {
      await target.setFeedback({ title: "Reasoning", value: "Unknown" });
      await target.showAlert();
    }
  }
}

function reasoningValue(result: ReasoningResult): string {
  if (!result.effective) return result.outcome === "rejected" ? "Unknown" : result.display;
  return result.effective === "xhigh"
    ? "XHigh"
    : `${result.effective[0]?.toUpperCase() ?? ""}${result.effective.slice(1)}`;
}

function slotTitle(session: SessionRecord, pinned: boolean): string {
  const provider = compact(session.provider ?? session.harness, 9);
  const identifier = compact(session.repository ?? session.title, 12);
  const state = stateGlyph(session.state);
  return `${pinned ? "◆" : state} ${provider}\n${identifier}`;
}

function compact(value: string, maximum: number): string {
  const normalized = value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim();
  return normalized.length <= maximum ? normalized : `${normalized.slice(0, maximum - 1)}…`;
}

function stateGlyph(state: string): string {
  return { waiting: "!", blocked: "×", running: "▶", completed: "✓", failed: "×", idle: "·" }[state] ?? "?";
}

streamDeck.actions.registerAction(new SessionSlot1());
streamDeck.actions.registerAction(new SessionSlot2());
streamDeck.actions.registerAction(new SessionSlot3());
streamDeck.actions.registerAction(new SessionSlot4());
streamDeck.actions.registerAction(new FocusPi());
streamDeck.actions.registerAction(new FocusT3());
streamDeck.actions.registerAction(new LaunchT3());
streamDeck.actions.registerAction(new FocusClaude());
streamDeck.actions.registerAction(new NewSession());
streamDeck.actions.registerAction(new OpenWorkspace());
streamDeck.actions.registerAction(new ReasoningDial());
streamDeck.connect();
