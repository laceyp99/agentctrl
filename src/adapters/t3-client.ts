import { readFile } from "node:fs/promises";

import type { AgentctrlConfig, AgentctrlPaths } from "../config.js";
import { AgentctrlError } from "../core/errors.js";
import { SLOW_REQUEST_MS, type Logger } from "../logging.js";

export interface T3Context {
  readonly config: AgentctrlConfig;
  readonly paths: AgentctrlPaths;
  readonly logger: Logger;
  readonly signal: AbortSignal;
}

/** The orchestration protocol this client speaks; T3 rejects other versions. */
export const T3_ORCHESTRATION_PROTOCOL = 2;
const PROTOCOL_HEADER = "x-t3-orchestration-protocol";
const SHELL_PATH = "/api/orchestration/shell?omitOlderSettled=true&omitIdleSubagents=true";
export const T3_SHELL_CACHE_MS = 2_000;

export interface T3RuntimeState {
  readonly version: 1;
  readonly pid: number;
  readonly port: number;
  readonly origin: string;
  readonly startedAt: string;
  readonly serverVersion?: string;
}

export interface T3ProviderOption {
  readonly id: string;
  readonly value: string | boolean;
}

export interface T3Project {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string | null;
  readonly repositoryIdentity?: { readonly rootPath?: string; readonly displayName?: string } | null;
  readonly archivedAt?: string | null;
}

/** The subset of T3's shell thread that agentctrl reads. */
export interface T3ShellThread {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly providerInstanceId: string;
  readonly modelSelection: { readonly instanceId: string; readonly model: string; readonly options?: readonly T3ProviderOption[] };
  readonly worktreePath: string | null;
  readonly lineage?: { readonly parentThreadId: string | null } | null;
  readonly status: string;
  readonly lastErrorClass: string | null;
  readonly usageLimitResetAt: string | null;
  readonly pendingRuntimeRequest: unknown;
  readonly hasActionableProposedPlan: boolean;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly settledOverride: "settled" | "unsettled" | null;
  readonly settledAt: string | null;
  readonly snoozedUntil: string | null;
  readonly pinnedAt: string | null;
}

export interface T3Shell {
  readonly schemaVersion: number;
  readonly snapshotSequence: number;
  readonly projects: readonly T3Project[];
  readonly threads: readonly T3ShellThread[];
}

export interface T3EnvironmentDescriptor {
  /** This backend's name, as T3's sidebar cards show it. */
  readonly label?: string;
  readonly serverVersion: string;
  readonly orchestrationProtocolVersion: number;
}

interface AgentctrlSecrets {
  readonly t3BearerToken?: string;
}

export class T3Client {
  #cache: { readonly value: T3Shell; readonly expiresAt: number } | null = null;
  #inFlight: Promise<T3Shell> | null = null;

  /** All projects and threads, shared across callers for a couple of seconds. */
  async shell(context: T3Context): Promise<T3Shell> {
    if (this.#cache && this.#cache.expiresAt > Date.now()) return this.#cache.value;
    if (this.#inFlight) return this.#inFlight;
    const request = this.#request<T3Shell>(context, SHELL_PATH, true).then((value) => {
      if (!Array.isArray(value.threads) || !Array.isArray(value.projects)) {
        throw new AgentctrlError("EXTERNAL_FAILURE", "T3 returned an orchestration shell agentctrl does not recognize.");
      }
      this.#cache = { value, expiresAt: Date.now() + T3_SHELL_CACHE_MS };
      return value;
    });
    this.#inFlight = request;
    try {
      return await request;
    } finally {
      if (this.#inFlight === request) this.#inFlight = null;
    }
  }

  /** Public descriptor; needs no token. */
  async environment(context: T3Context): Promise<T3EnvironmentDescriptor> {
    return this.#request<T3EnvironmentDescriptor>(context, "/.well-known/t3/environment", false);
  }

  async runtime(context: T3Context): Promise<T3RuntimeState> {
    let value: unknown;
    try {
      value = JSON.parse(await readFile(context.config.t3.runtimeFile, "utf8")) as unknown;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        throw new AgentctrlError("UNAVAILABLE", "T3 Code is not publishing a server runtime.", {
          path: context.config.t3.runtimeFile,
        });
      }
      throw new AgentctrlError("EXTERNAL_FAILURE", "Could not read the T3 server runtime.", {}, { cause: error });
    }
    if (!isRuntimeState(value)) {
      throw new AgentctrlError("EXTERNAL_FAILURE", "T3 published an invalid server runtime descriptor.");
    }
    const url = new URL(value.origin);
    if (url.protocol !== "http:" || !isLoopbackHost(url.hostname)) {
      throw new AgentctrlError("CONFIGURATION", "Refusing to send the T3 bearer token to a non-loopback origin.", {
        origin: value.origin,
      });
    }
    if (!processExists(value.pid)) {
      throw new AgentctrlError("STALE", "The published T3 server process is no longer running.");
    }
    return value;
  }

  async #request<T>(context: T3Context, path: string, authenticated: boolean): Promise<T> {
    const startedAt = performance.now();
    const runtime = await this.runtime(context);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (authenticated) {
      headers.Authorization = `Bearer ${await loadT3Token(context)}`;
      headers[PROTOCOL_HEADER] = String(T3_ORCHESTRATION_PROTOCOL);
    }
    let response: Response;
    try {
      response = await fetch(new URL(path, runtime.origin), { headers, signal: context.signal });
    } catch (error) {
      if (context.signal.aborted) throw new AgentctrlError("TIMEOUT", "The T3 request was cancelled.");
      throw new AgentctrlError("UNAVAILABLE", "Could not connect to the local T3 server.", {}, { cause: error });
    } finally {
      logSlowT3Request(context, path, startedAt);
    }
    if (response.status === 401 || response.status === 403) {
      throw new AgentctrlError("AUTH_REQUIRED", "T3 rejected the agentctrl token. Run 'agentctrl authorize t3'.", {
        status: response.status,
      });
    }
    if (!response.ok) {
      throw new AgentctrlError("EXTERNAL_FAILURE", "The T3 API rejected the request; T3 may have changed its API.", {
        path,
        status: response.status,
      });
    }
    // T3 answers unknown routes with its web page, so a non-JSON reply means the route moved.
    if (!response.headers.get("content-type")?.includes("application/json")) {
      throw new AgentctrlError("EXTERNAL_FAILURE", "T3 answered with a web page instead of data; T3 may have changed its API.", {
        path,
      });
    }
    try {
      return await response.json() as T;
    } catch (error) {
      throw new AgentctrlError("EXTERNAL_FAILURE", "T3 returned invalid JSON.", { path }, { cause: error });
    }
  }
}

function logSlowT3Request(context: T3Context, path: string, startedAt: number): void {
  const durationMs = performance.now() - startedAt;
  if (durationMs < SLOW_REQUEST_MS) return;
  context.logger.info("T3 request completed.", { path, durationMs: Math.round(durationMs) });
}

export async function loadT3Token(context: T3Context): Promise<string> {
  const environmentToken = process.env.AGENTCTRL_T3_TOKEN?.trim();
  if (environmentToken) return environmentToken;
  let value: AgentctrlSecrets;
  try {
    value = JSON.parse(await readFile(context.paths.secretFile, "utf8")) as AgentctrlSecrets;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new AgentctrlError("AUTH_REQUIRED", "T3 authorization is not configured. Run 'agentctrl authorize t3'.", {
        secretFile: context.paths.secretFile,
      });
    }
    throw new AgentctrlError("CONFIGURATION", "Could not read agentctrl secrets.", {}, { cause: error });
  }
  const token = value.t3BearerToken?.trim();
  if (!token) throw new AgentctrlError("AUTH_REQUIRED", "The agentctrl T3 token is missing. Run 'agentctrl authorize t3'.");
  return token;
}

function isRuntimeState(value: unknown): value is T3RuntimeState {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return item.version === 1
    && typeof item.pid === "number"
    && typeof item.port === "number"
    && typeof item.origin === "string"
    && typeof item.startedAt === "string";
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
