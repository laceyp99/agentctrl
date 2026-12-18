import type { ActionResult, T3Adapter } from "./adapters/t3.js";
import type { AgentctrlConfig, AgentctrlPaths } from "./config.js";
import { AgentctrlError } from "./core/errors.js";
import { isReasoningAction } from "./core/reasoning.js";
import type { Session } from "./core/session.js";
import { runWithTimeout } from "./core/timeout.js";
import { resolveWorkspaceContext } from "./core/workspace.js";
import { CommandDispatcher, type CommandRequest } from "./dispatcher.js";
import type { Logger } from "./logging.js";
import type { CommandRunner } from "./platform/process.js";
import type { WindowsPlatform } from "./platform/windows.js";
import type { SessionAggregator } from "./services/aggregator.js";
import { authorizeT3 } from "./services/t3-auth.js";
import type { StateStore } from "./state.js";

export class AgentController {
  readonly dispatcher = new CommandDispatcher();
  readonly #adapter: T3Adapter;
  readonly #aggregator: SessionAggregator;
  readonly #stateStore: StateStore;
  readonly #config: AgentctrlConfig;
  readonly #paths: AgentctrlPaths;
  readonly #logger: Logger;
  readonly #platform: WindowsPlatform;
  readonly #runner: CommandRunner;
  readonly #environment: NodeJS.ProcessEnv;

  constructor(options: {
    readonly adapter: T3Adapter;
    readonly aggregator: SessionAggregator;
    readonly stateStore: StateStore;
    readonly config: AgentctrlConfig;
    readonly paths: AgentctrlPaths;
    readonly logger: Logger;
    readonly platform: WindowsPlatform;
    readonly runner: CommandRunner;
    readonly environment: NodeJS.ProcessEnv;
  }) {
    this.#adapter = options.adapter;
    this.#aggregator = options.aggregator;
    this.#stateStore = options.stateStore;
    this.#config = options.config;
    this.#paths = options.paths;
    this.#logger = options.logger;
    this.#platform = options.platform;
    this.#runner = options.runner;
    this.#environment = options.environment;
    this.#registerCommands();
  }

  #registerCommands(): void {
    this.dispatcher.register("sessions", async (request) => this.#sessions(request));
    this.dispatcher.register("session-slot", async (request) => this.#sessionSlot(request));
    this.dispatcher.register("open-session", async (request) => this.#openSession(request));
    this.dispatcher.register("focus", async () => this.#adapter.focus());
    this.dispatcher.register("launch", async () => this.#adapter.launch());
    this.dispatcher.register("new", async () => this.#adapter.newSession());
    this.dispatcher.register("reasoning", async (request) => this.#reasoning(request));
    this.dispatcher.register("workspace", async (request) => this.#workspace(request));
    this.dispatcher.register("doctor", async () => this.#doctor());
    this.dispatcher.register("authorize", async (request) => this.#authorize(request));
  }

  /** `--images` adds each card's icons; the Stream Deck plugin asks for them. */
  async #sessions(request: CommandRequest) {
    const result = await this.#aggregator.refresh();
    const images = request.options.images === true;
    return {
      activeSessionId: result.activeSessionId,
      slots: result.slots.map((entry, index) => ({
        slot: index + 1,
        session: entry.session,
        unread: entry.unread,
        ...(images ? { projectIcon: entry.projectIcon, providerIcon: entry.providerIcon } : {}),
      })),
      all: result.all,
      refreshedAt: result.refreshedAt,
    };
  }

  async #sessionSlot(request: CommandRequest): Promise<ActionResult> {
    const slot = requiredInteger(request.arguments[0], "A session slot from 1 through 4 is required.");
    return this.#open(await this.#aggregator.getSlot(slot));
  }

  async #openSession(request: CommandRequest): Promise<ActionResult> {
    const id = request.arguments[0];
    if (!id) throw new AgentctrlError("INVALID_ARGUMENT", "A T3 thread id is required.");
    return this.#open(await this.#aggregator.find(id));
  }

  async #open(session: Session): Promise<ActionResult> {
    const result = await this.#adapter.openSession(session);
    await this.#stateStore.recordSelection(session.id);
    return result;
  }

  async #reasoning(request: CommandRequest) {
    const action = (request.arguments[0] ?? "get").toLowerCase();
    if (!isReasoningAction(action)) {
      throw new AgentctrlError("INVALID_ARGUMENT", "Reasoning takes get, set <level>, up, down, or press.", { action });
    }
    // Levels can be two words ("Extra High"), quoted or not.
    const level = request.arguments.slice(1).join(" ").trim();
    return this.#adapter.reasoning(action, level || undefined);
  }

  async #workspace(request: CommandRequest) {
    const explicit = await this.#explicitTarget(request);
    const resolution = explicit
      ? resolveWorkspaceContext({ sessions: [explicit], lastSelectedSessionId: explicit.id })
      : resolveWorkspaceContext({
          sessions: (await this.#aggregator.refresh()).all,
          lastSelectedSessionId: (await this.#stateStore.load()).lastSelectedSessionId,
        });
    if (!await this.#platform.commandExists(this.#config.editor.command)) {
      throw new AgentctrlError("UNAVAILABLE", `Editor command '${this.#config.editor.command}' is unavailable.`);
    }
    this.#platform.openWorkspace(resolution.path, this.#config.editor.command, this.#config.editor.arguments);
    await this.#stateStore.recordSelection(resolution.session.id);
    return {
      path: resolution.path,
      kind: resolution.kind,
      source: resolution.source,
      sessionId: resolution.session.id,
      editor: this.#config.editor.command,
      verified: false,
    };
  }

  async #doctor() {
    const t3 = await runWithTimeout(
      (signal) => this.#adapter.doctor({ config: this.#config, paths: this.#paths, logger: this.#logger, signal }),
      this.#config.t3.timeoutMs,
      "T3",
    );
    const editorAvailable = await this.#platform.commandExists(this.#config.editor.command);
    return {
      healthy: t3.available && t3.authenticated === true && t3.windowFound && t3.warnings.length === 0,
      t3,
      host: { editorAvailable },
    };
  }

  async #authorize(request: CommandRequest) {
    if (request.arguments[0] !== "t3") throw new AgentctrlError("INVALID_ARGUMENT", "Only 'authorize t3' is supported.");
    const localAppData = this.#environment.LOCALAPPDATA;
    if (!localAppData) throw new AgentctrlError("CONFIGURATION", "LOCALAPPDATA is unavailable.");
    return authorizeT3({
      config: this.#config,
      paths: this.#paths,
      runner: this.#runner,
      localAppData,
      childEnvironment: this.#environment,
    });
  }

  async #explicitTarget(request: CommandRequest): Promise<Session | null> {
    const slotValue = stringOption(request, "slot");
    if (slotValue) return this.#aggregator.getSlot(requiredInteger(slotValue, "--slot requires 1 through 4."));
    const id = stringOption(request, "session");
    return id ? this.#aggregator.find(id) : null;
  }
}

function stringOption(request: CommandRequest, name: string): string | null {
  const value = request.options[name];
  return typeof value === "string" ? value : null;
}

function requiredInteger(value: string | undefined, message: string): number {
  const parsed = value ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed)) throw new AgentctrlError("INVALID_ARGUMENT", message, { value });
  return parsed;
}
