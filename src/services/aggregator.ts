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
  /** The section a selection in progress is about to show. */
  #selecting: string | null = null;
  /** Sections this bridge expanded in T3. Each stays here until T3 confirms it is collapsed again. */
  readonly #expanded = new Set<string>();
  readonly #inFlight = new Map<string, Promise<AggregatedSessions>>();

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
    // A read of the section the keys just left must not answer for the new one.
    const key = `${kind} ${this.#section}`;
    const running = this.#inFlight.get(key);
    if (running) return running;
    const request = collect().then((value) => {
      if (value.section === null || value.section === this.#section) this.#lastResult = { value, completedAt: Date.now() };
      return value;
    }).finally(() => this.#inFlight.delete(key));
    this.#inFlight.set(key, request);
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
    if (id !== INBOX_SECTION) {
      const wasCollapsed = this.#lastResult?.value.sections.some((item) => item.id === id && !item.expanded) ?? false;
      this.#selecting = id;
      try {
        const result = await this.#platform.setT3Section(id, true);
        if (!result.found) throw new AgentctrlError("NOT_FOUND", "T3's sidebar does not show this section.", { section: id });
        if (result.changed) this.#expanded.add(id);
      } catch (error) {
        // T3 may have expanded it before the request failed.
        if (wasCollapsed) this.#expanded.add(id);
        throw error;
      } finally {
        this.#selecting = null;
      }
    }
    this.#section = id;
    for (const left of this.#leftOpen()) await this.#collapse(left);
  }

  #leftOpen(): string[] {
    return [...this.#expanded].filter((id) => id !== this.#section && id !== this.#selecting);
  }

  /** While T3 hides its list or does not answer, the section stays open until a later sidebar read. */
  async #collapse(id: string): Promise<void> {
    try {
      if ((await this.#platform.setT3Section(id, false)).found) this.#expanded.delete(id);
    } catch (error) {
      this.#logger.warn("Collapsing a T3 sidebar section failed.", { error: String(error) });
    }
  }

  /** Catches up on sections that could not be collapsed when the keys left them. */
  async #tidy(sections: readonly SidebarSection[]): Promise<void> {
    for (const { id, expanded } of sections) if (!expanded) this.#expanded.delete(id);
    for (const id of this.#leftOpen()) {
      if (sections.some((item) => item.id === id)) await this.#collapse(id);
    }
  }

  async #readSidebar(): Promise<(Sidebar & { readonly section: string }) | null> {
    const section = this.#section;
    const read = (id: string) => this.#platform.readT3Sidebar(SESSION_SLOT_COUNT, id);
    const shows = (sidebar: Sidebar) => sidebar.stale || section === INBOX_SECTION
      || sidebar.sections.some((item) => item.id === section && item.expanded);
    try {
      let sidebar = await read(section);
      // T3 can leave a section out for a moment while it redraws, so one miss is not enough.
      if (sidebar && !shows(sidebar)) sidebar = await read(section);
      if (!sidebar) return null;
      if (!sidebar.stale) await this.#tidy(sidebar.sections);
      if (shows(sidebar)) return { ...sidebar, section };
      // The user collapsed the section in T3, or it is gone, like Working once nothing runs.
      if (this.#section === section) this.#section = INBOX_SECTION;
      const inbox = await read(INBOX_SECTION);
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
    const current = cached && (cached.value.section === null || cached.value.section === this.#section);
    const result = current && Date.now() - cached.completedAt <= SLOT_CACHE_MAX_AGE_MS
      ? cached.value
      : await this.refreshSlots();
    const session = result.slots[slot - 1]?.session;
    if (!session) throw new AgentctrlError("NOT_FOUND", `Session slot ${slot} is empty.`, { slot });
    return session;
  }

  /**
   * Uses the list the keys were last drawn from when it is fresh, so a press does not wait on T3. Just
   * after a section change that is still the old section's list, as the keys are.
   */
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
