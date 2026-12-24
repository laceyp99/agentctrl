import type { AgentctrlConfig, AgentctrlPaths } from "../config.js";
import { AgentctrlError } from "../core/errors.js";
import { rankSessions, SESSION_SLOT_COUNT } from "../core/ranking.js";
import type { Session } from "../core/session.js";
import { cardIsUnread, INBOX_SECTION, isCardSessionId, sessionFromCard, type Sidebar, type SidebarSection } from "../core/sidebar.js";
import { runWithTimeout } from "../core/timeout.js";
import type { T3Adapter } from "../adapters/t3.js";
import type { Logger } from "../logging.js";
import type { WindowsPlatform } from "../platform/windows.js";
import type { StateStore } from "../state.js";
import { ProjectIconMemory } from "./project-icons.js";

const SLOT_CACHE_MAX_AGE_MS = 5_000;

export interface SlotEntry {
  readonly session: Session;
  /** Icons cut out of the thread's sidebar card; see SidebarCard. */
  readonly projectIcon: string | null;
  readonly providerIcon: string | null;
  /** The thread finished a run since it was last opened in T3; see cardIsUnread. */
  readonly unread: boolean;
}

export interface AggregatedSessions {
  readonly slots: readonly SlotEntry[];
  /** After `refreshSlots`, no more than the slots when they came from the sidebar. */
  readonly all: readonly Session[];
  /** The thread T3 is showing, when it is in a slot. */
  readonly activeSessionId: string | null;
  /** The sidebar section the slots come from; null when they were ranked without a sidebar. */
  readonly section: string | null;
  readonly sections: readonly SidebarSection[];
  /** T3 is hiding its thread list, so these are the threads from before; see Sidebar. */
  readonly stale: boolean;
  readonly refreshedAt: string;
}

/**
 * Fills the four keys from the top of the selected section of T3's sidebar, so in the inbox slot 3
 * is the third ungrouped card the user sees, including threads on remote backends. Without a T3
 * window to read, the keys fall back to this PC's threads ranked by what needs attention.
 */
export class SessionAggregator {
  readonly #adapter: Pick<T3Adapter, "listSessions">;
  readonly #platform: Pick<WindowsPlatform, "readT3Sidebar" | "setT3Section">;
  readonly #stateStore: StateStore;
  readonly #config: AgentctrlConfig;
  readonly #paths: AgentctrlPaths;
  readonly #logger: Logger;
  readonly #projectIcons: ProjectIconMemory;
  #lastResult: { readonly value: AggregatedSessions; readonly completedAt: number } | null = null;
  #savedSlotIds: readonly string[] = [];
  #section = INBOX_SECTION;
  /** The section this bridge expanded in T3, collapsed again when the keys leave it. */
  #expanded: string | null = null;
  readonly #inFlight = new Map<"all" | "slots", Promise<AggregatedSessions>>();

  constructor(options: {
    readonly adapter: Pick<T3Adapter, "listSessions">;
    readonly platform: Pick<WindowsPlatform, "readT3Sidebar" | "setT3Section">;
    readonly stateStore: StateStore;
    readonly config: AgentctrlConfig;
    readonly paths: AgentctrlPaths;
    readonly logger: Logger;
  }) {
    this.#adapter = options.adapter;
    this.#platform = options.platform;
    this.#stateStore = options.stateStore;
    this.#config = options.config;
    this.#paths = options.paths;
    this.#logger = options.logger;
    this.#projectIcons = new ProjectIconMemory(options.paths.iconDir, options.logger);
  }

  /** The four slots and every active thread, with the details T3's server has on this PC's threads. */
  refresh(now = new Date()): Promise<AggregatedSessions> {
    return this.#share("all", () => this.#collectAll(now));
  }

  /**
   * Only the slots, from the sidebar alone. T3's server sends every thread it has on each request,
   * so it is only asked when there is no sidebar to read.
   */
  refreshSlots(now = new Date()): Promise<AggregatedSessions> {
    return this.#share("slots", async () => {
      const sidebar = await this.#readSidebar();
      return sidebar ? this.#fromSidebar(sidebar, [], now) : this.#fromRanking(await this.#rankLocal(now), now);
    });
  }

  async #share(kind: "all" | "slots", collect: () => Promise<AggregatedSessions>): Promise<AggregatedSessions> {
    const running = this.#inFlight.get(kind);
    if (running) return running;
    const request = collect().then((value) => {
      this.#lastResult = { value, completedAt: Date.now() };
      return value;
    }).finally(() => this.#inFlight.delete(kind));
    this.#inFlight.set(kind, request);
    return request;
  }

  async #collectAll(now: Date): Promise<AggregatedSessions> {
    const [ranked, sidebar] = await Promise.all([this.#rankLocal(now), this.#readSidebar()]);
    return sidebar ? this.#fromSidebar(sidebar, ranked, now) : this.#fromRanking(ranked, now);
  }

  /**
   * Shows another sidebar section on the keys. T3 leaves the cards of a collapsed section out of its
   * window, so the section is expanded there first, and collapsed again once the keys leave it.
   */
  async selectSection(id: string): Promise<void> {
    const previous = this.#expanded;
    let expanded: string | null = null;
    if (id !== INBOX_SECTION) {
      const result = await this.#platform.setT3Section(id, true);
      if (!result.found) throw new AgentctrlError("NOT_FOUND", "T3's sidebar does not show this section.", { section: id });
      if (result.changed || previous === id) expanded = id;
    }
    this.#section = id;
    this.#expanded = expanded;
    this.#lastResult = null;
    if (previous !== null && previous !== id) await this.#collapse(previous);
  }

  /** The keys have moved on already, so a section that cannot be collapsed just stays open in T3. */
  async #collapse(id: string): Promise<void> {
    await this.#platform.setT3Section(id, false).catch((error: unknown) => {
      this.#logger.warn("Collapsing a T3 sidebar section failed.", { error: String(error) });
    });
  }

  async #readSidebar(): Promise<(Sidebar & { readonly section: string }) | null> {
    const section = this.#section;
    try {
      const sidebar = await this.#platform.readT3Sidebar(SESSION_SLOT_COUNT, section);
      if (!sidebar) return null;
      if (sidebar.stale || section === INBOX_SECTION || sidebar.sections.some((item) => item.id === section && item.expanded)) {
        return { ...sidebar, section };
      }
      // The user collapsed the section in T3, or it is gone, like Working once nothing runs.
      if (this.#section === section) {
        this.#section = INBOX_SECTION;
        this.#expanded = null;
      }
      const inbox = await this.#platform.readT3Sidebar(SESSION_SLOT_COUNT, INBOX_SECTION);
      return inbox && { ...inbox, section: INBOX_SECTION };
    } catch (error) {
      this.#logger.warn("Reading T3's sidebar failed; ranking this PC's threads instead.", { error: String(error) });
      return null;
    }
  }

  async #rankLocal(now: Date): Promise<readonly Session[]> {
    const [sessions, state] = await Promise.all([
      runWithTimeout(
        (signal) => this.#adapter.listSessions({ config: this.#config, paths: this.#paths, logger: this.#logger, signal }, now),
        this.#config.t3.timeoutMs,
        "T3",
      ),
      this.#stateStore.load(),
    ]);
    return rankSessions(sessions, { previousSlotIds: state.slotIds });
  }

  async #fromSidebar(
    { cards, section, sections, stale }: Sidebar & { readonly section: string },
    ranked: readonly Session[],
    now: Date,
  ): Promise<AggregatedSessions> {
    const projectIcons = await this.#projectIcons.iconsFor(cards);
    const slots = cards.map((card, index): SlotEntry => ({
      session: sessionFromCard(card, ranked),
      projectIcon: projectIcons[index] ?? null,
      providerIcon: card.providerIcon,
      unread: cardIsUnread(card),
    }));
    const unranked = slots.map((entry) => entry.session).filter((session) => !ranked.some((known) => known.id === session.id));
    return {
      slots,
      all: [...unranked, ...ranked],
      activeSessionId: slots[cards.findIndex((card) => card.active)]?.session.id ?? null,
      section,
      sections,
      stale,
      refreshedAt: now.toISOString(),
    };
  }

  /** Saves the ranked slots, which keep the next ranking from reshuffling the keys. */
  async #fromRanking(ranked: readonly Session[], now: Date): Promise<AggregatedSessions> {
    const slots = ranked.slice(0, SESSION_SLOT_COUNT)
      .map((session): SlotEntry => ({ session, projectIcon: null, providerIcon: null, unread: false }));
    const slotIds = slots.map((entry) => entry.session.id);
    if (!equalStrings(slotIds, this.#savedSlotIds)) {
      await this.#stateStore.updateSlots(slotIds).then(() => { this.#savedSlotIds = slotIds; }, (error: unknown) => {
        // The saved slots only steady the ranking, so the keys can do without them.
        this.#logger.warn("Saving the slot assignment failed.", { error: String(error) });
      });
    }
    return { slots, all: ranked, activeSessionId: null, section: null, sections: [], stale: false, refreshedAt: now.toISOString() };
  }

  /** Uses the assignment the keys were last drawn from, so a press opens what the key shows. */
  async getSlot(slot: number): Promise<Session> {
    if (!Number.isInteger(slot) || slot < 1 || slot > SESSION_SLOT_COUNT) {
      throw new AgentctrlError("INVALID_ARGUMENT", "Session slot must be an integer from 1 through 4.", { slot });
    }
    const cached = this.#lastResult;
    const result = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS
      ? cached.value
      : await this.refreshSlots();
    const session = result.slots[slot - 1]?.session;
    if (!session) throw new AgentctrlError("NOT_FOUND", `Session slot ${slot} is empty.`, { slot });
    return session;
  }

  /** Uses the list the keys were last drawn from when it is fresh, so a press does not wait on T3. */
  async find(sessionId: string): Promise<Session> {
    const named = (result: AggregatedSessions) => result.all.find((candidate) => candidate.id === sessionId);
    const cached = this.#lastResult;
    const fresh = cached && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS ? named(cached.value) : undefined;
    // Ids made from cards come from the sidebar; thread ids need the server's list.
    const session = fresh ?? named(await (isCardSessionId(sessionId) ? this.refreshSlots() : this.refresh()));
    if (!session) throw new AgentctrlError("NOT_FOUND", "Session is no longer available.", { sessionId });
    return session;
  }
}

function equalStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}
