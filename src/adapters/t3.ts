import { access } from "node:fs/promises";

import { AgentctlError, toAgentctlError } from "../core/errors.js";
import { reasoningResult, type ReasoningAction, type ReasoningResult } from "../core/reasoning.js";
import type { Session, SessionState } from "../core/session.js";
import type { CommandRunner } from "../platform/process.js";
import type { ReasoningTarget, WindowsPlatform } from "../platform/windows.js";
import {
  T3_ORCHESTRATION_PROTOCOL,
  type T3Client,
  type T3Context,
  type T3Project,
  type T3ShellThread,
} from "./t3-client.js";

export interface ActionResult {
  readonly action: string;
  readonly message: string;
  readonly verified: boolean;
}

export interface T3DoctorResult {
  readonly available: boolean;
  readonly authenticated: boolean | null;
  readonly serverVersion: string | null;
  readonly protocol: number | null;
  readonly sessions: number;
  readonly windowFound: boolean;
  readonly warnings: readonly string[];
}

const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);
const BLOCKED_ERROR_CLASSES = /usage_limit|rate_limit|overloaded|unavailable|outage/i;

export class T3Adapter {
  readonly #client: T3Client;
  readonly #platform: WindowsPlatform;
  readonly #runner: CommandRunner;
  readonly #executable: string;

  constructor(options: {
    readonly client: T3Client;
    readonly platform: WindowsPlatform;
    readonly runner: CommandRunner;
    readonly executable: string;
  }) {
    this.#client = options.client;
    this.#platform = options.platform;
    this.#runner = options.runner;
    this.#executable = options.executable;
  }

  /** Top-level threads that T3's sidebar shows: not settled, snoozed, archived, or deleted. */
  async listSessions(context: T3Context, now = new Date()): Promise<readonly Session[]> {
    const shell = await this.#client.shell(context);
    const projects = new Map(shell.projects
      .filter((project) => !project.archivedAt)
      .map((project) => [project.id, project]));
    return shell.threads.flatMap((thread) => {
      const project = projects.get(thread.projectId);
      if (!project || !isActiveThread(thread, now)) return [];
      return [normalizeT3Thread(thread, project)];
    });
  }

  async focus(): Promise<ActionResult> {
    if (!await this.#platform.focusT3()) {
      throw new AgentctlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    }
    return { action: "focus", message: "Focused T3 Code.", verified: true };
  }

  async launch(): Promise<ActionResult> {
    try {
      await access(this.#executable);
    } catch (error) {
      throw new AgentctlError("UNAVAILABLE", "The T3 Code application executable was not found.", {
        path: this.#executable,
      }, { cause: error });
    }
    this.#runner.start(this.#executable, []);
    return { action: "launch", message: "Started T3 Code.", verified: false };
  }

  async newSession(): Promise<ActionResult> {
    // Ctrl+Shift+N (T3's chat.newLocal) starts a thread in the current project. Ctrl+N opens a
    // project picker instead, which hides the sidebar the keys are read from until it closes.
    if (!await this.#platform.focusT3("^+n")) {
      throw new AgentctlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    }
    return { action: "new", message: "Started a new T3 thread in the current project with Ctrl+Shift+N.", verified: false };
  }

  /** Clicks the thread's sidebar row, which T3 names "<title>, <project>". */
  async openSession(session: Session): Promise<ActionResult> {
    const result = await this.#platform.openT3Thread(session.title, session.project);
    if (result.opened) {
      return { action: "open-session", message: `Opened T3 thread ${session.title}.`, verified: true };
    }
    const reasons: Record<string, string> = {
      "no-window": "T3 Code does not have a window to open the thread in.",
      "not-in-sidebar": "The thread is not in T3's sidebar. It may be settled, or the window may be showing another backend.",
      "ambiguous": "More than one sidebar row has this thread's title and project.",
    };
    throw new AgentctlError(
      result.reason === "no-window" ? "UNAVAILABLE" : "NOT_FOUND",
      reasons[result.reason ?? ""] ?? "T3 did not open the thread.",
      { sessionId: session.id, reason: result.reason },
    );
  }

  /** Reads or changes the level in the composer of the thread T3 is showing. `set` needs a level. */
  async reasoning(action: ReasoningAction, level?: string): Promise<ReasoningResult> {
    if (action === "get") {
      const current = await this.#platform.readT3Reasoning();
      return reasoningResult(action, current, current);
    }
    const change = await this.#platform.setT3Reasoning(reasoningTarget(action, level));
    return reasoningResult(action, change?.before ?? null, change ? change.after : null);
  }

  async doctor(context: T3Context): Promise<T3DoctorResult> {
    const warnings: string[] = [];
    let serverVersion: string | null = null;
    let protocol: number | null = null;
    try {
      const environment = await this.#client.environment(context);
      serverVersion = environment.serverVersion;
      protocol = environment.orchestrationProtocolVersion;
      if (protocol !== T3_ORCHESTRATION_PROTOCOL) {
        warnings.push(`T3 speaks orchestration protocol ${protocol}; agentctl expects ${T3_ORCHESTRATION_PROTOCOL}.`);
      }
    } catch (error) {
      warnings.push(toAgentctlError(error).message);
    }
    const composer = await this.#platform.readT3Reasoning().catch(() => null);
    const windowFound = composer !== null;
    if (!windowFound) warnings.push("No T3 Code window with a composer was found; keys and the dial need one.");
    try {
      const sessions = await this.listSessions(context);
      return { available: true, authenticated: true, serverVersion, protocol, sessions: sessions.length, windowFound, warnings };
    } catch (error) {
      const normalized = toAgentctlError(error);
      warnings.push(normalized.message);
      return {
        available: normalized.code !== "UNAVAILABLE" && normalized.code !== "STALE",
        authenticated: normalized.code === "AUTH_REQUIRED" ? false : null,
        serverVersion,
        protocol,
        sessions: 0,
        windowFound,
        warnings,
      };
    }
  }
}

export function isActiveThread(thread: T3ShellThread, now: Date): boolean {
  if (thread.deletedAt || thread.archivedAt || thread.lineage?.parentThreadId) return false;
  if (isSettled(thread)) return false;
  return !thread.snoozedUntil || Date.parse(thread.snoozedUntil) <= now.getTime();
}

function isSettled(thread: T3ShellThread): boolean {
  if (thread.settledOverride === "settled") return true;
  if (thread.settledOverride === "unsettled") return false;
  return thread.settledAt !== null;
}

export function normalizeT3Thread(thread: T3ShellThread, project: T3Project): Session {
  const status = deriveState(thread);
  return {
    id: thread.id,
    provider: thread.providerInstanceId || thread.modelSelection.instanceId,
    title: thread.title,
    project: project.title,
    environment: null,
    worktreePath: thread.worktreePath,
    workspaceRoot: project.workspaceRoot ?? project.repositoryIdentity?.rootPath ?? null,
    state: status.state,
    reason: status.reason,
    actionable: status.actionable,
    pinned: thread.pinnedAt !== null,
    updatedAt: thread.updatedAt,
  };
}

function deriveState(thread: T3ShellThread): {
  readonly state: SessionState;
  readonly reason: string | null;
  readonly actionable: boolean;
} {
  if (thread.pendingRuntimeRequest || thread.status === "waiting") {
    return { state: "waiting", reason: "needs-input", actionable: true };
  }
  if (thread.hasActionableProposedPlan) return { state: "waiting", reason: "plan-ready", actionable: true };
  if (RUNNING_STATUSES.has(thread.status)) return { state: "running", reason: null, actionable: false };
  if (thread.status === "failed") {
    if (thread.usageLimitResetAt || BLOCKED_ERROR_CLASSES.test(thread.lastErrorClass ?? "")) {
      return { state: "blocked", reason: thread.lastErrorClass ?? "usage-limit", actionable: true };
    }
    return { state: "failed", reason: thread.lastErrorClass ?? "error", actionable: true };
  }
  if (thread.status === "interrupted" || thread.status === "cancelled") {
    return { state: "failed", reason: thread.status, actionable: false };
  }
  if (thread.status === "completed") return { state: "completed", reason: null, actionable: false };
  return { state: "idle", reason: null, actionable: false };
}

function reasoningTarget(action: Exclude<ReasoningAction, "get">, level: string | undefined): ReasoningTarget {
  if (action === "set") {
    if (!level) throw new AgentctlError("INVALID_ARGUMENT", "reasoning set needs a level, such as High.");
    return { level };
  }
  if (action === "press") return { default: true };
  return { delta: action === "up" ? 1 : -1 };
}
