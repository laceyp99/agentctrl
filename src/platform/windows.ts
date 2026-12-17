import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentctlError } from "../core/errors.js";
import type { ReasoningLevel } from "../core/reasoning.js";
import { nullLogger, type Logger } from "../logging.js";
import type { CommandRunner } from "./process.js";

export interface T3UiReasoningState {
  readonly title: string;
  readonly reasoning: ReasoningLevel | null;
  readonly executionMode: "standard" | "fast" | null;
}

export interface WindowsPlatform {
  focusProcess(processName: string, shortcut?: string): Promise<boolean>;
  focusTerminalTab(marker: string): Promise<boolean>;
  sendShortcut(shortcut: string): Promise<void>;
  openWorkspace(path: string, editorCommand: string, editorArguments: readonly string[]): void;
  commandExists(command: string): Promise<boolean>;
  readT3Reasoning(): Promise<T3UiReasoningState | null>;
  setT3Reasoning(level: ReasoningLevel): Promise<T3UiReasoningState | null>;
}

export class NativeWindowsPlatform implements WindowsPlatform {
  readonly #runner: CommandRunner;
  readonly #scriptDirectory: string;
  readonly #logger: Logger;

  constructor(runner: CommandRunner, scriptDirectory = fileURLToPath(
    new URL("../../scripts/windows/", import.meta.url),
  ), logger: Logger = nullLogger) {
    this.#runner = runner;
    this.#scriptDirectory = scriptDirectory;
    this.#logger = logger;
  }

  async focusProcess(processName: string, shortcut?: string): Promise<boolean> {
    return this.#booleanScript("focus-process.ps1", [
      "-ProcessName", processName,
      ...(shortcut ? ["-Shortcut", shortcut] : []),
    ]);
  }

  async focusTerminalTab(marker: string): Promise<boolean> {
    return this.#booleanScript("focus-terminal-tab.ps1", ["-Marker", marker]);
  }

  async sendShortcut(shortcut: string): Promise<void> {
    const result = await this.#runScript("send-shortcut.ps1", ["-Shortcut", shortcut]);
    if (result.exitCode !== 0) {
      throw new AgentctlError("EXTERNAL_FAILURE", "Windows could not send the configured shortcut.", {
        shortcut,
        stderr: result.stderr.trim(),
      });
    }
  }

  openWorkspace(path: string, editorCommand: string, editorArguments: readonly string[]): void {
    this.#runner.start(editorCommand, [...editorArguments, path]);
  }

  async commandExists(command: string): Promise<boolean> {
    const result = await this.#runner.run("where.exe", [command], { timeoutMs: 2_000 });
    return result.exitCode === 0 && result.stdout.trim().length > 0;
  }

  async readT3Reasoning(): Promise<T3UiReasoningState | null> {
    return this.#t3ReasoningScript("read-t3-reasoning.ps1", []);
  }

  async setT3Reasoning(level: ReasoningLevel): Promise<T3UiReasoningState | null> {
    return this.#t3ReasoningScript("set-t3-reasoning.ps1", ["-Level", level]);
  }

  async #t3ReasoningScript(name: string, arguments_: readonly string[]): Promise<T3UiReasoningState | null> {
    const result = await this.#runScript(name, arguments_);
    if (result.exitCode !== 0) {
      throw new AgentctlError("EXTERNAL_FAILURE", "Windows could not inspect T3's foreground reasoning control.", {
        stderr: result.stderr.trim(),
      });
    }
    try {
      const value = JSON.parse(result.stdout.trim()) as unknown;
      if (value === null) return null;
      if (isT3UiReasoningState(value)) return value;
    } catch (error) {
      throw new AgentctlError("EXTERNAL_FAILURE", "T3 returned invalid foreground reasoning state.", {}, { cause: error });
    }
    throw new AgentctlError("EXTERNAL_FAILURE", "T3 returned invalid foreground reasoning state.");
  }

  async #booleanScript(name: string, arguments_: readonly string[]): Promise<boolean> {
    const result = await this.#runScript(name, arguments_);
    return result.exitCode === 0 && result.stdout.trim().toLowerCase() === "true";
  }

  async #runScript(name: string, arguments_: readonly string[]) {
    const script = join(this.#scriptDirectory, name);
    try {
      await access(script);
    } catch (error) {
      throw new AgentctlError("CONFIGURATION", `Missing Windows helper '${name}'.`, { script }, { cause: error });
    }
    const startedAt = performance.now();
    const result = await this.#runner.run("powershell.exe", [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
      ...arguments_,
    ], { timeoutMs: 5_000 });
    const durationMs = performance.now() - startedAt;
    if (durationMs >= 250) {
      this.#logger.info("Windows helper completed.", {
        helper: name,
        durationMs: Math.round(durationMs),
        exitCode: result.exitCode,
      });
    }
    return result;
  }
}

function isT3UiReasoningState(value: unknown): value is T3UiReasoningState {
  if (!value || typeof value !== "object") return false;
  const state = value as Record<string, unknown>;
  return typeof state.title === "string"
    && (state.reasoning === null || ["low", "medium", "high", "xhigh"].includes(String(state.reasoning)))
    && (state.executionMode === null || ["standard", "fast"].includes(String(state.executionMode)));
}
