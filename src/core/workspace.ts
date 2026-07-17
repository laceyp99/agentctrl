import { AgentctlError } from "./errors.js";
import { sessionWorkspacePath, type HarnessId, type NormalizedSession } from "./session.js";

export type WorkspaceContextSource = "last-selected" | "focused-harness" | "top-ranked";

export interface WorkspaceResolution {
  readonly session: NormalizedSession;
  readonly path: string;
  readonly kind: "worktree" | "cwd" | "repository";
  readonly source: WorkspaceContextSource;
}

function resolvable(session: NormalizedSession): boolean {
  return session.canOpenWorkspace && sessionWorkspacePath(session) !== null;
}

export function resolveWorkspaceContext(input: {
  readonly sessions: readonly NormalizedSession[];
  readonly lastSelectedSessionId?: string | null;
  readonly focusedHarness?: HarnessId | null;
}): WorkspaceResolution {
  const { sessions } = input;
  const candidates: Array<{
    readonly session: NormalizedSession | undefined;
    readonly source: WorkspaceContextSource;
  }> = [
    {
      session: input.lastSelectedSessionId
        ? sessions.find((session) => session.id === input.lastSelectedSessionId)
        : undefined,
      source: "last-selected",
    },
    {
      session: input.focusedHarness
        ? sessions.find((session) => session.harness === input.focusedHarness && resolvable(session))
        : undefined,
      source: "focused-harness",
    },
    {
      session: sessions.find(resolvable),
      source: "top-ranked",
    },
  ];

  for (const candidate of candidates) {
    if (!candidate.session || !resolvable(candidate.session)) continue;
    const workspace = sessionWorkspacePath(candidate.session);
    if (!workspace) continue;
    return {
      session: candidate.session,
      path: workspace.path,
      kind: workspace.kind,
      source: candidate.source,
    };
  }

  throw new AgentctlError("NOT_FOUND", "No eligible session has an openable workspace.");
}
