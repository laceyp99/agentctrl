import { AgentctrlError } from "./errors.js";
import { sessionWorkspacePath, type Session, type WorkspaceKind } from "./session.js";

export type WorkspaceContextSource = "last-selected" | "top-ranked";

export interface WorkspaceResolution {
  readonly session: Session;
  readonly path: string;
  readonly kind: WorkspaceKind;
  readonly source: WorkspaceContextSource;
}

/** Uses the last pressed session when it still has a folder, otherwise the top-ranked one. */
export function resolveWorkspaceContext(input: {
  readonly sessions: readonly Session[];
  readonly lastSelectedSessionId?: string | null;
}): WorkspaceResolution {
  const candidates: Array<{ readonly session: Session | undefined; readonly source: WorkspaceContextSource }> = [
    {
      session: input.lastSelectedSessionId
        ? input.sessions.find((session) => session.id === input.lastSelectedSessionId)
        : undefined,
      source: "last-selected",
    },
    { session: input.sessions.find((session) => sessionWorkspacePath(session) !== null), source: "top-ranked" },
  ];

  for (const candidate of candidates) {
    const workspace = candidate.session ? sessionWorkspacePath(candidate.session) : null;
    if (!candidate.session || !workspace) continue;
    return { session: candidate.session, path: workspace.path, kind: workspace.kind, source: candidate.source };
  }

  throw new AgentctrlError("NOT_FOUND", "No T3 session has a workspace folder to open.");
}
