import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { homedir } from "node:os";
import { createServer, type Server, type Socket } from "node:net";

type PiThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh";
type AgentctlPiState = "idle" | "running" | "completed" | "blocked";

interface PiModel {
  readonly provider?: string;
  readonly id?: string;
}

interface PiContext {
  readonly mode: string;
  readonly cwd: string;
  readonly model?: PiModel;
  readonly sessionManager: { getSessionFile(): string | undefined };
}

type PiHandler = (event: Record<string, unknown>, context: PiContext) => void | Promise<void>;

interface PiExtensionApi {
  on(event: string, handler: PiHandler): void;
  getThinkingLevel(): PiThinkingLevel;
  setThinkingLevel(level: PiThinkingLevel): void;
  getSessionName(): string | undefined;
}

interface PiHeartbeat {
  readonly schemaVersion: 1;
  readonly pid: number;
  readonly pipeName: string;
  readonly terminalMarker: string;
  readonly sessionFile: string | null;
  readonly title: string;
  readonly cwd: string;
  readonly provider: string | null;
  readonly model: string | null;
  readonly state: AgentctlPiState;
  readonly reason: string | null;
  readonly actionable: boolean;
  readonly thinkingLevel: PiThinkingLevel;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly heartbeatAt: string;
}

export const PI_HEARTBEAT_INTERVAL_MS = 2_000;

export default function agentctlPiExtension(pi: PiExtensionApi): void {
  const dataRoot = process.env.AGENTCTL_DATA_DIR?.trim()
    || join(process.env.LOCALAPPDATA?.trim() || homedir(), "agentctl");
  const statusFile = join(dataRoot, "pi", `${process.pid}.json`);
  const pipeName = `\\\\.\\pipe\\agentctl-pi-${process.pid}`;
  const terminalMarker = `agentctl-pi:${process.pid}`;
  const startedAt = new Date().toISOString();
  let context: PiContext | null = null;
  let state: AgentctlPiState = "idle";
  let reason: string | null = null;
  let actionable = false;
  let completedAt: string | null = null;
  let updatedAt = startedAt;
  let server: Server | null = null;
  let heartbeatTimer: NodeJS.Timeout | null = null;
  let writeQueue = Promise.resolve();
  let terminalMarkerEnabled = false;

  const publishTerminalMarker = (): void => {
    if (!terminalMarkerEnabled) return;
    try {
      process.stdout.write(`\u001b]0;${terminalMarker}\u0007`);
    } catch {
      // A closed or redirected terminal should not interrupt heartbeat publication.
    }
  };

  const snapshot = (): PiHeartbeat => {
    const now = new Date().toISOString();
    const cwd = context?.cwd ?? process.cwd();
    return {
      schemaVersion: 1,
      pid: process.pid,
      pipeName,
      terminalMarker,
      sessionFile: context?.sessionManager.getSessionFile() ?? null,
      title: safeLabel(pi.getSessionName() ?? (basename(cwd) || "Pi")),
      cwd,
      provider: context?.model?.provider ?? null,
      model: context?.model?.id ?? null,
      state,
      reason,
      actionable,
      thinkingLevel: pi.getThinkingLevel(),
      startedAt,
      updatedAt,
      completedAt,
      heartbeatAt: now,
    };
  };

  const persist = (): Promise<void> => {
    publishTerminalMarker();
    writeQueue = writeQueue.then(async () => {
      await mkdir(dirname(statusFile), { recursive: true });
      const temporary = `${statusFile}.tmp`;
      await writeFile(temporary, `${JSON.stringify(snapshot())}\n`, { encoding: "utf8", mode: 0o600 });
      await rename(temporary, statusFile);
    }).catch(() => undefined);
    return writeQueue;
  };

  const transition = (
    nextState: AgentctlPiState,
    nextReason: string | null = null,
    nextActionable = false,
  ): Promise<void> => {
    state = nextState;
    reason = nextReason;
    actionable = nextActionable;
    updatedAt = new Date().toISOString();
    completedAt = nextState === "completed" ? updatedAt : null;
    return persist();
  };

  const startServer = async (): Promise<void> => {
    if (server) return;
    server = createServer((socket) => handleClient(socket, pi, snapshot, transition));
    await new Promise<void>((resolve, reject) => {
      const activeServer = server;
      if (!activeServer) return reject(new Error("Pi control server was not created."));
      const onError = (error: Error) => reject(error);
      activeServer.once("error", onError);
      activeServer.listen(pipeName, () => {
        activeServer.off("error", onError);
        activeServer.on("error", () => undefined);
        resolve();
      });
    });
    heartbeatTimer = setInterval(() => void persist(), PI_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref();
  };

  const stop = async (): Promise<void> => {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = null;
    const activeServer = server;
    server = null;
    if (activeServer) {
      await new Promise<void>((resolve) => activeServer.close(() => resolve()));
    }
    await writeQueue;
    await unlink(statusFile).catch(() => undefined);
  };

  pi.on("session_start", async (_event, nextContext) => {
    context = nextContext;
    state = "idle";
    reason = null;
    actionable = false;
    completedAt = null;
    updatedAt = new Date().toISOString();
    terminalMarkerEnabled = nextContext.mode === "tui" && Boolean(process.stdout.isTTY);
    publishTerminalMarker();
    await startServer();
    await persist();
  });

  pi.on("agent_start", async (_event, nextContext) => {
    context = nextContext;
    await transition("running");
  });

  pi.on("after_provider_response", async (event, nextContext) => {
    context = nextContext;
    const status = typeof event.status === "number" ? event.status : 0;
    if (status === 429) await transition("blocked", "rate-limit", true);
    else if (status >= 500) await transition("blocked", "provider-outage", true);
    else if (status === 401 || status === 403) await transition("blocked", "provider-authentication", true);
  });

  pi.on("agent_end", async (_event, nextContext) => {
    context = nextContext;
    if (state !== "blocked") await transition("completed");
    else await persist();
  });

  pi.on("model_select", async (_event, nextContext) => {
    context = nextContext;
    await persist();
  });

  pi.on("thinking_level_select", async (_event, nextContext) => {
    context = nextContext;
    updatedAt = new Date().toISOString();
    await persist();
  });

  pi.on("session_info_changed", async (_event, nextContext) => {
    context = nextContext;
    await persist();
  });

  pi.on("session_shutdown", async () => stop());
}

function handleClient(
  socket: Socket,
  pi: PiExtensionApi,
  snapshot: () => PiHeartbeat,
  transition: (state: AgentctlPiState, reason?: string | null, actionable?: boolean) => Promise<void>,
): void {
  socket.setEncoding("utf8");
  let buffer = "";
  socket.on("data", (chunk: string) => {
    buffer += chunk;
    if (buffer.length > 65_536) {
      socket.destroy();
      return;
    }
    const newline = buffer.indexOf("\n");
    if (newline < 0) return;
    const line = buffer.slice(0, newline);
    buffer = buffer.slice(newline + 1);
    void respond(socket, line, pi, snapshot, transition);
  });
}

async function respond(
  socket: Socket,
  line: string,
  pi: PiExtensionApi,
  snapshot: () => PiHeartbeat,
  transition: (state: AgentctlPiState, reason?: string | null, actionable?: boolean) => Promise<void>,
): Promise<void> {
  try {
    const request = JSON.parse(line) as Record<string, unknown>;
    if (request.command === "get_state") {
      socket.end(`${JSON.stringify({ ok: true, state: snapshot() })}\n`);
      return;
    }
    if (request.command === "set_reasoning" && isPiThinkingLevel(request.level)) {
      pi.setThinkingLevel(request.level);
      await transition(snapshot().state, snapshot().reason, snapshot().actionable);
      socket.end(`${JSON.stringify({
        ok: true,
        requested: request.level,
        effective: pi.getThinkingLevel(),
      })}\n`);
      return;
    }
    socket.end(`${JSON.stringify({ ok: false, error: "unsupported-command" })}\n`);
  } catch {
    socket.end(`${JSON.stringify({ ok: false, error: "invalid-json" })}\n`);
  }
}

function isPiThinkingLevel(value: unknown): value is PiThinkingLevel {
  return ["off", "minimal", "low", "medium", "high", "xhigh"].includes(String(value));
}

function safeLabel(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "Pi";
}
