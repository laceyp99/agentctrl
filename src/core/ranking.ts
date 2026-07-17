import type { NormalizedSession } from "./session.js";

export const DEFAULT_COMPLETED_RETENTION_MS = 10 * 60 * 1_000;
export const DEFAULT_SLOT_STABILITY_WINDOW_MS = 20_000;
export const DEFAULT_SESSION_SLOT_COUNT = 4;

export interface RankingOptions {
  readonly now?: Date;
  readonly limit?: number;
  readonly completedRetentionMs?: number;
  readonly stabilityWindowMs?: number;
  readonly pinnedSessionIds?: ReadonlySet<string>;
  readonly previousSlotIds?: readonly string[];
}

function stateClass(session: NormalizedSession): number {
  switch (session.state) {
    case "waiting":
      return 0;
    case "blocked":
      return 1;
    case "failed":
      return session.actionable ? 1 : 4;
    case "running":
      return 2;
    case "completed":
      return 3;
    case "idle":
      return 5;
    case "unknown":
      return 6;
  }
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function isEligible(
  session: NormalizedSession,
  nowMs: number,
  completedRetentionMs: number,
): boolean {
  if (session.state !== "completed" && !(session.state === "failed" && !session.actionable)) {
    return true;
  }
  const settledAt = timestamp(session.completedAt ?? session.updatedAt);
  return nowMs - settledAt <= completedRetentionMs;
}

export function rankSessions(
  sessions: readonly NormalizedSession[],
  options: RankingOptions = {},
): readonly NormalizedSession[] {
  const nowMs = (options.now ?? new Date()).getTime();
  const limit = options.limit ?? DEFAULT_SESSION_SLOT_COUNT;
  const retentionMs = options.completedRetentionMs ?? DEFAULT_COMPLETED_RETENTION_MS;
  const stabilityWindowMs = Math.max(
    1,
    options.stabilityWindowMs ?? DEFAULT_SLOT_STABILITY_WINDOW_MS,
  );
  const pinned = options.pinnedSessionIds ?? new Set<string>();
  const previousIndex = new Map(
    (options.previousSlotIds ?? []).map((sessionId, index) => [sessionId, index]),
  );

  return sessions
    .filter((session) => isEligible(session, nowMs, retentionMs))
    .toSorted((left, right) => {
      const classDifference = stateClass(left) - stateClass(right);
      if (classDifference !== 0) return classDifference;

      const pinDifference = Number(pinned.has(right.id)) - Number(pinned.has(left.id));
      if (pinDifference !== 0) return pinDifference;

      const leftTimestamp = timestamp(left.updatedAt);
      const rightTimestamp = timestamp(right.updatedAt);
      const bucketDifference =
        Math.floor(rightTimestamp / stabilityWindowMs) -
        Math.floor(leftTimestamp / stabilityWindowMs);
      if (bucketDifference !== 0) return bucketDifference;

      const leftPrevious = previousIndex.get(left.id);
      const rightPrevious = previousIndex.get(right.id);
      if (leftPrevious !== undefined || rightPrevious !== undefined) {
        if (leftPrevious === undefined) return 1;
        if (rightPrevious === undefined) return -1;
        if (leftPrevious !== rightPrevious) return leftPrevious - rightPrevious;
      }

      const timestampDifference = rightTimestamp - leftTimestamp;
      if (timestampDifference !== 0) return timestampDifference;
      return left.id.localeCompare(right.id);
    })
    .slice(0, Math.max(0, limit));
}

export function sessionPriorityClass(session: NormalizedSession): number {
  return stateClass(session);
}
