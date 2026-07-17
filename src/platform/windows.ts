import { access } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { AgentctlError } from "../core/errors.js";
import type { CommandRunner } from "./process.js";

export interface WindowsPlatform {
  focusProcess(processName: string): Promise<boolean>;
  focusTerminalTab(marker: string): Promise<boolean>;
  sendShortcut(shortcut: string): Promise<void>;
  openWorkspace(path: string, editorCommand: string, editorArguments: readonly string[]): void;
  commandExists(command: string): Promise<boolean>;
}

export class NativeWindowsPlatform implements WindowsPlatform {
  readonly #runner: CommandRunner;
  readonly #scriptDirectory: string;

  constructor(runner: CommandRunner, scriptDirectory = fileURLToPath(
    new URL("../../scripts/windows/", import.meta.url),
  )) {
    this.#runner = runner;
    this.#scriptDirectory = scriptDirectory;
  }

  async focusProcess(processName: string): Promise<boolean> {
    return this.#booleanScript("focus-process.ps1", ["-ProcessName", processName]);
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
    return this.#runner.run("powershell.exe", [
      "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
      ...arguments_,
    ], { timeoutMs: 5_000 });
  }
}
