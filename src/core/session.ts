export const SESSION_STATES = [
  "waiting",
  "blocked",
  "running",
  "completed",
  "failed",
  "idle",
] as const;

export type SessionState = (typeof SESSION_STATES)[number];
export type WorkspaceKind = "worktree" | "workspace";

/** One top-level T3 thread, reduced to what the Stream Deck needs. */
export interface Session {
  /** T3 thread id. */
  readonly id: string;
  /** T3 provider instance, such as `codex`, `claudeAgent`, or `pi`. Empty for threads on a remote backend. */
  readonly provider: string;
  readonly title: string;
  /** T3 project title, as shown after the comma in T3's sidebar rows. */
  readonly project: string;
  /** The backend named on the thread's sidebar card, when the card was read. */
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

export function normalizeSafeLabel(value: string | null | undefined, maxLength = 48): string {
  const normalized = (value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function sessionWorkspacePath(session: Session): {
  readonly path: string;
  readonly kind: WorkspaceKind;
} | null {
  if (session.worktreePath) return { path: session.worktreePath, kind: "worktree" };
  if (session.workspaceRoot) return { path: session.workspaceRoot, kind: "workspace" };
  return null;
}
