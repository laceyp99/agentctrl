import type { AgentctlErrorCode, AgentctlErrorDetails } from "./errors.js";

export const PUBLIC_COMMANDS = [
  "focus",
  "launch",
  "new",
  "reasoning",
  "execution-mode",
  "sessions",
  "session-slot",
  "open-session",
  "workspace",
  "pin",
  "unpin",
  "doctor",
  "authorize",
  "install",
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
    readonly code: AgentctlErrorCode;
    readonly message: string;
    readonly details: AgentctlErrorDetails;
  };
}

export type JsonResult<T> = JsonSuccess<T> | JsonFailure;

export function jsonSuccess<T>(data: T, warnings: readonly string[] = []): JsonSuccess<T> {
  return { ok: true, data, warnings };
}
