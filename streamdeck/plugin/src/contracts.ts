export interface SessionRecord {
  readonly id: string;
  readonly provider: string;
  readonly title: string;
  readonly project: string;
  /** The backend named on the thread's sidebar card, such as `dev-vm`. */
  readonly environment: string | null;
  readonly state: string;
  readonly reason: string | null;
  readonly pinned: boolean;
}

/** A part of T3's sidebar the keys can show: the inbox, Working, or one of the user's thread groups. */
export interface SectionRecord {
  readonly id: string;
  readonly name: string;
  readonly count: number;
}

export interface SessionsResult {
  /** The section the slots come from; null while T3 has no window to read. */
  readonly section: string | null;
  /** Every section to choose from, inbox first. */
  readonly sections: readonly SectionRecord[];
  /** T3 is hiding its thread list, as on its Workflows page, so everything here is from before. */
  readonly stale: boolean;
  /** The thread T3's window is showing, when it is one of the listed sessions. */
  readonly activeSessionId: string | null;
  readonly slots: readonly {
    readonly slot: number;
    readonly session: SessionRecord;
    /** The thread finished a run since it was last opened in T3. */
    readonly unread?: boolean;
    /** With `--images`: the card's icons as transparent base64 PNGs, 52 and 34 pixels square. */
    readonly projectIcon?: string | null;
    readonly providerIcon?: string | null;
  }[];
}

export interface ReasoningResult {
  readonly model: string | null;
  readonly display: string;
  readonly effective: string | null;
  /** The current model's levels in picker order, once T3's picker has been opened for it. */
  readonly levels: readonly string[] | null;
  readonly defaultLevel: string | null;
  readonly outcome: "applied" | "unchanged" | "rejected";
  readonly message: string;
}
