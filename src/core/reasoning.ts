export const REASONING_LEVELS = ["low", "medium", "high", "xhigh"] as const;
export type ReasoningLevel = (typeof REASONING_LEVELS)[number];
export type ReasoningDirection = "up" | "down";
export type ExecutionMode = "standard";

export const DEFAULT_REASONING_LEVEL: ReasoningLevel = "medium";
export const OPENAI_EXECUTION_MODE: ExecutionMode = "standard";
export const FAST_MODE_ALLOWED = false;

export interface ProviderOptionSelection {
  readonly id: string;
  readonly value: string | boolean;
}

export interface ReasoningResult {
  readonly requested: ReasoningLevel;
  readonly display: string;
  readonly executionMode: ExecutionMode;
  readonly fastModeAllowed: false;
  readonly effective: ReasoningLevel | null;
  readonly supported: readonly ReasoningLevel[];
  readonly verified: boolean;
  readonly outcome: "applied" | "clamped" | "rejected";
  readonly message: string;
}

const REASONING_DISPLAY: Record<ReasoningLevel, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "XHigh",
};

export function isReasoningLevel(value: string): value is ReasoningLevel {
  return (REASONING_LEVELS as readonly string[]).includes(value);
}

export function stepReasoning(
  current: ReasoningLevel | null | undefined,
  direction: ReasoningDirection,
): ReasoningLevel {
  const start = current ?? DEFAULT_REASONING_LEVEL;
  const index = REASONING_LEVELS.indexOf(start);
  const delta = direction === "up" ? 1 : -1;
  const nextIndex = Math.min(REASONING_LEVELS.length - 1, Math.max(0, index + delta));
  return REASONING_LEVELS[nextIndex] ?? DEFAULT_REASONING_LEVEL;
}

export function dialPressReasoningRequest(): ReasoningLevel {
  return DEFAULT_REASONING_LEVEL;
}

export function finalizeReasoningResult(input: {
  readonly requested: ReasoningLevel;
  readonly supported: readonly ReasoningLevel[];
  readonly effective?: ReasoningLevel | null;
  readonly verified?: boolean;
}): ReasoningResult {
  const effective = input.effective ?? null;
  const verified = input.verified === true;
  const supported = [...input.supported];

  if (!supported.includes(input.requested) && effective === null) {
    return {
      requested: input.requested,
      display: REASONING_DISPLAY[input.requested],
      executionMode: OPENAI_EXECUTION_MODE,
      fastModeAllowed: false,
      effective,
      supported,
      verified: false,
      outcome: "rejected",
      message: `${REASONING_DISPLAY[input.requested]} is not supported by the active adapter.`,
    };
  }

  if (effective !== input.requested) {
    return {
      requested: input.requested,
      display: REASONING_DISPLAY[input.requested],
      executionMode: OPENAI_EXECUTION_MODE,
      fastModeAllowed: false,
      effective,
      supported,
      verified,
      outcome: effective === null ? "rejected" : "clamped",
      message:
        effective === null
          ? "The adapter did not report an effective reasoning level."
          : `Requested ${REASONING_DISPLAY[input.requested]}; adapter applied ${REASONING_DISPLAY[effective]}.`,
    };
  }

  return {
    requested: input.requested,
    display: REASONING_DISPLAY[input.requested],
    executionMode: OPENAI_EXECUTION_MODE,
    fastModeAllowed: false,
    effective,
    supported,
    verified,
    outcome: "applied",
    message: `${REASONING_DISPLAY[input.requested]} reasoning applied.`,
  };
}

export function enforceStandardExecutionOptions(
  options: readonly ProviderOptionSelection[] | undefined,
): readonly ProviderOptionSelection[] {
  const retained = (options ?? []).filter(
    (option) => option.id !== "serviceTier" && option.id !== "fastMode",
  );
  return [...retained, { id: "serviceTier", value: "default" }];
}
