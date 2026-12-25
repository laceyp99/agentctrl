import { access } from "node:fs/promises";

import { AgentctrlError, toAgentctrlError } from "../core/errors.js";
import { reasoningResult, type ComposerReasoning, type ReasoningAction, type ReasoningResult } from "../core/reasoning.js";
import type { Session, SessionState } from "../core/session.js";
import type { CommandRunner } from "../platform/process.js";
import type { ComposerChange, ReasoningTarget, WindowsPlatform } from "../platform/windows.js";
import type { T3LocalFiles } from "./t3-local.js";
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
  readonly #files: T3LocalFiles | null;

  constructor(options: {
    readonly client: T3Client;
    readonly platform: WindowsPlatform;
    readonly runner: CommandRunner;
    readonly executable: string;
    /** T3's own files: model levels and key bindings. Without them reasoning uses the picker. */
    readonly files?: T3LocalFiles;
  }) {
    this.#client = options.client;
    this.#platform = options.platform;
    this.#runner = options.runner;
    this.#executable = options.executable;
    this.#files = options.files ?? null;
  }

  /** Top-level threads that T3's sidebar shows: not settled, snoozed, archived, or deleted. */
  async listSessions(context: T3Context, now = new Date()): Promise<readonly Session[]> {
    const [shell, environment] = await Promise.all([
      this.#client.shell(context),
      // The threads are still useful without the backend's name.
      this.#client.environment(context).then((found) => found.label ?? null, () => null),
    ]);
    const projects = new Map(shell.projects
      .filter((project) => !project.archivedAt)
      .map((project) => [project.id, project]));
    return shell.threads.flatMap((thread) => {
      const project = projects.get(thread.projectId);
      if (!project || !isActiveThread(thread, now)) return [];
      return [{ ...normalizeT3Thread(thread, project), environment }];
    });
  }

  async focus(): Promise<ActionResult> {
    if (!await this.#platform.focusT3()) {
      throw new AgentctrlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    }
    return { action: "focus", message: "Focused T3 Code.", verified: true };
  }

  async launch(): Promise<ActionResult> {
    try {
      await access(this.#executable);
    } catch (error) {
      throw new AgentctrlError("UNAVAILABLE", "The T3 Code application executable was not found.", {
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
      throw new AgentctrlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    }
    return { action: "new", message: "Started a new T3 thread in the current project with Ctrl+Shift+N.", verified: false };
  }

  async openWorkflows(): Promise<ActionResult> {
    const result = await this.#platform.openT3Workflows();
    if (result.opened) return { action: "workflows", message: "Opened T3's Workflows page.", verified: false };
    const reasons: Record<string, string> = {
      "no-window": "T3 Code does not have a focusable window.",
      "no-palette": "T3's command palette did not open. T3 ignores its key while a terminal has focus or another dialog is open.",
      "not-listed": "T3's command palette has no Open workflows entry. Workflows may be turned off in T3's settings.",
    };
    throw new AgentctrlError(
      result.reason === "not-listed" ? "NOT_FOUND" : "UNAVAILABLE",
      reasons[result.reason ?? ""] ?? "T3 did not open its Workflows page.",
      { reason: result.reason },
    );
  }

  /** Clicks the thread's sidebar row, which T3 names "<title>, <project>". */
  async openSession(session: Session): Promise<ActionResult> {
    const projects = session.repository ? [session.project, session.repository] : [session.project];
    const result = await this.#platform.openT3Thread(session.title, projects);
    if (result.opened) {
      return { action: "open-session", message: `Opened T3 thread ${session.title}.`, verified: true };
    }
    const reasons: Record<string, string> = {
      "no-window": "T3 Code does not have a window to open the thread in.",
      "not-in-sidebar": "The thread is not in T3's sidebar. It may be settled, or the window may be showing another backend.",
      "ambiguous": "More than one sidebar row has this thread's title and project.",
    };
    throw new AgentctrlError(
      result.reason === "no-window" ? "UNAVAILABLE" : "NOT_FOUND",
      reasons[result.reason ?? ""] ?? "T3 did not open the thread.",
      { sessionId: session.id, reason: result.reason },
    );
  }

  /**
   * Reads or changes the level in the composer of the thread T3 is showing. `set` needs a level.
   * Changes step with the keys bound to T3's increase and decrease effort commands, which leave the
   * model picker closed, and fall back to the picker when no keys are bound or T3 ignores them.
   */
  async reasoning(action: ReasoningAction, level?: string): Promise<ReasoningResult> {
    if (action === "get") {
      const current = await this.#withLevels(await this.#platform.readT3Reasoning());
      return reasoningResult(action, current, current);
    }
    const target = reasoningTarget(action, level);
    const stepped = await this.#step(target);
    if (stepped.change) return reasoningResult(action, stepped.change.before, stepped.change.after);
    const change = await this.#platform.setT3Reasoning(stepped.fallback);
    return reasoningResult(action, await this.#withLevels(change?.before ?? null), change ? await this.#withLevels(change.after) : null);
  }

  async #step(target: ReasoningTarget): Promise<{ readonly change?: ComposerChange; readonly fallback: ReasoningTarget }> {
    const keys = await this.#files?.effortKeys();
    if (!keys) return { fallback: target };
    const before = await this.#withLevels(await this.#platform.readT3Reasoning());
    const levels = before?.levels;
    const from = levels && before.level ? levels.indexOf(before.level) : -1;
    if (!before || !levels || from < 0) return { fallback: target };
    const to = "level" in target ? levels.indexOf(target.level)
      : "delta" in target ? Math.min(levels.length - 1, Math.max(0, from + target.delta))
      : before.defaultLevel ? levels.indexOf(before.defaultLevel) : -1;
    if (to < 0) return { fallback: target };
    if (to === from) return { change: { before, after: before }, fallback: target };
    const wanted = levels[to]!;
    const change = await this.#platform.stepT3Reasoning(to > from ? keys.up : keys.down, Math.abs(to - from), wanted);
    if (change?.after?.level === wanted) return { change: { before, after: await this.#withLevels(change.after) }, fallback: target };
    // T3 ignored some or all of the keys, so the picker finishes the change at the level already chosen.
    return { fallback: { level: wanted } };
  }

  /** Adds the model's levels from T3's provider caches when the window helper has not seen them. */
  async #withLevels(composer: ComposerReasoning | null): Promise<ComposerReasoning | null> {
    if (!composer || composer.levels || !this.#files) return composer;
    const known = await this.#files.modelLevels(composer.model);
    return known ? { ...composer, levels: known.levels, defaultLevel: known.defaultLevel } : composer;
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
        warnings.push(`T3 speaks orchestration protocol ${protocol}; agentctrl expects ${T3_ORCHESTRATION_PROTOCOL}.`);
      }
    } catch (error) {
      warnings.push(toAgentctrlError(error).message);
    }
    const composer = await this.#platform.readT3Reasoning().catch(() => null);
    const windowFound = composer !== null;
    if (!windowFound) warnings.push("No T3 Code window with a composer was found; keys and the dial need one.");
    try {
      const sessions = await this.listSessions(context);
      return { available: true, authenticated: true, serverVersion, protocol, sessions: sessions.length, windowFound, warnings };
    } catch (error) {
      const normalized = toAgentctrlError(error);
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
    repository: project.repositoryIdentity?.displayName ?? null,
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
    if (!level) throw new AgentctrlError("INVALID_ARGUMENT", "reasoning set needs a level, such as High.");
    return { level };
  }
  if (action === "press") return { default: true };
  return { delta: action === "up" ? 1 : -1 };
}
