import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";

// The simulator (scripts/simulate.mjs) sets AGENTCTRL_PIPE to use a private bridge; `agentctrl serve`
// honors the same variable.
const PIPE_NAME = process.env.AGENTCTRL_PIPE?.trim() || "\\\\.\\pipe\\agentctrl";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 40_000;
const STARTUP_POLL_MS = 250;
const STARTUP_WAIT_MS = 5_000;

let lastStartAt = 0;

interface BridgeFailure {
  readonly ok: false;
  readonly error: { readonly code: string; readonly message: string };
}

interface BridgeSuccess<T> {
  readonly ok: true;
  readonly data: T;
}

type BridgeResult<T> = BridgeSuccess<T> | BridgeFailure;

/** The bridge took the request but went away before answering, so the command may have run. */
class UnansweredError extends Error {}

export async function requestBridge<T>(argv: readonly string[]): Promise<T> {
  const result = await requestOnce<T>(argv).catch(async (error: unknown) => {
    if (!canRetry(argv, error)) throw error;
    startBridge();
    return retryUntilServing<T>(argv);
  });
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.data;
}

async function retryUntilServing<T>(argv: readonly string[]): Promise<BridgeResult<T>> {
  for (let attempt = 1; ; attempt += 1) {
    await delay(STARTUP_POLL_MS);
    try {
      return await requestOnce<T>(argv);
    } catch (error) {
      if (!canRetry(argv, error) || attempt * STARTUP_POLL_MS >= STARTUP_WAIT_MS) throw error;
    }
  }
}

/** Sending an action again after it may have run could, for example, start two threads. */
function canRetry(argv: readonly string[], error: unknown): boolean {
  return !(error instanceof UnansweredError) || argv[0] === "sessions" || (argv[0] === "reasoning" && argv[1] === "get");
}

function requestOnce<T>(argv: readonly string[]): Promise<BridgeResult<T>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(PIPE_NAME);
    socket.setEncoding("utf8");
    socket.setTimeout(REQUEST_TIMEOUT_MS, () => socket.destroy(new Error("agentctrl bridge timed out")));
    let buffer = "";
    let sent = false;
    socket.once("connect", () => {
      sent = true;
      socket.write(`${JSON.stringify({ argv })}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (buffer.length > MAX_RESPONSE_BYTES) return socket.destroy(new Error("agentctrl response was too large"));
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        resolve(JSON.parse(buffer.slice(0, newline)) as BridgeResult<T>);
        socket.end();
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error(String(error)));
      }
    });
    const fail = (message: string) => reject(sent ? new UnansweredError(message) : new Error(message));
    socket.once("error", (error) => fail(error.message));
    // A bridge that dies closes the pipe without an error. After an answer this does nothing.
    socket.once("close", () => fail("agentctrl bridge closed without answering"));
  });
}

// Stream Deck starts plugins with the login PATH, which often lacks Node and the npm global
// folder (for example under fnm). Run the bridge with the plugin's own Node instead, from the
// repo the linked plugin folder points into.
function startBridge(): void {
  if (Date.now() - lastStartAt < STARTUP_WAIT_MS) return;
  lastStartAt = Date.now();
  const child = spawn(process.execPath, [bridgeEntryPoint(), "serve"], {
    detached: true,
    windowsHide: true,
    stdio: "ignore",
  });
  child.once("error", () => undefined);
  child.unref();
}

function bridgeEntryPoint(): string {
  return join(realpathSync(process.cwd()), "..", "..", "dist", "cli.js");
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
