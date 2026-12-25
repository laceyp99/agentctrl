import type { Session, SessionState } from "./session.js";

/** One thread card in T3's sidebar, top to bottom, as the window helper reads it. */
export interface SidebarCard {
  readonly title: string;
  readonly project: string;
  /** The backend the thread runs on, as the card shows it: this PC's name, or a remote such as `dev-vm`. */
  readonly environment: string;
  /** The status word T3 puts on busy or finished cards, such as `Working` or `Done`. */
  readonly status: string | null;
  readonly pinned: boolean;
  /** T3 is showing this thread. */
  readonly active: boolean;
  /** The card's project icon, cut out of the card as a 52-pixel transparent PNG, base64. */
  readonly projectIcon: string | null;
  /** The card's provider icon, as a 34-pixel transparent PNG, base64. */
  readonly providerIcon: string | null;
}

/** A part of T3's sidebar the keys can show: the inbox, Working, or one of the user's thread groups. */
export interface SidebarSection {
  /** `inbox`, `working`, or `group:<name>`. */
  readonly id: string;
  readonly name: string;
  /** How many threads T3 says it holds, also while it is collapsed. */
  readonly count: number;
  readonly expanded: boolean;
}

export const INBOX_SECTION = "inbox";

export interface Sidebar {
  /** T3 is not showing its thread list, as on the Workflows page, so this is the last one read. */
  readonly stale: boolean;
  readonly sections: readonly SidebarSection[];
  /** The first cards of the section that was asked for; none while it is collapsed. */
  readonly cards: readonly SidebarCard[];
}

interface CardState {
  readonly state: SessionState;
  readonly reason: string | null;
  readonly actionable: boolean;
}

// T3's sidebar labels. "Waiting" means the thread waits on its own subagents or background
// tasks, so it is still busy rather than waiting on the user.
const CARD_STATES: Readonly<Record<string, CardState>> = {
  "working": { state: "running", reason: null, actionable: false },
  "goal": { state: "running", reason: null, actionable: false },
  "setting up": { state: "running", reason: null, actionable: false },
  "connecting": { state: "running", reason: null, actionable: false },
  "reconnecting": { state: "running", reason: null, actionable: false },
  "waiting": { state: "running", reason: "background-tasks", actionable: false },
  "approval": { state: "waiting", reason: "needs-approval", actionable: true },
  "input": { state: "waiting", reason: "needs-input", actionable: true },
  "needs you": { state: "waiting", reason: "needs-input", actionable: true },
  "request": { state: "waiting", reason: "guest-request", actionable: true },
  "limited": { state: "blocked", reason: "usage-limit", actionable: true },
  "failed": { state: "failed", reason: "error", actionable: true },
  "done": { state: "completed", reason: null, actionable: false },
};

const IDLE: CardState = { state: "idle", reason: null, actionable: false };

/**
 * T3 labels a card Done only while its latest run finished after the thread was last
 * opened, so the label means the result has not been seen yet.
 */
export function cardIsUnread(card: Pick<SidebarCard, "status">): boolean {
  return card.status?.toLowerCase() === "done";
}

/**
 * The session a card stands for. Threads found in `local` come back with everything T3's server
 * knows. Other threads, such as those on a remote backend, are only known from the card, so they
 * have no provider or folder and an id made from what the card shows.
 */
export function sessionFromCard(card: SidebarCard, local: readonly Session[]): Session {
  const known = local.find((session) => session.title === card.title && session.project === card.project
    && (session.environment === null || session.environment === card.environment));
  if (known) return { ...known, environment: card.environment };
  const status = CARD_STATES[card.status?.toLowerCase() ?? ""] ?? IDLE;
  return {
    id: cardSessionId(card),
    provider: "",
    title: card.title,
    project: card.project,
    repository: null,
    environment: card.environment,
    worktreePath: null,
    workspaceRoot: null,
    state: status.state,
    reason: status.reason,
    actionable: status.actionable,
    pinned: card.pinned,
    updatedAt: "",
  };
}

export function cardSessionId(card: Pick<SidebarCard, "environment" | "project" | "title">): string {
  return `card:${card.environment}/${card.project}/${card.title}`;
}

export function isCardSessionId(id: string): boolean {
  return id.startsWith("card:");
}
