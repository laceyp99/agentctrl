import type { AgentctrlConfig, AgentctrlPaths } from "../config.js";
import { AgentctrlError } from "../core/errors.js";
import { rankSessions, SESSION_SLOT_COUNT } from "../core/ranking.js";
import type { Session } from "../core/session.js";
import { cardIsUnread, isCardSessionId, sessionFromCard, type SidebarCard } from "../core/sidebar.js";
import { runWithTimeout } from "../core/timeout.js";
import type { T3Adapter } from "../adapters/t3.js";
import type { Logger } from "../logging.js";
import type { WindowsPlatform } from "../platform/windows.js";
import type { StateStore } from "../state.js";
import { ProjectIconMemory } from "./project-icons.js";

const SLOT_CACHE_MAX_AGE_MS = 5_000;

export interface SlotEntry {
  readonly session: Session;
  /** Icons cut out of the thread's sidebar card; see SidebarCard. */
  readonly projectIcon: string | null;
  readonly providerIcon: string | null;
  /** The thread finished a run since it was last opened in T3; see cardIsUnread. */
  readonly unread: boolean;
}

export interface AggregatedSessions {
  readonly slots: readonly SlotEntry[];
  /** After `refreshSlots`, no more than the slots when they came from the sidebar. */
  readonly all: readonly Session[];
  /** The thread T3 is showing, when it is in a slot. */
  readonly activeSessionId: string | null;
  readonly refreshedAt: string;
}

/**
 * Fills the four keys from the top of T3's sidebar, so slot 3 is the third card the user sees,
 * including threads on remote backends. Without a T3 window to read, the keys fall back to
 * this PC's threads ranked by what needs attention.
 */
export class SessionAggregator {
  readonly #adapter: Pick<T3Adapter, "listSessions">;
  readonly #platform: Pick<WindowsPlatform, "readT3Sidebar">;
  readonly #stateStore: StateStore;
  readonly #config: AgentctrlConfig;
  readonly #paths: AgentctrlPaths;
  readonly #logger: Logger;
  readonly #projectIcons: ProjectIconMemory;
  #lastResult: { readonly value: AggregatedSessions; readonly completedAt: number } | null = null;
  #savedSlotIds: readonly string[] = [];
  readonly #inFlight = new Map<"all" | "slots", Promise<AggregatedSessions>>();

  constructor(options: {
    readonly adapter: Pick<T3Adapter, "listSessions">;
    readonly platform: Pick<WindowsPlatform, "readT3Sidebar">;
    readonly stateStore: StateStore;
    readonly config: AgentctrlConfig;
    readonly paths: AgentctrlPaths;
    readonly logger: Logger;
  }) {
    this.#adapter = options.adapter;
    this.#platform = options.platform;
    this.#stateStore = options.stateStore;
    this.#config = options.config;
    this.#paths = options.paths;
    this.#logger = options.logger;
    this.#projectIcons = new ProjectIconMemory(options.paths.iconDir, options.logger);
  }

  /** The four slots and every active thread, with the details T3's server has on this PC's threads. */
  refresh(now = new Date()): Promise<AggregatedSessions> {
    return this.#share("all", () => this.#collectAll(now));
  }

  /**
   * Only the slots, from the sidebar alone. T3's server sends every thread it has on each request,
   * so it is only asked when there is no sidebar to read.
   */
  refreshSlots(now = new Date()): Promise<AggregatedSessions> {
    return this.#share("slots", async () => {
      const cards = await this.#readCards();
      return cards ? this.#fromCards(cards, [], now) : this.#fromRanking(await this.#rankLocal(now), now);
    });
  }

  async #share(kind: "all" | "slots", collect: () => Promise<AggregatedSessions>): Promise<AggregatedSessions> {
    const running = this.#inFlight.get(kind);
    if (running) return running;
    const request = collect().then((value) => {
      this.#lastResult = { value, completedAt: Date.now() };
      return value;
    }).finally(() => this.#inFlight.delete(kind));
    this.#inFlight.set(kind, request);
    return request;
  }

  async #collectAll(now: Date): Promise<AggregatedSessions> {
    const [ranked, cards] = await Promise.all([this.#rankLocal(now), this.#readCards()]);
    return cards ? this.#fromCards(cards, ranked, now) : this.#fromRanking(ranked, now);
  }

  #readCards(): Promise<readonly SidebarCard[] | null> {
    return this.#platform.readT3Sidebar(SESSION_SLOT_COUNT).catch((error: unknown) => {
      this.#logger.warn("Reading T3's sidebar failed; ranking this PC's threads instead.", { error: String(error) });
      return null;
    });
  }

  async #rankLocal(now: Date): Promise<readonly Session[]> {
    const [sessions, state] = await Promise.all([
      runWithTimeout(
        (signal) => this.#adapter.listSessions({ config: this.#config, paths: this.#paths, logger: this.#logger, signal }, now),
        this.#config.t3.timeoutMs,
        "T3",
      ),
      this.#stateStore.load(),
    ]);
    return rankSessions(sessions, { previousSlotIds: state.slotIds });
  }

  async #fromCards(cards: readonly SidebarCard[], ranked: readonly Session[], now: Date): Promise<AggregatedSessions> {
    const projectIcons = await this.#projectIcons.iconsFor(cards);
    const slots = cards.map((card, index): SlotEntry => ({
      session: sessionFromCard(card, ranked),
      projectIcon: projectIcons[index] ?? null,
      providerIcon: card.providerIcon,
      unread: cardIsUnread(card),
    }));
    const unranked = slots.map((entry) => entry.session).filter((session) => !ranked.some((known) => known.id === session.id));
    return {
      slots,
      all: [...unranked, ...ranked],
      activeSessionId: slots[cards.findIndex((card) => card.active)]?.session.id ?? null,
      refreshedAt: now.toISOString(),
    };
  }

  /** Saves the ranked slots, which keep the next ranking from reshuffling the keys. */
  async #fromRanking(ranked: readonly Session[], now: Date): Promise<AggregatedSessions> {
    const slots = ranked.slice(0, SESSION_SLOT_COUNT)
      .map((session): SlotEntry => ({ session, projectIcon: null, providerIcon: null, unread: false }));
    const slotIds = slots.map((entry) => entry.session.id);
    if (!equalStrings(slotIds, this.#savedSlotIds)) {
      await this.#stateStore.updateSlots(slotIds).then(() => { this.#savedSlotIds = slotIds; }, (error: unknown) => {
        // The saved slots only steady the ranking, so the keys can do without them.
        this.#logger.warn("Saving the slot assignment failed.", { error: String(error) });
      });
    }
    return { slots, all: ranked, activeSessionId: null, refreshedAt: now.toISOString() };
  }

  /** Uses the assignment the keys were last drawn from, so a press opens what the key shows. */
  async getSlot(slot: number): Promise<Session> {
    if (!Number.isInteger(slot) || slot < 1 || slot > SESSION_SLOT_COUNT) {
      throw new AgentctrlError("INVALID_ARGUMENT", "Session slot must be an integer from 1 through 4.", { slot });
    }
    const cached = this.#lastResult;
    const result = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS
      ? cached.value
      : await this.refreshSlots();
    const session = result.slots[slot - 1]?.session;
    if (!session) throw new AgentctrlError("NOT_FOUND", `Session slot ${slot} is empty.`, { slot });
    return session;
  }

  /** Uses the list the keys were last drawn from when it is fresh, so a press does not wait on T3. */
  async find(sessionId: string): Promise<Session> {
    const named = (result: AggregatedSessions) => result.all.find((candidate) => candidate.id === sessionId);
    const cached = this.#lastResult;
    const fresh = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS ? named(cached.value) : undefined;
    // Ids made from cards come from the sidebar; thread ids need the server's list.
    const session = fresh ?? named(await (isCardSessionId(sessionId) ? this.refreshSlots() : this.refresh()));
    if (!session) throw new AgentctrlError("NOT_FOUND", "Session is no longer available.", { sessionId });
    return session;
  }
}

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
