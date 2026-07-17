import { AgentctlError } from "../core/errors.js";
import type { NormalizedSession, SessionCapabilities } from "../core/session.js";
import type { CommandRunner } from "../platform/process.js";
import type { WindowsPlatform } from "../platform/windows.js";
import type {
  AdapterActionResult,
  AdapterContext,
  AdapterDoctorResult,
  HarnessAdapter,
} from "./types.js";

const CLAUDE_TERMINAL_MARKER = "agentctl-claude";

export class ClaudeAdapter implements HarnessAdapter {
  readonly id = "claude" as const;
  readonly #platform: WindowsPlatform;
  readonly #runner: CommandRunner;

  constructor(options: { readonly platform: WindowsPlatform; readonly runner: CommandRunner }) {
    this.#platform = options.platform;
    this.#runner = options.runner;
  }

  async capabilities(_context: AdapterContext): Promise<SessionCapabilities> {
    return {
      focus: true,
      newSession: true,
      listSessions: false,
      openSession: false,
      workspace: false,
      reasoning: false,
      reasoningReadback: false,
      supportedReasoningLevels: [],
      degradationReasons: ["Claude CLI exposes no verified session inventory; only controller-launched Terminal tabs are focusable."],
    };
  }

  async listSessions(_context: AdapterContext): Promise<readonly NormalizedSession[]> {
    return [];
  }

  async focus(_context: AdapterContext): Promise<AdapterActionResult> {
    const focused = await this.#platform.focusTerminalTab(CLAUDE_TERMINAL_MARKER);
    if (!focused) {
      throw new AgentctlError("UNAVAILABLE", "No controller-launched Claude Terminal tab was found.");
    }
    return {
      harness: "claude",
      action: "focus",
      message: "Focused the controller-launched Claude Terminal tab.",
      verified: true,
    };
  }

  async newSession(_context: AdapterContext): Promise<AdapterActionResult> {
    if (!await this.#platform.commandExists("claude.exe") && !await this.#platform.commandExists("claude.cmd")) {
      throw new AgentctlError("UNAVAILABLE", "Claude CLI is not available on PATH.");
    }
    if (await this.#platform.commandExists("wt.exe")) {
      this.#runner.start("wt.exe", ["-w", "0", "new-tab", "--title", CLAUDE_TERMINAL_MARKER, "claude"]);
    } else {
      this.#runner.start("claude", []);
    }
    return {
      harness: "claude",
      action: "new",
      message: "Started a minimal Claude CLI session.",
      verified: false,
    };
  }

  async doctor(context: AdapterContext): Promise<AdapterDoctorResult> {
    const enabled = context.config.adapters.claude.enabled;
    const available = enabled && (
      await this.#platform.commandExists("claude.exe") || await this.#platform.commandExists("claude.cmd")
    );
    return {
      harness: "claude",
      available,
      authenticated: null,
      liveSessions: 0,
      warnings: available
        ? ["Claude support is intentionally limited to new/focus for controller-launched tabs."]
        : ["Claude CLI is unavailable or disabled."],
      details: { sessionTelemetry: false, reasoningControl: false },
    };
  }
}
