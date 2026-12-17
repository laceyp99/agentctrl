import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { basename } from "node:path";

import { AgentctlError, toAgentctlError } from "../core/errors.js";
import {
  enforceStandardExecutionOptions,
  finalizeReasoningResult,
  REASONING_LEVELS,
  type ReasoningLevel,
  type ReasoningResult,
} from "../core/reasoning.js";
import { normalizeSafeLabel, type NormalizedSession, type SessionCapabilities, type SessionState } from "../core/session.js";
import type { WindowsPlatform } from "../platform/windows.js";
import type { CommandRunner } from "../platform/process.js";
import type {
  AdapterActionResult,
  AdapterContext,
  AdapterDoctorResult,
  HarnessAdapter,
} from "./types.js";
import {
  T3Client,
  type T3Activity,
  type T3ModelSelection,
  type T3Project,
  type T3ProviderOption,
  type T3Snapshot,
  type T3Thread,
} from "./t3-client.js";
import { T3_PROCESS_NAME } from "../services/t3-auth.js";

type VisibleThreadResolver = (snapshot: T3Snapshot) => Promise<readonly string[]>;

/**
 * T3's sidebar and thread jump commands use most-recently-updated order.
 * Archived and deleted threads are not present in the visible jump list.
 */
export async function visibleT3ThreadIds(snapshot: T3Snapshot): Promise<readonly string[]> {
  return snapshot.threads
    .filter((thread) => thread.deletedAt === null && thread.archivedAt === null)
    .toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))
    .map((thread) => thread.id);
}

export class T3Adapter implements HarnessAdapter {
  readonly id = "t3" as const;
  readonly #client: T3Client;
  readonly #platform: WindowsPlatform;
  readonly #runner: CommandRunner | null;
  readonly #executable: string | null;
  readonly #visibleThreadResolver: VisibleThreadResolver | null;
  readonly #threadBySessionId = new Map<string, T3Thread>();
  readonly #jumpIndex = new Map<string, number>();

  constructor(options: {
    readonly client: T3Client;
    readonly platform: WindowsPlatform;
    readonly runner?: CommandRunner;
    readonly executable?: string;
    readonly visibleThreadResolver?: VisibleThreadResolver | null;
  }) {
    this.#client = options.client;
    this.#platform = options.platform;
    this.#runner = options.runner ?? null;
    this.#executable = options.executable ?? null;
    this.#visibleThreadResolver = options.visibleThreadResolver ?? null;
  }

  async capabilities(_context: AdapterContext): Promise<SessionCapabilities> {
    return {
      focus: true,
      newSession: true,
      listSessions: true,
      openSession: this.#visibleThreadResolver !== null,
      workspace: true,
      reasoning: true,
      reasoningReadback: true,
      supportedReasoningLevels: REASONING_LEVELS,
      degradationReasons: this.#visibleThreadResolver
        ? []
        : ["This T3 build has no thread deep-link API; exact open requires the visible Ctrl+1 through Ctrl+9 shortcut order."],
    };
  }

  async listSessions(context: AdapterContext): Promise<readonly NormalizedSession[]> {
    if (!context.config.adapters.t3.enabled) return [];
    const snapshot = await this.#client.snapshot(context);
    const projects = new Map(snapshot.projects
      .filter((project) => project.deletedAt === null)
      .map((project) => [project.id, project]));
    const visibleIds = this.#visibleThreadResolver
      ? await this.#visibleThreadResolver(snapshot)
      : [];
    this.#jumpIndex.clear();
    visibleIds.slice(0, 9).forEach((id, index) => this.#jumpIndex.set(id, index + 1));
    this.#threadBySessionId.clear();
    const sessions: NormalizedSession[] = [];
    for (const thread of snapshot.threads) {
      if (thread.deletedAt !== null || thread.archivedAt !== null) continue;
      const project = projects.get(thread.projectId);
      if (!project) continue;
      const session = normalizeT3Thread(thread, project, this.#jumpIndex.has(thread.id));
      this.#threadBySessionId.set(session.id, thread);
      sessions.push(session);
    }
    return sessions;
  }

  async isFocused(_context: AdapterContext): Promise<boolean> {
    return false;
  }

  async focus(_context: AdapterContext): Promise<AdapterActionResult> {
    const focused = await this.#platform.focusProcess(T3_PROCESS_NAME);
    if (!focused) throw new AgentctlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    return { harness: "t3", action: "focus", message: "Focused T3 Code.", verified: true };
  }

  async launch(_context: AdapterContext): Promise<AdapterActionResult> {
    if (!this.#runner || !this.#executable) {
      throw new AgentctlError("CONFIGURATION", "The T3 application launcher is not configured.");
    }
    try {
      await access(this.#executable);
    } catch (error) {
      throw new AgentctlError("UNAVAILABLE", "The T3 Code application executable was not found.", {
        path: this.#executable,
      }, { cause: error });
    }
    this.#runner.start(this.#executable, []);
    return {
      harness: "t3",
      action: "launch",
      message: "Started T3 Code.",
      verified: false,
    };
  }

  async newSession(context: AdapterContext): Promise<AdapterActionResult> {
    const focused = await this.#platform.focusProcess(T3_PROCESS_NAME, "^n");
    if (!focused) throw new AgentctlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    return {
      harness: "t3",
      action: "new",
      message: "Opened T3's new-thread flow with its documented Ctrl+N shortcut.",
      verified: false,
    };
  }

  async openSession(session: NormalizedSession, context: AdapterContext): Promise<AdapterActionResult> {
    if (session.harness !== "t3") {
      throw new AgentctlError("INVALID_ARGUMENT", "The T3 adapter received a non-T3 session.");
    }
    if (this.#threadBySessionId.size === 0) await this.listSessions(context);
    const thread = this.#threadBySessionId.get(session.id);
    const index = thread ? this.#jumpIndex.get(thread.id) : undefined;
    if (!thread || index === undefined) {
      throw new AgentctlError(
        "UNSUPPORTED",
        "Exact T3 thread opening is unavailable because its visible shortcut index cannot be proven.",
        { sessionId: session.id },
      );
    }
    const focused = await this.#platform.focusProcess(T3_PROCESS_NAME, `^${index}`);
    if (!focused) throw new AgentctlError("UNAVAILABLE", "T3 Code does not have a focusable window.");
    return {
      harness: "t3",
      action: "open-session",
      message: `Sent Ctrl+${index} to open T3 thread ${session.title}.`,
      verified: false,
    };
  }

  async setReasoning(
    level: ReasoningLevel,
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<ReasoningResult> {
    const updated = await this.#platform.setT3Reasoning?.(level);
    if (updated) {
      return finalizeReasoningResult({
        requested: level,
        supported: REASONING_LEVELS,
        effective: updated?.reasoning ?? null,
        verified: updated?.reasoning === level,
      });
    }
    const thread = await this.#resolveThread(session, context);
    if (!isCodexThread(thread)) {
      return finalizeReasoningResult({ requested: level, supported: [], effective: null, verified: false });
    }
    const options = withReasoningAndStandard(thread.modelSelection.options, level);
    await this.#updateModelSelection(thread, options, context);
    const effective = await this.#readReasoning(thread.id, level, context);
    return finalizeReasoningResult({
      requested: level,
      supported: REASONING_LEVELS,
      effective,
      verified: effective === level,
    });
  }

  async getReasoning(
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<ReasoningResult> {
    const foreground = await this.getForegroundReasoning(context);
    if (foreground) return foreground;
    const thread = await this.#resolveThread(session, context);
    const effective = reasoningFromSelection(thread.modelSelection);
    return finalizeReasoningResult({
      requested: effective ?? "medium",
      supported: isCodexThread(thread) ? REASONING_LEVELS : [],
      effective,
      verified: effective !== null,
    });
  }

  async getForegroundReasoning(_context: AdapterContext): Promise<ReasoningResult | null> {
    const foreground = await this.#platform.readT3Reasoning?.();
    if (!foreground?.reasoning) return null;
    return finalizeReasoningResult({
      requested: foreground.reasoning,
      supported: REASONING_LEVELS,
      effective: foreground.reasoning,
      verified: true,
    });
  }

  async setExecutionMode(
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<AdapterActionResult> {
    const thread = await this.#resolveThread(session, context);
    if (!isCodexThread(thread)) {
      throw new AgentctlError("UNSUPPORTED", "Standard/Fast execution mode applies only to T3 Codex threads.");
    }
    const options = enforceStandardExecutionOptions(thread.modelSelection.options);
    await this.#updateModelSelection(thread, options, context);
    const updated = await this.#readThread(
      thread.id,
      (candidate) => optionValue(candidate.modelSelection.options, "serviceTier") === "default",
      context,
    );
    const serviceTier = optionValue(updated.modelSelection.options, "serviceTier");
    if (serviceTier !== "default") {
      throw new AgentctlError("EXTERNAL_FAILURE", "T3 did not verify Standard execution mode.", {
        threadId: thread.id,
      });
    }
    return {
      harness: "t3",
      action: "execution-mode",
      message: "T3 Codex execution mode is Standard; Fast remains disabled.",
      verified: true,
    };
  }

  async doctor(context: AdapterContext): Promise<AdapterDoctorResult> {
    try {
      const snapshot = await this.#client.snapshot(context);
      return {
        harness: "t3",
        available: true,
        authenticated: true,
        liveSessions: snapshot.threads.filter((thread) => thread.deletedAt === null && thread.archivedAt === null).length,
        warnings: this.#visibleThreadResolver
          ? []
          : ["T3 focus works, but exact thread opening is disabled without a proven visible shortcut index."],
        details: {
          snapshotSequence: snapshot.snapshotSequence,
          executionMode: "standard",
          fastModeAllowed: false,
        },
      };
    } catch (error) {
      const normalized = toAgentctlError(error);
      if (normalized.code === "AUTH_REQUIRED") {
        return {
          harness: "t3",
          available: true,
          authenticated: false,
          liveSessions: 0,
          warnings: [normalized.message],
          details: { authorizationRequired: true },
        };
      }
      return {
        harness: "t3",
        available: false,
        authenticated: null,
        liveSessions: 0,
        warnings: [normalized.message],
        details: { code: normalized.code },
      };
    }
  }

  async #resolveThread(session: NormalizedSession | null, context: AdapterContext): Promise<T3Thread> {
    if (session && session.harness !== "t3") {
      throw new AgentctlError("INVALID_ARGUMENT", "The T3 adapter received a non-T3 session.");
    }
    const snapshot = await this.#client.snapshot(context);
    const active = snapshot.threads.filter((thread) => thread.deletedAt === null && thread.archivedAt === null);
    const foreground = await this.#platform.readT3Reasoning?.();
    const foregroundMatches = foreground && foreground.title !== "New thread"
      ? active.filter((candidate) => candidate.title === foreground.title)
      : [];
    const foregroundThread = foregroundMatches.length === 1 ? foregroundMatches[0] : null;
    const thread = foregroundThread ?? (session
      ? active.find((candidate) => `t3:${candidate.id}` === session.id)
      : active.toSorted((left, right) => Date.parse(right.updatedAt) - Date.parse(left.updatedAt))[0]);
    if (!thread) throw new AgentctlError("NOT_FOUND", "No active T3 thread accepts this operation.");
    return thread;
  }

  async #updateModelSelection(
    thread: T3Thread,
    options: readonly T3ProviderOption[],
    context: AdapterContext,
  ): Promise<void> {
    await this.#client.dispatch({
      type: "thread.meta.update",
      commandId: `agentctl:${randomUUID()}`,
      threadId: thread.id,
      modelSelection: {
        instanceId: thread.modelSelection.instanceId,
        model: thread.modelSelection.model,
        options,
      },
    }, context);
  }

  async #readReasoning(
    threadId: string,
    expected: ReasoningLevel,
    context: AdapterContext,
  ): Promise<ReasoningLevel | null> {
    const thread = await this.#readThread(
      threadId,
      (candidate) => optionValue(candidate.modelSelection.options, "reasoningEffort") === expected,
      context,
    );
    const value = optionValue(thread.modelSelection.options, "reasoningEffort");
    return isReasoningLevel(value) ? value : null;
  }

  async #readThread(
    threadId: string,
    matches: (thread: T3Thread) => boolean,
    context: AdapterContext,
  ): Promise<T3Thread> {
    let lastSeen: T3Thread | null = null;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const thread = (await this.#client.snapshot(context, { fresh: true })).threads.find(
        (candidate) => candidate.id === threadId,
      );
      if (thread) {
        lastSeen = thread;
        if (matches(thread)) return thread;
      }
      await cancellableDelay(100, context.signal);
    }
    if (lastSeen) return lastSeen;
    throw new AgentctlError("NOT_FOUND", "T3 thread disappeared after its metadata update.", { threadId });
  }
}

export function normalizeT3Thread(
  thread: T3Thread,
  project: T3Project,
  canOpen: boolean,
): NormalizedSession {
  const pendingApproval = hasOpenActivity(thread.activities, "approval.requested", "approval.resolved");
  const pendingInput = hasOpenActivity(thread.activities, "user-input.requested", "user-input.resolved");
  const planReady = hasActionablePlan(thread);
  const status = deriveState(thread, { pendingApproval, pendingInput, planReady });
  const updatedAt = latestIso(thread.updatedAt, thread.session?.updatedAt, thread.latestTurn?.completedAt, thread.latestTurn?.startedAt);
  return {
    id: `t3:${thread.id}`,
    harness: "t3",
    provider: thread.session?.providerName ?? thread.modelSelection.instanceId,
    nativeId: thread.id,
    title: normalizeSafeLabel(thread.title),
    repository: normalizeSafeLabel(project.title),
    worktreePath: thread.worktreePath,
    cwd: thread.worktreePath ?? project.workspaceRoot,
    repositoryRoot: project.repositoryIdentity?.rootPath ?? project.workspaceRoot,
    state: status.state,
    reason: status.reason,
    actionable: status.actionable,
    reasoning: reasoningFromSelection(thread.modelSelection),
    startedAt: thread.createdAt,
    updatedAt,
    completedAt: status.state === "completed" ? (thread.latestTurn?.completedAt ?? updatedAt) : null,
    canOpen,
    canOpenWorkspace: Boolean(thread.worktreePath || project.workspaceRoot),
    confidence: "verified",
    degradationReason: canOpen
      ? null
      : "T3 does not expose thread deep links and this thread is outside the visible Ctrl+1 through Ctrl+9 shortcut list.",
  };
}

function deriveState(
  thread: T3Thread,
  pending: { readonly pendingApproval: boolean; readonly pendingInput: boolean; readonly planReady: boolean },
): { readonly state: SessionState; readonly reason: string | null; readonly actionable: boolean } {
  if (pending.pendingApproval) return { state: "waiting", reason: "approval", actionable: true };
  if (pending.pendingInput) return { state: "waiting", reason: "user-input", actionable: true };
  if (pending.planReady) return { state: "waiting", reason: "plan-ready", actionable: true };
  if (thread.session?.status === "starting" || thread.session?.status === "running" || thread.latestTurn?.state === "running") {
    return { state: "running", reason: null, actionable: false };
  }
  const errorText = flattenError(thread.session?.lastError)
    || thread.activities.toReversed().find((activity) => activity.tone === "error")?.summary
    || "";
  if (thread.session?.status === "error" || thread.latestTurn?.state === "error") {
    if (isBlockedFailure(errorText)) return { state: "blocked", reason: classifyBlockedFailure(errorText), actionable: true };
    return { state: "failed", reason: "provider-error", actionable: true };
  }
  if (thread.latestTurn?.state === "completed") return { state: "completed", reason: null, actionable: false };
  if (thread.latestTurn?.state === "interrupted" || thread.session?.status === "interrupted") {
    return { state: "failed", reason: "interrupted", actionable: false };
  }
  return { state: "idle", reason: null, actionable: false };
}

function hasOpenActivity(
  activities: readonly T3Activity[],
  requestedKind: string,
  resolvedKind: string,
): boolean {
  const open = new Set<string>();
  for (const activity of [...activities].toSorted((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    const requestId = activityRequestId(activity.payload);
    if (!requestId) continue;
    if (activity.kind === requestedKind) open.add(requestId);
    if (activity.kind === resolvedKind) open.delete(requestId);
    if (activity.kind.endsWith("respond.failed") && /stale|unknown/i.test(flattenError(activity.payload))) {
      open.delete(requestId);
    }
  }
  return open.size > 0;
}

function hasActionablePlan(thread: T3Thread): boolean {
  const plans = thread.proposedPlans ?? [];
  const relevant = thread.latestTurn
    ? plans.filter((plan) => plan.turnId === thread.latestTurn?.turnId)
    : plans;
  return relevant.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0]?.implementedAt === null;
}

function activityRequestId(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const value = (payload as Record<string, unknown>).requestId;
  return typeof value === "string" ? value : null;
}

function reasoningFromSelection(selection: T3ModelSelection): ReasoningLevel | null {
  const value = optionValue(selection.options, "reasoningEffort");
  return isReasoningLevel(value) ? value : null;
}

function withReasoningAndStandard(
  options: readonly T3ProviderOption[] | undefined,
  level: ReasoningLevel,
): readonly T3ProviderOption[] {
  const standard = enforceStandardExecutionOptions(options);
  return [...standard.filter((option) => option.id !== "reasoningEffort"), { id: "reasoningEffort", value: level }];
}

function optionValue(options: readonly T3ProviderOption[] | undefined, id: string): string | boolean | null {
  return options?.find((option) => option.id === id)?.value ?? null;
}

function isCodexThread(thread: T3Thread): boolean {
  const provider = thread.session?.providerName ?? thread.modelSelection.instanceId;
  return /codex|openai/i.test(provider);
}

function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return (REASONING_LEVELS as readonly unknown[]).includes(value);
}

function flattenError(value: unknown): string {
  if (typeof value === "string") return value.slice(0, 1_000);
  if (Array.isArray(value)) return value.map(flattenError).filter(Boolean).join(" ").slice(0, 1_000);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).map(flattenError).filter(Boolean).join(" ").slice(0, 1_000);
  }
  return "";
}

function isBlockedFailure(value: string): boolean {
  return /\b429\b|rate[ -]?limit|too many requests|service unavailable|provider unavailable|outage|\b5\d\d\b|connection (?:failed|refused|reset)|network timeout/i.test(value);
}

function classifyBlockedFailure(value: string): string {
  return /\b429\b|rate[ -]?limit|too many requests/i.test(value) ? "rate-limit" : "provider-outage";
}

function latestIso(...values: Array<string | null | undefined>): string {
  return values.filter((value): value is string => Boolean(value))
    .toSorted((a, b) => Date.parse(b) - Date.parse(a))[0] ?? new Date(0).toISOString();
}

function cancellableDelay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, milliseconds);
    const abort = () => {
      clearTimeout(timer);
      reject(new AgentctlError("TIMEOUT", "T3 verification was cancelled."));
    };
    signal.addEventListener("abort", abort, { once: true });
  });
}
