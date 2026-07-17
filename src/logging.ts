import { appendFile, mkdir } from "node:fs/promises";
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

  constructor(options: { readonly file?: string | null; readonly minimumLevel?: LogLevel } = {}) {
    this.#file = options.file ?? null;
    this.#minimum = levelValue(options.minimumLevel ?? "info");
  }

  log(level: LogLevel, message: string, fields: LogFields = {}): void {
    if (levelValue(level) < this.#minimum) return;
    const line = `${JSON.stringify({
      timestamp: new Date().toISOString(),
      level,
      message: redact(message),
      ...(redact(fields) as Record<string, unknown>),
    })}\n`;
    if (this.#file) void this.#append(line);
  }

  debug(message: string, fields?: LogFields): void { this.log("debug", message, fields); }
  info(message: string, fields?: LogFields): void { this.log("info", message, fields); }
  warn(message: string, fields?: LogFields): void { this.log("warn", message, fields); }
  error(message: string, fields?: LogFields): void { this.log("error", message, fields); }

  async #append(line: string): Promise<void> {
    if (!this.#file) return;
    try {
      await mkdir(dirname(this.#file), { recursive: true });
      await appendFile(this.#file, line, "utf8");
    } catch {
      // Logging cannot be allowed to fail a Stream Deck command.
    }
  }
}

function levelValue(level: LogLevel): number {
  return { debug: 10, info: 20, warn: 30, error: 40 }[level];
}

export const nullLogger = new JsonLineLogger();
