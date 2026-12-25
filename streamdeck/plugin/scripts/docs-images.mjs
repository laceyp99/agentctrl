// Draws the documentation images in docs/images with the plugin's own drawing code (src/drawing.ts),
// using a saved thread sample and illustrative states, so the pictures match what the keys and dial show.
// Run: npm run docs:images
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { barFor, estimatedPosition, gaugeImage, levelColor, scrollDistance, sectionMessageImage, sectionWheelImage, slotKeyImage, slotText } from "../src/drawing.ts";

const PLUGIN = new URL("../../com.patrick.agentctrl.sdPlugin/", import.meta.url);
const OUT = new URL("../../../docs/images/", import.meta.url);
const icon = (name) => readFileSync(new URL(`docs-icons/${name}.png`, import.meta.url)).toString("base64");

const PANEL = "#0c0a09";
const LABEL = "#e7e5e4";
const NOTE = "#a8a29e";
const FONT = 'font-family="Arial, Helvetica, sans-serif"';

/** The inner markup of an SVG data URL or file, as a nested <svg> so it can be placed anywhere. */
function nested(svg) {
  const markup = svg.startsWith("data:") ? Buffer.from(svg.slice(svg.indexOf(",") + 1), "base64").toString("utf8") : svg;
  return markup.replace(/<\?xml[^>]*>/, "");
}

/** A key face at (x, y), with the rounded corners of the physical key. */
function key(face, x, y, size = 144) {
  return `<g transform="translate(${x} ${y}) scale(${size / 144})" clip-path="url(#key)">${nested(face)}</g>`
    + `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${(18 * size) / 144}" fill="none" stroke="#292524" stroke-width="2"/>`;
}

/** A static key as Stream Deck shows it: the plugin's image with the action's title along the bottom. */
function staticKey(name, title) {
  const image = name === "murmur"
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144"><rect width="144" height="144" fill="#000"/><image width="144" height="144" href="data:image/png;base64,${icon("murmur-key")}"/></svg>`
    : readFileSync(new URL(`imgs/keys/${name}.svg`, PLUGIN), "utf8");
  const label = `<text x="72" y="134" text-anchor="middle" ${FONT} font-size="20" fill="#ffffff" stroke="#000000" stroke-width="3" paint-order="stroke">${title}</text>`;
  return image.replace("</svg>", `${label}</svg>`);
}

const DEMO = {
  storefront: { project: icon("project-storefront"), provider: icon("provider-rays") },
  api: { project: icon("project-api-server"), provider: icon("provider-hex") },
  docs: { project: icon("project-docs-site"), provider: icon("provider-rays") },
  mobile: { project: icon("project-mobile-app"), provider: icon("provider-hex") },
};

/** A session key exactly as the plugin draws it, with its bar lit (a waiting bar is shown in its on phase). */
function sessionKey({ project, title, state, active = false, unread = false, icons, offset = 0 }) {
  const session = { project, title, state };
  const bar = barFor(session, active, unread);
  return slotKeyImage(slotText(session), offset, icons, bar?.color ?? null);
}

/** One dial strip segment (200 x 100) drawn from the plugin's layout and the feedback the plugin sends. */
function dialStrip(model, level, levels, dim) {
  const layout = JSON.parse(readFileSync(new URL("layouts/reasoning.json", PLUGIN), "utf8"));
  const item = (k) => layout.items.find((entry) => entry.key === k);
  const index = levels.indexOf(level);
  const position = index >= 0 ? index / (levels.length - 1) : estimatedPosition(level);
  const [gx, gy] = item("gauge").rect;
  const text = (k, value, opacity = 1) => {
    const { rect: [x, y, , h], font, color } = item(k);
    return `<text x="${x}" y="${(y + h / 2 + font.size * 0.36).toFixed(1)}" ${FONT} font-size="${font.size}" font-weight="${font.weight}" fill="${color}" opacity="${opacity}">${value}</text>`;
  };
  const gauge = nested(gaugeImage(position, levelColor(level), dim !== undefined));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#000"/>`
    + `<g transform="translate(${gx} ${gy})">${gauge}</g>`
    + text("model", model, dim === "stale" ? 0.5 : 1) + text("value", level === "Extra High" ? "XHigh" : level, dim ? 0.5 : 1) + `</svg>`;
}

function knob(cx, cy) {
  return `<circle cx="${cx}" cy="${cy}" r="38" fill="#1c1917" stroke="#44403c" stroke-width="3"/><circle cx="${cx}" cy="${cy}" r="30" fill="#292524"/>`
    + `<line x1="${cx}" y1="${cy - 30}" x2="${cx}" y2="${cy - 18}" stroke="#78716c" stroke-width="4" stroke-linecap="round"/>`;
}

function document(width, height, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`
    + `<defs><clipPath id="key"><rect width="144" height="144" rx="18"/></clipPath><clipPath id="strip"><rect width="800" height="100" rx="10"/></clipPath><clipPath id="segment"><rect width="200" height="100" rx="10"/></clipPath></defs>`
    + `<rect width="${width}" height="${height}" rx="20" fill="${PANEL}"/>${body}</svg>\n`;
}

function caption(x, y, title, note) {
  return `<text x="${x}" y="${y}" text-anchor="middle" ${FONT} font-size="17" font-weight="700" fill="${LABEL}">${title}</text>`
    + (note ? `<text x="${x}" y="${y + 20}" text-anchor="middle" ${FONT} font-size="14" fill="${NOTE}">${note}</text>` : "");
}

const CLAUDE_LEVELS = ["Low", "Medium", "High", "Extra High", "Max", "Ultrathink"];
const GPT_LEVELS = ["Low", "Medium", "High", "Extra High", "Max", "Ultra"];

const slots = [
  sessionKey({ project: "murmur", title: "Dictation mic input dropout", state: "completed", active: true,
    icons: { project: icon("project-murmur"), provider: icon("provider-codex") } }),
  sessionKey({ project: "conductor-eval", title: "Hill-Climb Core Variation Prompt", state: "running",
    icons: { project: icon("project-conductor-eval"), provider: icon("provider-claude") } }),
  sessionKey({ project: "conductor-eval", title: "Issue 31 completion check", state: "waiting",
    icons: { project: icon("project-conductor-eval"), provider: icon("provider-codex-remote") } }),
  sessionKey({ project: "conductor", title: "Explain issue 163 simply", state: "idle",
    icons: { project: icon("project-conductor"), provider: icon("provider-claude") } }),
];
const launch = staticKey("launch", "Launch");
const focus = staticKey("focus", "Focus");
const newSession = staticKey("new", "New");
const workflows = staticKey("workflows", "Workflows");
const murmur = staticKey("murmur", "murmur");

const SECTIONS = [
  { id: "inbox", name: "Inbox", count: 4 },
  { id: "working", name: "Working", count: 2 },
  { id: "group:Checkout", name: "Checkout", count: 3 },
  { id: "group:Docs refresh", name: "Docs refresh", count: 2 },
];

const images = {};

// The whole Stream Deck+: four session keys, three action keys and a Murmur hotkey, the touch strip, and the dials.
{
  const column = (i) => 60 + i * 200;
  let body = `<rect x="20" y="20" width="840" height="${720 - 40}" rx="28" fill="#1c1917" stroke="#292524" stroke-width="2"/>`;
  slots.forEach((face, i) => { body += key(face, column(i) + 28, 240); });
  [launch, focus, newSession, murmur].forEach((face, i) => { body += key(face, column(i) + 28, 60); });
  const strip = dialStrip("GPT-6.3-Astra", "Medium", [...GPT_LEVELS, "Persistent"]);
  body += `<g transform="translate(40 424)" clip-path="url(#strip)"><rect width="800" height="100" fill="#000"/>`;
  body += `<g transform="translate(400 0)">${nested(sectionWheelImage(SECTIONS, "inbox"))}</g>`;
  body += `<g transform="translate(600 0)">${nested(strip)}</g>`;
  body += `</g>`;
  for (let i = 0; i < 4; i++) body += knob(column(i) + 100, 610);
  images["deck.svg"] = document(880, 720, body);
}

// Every control, one tile each.
{
  const tiles = [
    [sessionKey({ project: "storefront", title: "Add coupon codes to checkout", state: "running", active: true, icons: DEMO.storefront }), "Session keys 1 to 4", "Open the thread"],
    [focus, "Focus T3", "Bring T3 forward"],
    [newSession, "New Session", "Start a thread"],
    [launch, "Launch T3", "Start the app"],
    [workflows, "Open Workflows", "Show T3's Workflows page"],
  ];
  let body = "";
  const cell = (i) => ({ x: 30 + (i % 3) * 250, y: 30 + Math.floor(i / 3) * 240 });
  tiles.forEach(([face, title, note], i) => {
    const { x, y } = cell(i);
    body += key(face, x + 53, y) + caption(x + 125, y + 176, title, note);
  });
  const section = cell(5);
  body += `<g transform="translate(${section.x + 25} ${section.y + 22})" clip-path="url(#segment)">${nested(sectionWheelImage(SECTIONS, "working"))}</g>`;
  body += caption(section.x + 125, section.y + 176, "Section dial", "Turn to choose, push for inbox");
  const dial = cell(6);
  body += `<g transform="translate(${dial.x + 25} ${dial.y + 22})" clip-path="url(#segment)">${nested(dialStrip("Claude Opus 5.5", "High", CLAUDE_LEVELS))}</g>`;
  body += caption(dial.x + 125, dial.y + 176, "Reasoning dial", "Turn to step, push to reset");
  images["controls.svg"] = document(30 + 3 * 250 + 10, 30 + 3 * 240, body);
}

// Every face a session key can show.
{
  const faces = [
    [sessionKey({ project: "api-server", title: "Deploy preview build", state: "failed", icons: DEMO.api }), "Red", "Failed or blocked"],
    [sessionKey({ project: "api-server", title: "Approve migration", state: "waiting", icons: DEMO.api }), "Yellow, flashing", "Waiting on you"],
    [sessionKey({ project: "storefront", title: "Coupon codes", state: "idle", active: true, icons: DEMO.storefront }), "Tan", "Open in T3"],
    [sessionKey({ project: "docs-site", title: "Fix broken links", state: "completed", unread: true, icons: DEMO.docs }), "Green", "Finished, not opened"],
    [sessionKey({ project: "mobile", title: "Photo picker", state: "running", icons: DEMO.mobile }), "Blue", "Running"],
    [sessionKey({ project: "storefront", title: "Tidy styles", state: "idle", icons: DEMO.storefront }), "No bar", "Idle"],
    [slotKeyImage({ top: "Slot 4", title: "Empty" }, 0, null, null), "Empty", "Fewer than four threads"],
    [slotKeyImage({ top: "agentctrl", title: "Offline" }, 0, null, null), "Offline", "Bridge not reachable"],
  ];
  let body = "";
  faces.forEach(([face, title, note], i) => {
    const x = 30 + (i % 4) * 200;
    const y = 30 + Math.floor(i / 4) * 250;
    body += key(face, x + 28, y) + caption(x + 100, y + 176, title, note);
  });
  images["session-keys.svg"] = document(830, 530, body);
}

// A long title scrolling: it holds at the start, moves to its end, holds, and starts over.
{
  const title = "Speed up the photo picker on older phones";
  const distance = scrollDistance(title);
  const frames = [[0, "Start", "Holds 2 s"], [Math.round(distance / 2), "Scrolling", "About 5 letters a second"], [distance, "End", "Holds 1.5 s, then restarts"]];
  let body = "";
  frames.forEach(([offset, label, note], i) => {
    const x = 30 + i * 230;
    body += key(sessionKey({ project: "mobile", title, state: "idle", icons: DEMO.mobile, offset }), x + 43, 30) + caption(x + 115, 206, label, note);
  });
  images["title-scroll.svg"] = document(30 + 3 * 230 + 10, 250, body);
}

// The dial strip at each gauge color, while a turn waits for T3, and while T3 shows no composer.
{
  const strips = [
    [dialStrip("Claude Opus 5.5", "Medium", CLAUDE_LEVELS), "Green", "Low and Medium"],
    [dialStrip("Claude Opus 5.5", "High", CLAUDE_LEVELS), "Orange", "High"],
    [dialStrip("GPT-6.3", "Max", GPT_LEVELS), "Red", "Extra High and Max"],
    [dialStrip("GPT-6.3", "Ultra", GPT_LEVELS), "Purple", "Ultra and Ultrathink"],
    [dialStrip("GPT-6.3", "High", GPT_LEVELS, "pending"), "Dimmed level", "Turned; T3 not caught up yet"],
    [dialStrip("Claude Opus 5.5", "High", CLAUDE_LEVELS, "stale"), "All dimmed", "No chat open in T3, such as Settings"],
  ];
  let body = "";
  strips.forEach(([strip, label, note], i) => {
    const x = 30 + (i % 3) * 240;
    const y = 30 + Math.floor(i / 3) * 180;
    body += `<g transform="translate(${x + 10} ${y})"><rect width="200" height="100" rx="10" fill="#000"/>${nested(strip)}</g>` + caption(x + 110, y + 128, label, note);
  });
  images["reasoning-dial.svg"] = document(30 + 3 * 240 + 10, 400, body);
}

// The section dial at rest, waiting for T3, and without sections to choose from.
{
  const strips = [
    [sectionWheelImage(SECTIONS, "inbox"), "Inbox", "Where the keys start"],
    [sectionWheelImage(SECTIONS, "working"), "Working", "Only while something runs"],
    [sectionWheelImage(SECTIONS, "group:Checkout"), "A group", "One stop for each"],
    [sectionWheelImage(SECTIONS, "group:Docs refresh", "pending"), "Dimmed name", "Turned; keys not caught up yet"],
    [sectionWheelImage(SECTIONS, "inbox", "stale"), "All dimmed", "T3 hides its list, as in Settings"],
    [sectionMessageImage("Offline"), "Offline", "Bridge not reachable"],
  ];
  let body = "";
  strips.forEach(([strip, label, note], i) => {
    const x = 30 + (i % 3) * 240;
    const y = 30 + Math.floor(i / 3) * 180;
    body += `<g transform="translate(${x + 10} ${y})"><rect width="200" height="100" rx="10" fill="#000"/>${nested(strip)}</g>` + caption(x + 110, y + 128, label, note);
  });
  images["section-dial.svg"] = document(30 + 3 * 240 + 10, 400, body);
}

mkdirSync(OUT, { recursive: true });
for (const [name, svg] of Object.entries(images)) {
  writeFileSync(new URL(name, OUT), svg);
  console.log(`wrote docs/images/${name} (${(svg.length / 1024).toFixed(1)} KB)`);
}
console.log(`from ${fileURLToPath(new URL("../src/drawing.ts", import.meta.url))}`);
