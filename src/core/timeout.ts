import { AgentctrlError } from "./errors.js";

/** Runs an operation with an abort signal and fails with TIMEOUT when it takes too long. */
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
      reject(new AgentctrlError("TIMEOUT", `${label} did not respond within ${timeoutMs}ms.`, { label, timeoutMs }));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(controller.signal), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
