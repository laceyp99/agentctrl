import { readFile } from "node:fs/promises";

import { writeJsonAtomic, type AgentctlPaths } from "./config.js";
import { AgentctlError } from "./core/errors.js";
import type { HarnessId } from "./core/session.js";
import type { Logger } from "./logging.js";

export interface ControllerState {
  readonly schemaVersion: 1;
  readonly pinnedSessionIds: readonly string[];
  readonly slotIds: readonly string[];
  readonly lastSelectedSessionId: string | null;
  readonly focusedHarness: HarnessId | null;
  readonly updatedAt: string;
}

export function defaultControllerState(now = new Date()): ControllerState {
  return {
    schemaVersion: 1,
    pinnedSessionIds: [],
    slotIds: [],
    lastSelectedSessionId: null,
    focusedHarness: null,
    updatedAt: now.toISOString(),
  };
}

export class StateStore {
  readonly #paths: AgentctlPaths;
  readonly #logger: Logger;
  #writeQueue = Promise.resolve();

  constructor(paths: AgentctlPaths, logger: Logger) {
    this.#paths = paths;
    this.#logger = logger;
  }

  async load(): Promise<ControllerState> {
    try {
      const value = JSON.parse(await readFile(this.#paths.stateFile, "utf8")) as unknown;
      return parseControllerState(value);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return defaultControllerState();
      if (error instanceof AgentctlError || error instanceof SyntaxError) {
        this.#logger.warn("Ignoring invalid controller state.", {
          path: this.#paths.stateFile,
          error: error.message,
        });
        return defaultControllerState();
      }
      throw new AgentctlError("EXTERNAL_FAILURE", "Could not read controller state.", {
        path: this.#paths.stateFile,
      }, { cause: error });
    }
  }

  async update(
    mutation: (current: ControllerState) => Omit<ControllerState, "schemaVersion" | "updatedAt">,
  ): Promise<ControllerState> {
    let result = defaultControllerState();
    this.#writeQueue = this.#writeQueue.then(async () => {
      const current = await this.load();
      const next = mutation(current);
      result = {
        schemaVersion: 1,
        pinnedSessionIds: uniqueStrings(next.pinnedSessionIds),
        slotIds: uniqueStrings(next.slotIds).slice(0, 4),
        lastSelectedSessionId: next.lastSelectedSessionId,
        focusedHarness: next.focusedHarness,
        updatedAt: new Date().toISOString(),
      };
      await writeJsonAtomic(this.#paths.stateFile, result);
    });
    await this.#writeQueue;
    return result;
  }

  pin(sessionId: string): Promise<ControllerState> {
    return this.update((state) => ({
      ...state,
      pinnedSessionIds: [...state.pinnedSessionIds, sessionId],
    }));
  }

  unpin(sessionId: string): Promise<ControllerState> {
    return this.update((state) => ({
      ...state,
      pinnedSessionIds: state.pinnedSessionIds.filter((id) => id !== sessionId),
    }));
  }

  recordSelection(sessionId: string, harness: HarnessId): Promise<ControllerState> {
    return this.update((state) => ({
      ...state,
      lastSelectedSessionId: sessionId,
      focusedHarness: harness,
    }));
  }

  recordFocusedHarness(harness: HarnessId): Promise<ControllerState> {
    return this.update((state) => ({ ...state, focusedHarness: harness }));
  }

  updateSlots(slotIds: readonly string[]): Promise<ControllerState> {
    return this.update((state) => ({ ...state, slotIds }));
  }
}

function parseControllerState(value: unknown): ControllerState {
  if (!value || typeof value !== "object") {
    throw new AgentctlError("CONFIGURATION", "Controller state must be a JSON object.");
  }
  const state = value as Record<string, unknown>;
  if (state.schemaVersion !== 1) {
    throw new AgentctlError("CONFIGURATION", "Unsupported controller state schema.");
  }
  if (!isStringArray(state.pinnedSessionIds) || !isStringArray(state.slotIds)) {
    throw new AgentctlError("CONFIGURATION", "Controller state contains invalid session identifiers.");
  }
  const lastSelectedSessionId = typeof state.lastSelectedSessionId === "string"
    ? state.lastSelectedSessionId
    : null;
  const focusedHarness = isHarnessId(state.focusedHarness) ? state.focusedHarness : null;
  return {
    schemaVersion: 1,
    pinnedSessionIds: uniqueStrings(state.pinnedSessionIds),
    slotIds: uniqueStrings(state.slotIds).slice(0, 4),
    lastSelectedSessionId,
    focusedHarness,
    updatedAt: typeof state.updatedAt === "string" ? state.updatedAt : new Date(0).toISOString(),
  };
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isHarnessId(value: unknown): value is HarnessId {
  return ["pi", "t3", "claude", "codex"].includes(String(value));
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
