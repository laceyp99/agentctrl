import { access } from "node:fs/promises";

import { runWithTimeout, type AdapterRegistry } from "./adapters/registry.js";
import type { AdapterActionResult, AdapterContext, HarnessAdapter } from "./adapters/types.js";
import type { AgentctlConfig, AgentctlPaths } from "./config.js";
import { AgentctlError } from "./core/errors.js";
import {
  dialPressReasoningRequest,
  isReasoningLevel,
  stepReasoning,
  type ReasoningDirection,
  type ReasoningLevel,
} from "./core/reasoning.js";
import type { HarnessId, NormalizedSession } from "./core/session.js";
import { resolveWorkspaceContext } from "./core/workspace.js";
import { CommandDispatcher, type CommandRequest } from "./dispatcher.js";
import type { Logger } from "./logging.js";
import type { CommandRunner } from "./platform/process.js";
import type { WindowsPlatform } from "./platform/windows.js";
import type { SessionAggregator } from "./services/aggregator.js";
import { installPiExtension, piExtensionTarget } from "./services/pi-install.js";
import { authorizeT3 } from "./services/t3-auth.js";
import type { StateStore } from "./state.js";

export class AgentController {
  readonly dispatcher = new CommandDispatcher();
  readonly #registry: AdapterRegistry;
  readonly #aggregator: SessionAggregator;
  readonly #stateStore: StateStore;
  readonly #config: AgentctlConfig;
  readonly #paths: AgentctlPaths;
  readonly #logger: Logger;
  readonly #platform: WindowsPlatform;
  readonly #runner: CommandRunner;
  readonly #environment: NodeJS.ProcessEnv;
  readonly #homeDirectory: string;

  constructor(options: {
    readonly registry: AdapterRegistry;
    readonly aggregator: SessionAggregator;
    readonly stateStore: StateStore;
    readonly config: AgentctlConfig;
    readonly paths: AgentctlPaths;
    readonly logger: Logger;
    readonly platform: WindowsPlatform;
    readonly runner: CommandRunner;
    readonly environment: NodeJS.ProcessEnv;
    readonly homeDirectory: string;
  }) {
    this.#registry = options.registry;
    this.#aggregator = options.aggregator;
    this.#stateStore = options.stateStore;
    this.#config = options.config;
    this.#paths = options.paths;
    this.#logger = options.logger;
    this.#platform = options.platform;
    this.#runner = options.runner;
    this.#environment = options.environment;
    this.#homeDirectory = options.homeDirectory;
    this.#registerCommands();
  }

  #registerCommands(): void {
    this.dispatcher.register("sessions", async () => this.#sessions());
    this.dispatcher.register("session-slot", async (request) => this.#sessionSlot(request));
    this.dispatcher.register("open-session", async (request) => this.#openSession(request));
    this.dispatcher.register("focus", async (request) => this.#focus(request));
    this.dispatcher.register("launch", async (request) => this.#launch(request));
    this.dispatcher.register("new", async (request) => this.#newSession(request));
    this.dispatcher.register("reasoning", async (request) => this.#reasoning(request));
    this.dispatcher.register("execution-mode", async (request) => this.#executionMode(request));
    this.dispatcher.register("workspace", async (request) => this.#workspace(request));
    this.dispatcher.register("pin", async (request) => this.#pin(request, true));
    this.dispatcher.register("unpin", async (request) => this.#pin(request, false));
    this.dispatcher.register("doctor", async () => this.#doctor());
    this.dispatcher.register("authorize", async (request) => this.#authorize(request));
    this.dispatcher.register("install", async (request) => this.#install(request));
  }

  async #sessions() {
    const result = await this.#aggregator.refresh();
    const pins = new Set(result.state.pinnedSessionIds);
    return {
      slots: result.slots.map((session, index) => ({ slot: index + 1, pinned: pins.has(session.id), session })),
      all: result.all.map((session) => ({ pinned: pins.has(session.id), session })),
      failures: result.failures,
      refreshedAt: result.refreshedAt,
    };
  }

  async #sessionSlot(request: CommandRequest): Promise<AdapterActionResult> {
    const slot = requiredInteger(request.arguments[0], "A session slot from 1 through 4 is required.");
    const session = await this.#aggregator.getSlot(slot);
    await this.#stateStore.recordSelection(session.id, session.harness);
    return this.#openWithAdapter(session);
  }

  async #openSession(request: CommandRequest): Promise<AdapterActionResult> {
    const id = request.arguments[0];
    if (!id) throw new AgentctlError("INVALID_ARGUMENT", "A session id is required.");
    const session = await this.#aggregator.find(id);
    await this.#stateStore.recordSelection(session.id, session.harness);
    return this.#openWithAdapter(session);
  }

  async #openWithAdapter(session: NormalizedSession): Promise<AdapterActionResult> {
    const adapter = this.#registry.get(session.harness);
    if (!adapter.openSession) throw new AgentctlError("UNSUPPORTED", `${session.harness} cannot open exact sessions.`);
    return this.#runAdapter(adapter, (context) => adapter.openSession?.(session, context));
  }

  async #focus(request: CommandRequest): Promise<AdapterActionResult> {
    const harness = requiredHarness(request.arguments[0] ?? stringOption(request, "harness"));
    const adapter = this.#registry.get(harness);
    if (!adapter.focus) throw new AgentctlError("UNSUPPORTED", `${harness} cannot be focused.`);
    const result = await this.#runAdapter(adapter, (context) => adapter.focus?.(context));
    await this.#stateStore.recordFocusedHarness(harness);
    return result;
  }

  async #launch(request: CommandRequest): Promise<AdapterActionResult> {
    const harness = requiredHarness(request.arguments[0] ?? stringOption(request, "harness"));
    const adapter = this.#registry.get(harness);
    if (!adapter.launch) throw new AgentctlError("UNSUPPORTED", `${harness} cannot be launched.`);
    const result = await this.#runAdapter(adapter, (context) => adapter.launch?.(context));
    await this.#stateStore.recordFocusedHarness(harness);
    return result;
  }

  async #newSession(request: CommandRequest): Promise<AdapterActionResult> {
    const requestedHarness = request.arguments[0] ?? stringOption(request, "harness");
    const state = await this.#stateStore.load();
    const topSession = requestedHarness || state.focusedHarness
      ? null
      : (await this.#aggregator.refresh()).slots[0] ?? null;
    const harness = requiredHarness(requestedHarness ?? state.focusedHarness ?? topSession?.harness);
    const adapter = this.#registry.get(harness);
    if (!adapter.newSession) throw new AgentctlError("UNSUPPORTED", `${harness} cannot start a new session.`);
    const result = await this.#runAdapter(adapter, (context) => adapter.newSession?.(context));
    await this.#stateStore.recordFocusedHarness(harness);
    return result;
  }

  async #reasoning(request: CommandRequest) {
    const explicitHarness = optionalHarness(stringOption(request, "harness"));
    const hasExplicitSession = stringOption(request, "slot") !== null || stringOption(request, "session") !== null;
    if (!hasExplicitSession) {
      const candidates = explicitHarness
        ? [this.#registry.get(explicitHarness)]
        : this.#registry.list().filter((candidate) => candidate.getForegroundReasoning);
      for (const candidate of candidates) {
        if (!candidate.getForegroundReasoning) continue;
        const foreground = await this.#runAdapter(
          candidate,
          (context) => candidate.getForegroundReasoning?.(context),
        );
        if (!foreground) continue;
        if (request.arguments[0]?.toLowerCase() === "get") return foreground;
        if (!candidate.setReasoning) {
          throw new AgentctlError("UNSUPPORTED", `${candidate.id} has no reasoning control.`);
        }
        const value = request.arguments[0]?.toLowerCase() === "set" ? request.arguments[1] : request.arguments[0];
        const requested = reasoningRequest(value, foreground.effective);
        return this.#runAdapter(
          candidate,
          (context) => candidate.setReasoning?.(requested, null, context),
        );
      }
    }
    const target = await this.#resolveTarget(request);
    const harness = target?.harness ?? explicitHarness
      ?? (await this.#stateStore.load()).focusedHarness;
    if (!harness) throw new AgentctlError("NOT_FOUND", "No active harness was selected for reasoning control.");
    const adapter = this.#registry.get(harness);
    if (!adapter.setReasoning) throw new AgentctlError("UNSUPPORTED", `${harness} has no reasoning control.`);
    if (request.arguments[0]?.toLowerCase() === "get") {
      if (adapter.getReasoning) {
        return this.#runAdapter(adapter, (context) => adapter.getReasoning?.(target, context));
      }
      const context = await this.#runAdapter(adapter, (adapterContext) => adapter.capabilities(adapterContext));
      return {
        requested: target?.reasoning ?? null,
        display: target?.reasoning ? reasoningDisplay(target.reasoning) : "Unknown",
        executionMode: "standard",
        fastModeAllowed: false,
        effective: target?.reasoning ?? null,
        supported: context.supportedReasoningLevels,
        verified: target?.confidence === "verified" && target.reasoning !== null,
        outcome: target?.reasoning ? "applied" : "rejected",
        message: target?.reasoning ? `${reasoningDisplay(target.reasoning)} reasoning is active.` : "Reasoning readback is unavailable.",
      };
    }
    const value = request.arguments[0]?.toLowerCase() === "set" ? request.arguments[1] : request.arguments[0];
    const current = adapter.getReasoning
      ? await this.#runAdapter(adapter, (context) => adapter.getReasoning?.(target, context))
      : null;
    const requested = reasoningRequest(value, current?.effective ?? target?.reasoning ?? null);
    const result = await this.#runAdapter(adapter, (context) => adapter.setReasoning?.(requested, target, context));
    if (target) await this.#stateStore.recordSelection(target.id, target.harness);
    return result;
  }

  async #executionMode(request: CommandRequest): Promise<AdapterActionResult> {
    const mode = request.arguments[0] ?? "standard";
    if (mode.toLowerCase() === "get") {
      return {
        harness: optionalHarness(stringOption(request, "harness")) ?? "codex",
        action: "execution-mode",
        message: "OpenAI execution policy requires Standard; use enforce-standard for verified T3 readback.",
        verified: false,
      };
    }
    if (!["standard", "enforce-standard"].includes(mode.toLowerCase())) {
      throw new AgentctlError("INVALID_ARGUMENT", "Only Standard execution mode is allowed; Fast is disabled.", { mode });
    }
    const target = await this.#resolveTarget(request);
    const harness = target?.harness ?? optionalHarness(stringOption(request, "harness"))
      ?? (await this.#stateStore.load()).focusedHarness;
    if (!harness) throw new AgentctlError("NOT_FOUND", "No active harness was selected for execution mode.");
    const adapter = this.#registry.get(harness);
    if (!adapter.setExecutionMode) {
      if (harness === "pi") {
        return { harness, action: "execution-mode", message: "Pi has no separate Fast mode; execution remains Standard.", verified: true };
      }
      throw new AgentctlError("UNSUPPORTED", `${harness} has no execution-mode control.`);
    }
    const result = await this.#runAdapter(adapter, (context) => adapter.setExecutionMode?.(target, context));
    if (target) await this.#stateStore.recordSelection(target.id, target.harness);
    return result;
  }

  async #workspace(request: CommandRequest) {
    const aggregated = await this.#aggregator.refresh();
    const state = await this.#stateStore.load();
    const explicit = await this.#explicitTarget(request);
    const resolution = explicit
      ? resolveWorkspaceContext({ sessions: [explicit], lastSelectedSessionId: explicit.id })
      : resolveWorkspaceContext({
          sessions: aggregated.all,
          lastSelectedSessionId: state.lastSelectedSessionId,
          focusedHarness: state.focusedHarness,
        });
    if (!await this.#platform.commandExists(this.#config.editor.command)) {
      throw new AgentctlError("UNAVAILABLE", `Editor command '${this.#config.editor.command}' is unavailable.`);
    }
    this.#platform.openWorkspace(resolution.path, this.#config.editor.command, this.#config.editor.arguments);
    await this.#stateStore.recordSelection(resolution.session.id, resolution.session.harness);
    return {
      path: resolution.path,
      kind: resolution.kind,
      source: resolution.source,
      sessionId: resolution.session.id,
      editor: this.#config.editor.command,
      verified: false,
    };
  }

  async #pin(request: CommandRequest, pinned: boolean) {
    const target = await this.#explicitTarget(request);
    const sessionId = target?.id ?? request.arguments[0];
    if (!sessionId) throw new AgentctlError("INVALID_ARGUMENT", "A session id or --slot is required.");
    const state = pinned ? await this.#stateStore.pin(sessionId) : await this.#stateStore.unpin(sessionId);
    return { sessionId, pinned, pinnedSessionIds: state.pinnedSessionIds };
  }

  async #doctor() {
    const adapterResults = await Promise.all(this.#registry.list().map(async (adapter) => {
      try {
        return await this.#runAdapter(adapter, (context) => adapter.doctor(context));
      } catch (error) {
        const normalized = error instanceof AgentctlError ? error : new AgentctlError("INTERNAL", String(error));
        return {
          harness: adapter.id,
          available: false,
          authenticated: null,
          liveSessions: 0,
          warnings: [normalized.message],
          details: { code: normalized.code },
        };
      }
    }));
    const extensionFile = piExtensionTarget(this.#homeDirectory);
    let piExtensionInstalled = true;
    try { await access(extensionFile); } catch { piExtensionInstalled = false; }
    return {
      healthy: adapterResults.some((result) => result.available),
      adapters: adapterResults,
      host: {
        editorAvailable: await this.#platform.commandExists(this.#config.editor.command),
        windowsTerminalAvailable: await this.#platform.commandExists("wt.exe"),
        piExtensionInstalled,
        piExtensionFile: extensionFile,
      },
    };
  }

  async #authorize(request: CommandRequest) {
    if (request.arguments[0] !== "t3") throw new AgentctlError("INVALID_ARGUMENT", "Only 'authorize t3' is supported.");
    const localAppData = this.#environment.LOCALAPPDATA;
    if (!localAppData) throw new AgentctlError("CONFIGURATION", "LOCALAPPDATA is unavailable.");
    return authorizeT3({
      config: this.#config,
      paths: this.#paths,
      runner: this.#runner,
      localAppData,
      childEnvironment: this.#environment,
    });
  }

  async #install(request: CommandRequest) {
    if (request.arguments[0] !== "pi") throw new AgentctlError("INVALID_ARGUMENT", "Only 'install pi' is supported.");
    return installPiExtension(this.#homeDirectory);
  }

  async #resolveTarget(request: CommandRequest): Promise<NormalizedSession | null> {
    const explicit = await this.#explicitTarget(request);
    if (explicit) return explicit;
    const aggregated = await this.#aggregator.refresh();
    const state = await this.#stateStore.load();
    const harness = optionalHarness(stringOption(request, "harness"));
    if (harness) return aggregated.all.find((session) => session.harness === harness) ?? null;
    if (state.focusedHarness) {
      const selectedInFocusedHarness = state.lastSelectedSessionId
        ? aggregated.all.find((session) => (
          session.id === state.lastSelectedSessionId && session.harness === state.focusedHarness
        ))
        : null;
      if (selectedInFocusedHarness) return selectedInFocusedHarness;
      const focused = aggregated.all.find((session) => session.harness === state.focusedHarness);
      if (focused) return focused;
    }
    if (state.lastSelectedSessionId) {
      const selected = aggregated.all.find((session) => session.id === state.lastSelectedSessionId);
      if (selected) return selected;
    }
    return aggregated.slots[0] ?? null;
  }

  async #explicitTarget(request: CommandRequest): Promise<NormalizedSession | null> {
    const slotValue = stringOption(request, "slot");
    if (slotValue) return this.#aggregator.getSlot(requiredInteger(slotValue, "--slot requires 1 through 4."));
    const id = stringOption(request, "session");
    return id ? this.#aggregator.find(id) : null;
  }

  async #runAdapter<T>(
    adapter: HarnessAdapter,
    operation: (context: AdapterContext) => Promise<T> | undefined,
  ): Promise<T> {
    return runWithTimeout(async (signal) => {
      const value = operation({ config: this.#config, paths: this.#paths, logger: this.#logger, signal });
      if (!value) throw new AgentctlError("UNSUPPORTED", `${adapter.id} does not implement this operation.`);
      return value;
    }, adapter.id === "t3" ? this.#config.adapters.t3.timeoutMs : this.#config.adapterTimeoutMs, adapter.id);
  }
}

function stringOption(request: CommandRequest, name: string): string | null {
  const value = request.options[name];
  return typeof value === "string" ? value : null;
}

function requiredInteger(value: string | undefined, message: string): number {
  const parsed = value ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed)) throw new AgentctlError("INVALID_ARGUMENT", message, { value });
  return parsed;
}

function optionalHarness(value: string | null): HarnessId | null {
  if (value === null) return null;
  if (["pi", "t3", "claude", "codex"].includes(value)) return value as HarnessId;
  throw new AgentctlError("INVALID_ARGUMENT", `Unknown harness '${value}'.`);
}

function requiredHarness(value: string | null | undefined): HarnessId {
  const harness = optionalHarness(value ?? null);
  if (!harness) throw new AgentctlError("INVALID_ARGUMENT", "A harness is required.");
  return harness;
}

function reasoningRequest(value: string | undefined, current: ReasoningLevel | null): ReasoningLevel {
  const normalized = value?.toLowerCase() ?? "press";
  if (normalized === "press") return dialPressReasoningRequest();
  if (normalized === "up" || normalized === "down") {
    return stepReasoning(current, normalized as ReasoningDirection);
  }
  if (isReasoningLevel(normalized)) return normalized;
  throw new AgentctlError("INVALID_ARGUMENT", "Reasoning must be low, medium, high, xhigh, up, down, or press.");
}

function reasoningDisplay(level: ReasoningLevel): string {
  return level === "xhigh" ? "XHigh" : `${level[0]?.toUpperCase() ?? ""}${level.slice(1)}`;
}
