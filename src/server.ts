import { createServer, type Socket } from "node:net";
import { watchFile, unwatchFile } from "node:fs";

import { jsonSuccess, type JsonFailure } from "./core/contract.js";
import { toAgentctrlError } from "./core/errors.js";
import { parseCommandLine, type CommandDispatcher } from "./dispatcher.js";
import { nullLogger, SLOW_REQUEST_MS, type Logger } from "./logging.js";

export const AGENTCTRL_PIPE = "\\\\.\\pipe\\agentctrl";

export function serveDispatcher(
  dispatcher: CommandDispatcher,
  pipeName = AGENTCTRL_PIPE,
  reloadFile: string | null = null,
  logger: Logger = nullLogger,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => handleSocket(socket, dispatcher, logger));
    let closing = false;
    const close = () => {
      if (closing) return;
      closing = true;
      if (reloadFile) unwatchFile(reloadFile);
      server.close(() => resolve());
    };
    server.once("error", (error) => {
      if (reloadFile) unwatchFile(reloadFile);
      reject(error);
    });
    server.listen(pipeName);
    if (reloadFile) {
      watchFile(reloadFile, { interval: 1_000 }, (current, previous) => {
        if (current.mtimeMs !== previous.mtimeMs) close();
      });
    }
    process.once("SIGINT", close);
    process.once("SIGTERM", close);
  });
}

function handleSocket(socket: Socket, dispatcher: CommandDispatcher, logger: Logger): void {
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 65_536) return socket.destroy();
    const newline = buffer.indexOf("\n");
    if (newline < 0) return;
    const line = buffer.slice(0, newline);
    void dispatchLine(line, dispatcher, logger).then((result) => socket.end(`${JSON.stringify(result)}\n`));
  });
}

async function dispatchLine(line: string, dispatcher: CommandDispatcher, logger: Logger) {
  const startedAt = performance.now();
  let command: string | null = null;
  try {
    const value = JSON.parse(line) as { readonly argv?: unknown };
    if (!Array.isArray(value.argv) || !value.argv.every((item) => typeof item === "string")) {
      throw new Error("Request argv must be an array of strings.");
    }
    const request = parseCommandLine(value.argv);
    command = request.command;
    return jsonSuccess(await dispatcher.dispatch(request));
  } catch (error) {
    const normalized = toAgentctrlError(error);
    return {
      ok: false,
      error: { code: normalized.code, message: normalized.message, details: normalized.details },
    } satisfies JsonFailure;
  } finally {
    const durationMs = performance.now() - startedAt;
    if (durationMs >= SLOW_REQUEST_MS) {
      logger.info("Bridge command completed.", { command, durationMs: Math.round(durationMs) });
    }
  }
}
