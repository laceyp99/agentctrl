import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";

import { AgentctrlError } from "../core/errors.js";
import { nullLogger, SLOW_REQUEST_MS, type Logger } from "../logging.js";

const REQUEST_TIMEOUT_MS = 8_000;

export type SpawnHost = () => ChildProcessWithoutNullStreams;

interface Pending {
  readonly operation: string;
  readonly startedAt: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/**
 * Keeps one PowerShell UI Automation host (t3-ui-host.ps1) running and talks to it in JSON lines.
 * Starting PowerShell costs about half a second, so a host that stays up turns most T3 window
 * requests into millisecond calls. The host answers requests in order; if it hangs or exits, the
 * waiting requests fail and the next request starts a fresh host.
 */
export class UiHost {
  readonly #spawnHost: SpawnHost;
  readonly #timeoutMs: number;
  readonly #logger: Logger;
  readonly #pending = new Map<number, Pending>();
  #child: ChildProcessWithoutNullStreams | null = null;
  #stderr = "";
  #nextId = 1;

  constructor(spawnHost: SpawnHost, options: { readonly timeoutMs?: number; readonly logger?: Logger } = {}) {
    this.#spawnHost = spawnHost;
    this.#timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.#logger = options.logger ?? nullLogger;
  }

  request(operation: string, fields: Readonly<Record<string, unknown>> = {}): Promise<unknown> {
    const child = this.#ensureRunning();
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#stop(new AgentctrlError("TIMEOUT", `The T3 window helper did not answer '${operation}' in time.`));
      }, this.#timeoutMs);
      this.#pending.set(id, { operation, startedAt: performance.now(), resolve, reject, timer });
      child.stdin.write(`${asciiJson({ ...fields, id, op: operation })}\n`);
    });
  }

  /**
   * Starts the host and finds the composer ahead of the first request, so a key press does not
   * pay for PowerShell startup or the first search of T3's window.
   */
  warm(): void {
    void this.request("read-reasoning").catch(() => undefined);
  }

  dispose(): void {
    this.#stop(new AgentctrlError("UNAVAILABLE", "The T3 window helper was stopped."));
  }

  #ensureRunning(): ChildProcessWithoutNullStreams {
    if (this.#child) return this.#child;
    const child = this.#spawnHost();
    this.#child = child;
    this.#stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => { this.#stderr = `${this.#stderr}${chunk}`.slice(-2_000); });
    child.stdin.on("error", () => undefined);
    createInterface({ input: child.stdout }).on("line", (line) => this.#receive(line));
    child.once("error", (error) => {
      if (this.#child === child) this.#stop(new AgentctrlError("EXTERNAL_FAILURE", "Could not start the T3 window helper.", {}, { cause: error }));
    });
    child.once("exit", (code) => {
      if (this.#child !== child) return;
      this.#stop(new AgentctrlError("EXTERNAL_FAILURE", "The T3 window helper exited.", {
        exitCode: code,
        stderr: this.#stderr.trim().slice(0, 500),
      }));
    });
    return child;
  }

  #receive(line: string): void {
    let message: { id?: unknown; ok?: unknown; data?: unknown; error?: unknown; ready?: unknown };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (message.ready || typeof message.id !== "number") return;
    const pending = this.#pending.get(message.id);
    if (!pending) return;
    this.#pending.delete(message.id);
    clearTimeout(pending.timer);
    const durationMs = Math.round(performance.now() - pending.startedAt);
    if (durationMs >= SLOW_REQUEST_MS) this.#logger.info("T3 window request completed.", { operation: pending.operation, durationMs });
    if (message.ok === true) {
      pending.resolve(message.data ?? null);
    } else {
      pending.reject(new AgentctrlError("EXTERNAL_FAILURE", `The T3 window helper failed: ${String(message.error)}`, {
        operation: pending.operation,
      }));
    }
  }

  #stop(error: Error): void {
    const child = this.#child;
    this.#child = null;
    if (child) {
      child.stdin.end();
      child.kill();
    }
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }
}

export function spawnPowerShellHost(script: string, processName: string): SpawnHost {
  return () => spawn("powershell.exe", [
    "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
    "-ProcessName", processName,
  ], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
}

/** Escapes non-ASCII so titles survive whatever code page PowerShell 5.1 reads stdin with. */
function asciiJson(value: unknown): string {
  return JSON.stringify(value).replace(/[\u007f-￿]/g, (character) => (
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  ));
}
