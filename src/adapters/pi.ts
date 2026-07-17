import { createHash } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { createConnection } from "node:net";

import { AgentctlError } from "../core/errors.js";
import {
  finalizeReasoningResult,
  REASONING_LEVELS,
  type ReasoningLevel,
  type ReasoningResult,
} from "../core/reasoning.js";
import { normalizeSafeLabel, type NormalizedSession, type SessionCapabilities } from "../core/session.js";
import type { CommandRunner } from "../platform/process.js";
import type { WindowsPlatform } from "../platform/windows.js";
import type {
  AdapterActionResult,
  AdapterContext,
  AdapterDoctorResult,
  HarnessAdapter,
} from "./types.js";

export const PI_LIVE_HEARTBEAT_MAX_AGE_MS = 7_000;
const HISTORICAL_SCAN_MAX_AGE_MS = 10 * 60 * 1_000;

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
  readonly state: "idle" | "running" | "completed" | "blocked";
  readonly reason: string | null;
  readonly actionable: boolean;
  readonly thinkingLevel: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly completedAt: string | null;
  readonly heartbeatAt: string;
}

interface PiSessionHeader {
  readonly type: "session";
  readonly id: string;
  readonly timestamp: string;
  readonly cwd: string;
}

export class PiAdapter implements HarnessAdapter {
  readonly id = "pi" as const;
  readonly #platform: WindowsPlatform;
  readonly #runner: CommandRunner;
  readonly #sessionsDirectory: string;
  readonly #live = new Map<string, PiHeartbeat>();

  constructor(options: {
    readonly platform: WindowsPlatform;
    readonly runner: CommandRunner;
    readonly homeDirectory?: string;
  }) {
    this.#platform = options.platform;
    this.#runner = options.runner;
    this.#sessionsDirectory = join(options.homeDirectory ?? homedir(), ".pi", "agent", "sessions");
  }

  async capabilities(_context: AdapterContext): Promise<SessionCapabilities> {
    return {
      focus: true,
      newSession: true,
      listSessions: true,
      openSession: true,
      workspace: true,
      reasoning: true,
      reasoningReadback: true,
      supportedReasoningLevels: REASONING_LEVELS,
      degradationReasons: [
        "Closed Pi sessions are shown as inferred history and cannot be focused without a live Terminal tab.",
        "Pi does not expose a general approval-pending event to extensions.",
      ],
    };
  }

  async listSessions(context: AdapterContext): Promise<readonly NormalizedSession[]> {
    if (!context.config.adapters.pi.enabled) return [];
    const liveHeartbeats = await readLiveHeartbeats(context.paths.piDir, context.signal);
    this.#live.clear();
    const live = liveHeartbeats.map((heartbeat) => {
      const session = normalizeLiveSession(heartbeat);
      this.#live.set(session.id, heartbeat);
      return session;
    });
    const activeSessionFiles = new Set(liveHeartbeats.flatMap((item) => item.sessionFile ? [item.sessionFile] : []));
    const historical = await this.#readRecentHistory(activeSessionFiles, context.signal);
    return [...live, ...historical];
  }

  async isFocused(_context: AdapterContext): Promise<boolean> {
    return false;
  }

  async focus(context: AdapterContext): Promise<AdapterActionResult> {
    const sessions = await this.listSessions(context);
    const candidate = sessions.find((session) => session.canOpen);
    if (!candidate) {
      throw new AgentctlError("UNAVAILABLE", "No live Pi session has an existing Windows Terminal tab.");
    }
    return this.openSession(candidate, context);
  }

  async openSession(session: NormalizedSession, context: AdapterContext): Promise<AdapterActionResult> {
    if (session.harness !== "pi") {
      throw new AgentctlError("INVALID_ARGUMENT", "The Pi adapter received a non-Pi session.", { id: session.id });
    }
    let heartbeat = this.#live.get(session.id);
    if (!heartbeat) {
      await this.listSessions(context);
      heartbeat = this.#live.get(session.id);
    }
    if (!heartbeat) {
      throw new AgentctlError("STALE", "This Pi session no longer has a live Terminal tab.", { id: session.id });
    }
    const focused = await this.#platform.focusTerminalTab(heartbeat.terminalMarker);
    if (!focused) {
      throw new AgentctlError("STALE", "Pi is live, but its exact Windows Terminal tab was not found.", {
        id: session.id,
        marker: heartbeat.terminalMarker,
      });
    }
    return {
      harness: "pi",
      action: "open-session",
      message: `Focused ${session.title} in its existing Windows Terminal tab.`,
      verified: true,
    };
  }

  async newSession(_context: AdapterContext): Promise<AdapterActionResult> {
    if (!await this.#platform.commandExists("pi.cmd")) {
      throw new AgentctlError("UNAVAILABLE", "pi.cmd is not available on PATH.");
    }
    const terminalAvailable = await this.#platform.commandExists("wt.exe");
    if (terminalAvailable) {
      this.#runner.start("wt.exe", ["-w", "0", "new-tab", "--title", "Pi", "pi.cmd"]);
    } else {
      this.#runner.start("pi.cmd", []);
    }
    return {
      harness: "pi",
      action: "new",
      message: terminalAvailable ? "Started Pi in a new Windows Terminal tab." : "Started Pi.",
      verified: false,
    };
  }

  async setReasoning(
    level: ReasoningLevel,
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<ReasoningResult> {
    if (session && session.harness !== "pi") {
      throw new AgentctlError("INVALID_ARGUMENT", "The Pi adapter received a non-Pi session.");
    }
    if (this.#live.size === 0) await this.listSessions(context);
    const heartbeat = session
      ? this.#live.get(session.id)
      : [...this.#live.values()].toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
    if (!heartbeat) {
      throw new AgentctlError("UNAVAILABLE", "No live Pi session can accept a reasoning change.");
    }
    const response = await requestPi(heartbeat.pipeName, {
      command: "set_reasoning",
      level,
    }, context.signal);
    const effective = isReasoningLevel(response.effective) ? response.effective : null;
    return finalizeReasoningResult({
      requested: level,
      supported: REASONING_LEVELS,
      effective,
      verified: response.ok === true,
    });
  }

  async doctor(context: AdapterContext): Promise<AdapterDoctorResult> {
    const commandAvailable = await this.#platform.commandExists("pi.cmd");
    const live = commandAvailable ? await readLiveHeartbeats(context.paths.piDir, context.signal) : [];
    return {
      harness: "pi",
      available: commandAvailable,
      authenticated: null,
      liveSessions: live.length,
      warnings: live.length === 0
        ? ["No agentctl Pi heartbeat is active; install/load the bundled Pi extension for live control."]
        : [],
      details: {
        command: "pi.cmd",
        heartbeatDirectory: context.paths.piDir,
        extensionActive: live.length > 0,
      },
    };
  }

  async #readRecentHistory(
    activeSessionFiles: ReadonlySet<string>,
    signal: AbortSignal,
  ): Promise<readonly NormalizedSession[]> {
    let relativeFiles: string[];
    try {
      relativeFiles = (await readdir(this.#sessionsDirectory, { recursive: true, encoding: "utf8" }))
        .filter((path) => path.endsWith(".jsonl"));
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return [];
      throw error;
    }
    const now = Date.now();
    const sessions: NormalizedSession[] = [];
    for (const relativeFile of relativeFiles) {
      if (signal.aborted) throw new AgentctlError("TIMEOUT", "Pi history scan was cancelled.");
      const path = join(this.#sessionsDirectory, relativeFile);
      if (activeSessionFiles.has(path)) continue;
      const metadata = await stat(path);
      if (now - metadata.mtimeMs > HISTORICAL_SCAN_MAX_AGE_MS) continue;
      const header = await readSessionHeader(path);
      if (!header) continue;
      const updatedAt = metadata.mtime.toISOString();
      sessions.push({
        id: sessionId(path),
        harness: "pi",
        provider: null,
        nativeId: header.id,
        title: normalizeSafeLabel(basename(header.cwd) || "Pi session"),
        repository: basename(header.cwd) || null,
        worktreePath: null,
        cwd: header.cwd,
        repositoryRoot: header.cwd,
        state: "completed",
        reason: "recent-history",
        actionable: false,
        reasoning: null,
        startedAt: header.timestamp,
        updatedAt,
        completedAt: updatedAt,
        canOpen: false,
        canOpenWorkspace: true,
        confidence: "inferred",
        degradationReason: "The Pi process is closed, so no existing Terminal tab can be focused.",
      });
    }
    return sessions.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
  }
}

function normalizeLiveSession(heartbeat: PiHeartbeat): NormalizedSession {
  const reasoning = isReasoningLevel(heartbeat.thinkingLevel) ? heartbeat.thinkingLevel : null;
  return {
    id: heartbeat.sessionFile ? sessionId(heartbeat.sessionFile) : `pi:process:${heartbeat.pid}`,
    harness: "pi",
    provider: heartbeat.provider,
    nativeId: heartbeat.sessionFile ?? String(heartbeat.pid),
    title: normalizeSafeLabel(heartbeat.title || basename(heartbeat.cwd) || "Pi"),
    repository: basename(heartbeat.cwd) || null,
    worktreePath: null,
    cwd: heartbeat.cwd,
    repositoryRoot: heartbeat.cwd,
    state: heartbeat.state,
    reason: heartbeat.reason,
    actionable: heartbeat.actionable,
    reasoning,
    startedAt: heartbeat.startedAt,
    updatedAt: heartbeat.updatedAt,
    completedAt: heartbeat.completedAt,
    canOpen: true,
    canOpenWorkspace: true,
    confidence: "verified",
    degradationReason: null,
  };
}

async function readLiveHeartbeats(directory: string, signal: AbortSignal): Promise<readonly PiHeartbeat[]> {
  let files: string[];
  try {
    files = await readdir(directory);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return [];
    throw error;
  }
  const now = Date.now();
  const heartbeats: PiHeartbeat[] = [];
  for (const file of files) {
    if (signal.aborted) throw new AgentctlError("TIMEOUT", "Pi heartbeat scan was cancelled.");
    if (!/^\d+\.json$/.test(file)) continue;
    try {
      const value = JSON.parse(await readFile(join(directory, file), "utf8")) as unknown;
      if (!isPiHeartbeat(value)) continue;
      if (now - Date.parse(value.heartbeatAt) > PI_LIVE_HEARTBEAT_MAX_AGE_MS) continue;
      if (!processExists(value.pid)) continue;
      heartbeats.push(value);
    } catch {
      // A concurrent atomic heartbeat replacement or invalid stale file is skipped.
    }
  }
  return heartbeats.toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

async function readSessionHeader(path: string): Promise<PiSessionHeader | null> {
  const handle = await import("node:fs/promises").then(({ open }) => open(path, "r"));
  try {
    const buffer = Buffer.alloc(8_192);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const firstLine = buffer.subarray(0, bytesRead).toString("utf8").split(/\r?\n/, 1)[0];
    if (!firstLine) return null;
    const value = JSON.parse(firstLine) as unknown;
    return isSessionHeader(value) ? value : null;
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

export function requestPi(
  pipeName: string,
  request: Readonly<Record<string, unknown>>,
  signal: AbortSignal,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(pipeName);
    socket.setEncoding("utf8");
    let buffer = "";
    const abort = () => socket.destroy(new AgentctlError("TIMEOUT", "Pi pipe request was cancelled."));
    signal.addEventListener("abort", abort, { once: true });
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      try {
        resolve(JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>);
        socket.end();
      } catch (error) {
        reject(new AgentctlError("EXTERNAL_FAILURE", "Pi returned invalid control data.", {}, { cause: error }));
        socket.destroy();
      }
    });
    socket.once("error", (error) => {
      reject(error instanceof AgentctlError ? error : new AgentctlError(
        "UNAVAILABLE",
        "Could not connect to the live Pi control pipe.",
        { pipeName },
        { cause: error },
      ));
    });
    socket.once("close", () => signal.removeEventListener("abort", abort));
  });
}

function sessionId(path: string): string {
  return `pi:${createHash("sha256").update(path.toLowerCase()).digest("hex").slice(0, 16)}`;
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isPiHeartbeat(value: unknown): value is PiHeartbeat {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.schemaVersion === 1
    && typeof item.pid === "number"
    && typeof item.pipeName === "string"
    && typeof item.terminalMarker === "string"
    && typeof item.cwd === "string"
    && typeof item.heartbeatAt === "string"
    && ["idle", "running", "completed", "blocked"].includes(String(item.state));
}

function isSessionHeader(value: unknown): value is PiSessionHeader {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.type === "session"
    && typeof item.id === "string"
    && typeof item.timestamp === "string"
    && typeof item.cwd === "string";
}

function isReasoningLevel(value: unknown): value is ReasoningLevel {
  return (REASONING_LEVELS as readonly unknown[]).includes(value);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
