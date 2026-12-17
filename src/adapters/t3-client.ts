import { readFile } from "node:fs/promises";

import { AgentctlError } from "../core/errors.js";
import type { AdapterContext } from "./types.js";

export interface T3RuntimeState {
  readonly version: 1;
  readonly pid: number;
  readonly port: number;
  readonly origin: string;
  readonly startedAt: string;
}

export interface T3ProviderOption {
  readonly id: string;
  readonly value: string | boolean;
}

export interface T3ModelSelection {
  readonly instanceId: string;
  readonly model: string;
  readonly options?: readonly T3ProviderOption[];
}

export interface T3Project {
  readonly id: string;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly repositoryIdentity?: { readonly rootPath?: string } | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export interface T3Activity {
  readonly id: string;
  readonly tone: "info" | "tool" | "approval" | "error";
  readonly kind: string;
  readonly summary: string;
  readonly payload: unknown;
  readonly turnId: string | null;
  readonly createdAt: string;
}

export interface T3Thread {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly modelSelection: T3ModelSelection;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly latestTurn: {
    readonly turnId: string;
    readonly state: "running" | "interrupted" | "completed" | "error";
    readonly requestedAt: string;
    readonly startedAt: string | null;
    readonly completedAt: string | null;
  } | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
  readonly activities: readonly T3Activity[];
  readonly proposedPlans?: readonly {
    readonly turnId: string;
    readonly implementedAt: string | null;
    readonly updatedAt: string;
  }[];
  readonly session: {
    readonly status: "starting" | "running" | "idle" | "ready" | "error" | "interrupted" | "stopped";
    readonly providerName: string;
    readonly lastError: unknown;
    readonly updatedAt: string;
  } | null;
}

export interface T3Snapshot {
  readonly snapshotSequence: number;
  readonly projects: readonly T3Project[];
  readonly threads: readonly T3Thread[];
  readonly updatedAt: string;
}

export const T3_SNAPSHOT_CACHE_MS = 5_000;

interface AgentctlSecrets {
  readonly schemaVersion?: 1;
  readonly t3BearerToken?: string;
}

export class T3Client {
  #snapshotCache: { readonly value: T3Snapshot; readonly expiresAt: number } | null = null;
  #snapshotInFlight: Promise<T3Snapshot> | null = null;
  #snapshotGeneration = 0;

  async snapshot(context: AdapterContext, options: { readonly fresh?: boolean } = {}): Promise<T3Snapshot> {
    if (!options.fresh && this.#snapshotCache && this.#snapshotCache.expiresAt > Date.now()) {
      return this.#snapshotCache.value;
    }
    if (!options.fresh && this.#snapshotInFlight) return this.#snapshotInFlight;
    const generation = this.#snapshotGeneration;
    const request = this.#request<T3Snapshot>(context, "/api/orchestration/snapshot").then((value) => {
      if (generation === this.#snapshotGeneration) {
        this.#snapshotCache = { value, expiresAt: Date.now() + T3_SNAPSHOT_CACHE_MS };
      }
      return value;
    });
    if (!options.fresh) this.#snapshotInFlight = request;
    try {
      return await request;
    } finally {
      if (this.#snapshotInFlight === request) this.#snapshotInFlight = null;
    }
  }

  async dispatch(command: Readonly<Record<string, unknown>>, context: AdapterContext): Promise<{ readonly sequence: number }> {
    const result = await this.#request<{ readonly sequence: number }>(context, "/api/orchestration/dispatch", {
      method: "POST",
      body: JSON.stringify(command),
    });
    this.#snapshotGeneration += 1;
    this.#snapshotCache = null;
    this.#snapshotInFlight = null;
    return result;
  }

  async runtime(context: AdapterContext): Promise<T3RuntimeState> {
    let value: unknown;
    try {
      value = JSON.parse(await readFile(context.config.adapters.t3.runtimeFile, "utf8")) as unknown;
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") {
        throw new AgentctlError("UNAVAILABLE", "T3 Code is not publishing a server runtime.", {
          path: context.config.adapters.t3.runtimeFile,
        });
      }
      throw new AgentctlError("EXTERNAL_FAILURE", "Could not read the T3 server runtime.", {}, { cause: error });
    }
    if (!isRuntimeState(value)) {
      throw new AgentctlError("EXTERNAL_FAILURE", "T3 published an invalid server runtime descriptor.");
    }
    const url = new URL(value.origin);
    if (url.protocol !== "http:" || !isLoopbackHost(url.hostname)) {
      throw new AgentctlError("CONFIGURATION", "Refusing to send the T3 bearer token to a non-loopback origin.", {
        origin: value.origin,
      });
    }
    if (!processExists(value.pid)) {
      throw new AgentctlError("STALE", "The published T3 server process is no longer running.");
    }
    return value;
  }

  async #request<T>(
    context: AdapterContext,
    path: string,
    init: { readonly method?: string; readonly body?: string } = {},
  ): Promise<T> {
    const startedAt = performance.now();
    const runtime = await this.runtime(context);
    const token = await loadT3Token(context);
    let response: Response;
    try {
      response = await fetch(new URL(path, runtime.origin), {
        method: init.method ?? "GET",
        ...(init.body ? { body: init.body } : {}),
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
          ...(init.body ? { "Content-Type": "application/json" } : {}),
        },
        signal: context.signal,
      });
    } catch (error) {
      logSlowT3Request(context, path, startedAt);
      if (context.signal.aborted) throw new AgentctlError("TIMEOUT", "The T3 request was cancelled.");
      throw new AgentctlError("UNAVAILABLE", "Could not connect to the local T3 server.", {}, { cause: error });
    }
    if (response.status === 401 || response.status === 403) {
      logSlowT3Request(context, path, startedAt);
      throw new AgentctlError("AUTH_REQUIRED", "T3 rejected the agentctl bearer session.", {
        status: response.status,
      });
    }
    if (!response.ok) {
      logSlowT3Request(context, path, startedAt);
      throw new AgentctlError("EXTERNAL_FAILURE", "The T3 orchestration API rejected the request.", {
        status: response.status,
      });
    }
    try {
      const value = await response.json() as T;
      logSlowT3Request(context, path, startedAt);
      return value;
    } catch (error) {
      logSlowT3Request(context, path, startedAt);
      throw new AgentctlError("EXTERNAL_FAILURE", "T3 returned invalid orchestration data.", {}, { cause: error });
    }
  }
}

function logSlowT3Request(context: AdapterContext, path: string, startedAt: number): void {
  const durationMs = performance.now() - startedAt;
  if (durationMs < 250) return;
  context.logger.info("T3 orchestration request completed.", {
    path,
    durationMs: Math.round(durationMs),
  });
}

export async function loadT3Token(context: AdapterContext): Promise<string> {
  const environmentToken = process.env.AGENTCTL_T3_TOKEN?.trim();
  if (environmentToken) return environmentToken;
  let value: AgentctlSecrets;
  try {
    value = JSON.parse(await readFile(context.paths.secretFile, "utf8")) as AgentctlSecrets;
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      throw new AgentctlError("AUTH_REQUIRED", "T3 authorization is not configured for agentctl.", {
        secretFile: context.paths.secretFile,
      });
    }
    throw new AgentctlError("CONFIGURATION", "Could not read agentctl secrets.", {}, { cause: error });
  }
  const token = value.t3BearerToken?.trim();
  if (!token) throw new AgentctlError("AUTH_REQUIRED", "The agentctl T3 bearer token is missing.");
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
