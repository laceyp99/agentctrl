import { AgentctrlError } from "../core/errors.js";
import type { ComposerReasoning } from "../core/reasoning.js";
import type { Sidebar, SidebarCard, SidebarSection } from "../core/sidebar.js";

export interface OpenThreadResult {
  readonly opened: boolean;
  readonly reason: "no-window" | "not-in-sidebar" | "ambiguous" | null;
}

export interface SectionChange {
  readonly found: boolean;
  /** False when the section already was as asked. */
  readonly changed: boolean;
}

export interface OpenWorkflowsResult {
  readonly opened: boolean;
  readonly reason: "no-window" | "no-palette" | "not-listed" | null;
}

/** An absolute level, a number of steps up or down, or the model's default level. */
export type ReasoningTarget =
  | { readonly level: string }
  | { readonly delta: number }
  | { readonly default: true };

export interface ComposerChange {
  readonly before: ComposerReasoning;
  readonly after: ComposerReasoning | null;
}

/** Sends requests to the long-running T3 window helper (see UiHost). */
export interface WindowRequester {
  request(operation: string, fields?: Readonly<Record<string, unknown>>): Promise<unknown>;
  warm(): void;
  dispose(): void;
}

export interface WindowsPlatform {
  focusT3(shortcut?: string): Promise<boolean>;
  /** Opens the thread with this title under any of the names T3 can show for its project. */
  openT3Thread(title: string, projects: readonly string[]): Promise<OpenThreadResult>;
  readT3Reasoning(): Promise<ComposerReasoning | null>;
  /** T3's sidebar sections and the first cards of one of them, or null without a T3 window. */
  readT3Sidebar(count: number, section: string): Promise<Sidebar | null>;
  /** Expands or collapses a sidebar section in T3. */
  setT3Section(section: string, expanded: boolean): Promise<SectionChange>;
  /** Opens T3's Workflows page through its command palette. */
  openT3Workflows(): Promise<OpenWorkflowsResult>;
  setT3Reasoning(target: ReasoningTarget): Promise<ComposerChange | null>;
  /**
   * Presses `keys` (SendKeys syntax) `count` times in T3 and reads the level back, waiting briefly
   * for `expected`. Null without a T3 composer.
   */
  stepT3Reasoning(keys: string, count: number, expected: string): Promise<ComposerChange | null>;
  /** Starts the window helper and finds the composer before the first key press needs them. */
  warm(): void;
  dispose(): void;
}

export class NativeWindowsPlatform implements WindowsPlatform {
  readonly #host: WindowRequester;

  constructor(host: WindowRequester) {
    this.#host = host;
  }

  async focusT3(shortcut?: string): Promise<boolean> {
    return await this.#host.request("focus", shortcut ? { shortcut } : {}) === true;
  }

  async openT3Thread(title: string, projects: readonly string[]): Promise<OpenThreadResult> {
    const value = await this.#host.request("open", { title, projects });
    if (!isOpenThreadResult(value)) {
      throw new AgentctrlError("EXTERNAL_FAILURE", "The T3 sidebar helper returned an unexpected result.");
    }
    return { opened: value.opened, reason: value.reason ?? null };
  }

  async readT3Reasoning(): Promise<ComposerReasoning | null> {
    const value = await this.#host.request("read-reasoning");
    if (value === null) return null;
    if (!isComposerReasoning(value)) throw unexpectedComposer();
    return value;
  }

  async readT3Sidebar(count: number, section: string): Promise<Sidebar | null> {
    const value = await this.#host.request("sidebar", { count, section, images: true });
    if (value === null) return null;
    const { cards, sections, stale } = (value ?? {}) as { readonly stale?: unknown; readonly cards?: unknown; readonly sections?: unknown };
    if (typeof stale !== "boolean" || !Array.isArray(cards) || !cards.every(isSidebarCard) || !Array.isArray(sections) || !sections.every(isSidebarSection)) {
      throw new AgentctrlError("EXTERNAL_FAILURE", "The T3 sidebar helper returned unexpected cards.");
    }
    return { stale, sections, cards };
  }

  async setT3Section(section: string, expanded: boolean): Promise<SectionChange> {
    const value = await this.#host.request("section", { section, expanded }) as Partial<SectionChange> | null;
    if (typeof value?.found !== "boolean" || typeof value.changed !== "boolean") {
      throw new AgentctrlError("EXTERNAL_FAILURE", "The T3 sidebar helper returned an unexpected section result.");
    }
    return { found: value.found, changed: value.changed };
  }

  async openT3Workflows(): Promise<OpenWorkflowsResult> {
    const value = await this.#host.request("open-workflows") as Partial<OpenWorkflowsResult> | null;
    if (typeof value?.opened !== "boolean") {
      throw new AgentctrlError("EXTERNAL_FAILURE", "The T3 window helper returned an unexpected Workflows result.");
    }
    return { opened: value.opened, reason: value.reason ?? null };
  }

  async setT3Reasoning(target: ReasoningTarget): Promise<ComposerChange | null> {
    return composerChange(await this.#host.request("set-reasoning", target));
  }

  async stepT3Reasoning(keys: string, count: number, expected: string): Promise<ComposerChange | null> {
    return composerChange(await this.#host.request("step-reasoning", { keys, count, expected }));
  }

  warm(): void {
    this.#host.warm();
  }

  dispose(): void {
    this.#host.dispose();
  }
}

function unexpectedComposer(): AgentctrlError {
  return new AgentctrlError("EXTERNAL_FAILURE", "T3 returned an unexpected composer reasoning state.");
}

function isOpenThreadResult(value: unknown): value is { readonly opened: boolean; readonly reason: OpenThreadResult["reason"] } {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.opened === "boolean"
    && (item.reason === null || ["no-window", "not-in-sidebar", "ambiguous"].includes(String(item.reason)));
}

function isSidebarCard(value: unknown): value is SidebarCard {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.title === "string"
    && typeof item.project === "string"
    && typeof item.environment === "string"
    && (item.status === null || typeof item.status === "string")
    && typeof item.pinned === "boolean"
    && typeof item.active === "boolean"
    && (item.projectIcon === null || typeof item.projectIcon === "string")
    && (item.providerIcon === null || typeof item.providerIcon === "string");
}

function isSidebarSection(value: unknown): value is SidebarSection {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.id === "string"
    && typeof item.name === "string"
    && typeof item.count === "number"
    && typeof item.expanded === "boolean";
}

function composerChange(value: unknown): ComposerChange | null {
  if (value === null) return null;
  const change = value as Partial<ComposerChange>;
  if (!isComposerReasoning(change.before) || !(change.after === null || isComposerReasoning(change.after))) {
    throw unexpectedComposer();
  }
  return { before: change.before, after: change.after };
}

function isComposerReasoning(value: unknown): value is ComposerReasoning {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.model === "string"
    && (item.level === null || typeof item.level === "string")
    && (item.levels === null || (Array.isArray(item.levels) && item.levels.every((level) => typeof level === "string")))
    && (item.defaultLevel === null || typeof item.defaultLevel === "string")
    && (item.fastMode === null || item.fastMode === "standard" || item.fastMode === "fast");
}
