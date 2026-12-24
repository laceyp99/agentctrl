// Everything a key or the dial strip shows, drawn as SVG. Nothing here talks to Stream Deck or
// the bridge, so the plugin and the documentation images (scripts/docs-images.mjs) draw with the
// same code.

import type { SectionRecord, SessionRecord } from "./contracts.js";

// Titles too long for a key scroll left, holding at the start and the end so each end can be read.
const SCROLL_PX_PER_S = 60;
const SCROLL_HOLD_START_MS = 2_000;
const SCROLL_HOLD_END_MS = 1_500;

export interface CardIcons {
  readonly project: string | null;
  readonly provider: string | null;
}

export interface SlotText {
  /** Line one: the project, cut to fit. */
  readonly top: string;
  /** Line two: the title in full, which scrolls when it does not fit. */
  readonly title: string;
}

export function slotText(session: SessionRecord): SlotText {
  // "owner/repo" projects keep the repository name; the icon already says which project it is.
  const project = session.project.slice(session.project.lastIndexOf("/") + 1);
  return { top: fitLine(project), title: session.title.replace(/\s+/g, " ").trim() };
}

export interface Bar {
  readonly color: string;
  readonly flash: boolean;
}

/**
 * One bar says the most useful thing about a thread, in this order: it failed, it waits on you,
 * T3 has it open, it finished and you have not opened it, it is running. Idle threads get none.
 * Failed and waiting beat open because you may be looking at another app.
 */
export function barFor(session: SessionRecord, active: boolean, unread: boolean): Bar | null {
  if (session.state === "failed" || session.state === "blocked") return { color: FAILED_ACCENT, flash: false };
  if (session.state === "waiting") return { color: WAITING_ACCENT, flash: true };
  if (active) return { color: ACTIVE_ACCENT, flash: false };
  if (unread) return { color: UNREAD_ACCENT, flash: false };
  if (session.state === "running") return { color: RUNNING_ACCENT, flash: false };
  return null;
}

/** How far a title must move for its end to show; 0 when it fits. */
export function scrollDistance(title: string): number {
  if (fitLine(title) === title) return 0;
  return Math.ceil(textPx(title) - (KEY_PX - 2 * TEXT_MARGIN_PX));
}

/** The title's offset at a moment in its cycle: hold, scroll to the end, hold, start over. */
export function scrollOffset(distance: number, elapsedMs: number): number {
  const travelMs = (distance / SCROLL_PX_PER_S) * 1000;
  const moment = elapsedMs % (SCROLL_HOLD_START_MS + travelMs + SCROLL_HOLD_END_MS);
  return Math.round(Math.min(distance, Math.max(0, ((moment - SCROLL_HOLD_START_MS) * SCROLL_PX_PER_S) / 1000)));
}

// T3's accent on the open thread's card, drawn on the open thread's key too.
const ACTIVE_ACCENT = "#c99b65";
// The green of T3's Completed label, for threads with a result not seen yet.
const UNREAD_ACCENT = "#34d399";
const FAILED_ACCENT = "#ef4444";
const WAITING_ACCENT = "#facc15";
const RUNNING_ACCENT = "#60a5fa";
// The card glyph shown until a key has the card's own project icon.
const CARD_GLYPH = `<rect x="6" y="12" width="68" height="56" rx="10" fill="none" stroke="#a8a29e" stroke-width="6"/><path d="M20 32h28M20 48h40" stroke="#a8a29e" stroke-width="6" stroke-linecap="round"/>`;

/**
 * A session key, 144 x 144 on black: an optional colored bar along the whole top edge, which the
 * key's rounded corners trim to its shape; below it the card's project icon top left (48 px) and
 * provider icon top right (34 px), centered on one line; then the two text lines. The text sits well above the bottom
 * edge so it stays readable when the deck is seen from an angle. `dim` marks a thread from before T3
 * hid its list.
 */
export function slotKeyImage(slot: SlotText, offset: number, icons: CardIcons | null, bar: string | null, dim = false): string {
  const parts = ['<rect width="144" height="144" fill="#000"/>'];
  if (bar) parts.push(`<rect width="144" height="6" fill="${bar}"/>`);
  parts.push(icons?.project
    ? `<image x="14" y="17" width="48" height="48" xlink:href="data:image/png;base64,${icons.project}"/>`
    : `<g transform="translate(14 17) scale(.6)">${CARD_GLYPH}</g>`);
  if (icons?.provider) parts.push(`<image x="96" y="24" width="34" height="34" xlink:href="data:image/png;base64,${icons.provider}"/>`);
  const text = (x: number, y: number, anchor: "middle" | "start", color: string, value: string) =>
    `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial, sans-serif" font-weight="bold" font-size="${KEY_FONT_PX}" fill="${color}">${escapeXml(value)}</text>`;
  parts.push(text(72, 93, "middle", "#d6d3d1", slot.top));
  if (scrollDistance(slot.title) === 0) {
    parts.push(text(72, 121, "middle", "#ffffff", slot.title));
  } else {
    // The title slides under black edges, which stand in for a clip path that Stream Deck's SVG
    // renderer may not support.
    parts.push(
      text(TEXT_MARGIN_PX - offset, 121, "start", "#ffffff", slot.title),
      `<rect x="0" y="100" width="${TEXT_MARGIN_PX}" height="32" fill="#000"/>`,
      `<rect x="${KEY_PX - TEXT_MARGIN_PX}" y="100" width="${TEXT_MARGIN_PX}" height="32" fill="#000"/>`,
    );
  }
  if (dim) parts.push(`<rect width="${KEY_PX}" height="${KEY_PX}" fill="#000" fill-opacity="0.6"/>`);
  const document = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="144" height="144" viewBox="0 0 144 144">${parts.join("")}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(document).toString("base64")}`;
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Lines are fitted by width, not character count, and cut without an ellipsis, which costs as
// much width as two letters. The keys use bold 24 px Arial with 8 px margins: 128 px is 5.3 em,
// and bold runs about 10% wider than the regular widths below, so 4.7 em leaves a margin.
const KEY_FONT_PX = 24;
const LINE_WIDTH_EM = 4.7;
const KEY_PX = 144;
const TEXT_MARGIN_PX = 8;
// Bold Arial runs about 10% wider than the regular widths below.
const BOLD_SCALE = 1.1;
// Arial advance widths in thousandths of an em for printable ASCII, space through "~".
const ASCII_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

function charWidth(character: string): number {
  const code = character.codePointAt(0) ?? 0;
  if (code >= 32 && code <= 126) return ASCII_WIDTHS[code - 32] ?? 556;
  if (character === "·") return 278;
  if (character === "×") return 584;
  // Symbols such as ● ◆ ✓ ▶ come from a symbol font and run wide; so do most other scripts.
  return 900;
}

/** A bold line's width in ems, from the Arial widths. */
function widthEm(value: string): number {
  let width = 0;
  for (const character of value) width += charWidth(character);
  return (width / 1000) * BOLD_SCALE;
}

/** A line's drawn width in key pixels. */
function textPx(value: string): number {
  return widthEm(value) * KEY_FONT_PX;
}

function fitLine(value: string): string {
  let width = 0;
  let line = "";
  for (const character of value.replace(/\s+/g, " ").trim()) {
    width += charWidth(character);
    if (width > LINE_WIDTH_EM * 1000) break;
    line += character;
  }
  return line.trimEnd();
}

/**
 * The section dial's whole strip, 200 x 100: a wheel with the chosen section and its thread count in
 * the middle, the previous one above and the next one below, so a turn never lands on a surprise.
 * `pending` dims a choice T3 has not caught up with yet; `stale` dims the strip while T3 hides its list.
 */
export function sectionWheelImage(sections: readonly SectionRecord[], selected: string, dim?: "pending" | "stale"): string {
  const index = sections.findIndex((section) => section.id === selected);
  const section = sections[index];
  if (!section) return wheelImage("");
  const color = section.id === "working" ? RUNNING_ACCENT : ACTIVE_ACCENT;
  const count = String(section.count);
  const name = fitName(section.name, 158 - widthEm(count) * 20);
  const neighbor = (item: SectionRecord | undefined, y: number) => (
    item ? wheelText(20, y, 14, "#a8a29e", fitName(item.name, 168, 14).text, 400) : ""
  );
  return wheelImage(`<g opacity="${dim === "stale" ? 0.4 : 1}">`
    + neighbor(sections[index - 1], 22)
    + `<rect x="8" y="32" width="184" height="36" rx="7" fill="#fff" fill-opacity="0.12"/><rect x="8" y="32" width="4" height="36" rx="2" fill="${color}"/>`
    + `<g opacity="${dim === "pending" ? 0.5 : 1}">${wheelText(20, 57, name.size, "#ffffff", name.text)}${wheelText(184, 57, 20, color, count, 700, "end")}</g>`
    + neighbor(sections[index + 1], 88)
    + "</g>");
}

/** The section dial's strip while there are no sections to choose from. */
export function sectionMessageImage(message: string): string {
  return wheelImage(wheelText(100, 56, 18, "#a8a29e", message, 700, "middle"));
}

/** No background of its own, so the strip looks like the Reasoning dial's beside it. */
function wheelImage(body: string): string {
  const document = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" width="200" height="100">${body}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(document).toString("base64")}`;
}

function wheelText(x: number, y: number, size: number, color: string, value: string, weight = 700, anchor = "start"): string {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Arial, sans-serif" font-weight="${weight}" font-size="${size}" fill="${color}">${escapeXml(value)}</text>`;
}

/** Shrinks a long name down to 14 px before cutting it. */
function fitName(value: string, width: number, largest = 20): { readonly text: string; readonly size: number } {
  const size = Math.max(14, Math.min(largest, Math.floor(width / widthEm(value))));
  let text = value;
  while (text.length > 1 && widthEm(text) * size > width) text = text.slice(0, -1).trimEnd();
  return { text, size };
}

const GAUGE_TRACK = "#44403c";

/**
 * Where a level sits on the gauge before the model's own levels are known (T3 lists them only
 * while its picker is open). T3 orders every level None, Minimal, Low, Medium, High, Extra High,
 * Max, Ultra; most models span Low to Max, so that span fills the arc and the rest clamp to its ends.
 */
export function estimatedPosition(level: string): number | null {
  const rank = ["low", "medium", "high", "extra high", "max"];
  const name = level.toLowerCase().replace(/^xhigh$/, "extra high");
  if (/^(none|minimal)$/.test(name)) return 0;
  if (name === "ultra") return 1;
  const index = rank.indexOf(name);
  return index >= 0 ? index / (rank.length - 1) : null;
}

/** Green for light levels, orange for High, red for Extra High and Max, purple for Ultra. */
export function levelColor(level: string): string {
  if (/ultra/i.test(level)) return "#a855f7";
  if (/extra|xhigh|max/i.test(level)) return "#dc2626";
  if (/high/i.test(level)) return "#fb923c";
  return "#4ade80";
}

/**
 * The dial's arc gauge, 80 x 80: a 240-degree track from lower left over the top to lower right,
 * filled up to the level's place among the model's levels, with a needle pointing at it, both in
 * the level's color. With no position it shows the empty track.
 */
export function gaugeImage(position: number | null, color: string, pending: boolean): string {
  const center = { x: 40, y: 46 };
  const point = (degrees: number, radius: number) => {
    const radians = (degrees * Math.PI) / 180;
    return `${(center.x + radius * Math.cos(radians)).toFixed(2)} ${(center.y - radius * Math.sin(radians)).toFixed(2)}`;
  };
  const stroke = (paint: string, width: number) => `fill="none" stroke="${paint}" stroke-width="${width}" stroke-linecap="round"`;
  let svg = `<path d="M${point(210, 30)} A30 30 0 1 1 ${point(-30, 30)}" ${stroke(GAUGE_TRACK, 7)}/>`;
  if (position !== null) {
    const angle = 210 - 240 * position;
    const fill = position > 0
      ? `<path d="M${point(210, 30)} A30 30 0 ${240 * position > 180 ? 1 : 0} 1 ${point(angle, 30)}" ${stroke(color, 7)}/>`
      : "";
    svg += `<g opacity="${pending ? 0.5 : 1}">${fill}<path d="M${point(angle, 0)} L${point(angle, 18)}" ${stroke(color, 6)}/><circle cx="${center.x}" cy="${center.y}" r="6" fill="${color}"/></g>`;
  }
  const document = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="80" height="80">${svg}</svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(document).toString("base64")}`;
}
