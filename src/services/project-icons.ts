import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { SidebarCard } from "../core/sidebar.js";
import type { Logger } from "../logging.js";

/**
 * The last project icon seen for each project, kept on disk so it outlives the bridge.
 *
 * Icons are cut from a capture of T3's window, so a card whose icon is hidden, such as the top card
 * when the sidebar is scrolled a little under its header, comes back without one. Its key then
 * shows the icon from the last time the project's icon was on screen, on any of its cards. A
 * fresh capture always replaces the saved one, so an icon changed in T3 follows within a poll.
 */
export class ProjectIconMemory {
  readonly #folder: string;
  readonly #logger: Logger;
  readonly #known = new Map<string, string | null>();

  constructor(folder: string, logger: Logger) {
    this.#folder = folder;
    this.#logger = logger;
  }

  async iconFor(card: Pick<SidebarCard, "project" | "environment" | "projectIcon">): Promise<string | null> {
    // The same project name on another backend may have its own icon.
    const file = join(this.#folder, `${createHash("sha1").update(`${card.environment}\0${card.project}`).digest("hex").slice(0, 16)}.png`);
    if (card.projectIcon) {
      if (this.#known.get(file) !== card.projectIcon) {
        this.#known.set(file, card.projectIcon);
        await this.#save(file, card.projectIcon);
      }
      return card.projectIcon;
    }
    if (!this.#known.has(file)) {
      this.#known.set(file, await readFile(file).then((bytes) => bytes.toString("base64"), () => null));
    }
    return this.#known.get(file) ?? null;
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
