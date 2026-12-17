import type { AgentctlConfig, AgentctlPaths } from "../config.js";
import { AgentctlError } from "../core/errors.js";
import { rankSessions } from "../core/ranking.js";
import type { NormalizedSession } from "../core/session.js";
import type { AdapterFailure } from "../adapters/types.js";
import type { AdapterRegistry } from "../adapters/registry.js";
import type { Logger } from "../logging.js";
import type { ControllerState, StateStore } from "../state.js";

const SLOT_CACHE_MAX_AGE_MS = 5_000;

export interface AggregatedSessions {
  readonly slots: readonly NormalizedSession[];
  readonly all: readonly NormalizedSession[];
  readonly failures: readonly AdapterFailure[];
  readonly state: ControllerState;
  readonly refreshedAt: string;
}

export class SessionAggregator {
  readonly #registry: AdapterRegistry;
  readonly #stateStore: StateStore;
  readonly #config: AgentctlConfig;
  readonly #paths: AgentctlPaths;
  readonly #logger: Logger;
  #lastResult: { readonly value: AggregatedSessions; readonly completedAt: number } | null = null;
  #refreshInFlight: Promise<AggregatedSessions> | null = null;

  constructor(options: {
    readonly registry: AdapterRegistry;
    readonly stateStore: StateStore;
    readonly config: AgentctlConfig;
    readonly paths: AgentctlPaths;
    readonly logger: Logger;
  }) {
    this.#registry = options.registry;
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
    const [collection, previousState] = await Promise.all([
      this.#registry.collectSessions({
        config: this.#config,
        paths: this.#paths,
        logger: this.#logger,
      }),
      this.#stateStore.load(),
    ]);
    const deduplicated = deduplicateSessions(collection.sessions);
    const all = rankSessions(deduplicated, {
      now,
      limit: deduplicated.length,
      pinnedSessionIds: new Set(previousState.pinnedSessionIds),
      previousSlotIds: previousState.slotIds,
    });
    const slots = all.slice(0, 4);
    const slotIds = slots.map((session) => session.id);
    const state = equalStrings(slotIds, previousState.slotIds)
      ? previousState
      : await this.#stateStore.updateSlots(slotIds);
    return {
      slots,
      all,
      failures: collection.failures,
      state,
      refreshedAt: now.toISOString(),
    };
  }

  async getSlot(slot: number): Promise<NormalizedSession> {
    if (!Number.isInteger(slot) || slot < 1 || slot > 4) {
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

  async find(sessionId: string): Promise<NormalizedSession> {
    const result = await this.refresh();
    const session = result.all.find((candidate) => candidate.id === sessionId);
    if (!session) throw new AgentctlError("NOT_FOUND", "Session is no longer available.", { sessionId });
    return session;
  }
}

export function deduplicateSessions(sessions: readonly NormalizedSession[]): readonly NormalizedSession[] {
  const byId = new Map<string, NormalizedSession>();
  for (const session of sessions) {
    const current = byId.get(session.id);
    if (!current || prefer(session, current)) byId.set(session.id, session);
  }
  return [...byId.values()];
}

function prefer(candidate: NormalizedSession, current: NormalizedSession): boolean {
  const confidence = { verified: 2, inferred: 1, unknown: 0 } as const;
  const confidenceDifference = confidence[candidate.confidence] - confidence[current.confidence];
  if (confidenceDifference !== 0) return confidenceDifference > 0;
  return Date.parse(candidate.updatedAt) > Date.parse(current.updatedAt);
}

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
