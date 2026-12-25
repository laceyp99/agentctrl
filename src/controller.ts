import type { ActionResult, T3Adapter } from "./adapters/t3.js";
import type { AgentctrlConfig, AgentctrlPaths } from "./config.js";
import { AgentctrlError } from "./core/errors.js";
import { isReasoningAction } from "./core/reasoning.js";
import type { Session } from "./core/session.js";
import { runWithTimeout } from "./core/timeout.js";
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
    this.dispatcher.register("section", async (request) => this.#section(request));
    this.dispatcher.register("workflows", async () => this.#adapter.openWorkflows());
    this.dispatcher.register("open-session", async (request) => this.#openSession(request));
    this.dispatcher.register("focus", async () => this.#adapter.focus());
    this.dispatcher.register("launch", async () => this.#adapter.launch());
    this.dispatcher.register("new", async () => this.#adapter.newSession());
    this.dispatcher.register("reasoning", async (request) => this.#reasoning(request));
    this.dispatcher.register("doctor", async () => this.#doctor());
    this.dispatcher.register("authorize", async (request) => this.#authorize(request));
  }

  /**
   * `--slots` leaves out the full thread list, which skips T3's server while the sidebar can be read.
   * `--images` adds each card's icons. The Stream Deck plugin asks for both.
   */
  async #sessions(request: CommandRequest) {
    const slotsOnly = request.options.slots === true;
    const result = await (slotsOnly ? this.#aggregator.refreshSlots() : this.#aggregator.refresh());
    const images = request.options.images === true;
    return {
      activeSessionId: result.activeSessionId,
      section: result.section,
      sections: result.sections,
      stale: result.stale,
      slots: result.slots.map((entry, index) => ({
        slot: index + 1,
        session: entry.session,
        unread: entry.unread,
        ...(images ? { projectIcon: entry.projectIcon, providerIcon: entry.providerIcon } : {}),
      })),
      ...(slotsOnly ? {} : { all: result.all }),
      refreshedAt: result.refreshedAt,
    };
  }

  async #sessionSlot(request: CommandRequest): Promise<ActionResult> {
    const slot = requiredInteger(request.arguments[0], "A session slot from 1 through 4 is required.");
    return this.#open(await this.#aggregator.getSlot(slot));
  }

  /** Picks the sidebar section the keys show, for as long as this bridge runs. */
  async #section(request: CommandRequest): Promise<ActionResult> {
    // Group names can have spaces, quoted or not.
    const id = request.arguments.join(" ").trim();
    if (!id) throw new AgentctrlError("INVALID_ARGUMENT", "Section takes inbox, working, or group:<name>.");
    await this.#aggregator.selectSection(id);
    return { action: "section", message: `The keys show ${id}.`, verified: true };
  }

  async #openSession(request: CommandRequest): Promise<ActionResult> {
    const id = request.arguments[0];
    if (!id) throw new AgentctrlError("INVALID_ARGUMENT", "A T3 thread id is required.");
    return this.#open(await this.#aggregator.find(id));
  }

  async #open(session: Session): Promise<ActionResult> {
    return this.#adapter.openSession(session);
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

  async #doctor() {
    const t3 = await runWithTimeout(
      (signal) => this.#adapter.doctor({ config: this.#config, paths: this.#paths, logger: this.#logger, signal }),
      this.#config.t3.timeoutMs,
      "T3",
    );
    return {
      healthy: t3.available && t3.authenticated === true && t3.windowFound && t3.warnings.length === 0,
      t3,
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
}

function requiredInteger(value: string | undefined, message: string): number {
  const parsed = value ? Number(value) : Number.NaN;
  if (!Number.isInteger(parsed)) throw new AgentctrlError("INVALID_ARGUMENT", message, { value });
  return parsed;
}
