export const EXIT_CODES = {
  success: 0,
  invalidArgument: 2,
  notFound: 3,
  unsupported: 4,
  unavailable: 5,
  authRequired: 6,
  timeout: 7,
  externalFailure: 8,
  configuration: 9,
  internal: 10,
} as const;

export type AgentctrlErrorCode =
  | "INVALID_ARGUMENT"
  | "NOT_FOUND"
  | "UNSUPPORTED"
  | "UNAVAILABLE"
  | "AMBIGUOUS"
  | "AUTH_REQUIRED"
  | "TIMEOUT"
  | "EXTERNAL_FAILURE"
  | "CONFIGURATION"
  | "STALE"
  | "INTERNAL";

const ERROR_EXIT_CODES: Record<AgentctrlErrorCode, number> = {
  INVALID_ARGUMENT: EXIT_CODES.invalidArgument,
  NOT_FOUND: EXIT_CODES.notFound,
  UNSUPPORTED: EXIT_CODES.unsupported,
  UNAVAILABLE: EXIT_CODES.unavailable,
  AMBIGUOUS: EXIT_CODES.invalidArgument,
  AUTH_REQUIRED: EXIT_CODES.authRequired,
  TIMEOUT: EXIT_CODES.timeout,
  EXTERNAL_FAILURE: EXIT_CODES.externalFailure,
  CONFIGURATION: EXIT_CODES.configuration,
  STALE: EXIT_CODES.unavailable,
  INTERNAL: EXIT_CODES.internal,
};

export interface AgentctrlErrorDetails {
  readonly [key: string]: unknown;
}

export class AgentctrlError extends Error {
  readonly code: AgentctrlErrorCode;
  readonly exitCode: number;
  readonly details: AgentctrlErrorDetails;

  constructor(
    code: AgentctrlErrorCode,
    message: string,
    details: AgentctrlErrorDetails = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "AgentctrlError";
    this.code = code;
    this.exitCode = ERROR_EXIT_CODES[code];
    this.details = details;
  }
}

export function toAgentctrlError(error: unknown): AgentctrlError {
  if (error instanceof AgentctrlError) return error;
  if (error instanceof Error) {
    return new AgentctrlError("INTERNAL", error.message, {}, { cause: error });
  }
  return new AgentctrlError("INTERNAL", "An unknown error occurred.", { value: String(error) });
}
