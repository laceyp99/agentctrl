import type { AgentctrlConfig, AgentctrlPaths } from "../config.js";
import { AgentctrlError } from "../core/errors.js";
import { rankSessions, SESSION_SLOT_COUNT } from "../core/ranking.js";
import type { Session } from "../core/session.js";
import { cardIsUnread, sessionFromCard } from "../core/sidebar.js";
import { runWithTimeout } from "../core/timeout.js";
import type { T3Adapter } from "../adapters/t3.js";
import type { Logger } from "../logging.js";
import type { WindowsPlatform } from "../platform/windows.js";
import type { ControllerState, StateStore } from "../state.js";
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
  readonly all: readonly Session[];
  /** The thread T3 is showing, when it is in a slot. */
  readonly activeSessionId: string | null;
  readonly state: ControllerState;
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
  #refreshInFlight: Promise<AggregatedSessions> | null = null;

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

  async refresh(now = new Date()): Promise<AggregatedSessions> {
    if (this.#refreshInFlight) return this.#refreshInFlight;
    const request = this.#collect(now).then((result) => {
      this.#lastResult = { value: result, completedAt: Date.now() };
      return result;
    });
    this.#refreshInFlight = request;
    try {
      return await request;
    } finally {
      if (this.#refreshInFlight === request) this.#refreshInFlight = null;
    }
  }

  async #collect(now: Date): Promise<AggregatedSessions> {
    const [sessions, cards, previousState] = await Promise.all([
      runWithTimeout(
        (signal) => this.#adapter.listSessions({ config: this.#config, paths: this.#paths, logger: this.#logger, signal }, now),
        this.#config.t3.timeoutMs,
        "T3",
      ),
      this.#platform.readT3Sidebar(SESSION_SLOT_COUNT).catch((error: unknown) => {
        this.#logger.warn("Reading T3's sidebar failed; ranking this PC's threads instead.", { error: String(error) });
        return null;
      }),
      this.#stateStore.load(),
    ]);
    const ranked = rankSessions(sessions, { previousSlotIds: previousState.slotIds });
    const projectIcons = cards ? await this.#projectIcons.iconsFor(cards) : [];
    const slots: SlotEntry[] = cards
      ? cards.map((card, index) => ({
        session: sessionFromCard(card, ranked),
        projectIcon: projectIcons[index] ?? null,
        providerIcon: card.providerIcon,
        unread: cardIsUnread(card),
      }))
      : ranked.slice(0, SESSION_SLOT_COUNT).map((session) => ({ session, projectIcon: null, providerIcon: null, unread: false }));
    const remote = slots.map((entry) => entry.session).filter((session) => !ranked.some((known) => known.id === session.id));
    const activeIndex = cards?.findIndex((card) => card.active) ?? -1;
    const slotIds = slots.map((entry) => entry.session.id);
    const state = equalStrings(slotIds, previousState.slotIds)
      ? previousState
      : await this.#stateStore.updateSlots(slotIds).catch((error: unknown) => {
        // The saved slots only steady the ranking, so the keys can do without them.
        this.#logger.warn("Saving the slot assignment failed.", { error: String(error) });
        return previousState;
      });
    return {
      slots,
      all: [...remote, ...ranked],
      activeSessionId: slots[activeIndex]?.session.id ?? null,
      state,
      refreshedAt: now.toISOString(),
    };
  }

  /** Uses the assignment the keys were last drawn from, so a press opens what the key shows. */
  async getSlot(slot: number): Promise<Session> {
    if (!Number.isInteger(slot) || slot < 1 || slot > SESSION_SLOT_COUNT) {
      throw new AgentctrlError("INVALID_ARGUMENT", "Session slot must be an integer from 1 through 4.", { slot });
    }
    const cached = this.#lastResult;
    const result = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS
      ? cached.value
      : await this.refresh();
    const session = result.slots[slot - 1]?.session;
    if (!session) throw new AgentctrlError("NOT_FOUND", `Session slot ${slot} is empty.`, { slot });
    return session;
  }

  /** Uses the list the keys were last drawn from when it is fresh, so a press does not wait on T3. */
  async find(sessionId: string): Promise<Session> {
    const cached = this.#lastResult;
    const fresh = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS
      ? cached.value.all.find((candidate) => candidate.id === sessionId)
      : undefined;
    if (fresh) return fresh;
    const result = await this.refresh();
    const session = result.all.find((candidate) => candidate.id === sessionId);
    if (!session) throw new AgentctrlError("NOT_FOUND", "Session is no longer available.", { sessionId });
    return session;
  }
}

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
