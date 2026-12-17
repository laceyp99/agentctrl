import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentctlError } from "../core/errors.js";
import type { ComposerReasoning } from "../core/reasoning.js";
import { nullLogger, type Logger } from "../logging.js";
import type { CommandRunner } from "./process.js";

export type ComposerAction = "read" | "up" | "down" | "default";

export interface OpenThreadResult {
  readonly opened: boolean;
  readonly reason: "no-window" | "not-in-sidebar" | "ambiguous" | null;
}

export interface WindowsPlatform {
  focusProcess(processName: string, shortcut?: string): Promise<boolean>;
  openT3Thread(processName: string, title: string, project: string): Promise<OpenThreadResult>;
  t3Reasoning(processName: string, action: ComposerAction): Promise<ComposerReasoning | null>;
  openWorkspace(path: string, editorCommand: string, editorArguments: readonly string[]): void;
  commandExists(command: string): Promise<boolean>;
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
    const result = await this.#runScript("focus-process.ps1", [
      "-ProcessName", processName,
      ...(shortcut ? ["-Shortcut", shortcut] : []),
    ]);
    return result.exitCode === 0 && result.stdout.trim().toLowerCase() === "true";
  }

  async openT3Thread(processName: string, title: string, project: string): Promise<OpenThreadResult> {
    const value = await this.#jsonScript("open-t3-thread.ps1", [
      "-ProcessName", processName,
      "-TitleBase64", Buffer.from(title, "utf8").toString("base64"),
      "-ProjectBase64", Buffer.from(project, "utf8").toString("base64"),
    ]);
    if (!isOpenThreadResult(value)) {
      throw new AgentctlError("EXTERNAL_FAILURE", "The T3 sidebar helper returned an unexpected result.");
    }
    return { opened: value.opened, reason: value.reason || null };
  }

  async t3Reasoning(processName: string, action: ComposerAction): Promise<ComposerReasoning | null> {
    const value = await this.#jsonScript("t3-reasoning.ps1", ["-ProcessName", processName, "-Action", action]);
    if (value === null) return null;
    if (!isComposerReasoning(value)) {
      throw new AgentctlError("EXTERNAL_FAILURE", "T3 returned an unexpected composer reasoning state.");
    }
    return value;
  }

  openWorkspace(path: string, editorCommand: string, editorArguments: readonly string[]): void {
    this.#runner.start(editorCommand, [...editorArguments, path]);
  }

  async commandExists(command: string): Promise<boolean> {
    const result = await this.#runner.run("where.exe", [command], { timeoutMs: 2_000 });
    return result.exitCode === 0 && result.stdout.trim().length > 0;
  }

  async #jsonScript(name: string, arguments_: readonly string[]): Promise<unknown> {
    const result = await this.#runScript(name, arguments_);
    if (result.exitCode !== 0) {
      throw new AgentctlError("EXTERNAL_FAILURE", `Windows helper '${name}' failed.`, {
        stderr: result.stderr.trim().slice(0, 500),
      });
    }
    try {
      return JSON.parse(result.stdout.trim()) as unknown;
    } catch (error) {
      throw new AgentctlError("EXTERNAL_FAILURE", `Windows helper '${name}' returned invalid JSON.`, {}, { cause: error });
    }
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
    ], { timeoutMs: 8_000 });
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

function isOpenThreadResult(value: unknown): value is { readonly opened: boolean; readonly reason: OpenThreadResult["reason"] | "" } {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.opened === "boolean"
    && (item.reason === null || item.reason === "" || ["no-window", "not-in-sidebar", "ambiguous"].includes(String(item.reason)));
}

function isComposerReasoning(value: unknown): value is ComposerReasoning {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.model === "string"
    && (item.level === null || typeof item.level === "string")
    && (item.levels === null || (Array.isArray(item.levels) && item.levels.every((level) => typeof level === "string")))
    && (item.fastMode === null || item.fastMode === "standard" || item.fastMode === "fast");
}
