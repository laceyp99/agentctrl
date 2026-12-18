import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface ModelLevels {
  readonly levels: readonly string[];
  readonly defaultLevel: string | null;
}

/** SendKeys strings for the keys bound to T3's step commands. */
export interface EffortKeys {
  readonly up: string;
  readonly down: string;
}

/** What agentctrl reads from T3's own files, next to its server-runtime.json. */
export interface T3LocalFiles {
  modelLevels(model: string): Promise<ModelLevels | null>;
  effortKeys(): Promise<EffortKeys | null>;
}

const MAX_AGE_MS = 10_000;

/**
 * Reads T3's provider caches (`~/.t3/caches/*.json`, which list each model's reasoning levels) and
 * the user's `keybindings.json`. Both are re-read at most every ten seconds.
 */
export class T3FileReader implements T3LocalFiles {
  readonly #userData: string;
  #levels: { readonly at: number; readonly value: Promise<ReadonlyMap<string, ModelLevels>> } | null = null;
  #keys: { readonly at: number; readonly value: Promise<EffortKeys | null> } | null = null;

  constructor(runtimeFile: string) {
    this.#userData = dirname(runtimeFile);
  }

  async modelLevels(model: string): Promise<ModelLevels | null> {
    if (!this.#levels || Date.now() - this.#levels.at > MAX_AGE_MS) {
      this.#levels = { at: Date.now(), value: readModelLevels(join(dirname(this.#userData), "caches")) };
    }
    return (await this.#levels.value).get(model) ?? null;
  }

  async effortKeys(): Promise<EffortKeys | null> {
    if (!this.#keys || Date.now() - this.#keys.at > MAX_AGE_MS) {
      this.#keys = { at: Date.now(), value: readEffortKeys(join(this.#userData, "keybindings.json")) };
    }
    return this.#keys.value;
  }
}

async function readModelLevels(folder: string): Promise<ReadonlyMap<string, ModelLevels>> {
  const found = new Map<string, ModelLevels>();
  const files = await readdir(folder).catch(() => []);
  for (const file of files.filter((name) => name.endsWith(".json"))) {
    const cache = await readFile(join(folder, file), "utf8").then(JSON.parse, () => null);
    for (const [name, levels] of modelLevelsFromCache(cache)) {
      if (!found.has(name)) found.set(name, levels);
    }
  }
  return found;
}

/** Each model's reasoning levels from one provider cache, keyed by the name T3's composer shows. */
export function modelLevelsFromCache(cache: unknown): [string, ModelLevels][] {
  const models = isRecord(cache) && Array.isArray(cache.models) ? cache.models : [];
  return models.flatMap((model): [string, ModelLevels][] => {
    if (!isRecord(model) || typeof model.name !== "string" || !isRecord(model.capabilities)) return [];
    const descriptors = Array.isArray(model.capabilities.optionDescriptors) ? model.capabilities.optionDescriptors : [];
    const reasoning = descriptors.find((item) => isRecord(item) && item.label === "Reasoning" && Array.isArray(item.options));
    if (!isRecord(reasoning) || !Array.isArray(reasoning.options)) return [];
    // Levels are capitalized; Codex also lists a lowercase 'persistent' modifier.
    const options = reasoning.options.filter((option): option is Record<string, unknown> =>
      isRecord(option) && typeof option.label === "string" && /^[A-Z]/.test(option.label));
    if (options.length === 0) return [];
    const fallback = options.find((option) => option.isDefault === true);
    return [[model.name, {
      levels: options.map((option) => option.label as string),
      defaultLevel: fallback ? fallback.label as string : null,
    }]];
  });
}

async function readEffortKeys(file: string): Promise<EffortKeys | null> {
  const bindings = await readFile(file, "utf8").then(JSON.parse, () => null);
  return effortKeysFromBindings(bindings);
}

/** The keys bound to composer.increaseEffort and composer.decreaseEffort, when both can be sent. */
export function effortKeysFromBindings(bindings: unknown): EffortKeys | null {
  if (!Array.isArray(bindings)) return null;
  const keyFor = (command: string) => {
    const binding = bindings.findLast((item) => isRecord(item) && item.command === command && typeof item.key === "string");
    return isRecord(binding) ? sendKeysFor(binding.key as string) : null;
  };
  const up = keyFor("composer.increaseEffort");
  const down = keyFor("composer.decreaseEffort");
  return up && down ? { up, down } : null;
}

const NAMED_KEYS: Readonly<Record<string, string>> = {
  arrowup: "{UP}", arrowdown: "{DOWN}", arrowleft: "{LEFT}", arrowright: "{RIGHT}",
  enter: "{ENTER}", tab: "{TAB}", backspace: "{BS}", delete: "{DEL}", home: "{HOME}", end: "{END}",
  pageup: "{PGUP}", pagedown: "{PGDN}", esc: "{ESC}", escape: "{ESC}", space: " ",
};
const MODIFIERS: Readonly<Record<string, string>> = { mod: "^", ctrl: "^", control: "^", shift: "+", alt: "%", option: "%" };

/** A T3 key such as `mod+shift+f13` as a SendKeys string such as `^+{F13}`; null when it cannot be sent. */
export function sendKeysFor(key: string): string | null {
  const parts = key.toLowerCase().split("+");
  const last = parts.pop();
  if (!last) return null;
  let modifiers = "";
  for (const part of parts) {
    const symbol = MODIFIERS[part];
    if (!symbol) return null;
    modifiers += symbol;
  }
  // SendKeys stops at F16.
  const fKey = /^f(\d{1,2})$/.exec(last);
  if (fKey) return Number(fKey[1]) >= 1 && Number(fKey[1]) <= 16 ? `${modifiers}{F${fKey[1]}}` : null;
  if (NAMED_KEYS[last]) return modifiers + NAMED_KEYS[last];
  if (last.length !== 1) return null;
  return modifiers + (/[+^%~(){}[\]]/.test(last) ? `{${last}}` : last);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
