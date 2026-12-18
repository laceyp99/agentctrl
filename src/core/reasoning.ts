export const REASONING_ACTIONS = ["get", "set", "up", "down", "press"] as const;
export type ReasoningAction = (typeof REASONING_ACTIONS)[number];

/** What T3's composer model picker shows, read back after any change. */
export interface ComposerReasoning {
  readonly model: string;
  /** The level label T3 shows, such as `Medium` or `Extra High`; null when the model has none. */
  readonly level: string | null;
  /** Every level the current model offers, in picker order. Known once the picker has been opened for this model. */
  readonly levels: readonly string[] | null;
  /** The level T3 marks as the model's default, known together with `levels`. */
  readonly defaultLevel: string | null;
  readonly fastMode: "standard" | "fast" | null;
}

export interface ReasoningResult {
  readonly action: ReasoningAction;
  readonly model: string | null;
  readonly effective: string | null;
  readonly display: string;
  readonly levels: readonly string[] | null;
  readonly defaultLevel: string | null;
  readonly fastMode: "standard" | "fast" | null;
  readonly outcome: "applied" | "unchanged" | "rejected";
  readonly message: string;
}

export function isReasoningAction(value: string): value is ReasoningAction {
  return (REASONING_ACTIONS as readonly string[]).includes(value);
}

export function reasoningResult(
  action: ReasoningAction,
  before: ComposerReasoning | null,
  after: ComposerReasoning | null,
): ReasoningResult {
  if (!after) {
    return {
      action,
      model: null,
      effective: null,
      display: "Unknown",
      levels: null,
      defaultLevel: null,
      fastMode: null,
      outcome: "rejected",
      message: "No T3 composer model picker is visible.",
    };
  }
  if (after.level === null) {
    return {
      action,
      model: after.model,
      effective: null,
      display: "N/A",
      levels: after.levels,
      defaultLevel: after.defaultLevel,
      fastMode: after.fastMode,
      outcome: "rejected",
      message: `${after.model} has no reasoning levels.`,
    };
  }
  const changed = action !== "get" && before?.level !== after.level;
  return {
    action,
    model: after.model,
    effective: after.level,
    display: after.level,
    levels: after.levels,
    defaultLevel: after.defaultLevel,
    fastMode: after.fastMode,
    outcome: action === "get" || changed ? "applied" : "unchanged",
    message: changed
      ? `${after.model} reasoning is now ${after.level}.`
      : `${after.model} reasoning is ${after.level}.`,
  };
}
