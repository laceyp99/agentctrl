export const SESSION_STATES = [
  "waiting",
  "blocked",
  "running",
  "completed",
  "failed",
  "idle",
] as const;

export type SessionState = (typeof SESSION_STATES)[number];

/** One top-level T3 thread, reduced to what the Stream Deck needs. */
export interface Session {
  /** T3 thread id, or one made from the sidebar card when only the card was read. */
  readonly id: string;
  /** T3 provider instance, such as `codex`, `claudeAgent`, or `pi`. Empty for threads known only from their card. */
  readonly provider: string;
  readonly title: string;
  /** T3 project title, as shown after the comma in T3's sidebar rows. */
  readonly project: string;
  /** Shown instead of the title when T3 groups several copies of a repository; null without one. */
  readonly repository: string | null;
  /** The backend the thread runs on, as T3 names it; null when T3 did not say. */
  readonly environment: string | null;
  readonly worktreePath: string | null;
  readonly workspaceRoot: string | null;
  readonly state: SessionState;
  readonly reason: string | null;
  readonly actionable: boolean;
  /** Pinned in T3's sidebar. */
  readonly pinned: boolean;
  readonly updatedAt: string;
}
