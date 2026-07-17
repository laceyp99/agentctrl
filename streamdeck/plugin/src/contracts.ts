export interface SessionRecord {
  readonly id: string;
  readonly harness: string;
  readonly provider: string | null;
  readonly title: string;
  readonly repository: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly reasoning: string | null;
  readonly confidence: string;
}

export interface SessionsResult {
  readonly slots: readonly {
    readonly slot: number;
    readonly pinned: boolean;
    readonly session: SessionRecord;
  }[];
  readonly failures: readonly { readonly harness: string; readonly message: string }[];
}

export interface ReasoningResult {
  readonly display: string;
  readonly effective: string | null;
  readonly outcome: "applied" | "clamped" | "rejected";
  readonly message: string;
}
