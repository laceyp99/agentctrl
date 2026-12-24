import type { AgentctrlErrorCode, AgentctrlErrorDetails } from "./errors.js";

export const PUBLIC_COMMANDS = [
  "focus",
  "launch",
  "new",
  "reasoning",
  "sessions",
  "session-slot",
  "section",
  "workflows",
  "open-session",
  "doctor",
  "authorize",
  "serve",
] as const;

export type PublicCommand = (typeof PUBLIC_COMMANDS)[number];

export interface JsonSuccess<T> {
  readonly ok: true;
  readonly data: T;
  readonly warnings: readonly string[];
}

export interface JsonFailure {
  readonly ok: false;
  readonly error: {
    readonly code: AgentctrlErrorCode;
    readonly message: string;
    readonly details: AgentctrlErrorDetails;
  };
}

export type JsonResult<T> = JsonSuccess<T> | JsonFailure;

export function jsonSuccess<T>(data: T, warnings: readonly string[] = []): JsonSuccess<T> {
  return { ok: true, data, warnings };
}
