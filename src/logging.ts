import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { dirname } from "node:path";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogFields = Readonly<Record<string, unknown>>;

export interface Logger {
  log(level: LogLevel, message: string, fields?: LogFields): void;
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
}

/** Requests at least this long are logged. Routine T3 requests take up to about 700 ms. */
export const SLOW_REQUEST_MS = 1_000;
const MAX_LOG_BYTES = 1024 * 1024;

const SENSITIVE_KEY = /authorization|cookie|credential|password|secret|token/i;
const BEARER_VALUE = /Bearer\s+[A-Za-z0-9._~+\/-]+=*/gi;

export function redact(value: unknown, key = ""): unknown {
  if (SENSITIVE_KEY.test(key)) return "[REDACTED]";
  if (typeof value === "string") return value.replace(BEARER_VALUE, "Bearer [REDACTED]");
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [entryKey, redact(entryValue, entryKey)]),
    );
  }
  return value;
}

export class JsonLineLogger implements Logger {
  readonly #file: string | null;
  readonly #minimum: number;
  readonly #maxBytes: number;
  #writes: Promise<void> = Promise.resolve();

  constructor(options: { readonly file?: string | null; readonly minimumLevel?: LogLevel; readonly maxBytes?: number } = {}) {
    this.#file = options.file ?? null;
    this.#minimum = levelValue(options.minimumLevel ?? "info");
    this.#maxBytes = options.maxBytes ?? MAX_LOG_BYTES;
  }

  log(level: LogLevel, message: string, fields: LogFields = {}): void {
    if (levelValue(level) < this.#minimum) return;
    const line = `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      message: redact(message),
      ...(redact(fields) as Record<string, unknown>),
    })}\n`;
    const file = this.#file;
    // One write at a time, so two lines cannot both move a full log aside.
    if (file) this.#writes = this.#writes.then(() => this.#append(file, line));
  }

  debug(message: string, fields?: LogFields): void { this.log("debug", message, fields); }
  info(message: string, fields?: LogFields): void { this.log("info", message, fields); }
  warn(message: string, fields?: LogFields): void { this.log("warn", message, fields); }
  error(message: string, fields?: LogFields): void { this.log("error", message, fields); }

  /** Resolves when every line logged so far is written. */
  flush(): Promise<void> { return this.#writes; }

  async #append(file: string, line: string): Promise<void> {
    try {
      await mkdir(dirname(file), { recursive: true });
      const size = await stat(file).then((found) => found.size, () => 0);
      // A failed move, such as while an editor holds the file, must not cost the line.
      if (size >= this.#maxBytes) await rename(file, `${file}.old`).catch(() => undefined);
      await appendFile(file, line, "utf8");
    } catch {
      // Logging cannot be allowed to fail a Stream Deck command.
    }
  }
}

function levelValue(level: LogLevel): number {
  return { debug: 10, info: 20, warn: 30, error: 40 }[level];
}

export const nullLogger = new JsonLineLogger();
