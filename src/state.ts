import { readFile } from "node:fs/promises";

import { writeJsonAtomic, type AgentctrlPaths } from "./config.js";
import { AgentctrlError } from "./core/errors.js";
import type { Logger } from "./logging.js";

export interface ControllerState {
  readonly schemaVersion: 1;
  readonly slotIds: readonly string[];
  readonly lastSelectedSessionId: string | null;
  readonly updatedAt: string;
}

export function defaultControllerState(now = new Date()): ControllerState {
  return { schemaVersion: 1, slotIds: [], lastSelectedSessionId: null, updatedAt: now.toISOString() };
}

export class StateStore {
  readonly #paths: AgentctrlPaths;
  readonly #logger: Logger;
  #writeQueue = Promise.resolve();

  constructor(paths: AgentctrlPaths, logger: Logger) {
    this.#paths = paths;
    this.#logger = logger;
  }

  async load(): Promise<ControllerState> {
    try {
      const value = JSON.parse(await readFile(this.#paths.stateFile, "utf8")) as unknown;
      return parseControllerState(value);
    } catch (error) {
      if (isNodeError(error) && error.code === "ENOENT") return defaultControllerState();
      if (error instanceof AgentctrlError || error instanceof SyntaxError) {
        this.#logger.warn("Ignoring invalid controller state.", {
          path: this.#paths.stateFile,
          error: error.message,
        });
        return defaultControllerState();
      }
      throw new AgentctrlError("EXTERNAL_FAILURE", "Could not read controller state.", {
        path: this.#paths.stateFile,
      }, { cause: error });
    }
  }

  async update(
    mutation: (current: ControllerState) => Pick<ControllerState, "slotIds" | "lastSelectedSessionId">,
  ): Promise<ControllerState> {
    let result = defaultControllerState();
    this.#writeQueue = this.#writeQueue.then(async () => {
      const next = mutation(await this.load());
      result = {
        schemaVersion: 1,
        slotIds: uniqueStrings(next.slotIds).slice(0, 4),
        lastSelectedSessionId: next.lastSelectedSessionId,
        updatedAt: new Date().toISOString(),
      };
      await writeJsonAtomic(this.#paths.stateFile, result);
    });
    await this.#writeQueue;
    return result;
  }

  recordSelection(sessionId: string): Promise<ControllerState> {
    return this.update((state) => ({ ...state, lastSelectedSessionId: sessionId }));
  }

  updateSlots(slotIds: readonly string[]): Promise<ControllerState> {
    return this.update((state) => ({ ...state, slotIds }));
  }
}

/** Accepts older state files; fields from the multi-harness version are ignored. */
function parseControllerState(value: unknown): ControllerState {
  if (!value || typeof value !== "object") {
    throw new AgentctrlError("CONFIGURATION", "Controller state must be a JSON object.");
  }
  const state = value as Record<string, unknown>;
  if (state.schemaVersion !== 1) {
    throw new AgentctrlError("CONFIGURATION", "Unsupported controller state schema.");
  }
  if (!isStringArray(state.slotIds)) {
    throw new AgentctrlError("CONFIGURATION", "Controller state contains invalid session identifiers.");
  }
  return {
    schemaVersion: 1,
    slotIds: uniqueStrings(state.slotIds).slice(0, 4),
    lastSelectedSessionId: typeof state.lastSelectedSessionId === "string" ? state.lastSelectedSessionId : null,
    updatedAt: typeof state.updatedAt === "string" ? state.updatedAt : new Date(0).toISOString(),
  };
}

function uniqueStrings(values: readonly string[]): readonly string[] {
  return [...new Set(values.filter((value) => value.trim().length > 0))];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
