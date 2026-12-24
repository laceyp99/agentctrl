import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SidebarCard } from "../core/sidebar.js";
import type { Logger } from "../logging.js";

type IconCard = Pick<SidebarCard, "project" | "environment" | "projectIcon">;

/**
 * The last project icon seen for each project, kept on disk so it outlives the bridge.
 *
 * Icons are cut from a capture of T3's window, so a card whose icon is hidden, such as the top card
 * when the sidebar is scrolled a little under its header, comes back without one. Its key then
 * shows the icon from the last time the project's icon was on screen, on any of its cards. A
 * fresh capture replaces the saved one, so an icon changed in T3 follows within a poll. Cards of one
 * project can crop slightly differently, so the saved icon stays while any of them still matches it.
 */
export class ProjectIconMemory {
  readonly #folder: string;
  readonly #logger: Logger;
  readonly #known = new Map<string, string | null>();

  constructor(folder: string, logger: Logger) {
    this.#folder = folder;
    this.#logger = logger;
  }

  /** Each card's project icon, in the order of `cards`: its own capture, or else the saved icon. */
  async iconsFor(cards: readonly IconCard[]): Promise<readonly (string | null)[]> {
    const captures = new Map<string, string[]>();
    for (const card of cards) {
      const file = this.#fileFor(card);
      captures.set(file, [...(captures.get(file) ?? []), ...(card.projectIcon ? [card.projectIcon] : [])]);
    }
    await Promise.all([...captures].map(([file, captured]) => this.#remember(file, captured)));
    return cards.map((card) => card.projectIcon ?? this.#known.get(this.#fileFor(card)) ?? null);
  }

  async #remember(file: string, captured: readonly string[]): Promise<void> {
    if (!this.#known.has(file)) {
      this.#known.set(file, await readFile(file).then((bytes) => bytes.toString("base64"), () => null));
    }
    const [fresh] = captured;
    const known = this.#known.get(file);
    if (!fresh || (known && captured.includes(known))) return;
    this.#known.set(file, fresh);
    await this.#save(file, fresh);
  }

  #fileFor(card: IconCard): string {
    // The same project name on another backend may have its own icon.
    return join(this.#folder, `${createHash("sha1").update(`${card.environment}\0${card.project}`).digest("hex").slice(0, 16)}.png`);
  }

  async #save(file: string, icon: string): Promise<void> {
    try {
      await mkdir(this.#folder, { recursive: true });
      await writeFile(`${file}.tmp`, Buffer.from(icon, "base64"));
      await rename(`${file}.tmp`, file);
    } catch (error) {
      this.#logger.warn("Saving a project icon failed; the key keeps it until the bridge restarts.", { error: String(error) });
    }
  }
}
