import { spawn } from "node:child_process";

import { AgentctrlError } from "../core/errors.js";

export interface CommandOutput {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface CommandRunner {
  run(file: string, arguments_: readonly string[], options?: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly environment?: NodeJS.ProcessEnv;
  }): Promise<CommandOutput>;
  start(file: string, arguments_: readonly string[], options?: { readonly cwd?: string }): void;
}

export class NodeCommandRunner implements CommandRunner {
  run(file: string, arguments_: readonly string[], options: {
    readonly cwd?: string;
    readonly timeoutMs?: number;
    readonly environment?: NodeJS.ProcessEnv;
  } = {}): Promise<CommandOutput> {
    return new Promise((resolve, reject) => {
      const child = spawn(file, [...arguments_], {
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.environment ? { env: options.environment } : {}),
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.on("data", (chunk: string) => { stderr += chunk; });
      let timer: NodeJS.Timeout | undefined;
      if (options.timeoutMs) {
        timer = setTimeout(() => child.kill(), options.timeoutMs);
        timer.unref();
      }
      child.once("error", (error) => {
        if (timer) clearTimeout(timer);
        reject(new AgentctrlError("EXTERNAL_FAILURE", `Could not start '${file}'.`, { file }, { cause: error }));
      });
      child.once("close", (code) => {
        if (timer) clearTimeout(timer);
        resolve({ exitCode: code ?? -1, stdout, stderr });
      });
    });
  }

  start(file: string, arguments_: readonly string[], options: { readonly cwd?: string } = {}): void {
    const child = spawn(file, [...arguments_], {
      ...(options.cwd ? { cwd: options.cwd } : {}),
      shell: false,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
    });
    child.once("error", () => undefined);
    child.unref();
  }
}
