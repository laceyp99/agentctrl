import type { ReasoningLevel } from "./reasoning.js";

export const SESSION_STATES = [
  "waiting",
  "blocked",
  "running",
  "completed",
  "failed",
  "idle",
  "unknown",
] as const;

export type SessionState = (typeof SESSION_STATES)[number];
export type SessionConfidence = "verified" | "inferred" | "unknown";
export type HarnessId = "pi" | "t3" | "claude" | "codex";
export type WorkspaceKind = "worktree" | "cwd" | "repository";

export interface NormalizedSession {
  readonly id: string;
  readonly harness: HarnessId;
  readonly provider: string | null;
  readonly nativeId: string;
  readonly title: string;
  readonly repository: string | null;
  readonly worktreePath: string | null;
  readonly cwd: string | null;
  readonly repositoryRoot: string | null;
  readonly state: SessionState;
  readonly reason: string | null;
  readonly actionable: boolean;
  readonly reasoning: ReasoningLevel | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly canOpen: boolean;
  readonly canOpenWorkspace: boolean;
  readonly confidence: SessionConfidence;
  readonly degradationReason: string | null;
}

export interface SessionCapabilities {
  readonly focus: boolean;
  readonly newSession: boolean;
  readonly listSessions: boolean;
  readonly openSession: boolean;
  readonly workspace: boolean;
  readonly reasoning: boolean;
  readonly reasoningReadback: boolean;
  readonly supportedReasoningLevels: readonly ReasoningLevel[];
  readonly degradationReasons: readonly string[];
}

export function normalizeSafeLabel(value: string | null | undefined, maxLength = 48): string {
  const normalized = (value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export function sessionWorkspacePath(session: NormalizedSession): {
  readonly path: string;
  readonly kind: WorkspaceKind;
} | null {
  if (session.worktreePath) return { path: session.worktreePath, kind: "worktree" };
  if (session.cwd) return { path: session.cwd, kind: "cwd" };
  if (session.repositoryRoot) return { path: session.repositoryRoot, kind: "repository" };
  return null;
}
