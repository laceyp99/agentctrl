import { spawn } from "node:child_process";
import { createConnection } from "node:net";

// The simulator (scripts/simulate.mjs) points the plugin at its own bridge with AGENTCTL_PIPE.
const PIPE_NAME = process.env.AGENTCTL_PIPE?.trim() || "\\\\.\\pipe\\agentctl";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 40_000;

interface BridgeFailure {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
}

interface BridgeSuccess<T> {
  readonly ok: true;
  readonly data: T;
}

type BridgeResult<T> = BridgeSuccess<T> | BridgeFailure;

export async function requestBridge<T>(argv: readonly string[]): Promise<T> {
  let result: BridgeResult<T>;
  try {
    result = await requestOnce(argv);
  } catch {
    startBridge();
    await delay(500);
    result = await requestOnce(argv);
  }
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

function requestOnce<T>(argv: readonly string[]): Promise<BridgeResult<T>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(PIPE_NAME);
    socket.setEncoding("utf8");
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy(new Error("agentctl bridge timed out")));
    let buffer = "";
    socket.once("connect", () => socket.write(`${JSON.stringify({ argv })}\n`));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_RESPONSE_BYTES) return socket.destroy(new Error("agentctl response was too large"));
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        resolve(JSON.parse(buffer.slice(0, newline)) as BridgeResult<T>);
        socket.end();
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    });
    socket.once("error", reject);
  });
}

function startBridge(): void {
  const child = spawn("cmd.exe", ["/d", "/s", "/c", "agentctl.cmd", "serve"], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  child.once("error", () => undefined);
  child.unref();
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
