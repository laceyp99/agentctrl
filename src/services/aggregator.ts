import type { AgentctlConfig, AgentctlPaths } from "../config.js";
import { AgentctlError } from "../core/errors.js";
import { rankSessions, SESSION_SLOT_COUNT } from "../core/ranking.js";
import type { Session } from "../core/session.js";
import { runWithTimeout } from "../core/timeout.js";
import type { T3Adapter } from "../adapters/t3.js";
import type { Logger } from "../logging.js";
import type { ControllerState, StateStore } from "../state.js";

const SLOT_CACHE_MAX_AGE_MS = 5_000;

export interface AggregatedSessions {
  readonly slots: readonly Session[];
  readonly all: readonly Session[];
  readonly state: ControllerState;
  readonly refreshedAt: string;
}

/** Ranks T3 sessions and keeps the four key assignments stable between refreshes. */
export class SessionAggregator {
  readonly #adapter: T3Adapter;
  readonly #stateStore: StateStore;
  readonly #config: AgentctlConfig;
  readonly #paths: AgentctlPaths;
  readonly #logger: Logger;
  #lastResult: { readonly value: AggregatedSessions; readonly completedAt: number } | null = null;
  #refreshInFlight: Promise<AggregatedSessions> | null = null;

  constructor(options: {
    readonly adapter: T3Adapter;
    readonly stateStore: StateStore;
    readonly config: AgentctlConfig;
    readonly paths: AgentctlPaths;
    readonly logger: Logger;
  }) {
    this.#adapter = options.adapter;
    this.#stateStore = options.stateStore;
    this.#config = options.config;
    this.#paths = options.paths;
    this.#logger = options.logger;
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
    const [sessions, previousState] = await Promise.all([
      runWithTimeout(
        (signal) => this.#adapter.listSessions({ config: this.#config, paths: this.#paths, logger: this.#logger, signal }, now),
        this.#config.t3.timeoutMs,
        "T3",
      ),
      this.#stateStore.load(),
    ]);
    const all = rankSessions(sessions, { previousSlotIds: previousState.slotIds });
    const slots = all.slice(0, SESSION_SLOT_COUNT);
    const slotIds = slots.map((session) => session.id);
    const state = equalStrings(slotIds, previousState.slotIds)
      ? previousState
      : await this.#stateStore.updateSlots(slotIds);
    return { slots, all, state, refreshedAt: now.toISOString() };
  }

  /** Uses the assignment the keys were last drawn from, so a press opens what the key shows. */
  async getSlot(slot: number): Promise<Session> {
    if (!Number.isInteger(slot) || slot < 1 || slot > SESSION_SLOT_COUNT) {
      throw new AgentctlError("INVALID_ARGUMENT", "Session slot must be an integer from 1 through 4.", { slot });
    }
    const cached = this.#lastResult;
    const result = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS
      ? cached.value
      : await this.refresh();
    const session = result.slots[slot - 1];
    if (!session) throw new AgentctlError("NOT_FOUND", `Session slot ${slot} is empty.`, { slot });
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
    if (!session) throw new AgentctlError("NOT_FOUND", "Session is no longer available.", { sessionId });
    return session;
  }
}

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
