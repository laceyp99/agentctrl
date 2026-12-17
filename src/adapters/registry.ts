import { AgentctlError, toAgentctlError } from "../core/errors.js";
import type { HarnessId } from "../core/session.js";
import type { Logger } from "../logging.js";
import type { AdapterCollection, AdapterContext, AdapterFailure, HarnessAdapter } from "./types.js";

export class AdapterRegistry {
  readonly #adapters = new Map<HarnessId, HarnessAdapter>();

  constructor(adapters: readonly HarnessAdapter[] = []) {
    for (const adapter of adapters) this.register(adapter);
  }

  register(adapter: HarnessAdapter): void {
    if (this.#adapters.has(adapter.id)) {
      throw new AgentctlError("CONFIGURATION", `Adapter '${adapter.id}' is already registered.`);
    }
    this.#adapters.set(adapter.id, adapter);
  }

  get(id: HarnessId): HarnessAdapter {
    const adapter = this.#adapters.get(id);
    if (!adapter) throw new AgentctlError("NOT_FOUND", `Adapter '${id}' is not registered.`, { harness: id });
    return adapter;
  }

  list(): readonly HarnessAdapter[] {
    return [...this.#adapters.values()];
  }

  async collectSessions(baseContext: Omit<AdapterContext, "signal">): Promise<AdapterCollection> {
    const results = await Promise.all(this.list().map(async (adapter) => {
      const startedAt = performance.now();
      try {
        const sessions = await runWithTimeout(
          (signal) => adapter.listSessions({ ...baseContext, signal }),
          adapter.id === "t3"
            ? baseContext.config.adapters.t3.timeoutMs
            : baseContext.config.adapterTimeoutMs,
          adapter.id,
        );
        logSlowCollection(baseContext.logger, adapter.id, performance.now() - startedAt, sessions.length);
        return { sessions, failure: null };
      } catch (error) {
        logSlowCollection(baseContext.logger, adapter.id, performance.now() - startedAt, 0);
        return { sessions: [], failure: adapterFailure(adapter.id, error, baseContext.logger) };
      }
    }));
    return {
      sessions: results.flatMap((result) => result.sessions),
      failures: results.flatMap((result) => result.failure ? [result.failure] : []),
    };
  }
}

function logSlowCollection(logger: Logger, harness: HarnessId, durationMs: number, sessionCount: number): void {
  if (durationMs < 250) return;
  logger.info("Adapter session collection completed.", {
    harness,
    durationMs: Math.round(durationMs),
    sessionCount,
  });
}

export async function runWithTimeout<T>(
  operation: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new AgentctlError("TIMEOUT", `${label} did not respond within ${timeoutMs}ms.`, {
        label,
        timeoutMs,
      }));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function adapterFailure(harness: HarnessId, error: unknown, logger: Logger): AdapterFailure {
  const normalized = toAgentctlError(error);
  logger.warn("Adapter operation failed.", {
    harness,
    code: normalized.code,
    error: normalized.message,
  });
  return { harness, code: normalized.code, message: normalized.message };
}
