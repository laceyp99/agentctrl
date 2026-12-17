export interface SessionRecord {
  readonly id: string;
  readonly provider: string;
  readonly title: string;
  readonly project: string;
  readonly state: string;
  readonly reason: string | null;
  readonly pinned: boolean;
}

export interface SessionsResult {
  readonly slots: readonly {
    readonly slot: number;
    readonly session: SessionRecord;
  }[];
}

export interface ReasoningResult {
  readonly display: string;
  readonly effective: string | null;
  readonly outcome: "applied" | "unchanged" | "rejected";
  readonly message: string;
}
