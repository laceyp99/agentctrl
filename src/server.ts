import { createServer, type Socket } from "node:net";
import { watchFile, unwatchFile } from "node:fs";

import { jsonSuccess, type JsonFailure } from "./core/contract.js";
import { toAgentctlError } from "./core/errors.js";
import { parseCommandLine, type CommandDispatcher } from "./dispatcher.js";

export const AGENTCTL_PIPE = "\\\\.\\pipe\\agentctl";

export function serveDispatcher(
  dispatcher: CommandDispatcher,
  pipeName = AGENTCTL_PIPE,
  reloadFile: string | null = null,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer((socket) => handleSocket(socket, dispatcher));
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

function handleSocket(socket: Socket, dispatcher: CommandDispatcher): void {
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 65_536) return socket.destroy();
    const newline = buffer.indexOf("\n");
    if (newline < 0) return;
    const line = buffer.slice(0, newline);
    void dispatchLine(line, dispatcher).then((result) => socket.end(`${JSON.stringify(result)}\n`));
  });
}

async function dispatchLine(line: string, dispatcher: CommandDispatcher) {
  try {
    const value = JSON.parse(line) as { readonly argv?: unknown };
    if (!Array.isArray(value.argv) || !value.argv.every((item) => typeof item === "string")) {
      throw new Error("Request argv must be an array of strings.");
    }
    return jsonSuccess(await dispatcher.dispatch(parseCommandLine(value.argv)));
  } catch (error) {
    const normalized = toAgentctlError(error);
    return {
      ok: false,
      error: { code: normalized.code, message: normalized.message, details: normalized.details },
    } satisfies JsonFailure;
  }
}
