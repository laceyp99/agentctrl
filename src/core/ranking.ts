import type { Session } from "./session.js";

export const DEFAULT_SLOT_STABILITY_WINDOW_MS = 20_000;
export const SESSION_SLOT_COUNT = 4;

export interface RankingOptions {
  readonly stabilityWindowMs?: number;
  readonly previousSlotIds?: readonly string[];
}

function stateClass(session: Session): number {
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
  }
}

function timestamp(value: string): number {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Orders sessions by what needs attention: waiting, blocked, running, completed, idle.
 * T3 pins sort first within a class. Updates inside one stability window keep their
 * previous slot so keys do not reshuffle on every timestamp change.
 */
export function rankSessions(
  sessions: readonly Session[],
  options: RankingOptions = {},
): readonly Session[] {
  const stabilityWindowMs = Math.max(1, options.stabilityWindowMs ?? DEFAULT_SLOT_STABILITY_WINDOW_MS);
  const previousIndex = new Map(
    (options.previousSlotIds ?? []).map((sessionId, index) => [sessionId, index]),
  );

  return sessions.toSorted((left, right) => {
    const classDifference = stateClass(left) - stateClass(right);
    if (classDifference !== 0) return classDifference;

    const pinDifference = Number(right.pinned) - Number(left.pinned);
    if (pinDifference !== 0) return pinDifference;

    const leftTimestamp = timestamp(left.updatedAt);
    const rightTimestamp = timestamp(right.updatedAt);
    const bucketDifference =
      Math.floor(rightTimestamp / stabilityWindowMs) - Math.floor(leftTimestamp / stabilityWindowMs);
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
  });
}
