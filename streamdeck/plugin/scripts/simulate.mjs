// Plays the Stream Deck app's side of the plugin protocol so the built plugin can be driven
// without hardware. The plugin talks to this branch's bridge, served in-process on a private pipe,
// so the transcript shows what the plugin asked the bridge and what it drew on the keys and dial.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";

const PLUGIN_DIR = fileURLToPath(new URL("../../com.patrick.agentctrl.sdPlugin/", import.meta.url));
const DIST = new URL("../../../dist/", import.meta.url);
const DEVICE = "agentctrl-simulator";
const STARTUP_TIMEOUT_MS = 20_000;
const STEP_TIMEOUT_MS = 45_000;
const SETTLE_MS = 400;
const SILENT_STEP_MS = 1_500;

// Mirrors the layout in docs/operations.md; Open Workflows takes the spare key.
const LAYOUT = [
  { name: "slot1", action: "session-slot-1", controller: "Keypad", column: 0, row: 0 },
  { name: "slot2", action: "session-slot-2", controller: "Keypad", column: 1, row: 0 },
  { name: "slot3", action: "session-slot-3", controller: "Keypad", column: 2, row: 0 },
  { name: "slot4", action: "session-slot-4", controller: "Keypad", column: 3, row: 0 },
  { name: "launch", action: "launch-t3", controller: "Keypad", column: 0, row: 1 },
  { name: "focus", action: "focus-t3", controller: "Keypad", column: 1, row: 1 },
  { name: "new", action: "new-session", controller: "Keypad", column: 2, row: 1 },
  { name: "workflows", action: "open-workflows", controller: "Keypad", column: 3, row: 1 },
  { name: "section", action: "section", controller: "Encoder", column: 2, row: 0 },
  { name: "dial", action: "reasoning", controller: "Encoder", column: 3, row: 0 },
];
const KEY_NAMES = LAYOUT.filter((item) => item.controller === "Keypad").map((item) => item.name);

const DIAL_NAMES = LAYOUT.filter((item) => item.controller === "Encoder").map((item) => item.name);

const USAGE = `Usage: npm run plugin:simulate -- [steps...] [--verbose] [--save-images=<folder>]

With no steps, the simulator only shows what the keys and dial display (read-only).
Steps run in order, each waiting for the plugin to finish:
  press:<key>   press a key: ${KEY_NAMES.join(", ")}
  turn:<n>      turn the reasoning dial n ticks in one event (for example turn:1, turn:-2)
  spin:<n>      flick the dial: n one-tick events 30 ms apart, like a fast spin
  dial-press    press the reasoning dial (reset to the model's default)
  section:<n>   turn the section dial n one-tick events 30 ms apart
  section-press press the section dial (back to the inbox)
  wait:<ms>     keep watching for a while

press, turn, section and the dial presses act on your real T3 window, exactly like the hardware.
--verbose also shows the plugin's background polls and its own output.
--save-images=<folder> writes each image the plugin sends, as <key>.svg or <key>.png.
Exits with 1 if the plugin alerts, shows Offline, crashes, or a step times out.`;

const startedAt = performance.now();
const failures = [];
const display = new Map(LAYOUT.map((item) => [item.name, { title: null, feedback: null }]));
const imageFolder = process.argv.find((value) => value.startsWith("--save-images="))?.slice("--save-images=".length) ?? null;
const alerts = [];
const bridge = { inFlight: 0, requests: 0, lastActivity: 0 };
let plugin = null;
let platform = null;
let finishing = false;

function log(line) {
  const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1).padStart(5);
  console.log(`[${elapsed}s] ${line}`);
}

function fail(reason) {
  failures.push(reason);
  log(`FAIL ${reason}`);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitFor(condition, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    if (condition()) return true;
    await delay(50);
  }
  return condition();
}

function parseStep(text) {
  const press = /^press:(\w+)$/.exec(text);
  if (press && KEY_NAMES.includes(press[1])) return { kind: "press", key: press[1], text };
  const turn = /^turn:([+-]?\d+)$/.exec(text);
  if (turn && Number(turn[1]) !== 0) return { kind: "turn", ticks: Number(turn[1]), text };
  const spin = /^spin:([+-]?\d+)$/.exec(text);
  if (spin && Number(spin[1]) !== 0) return { kind: "spin", ticks: Number(spin[1]), text };
  if (text === "dial-press") return { kind: "dial-press", text };
  const section = /^section:([+-]?\d+)$/.exec(text);
  if (section && Number(section[1]) !== 0) return { kind: "spin", dial: "section", ticks: Number(section[1]), text };
  if (text === "section-press") return { kind: "dial-press", dial: "section", text };
  const wait = /^wait:(\d+)$/.exec(text);
  if (wait) return { kind: "wait", milliseconds: Number(wait[1]), text };
  throw new Error(`Unknown step '${text}'.\n\n${USAGE}`);
}

function describe(command, data) {
  if (command === "reasoning") return `${data.model ?? "no composer"}: ${data.display} (${data.outcome})`;
  if (command === "sessions") return `${data.slots.length} filled slot(s)`;
  return "";
}

function seconds(since) {
  return `${((performance.now() - since) / 1000).toFixed(1)}s`;
}

async function startBridge(pipe, verbose) {
  let modules;
  try {
    modules = await Promise.all([import(new URL("app.js", DIST)), import(new URL("server.js", DIST))]);
  } catch (error) {
    throw new Error(`Could not load the bridge from dist/. Run 'npm run build' first. (${error.message})`);
  }
  const [{ createApplication }, { serveDispatcher }] = modules;
  const application = await createApplication(process.env);
  // Mirror `agentctrl serve`: start the T3 window helper before the first key press.
  platform = application.platform;
  platform.warm();
  const inner = application.controller.dispatcher;
  const dispatcher = {
    async dispatch(request) {
      const label = [request.command, ...request.arguments].join(" ");
      const poll = label === "sessions" || label === "reasoning get";
      const begin = performance.now();
      if (!poll) {
        bridge.inFlight += 1;
        bridge.requests += 1;
        bridge.lastActivity = begin;
        log(`bridge <- ${label}`);
      }
      try {
        const data = await inner.dispatch(request);
        if (!poll || verbose) log(`bridge -> ${label} ok in ${seconds(begin)} ${describe(request.command, data)}`);
        return data;
      } catch (error) {
        log(`bridge -> ${label} ${error.code ?? "ERROR"} in ${seconds(begin)}: ${error.message}`);
        throw error;
      } finally {
        if (!poll) {
          bridge.inFlight -= 1;
          bridge.lastActivity = performance.now();
        }
      }
    },
  };
  serveDispatcher(dispatcher, pipe, null, application.logger).catch((error) => {
    fail(`bridge could not serve ${pipe}: ${error.message}`);
    void finish();
  });
}

function handleMessage(message, names, onRegister) {
  if (message.event === "registerPlugin") return onRegister(message.uuid);
  const name = names.get(message.context) ?? "plugin";
  const shown = display.get(name);
  switch (message.event) {
    case "setTitle": {
      const title = message.payload?.title ?? "";
      if (title.includes("Offline")) fail(`${name} shows Offline (the plugin could not reach the bridge)`);
      if (shown && shown.title !== title) log(`${name} title "${title.replaceAll("\n", " / ")}"`);
      if (shown) shown.title = title;
      break;
    }
    case "setFeedback": {
      const feedback = Object.entries(message.payload ?? {}).map(([key, value]) => `${key}=${describeFeedback(key, value, name)}`).join(" ");
      if (shown && shown.feedback !== feedback) log(`${name} feedback ${feedback}`);
      if (shown) shown.feedback = feedback;
      break;
    }
    case "setImage": {
      const image = message.payload?.image ?? "";
      const [header = "", data = ""] = image.split(",", 2);
      const bytes = header.endsWith(";base64") ? Buffer.from(data, "base64") : null;
      const extension = header.includes("svg") ? "svg" : "png";
      if (bytes && extension === "svg") {
        // Session keys draw their text into the image; show it like a title.
        const pieces = new Map();
        for (const match of bytes.toString("utf8").matchAll(/<text[^>]* y="([\d.]+)"[^>]*>([^<]*)<\/text>/g)) {
          pieces.set(match[1], [...(pieces.get(match[1]) ?? []), unescapeXml(match[2])]);
        }
        const lines = [...pieces.values()].map((parts) => parts.join(" "));
        const dim = bytes.toString("utf8").includes('fill-opacity="0.6"');
        if (dim) lines.push("(dimmed)");
        const title = lines.join("\n");
        if (lines.length > 0 && title.includes("Offline")) fail(`${name} shows Offline (the plugin could not reach the bridge)`);
        const icons = (bytes.toString("utf8").match(/<image /g) ?? []).length;
        if (shown && lines.length > 0 && shown.title !== title) log(`${name} image "${lines.join(" / ")}" with ${icons} icon${icons === 1 ? "" : "s"}`);
        if (shown && lines.length > 0) shown.title = title;
      } else {
        log(`${name} image ${bytes ? `${(bytes.length / 1024).toFixed(1)} KB ${extension.toUpperCase()}` : "default"}`);
      }
      if (bytes && imageFolder) {
        void mkdir(imageFolder, { recursive: true }).then(() => writeFile(join(imageFolder, `${name}.${extension}`), bytes));
      }
      break;
    }
    case "showAlert":
      alerts.push(name);
      log(`${name} ALERT`);
      break;
    case "showOk":
      log(`${name} ok`);
      break;
    default:
      if (process.argv.includes("--verbose")) log(`plugin sent ${message.event}`);
  }
}

function unescapeXml(value) {
  return value.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

/** Images show as "image"; items sent as objects show their value and other settings. */
function describeFeedback(key, value, name) {
  const item = value !== null && typeof value === "object" ? value : { value };
  const text = String(item.value ?? "");
  if (text.startsWith("data:image/")) {
    const [header, data] = text.split(",", 2);
    if (imageFolder && header.endsWith(";base64")) {
      const extension = header.includes("svg") ? "svg" : "png";
      void mkdir(imageFolder, { recursive: true }).then(() => writeFile(join(imageFolder, `${name}-${key}.${extension}`), Buffer.from(data, "base64")));
    }
    const words = header.includes("svg") ? [...Buffer.from(data, "base64").toString("utf8").matchAll(/<text[^>]*>([^<]*)<\/text>/g)] : [];
    const dim = words.length > 0 && Buffer.from(data, "base64").toString("utf8").includes('<g opacity="0.4">') ? " (dimmed)" : "";
    return words.length > 0 ? `"${words.map((match) => unescapeXml(match[1])).join(" / ")}"${dim}` : "image";
  }
  const settings = Object.entries(item).filter(([setting]) => setting !== "value").map(([setting, detail]) => `${setting} ${detail}`);
  return settings.length > 0 ? `${text} (${settings.join(", ")})` : text;
}

async function settle(step, requestsBefore) {
  const begin = performance.now();
  // The section dial asks the bridge for nothing when it comes to rest where it started.
  const mayBeSilent = () => step.dial === "section" && performance.now() - begin >= SILENT_STEP_MS;
  const finished = await waitFor(
    () => (bridge.requests > requestsBefore || mayBeSilent())
      && bridge.inFlight === 0
      && performance.now() - bridge.lastActivity >= SETTLE_MS,
    STEP_TIMEOUT_MS,
  );
  if (!finished) fail(`${step.text} did not finish within ${STEP_TIMEOUT_MS / 1000}s`);
}

async function finish() {
  if (finishing) return;
  finishing = true;
  console.log("\n== result");
  for (const [name, shown] of display) {
    const value = DIAL_NAMES.includes(name) ? shown.feedback : shown.title?.replaceAll("\n", " / ");
    if (value != null) console.log(`  ${name.padEnd(10)}${value}`);
  }
  console.log(`  alerts    ${alerts.length ? alerts.join(", ") : "none"}`);
  const problems = failures.length + alerts.length;
  console.log(problems ? `FAIL (${problems})` : "PASS");
  plugin?.kill();
  platform?.dispose();
  process.exit(problems ? 1 : 0);
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(USAGE);
    return;
  }
  const verbose = args.includes("--verbose");
  const steps = args.filter((value) => !value.startsWith("--")).map(parseStep);

  const pipe = `\\\\.\\pipe\\agentctrl-sim-${process.pid}`;
  await startBridge(pipe, verbose);

  const manifest = JSON.parse(await readFile(join(PLUGIN_DIR, "manifest.json"), "utf8"));
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(server, "listening");
  const pluginUUID = randomUUID().replaceAll("-", "");
  const names = new Map(LAYOUT.map((item) => [`context-${item.name}`, item.name]));
  let socket = null;

  server.on("connection", (connection) => {
    connection.on("message", (raw) => {
      handleMessage(JSON.parse(raw.toString()), names, (uuid) => {
        if (uuid !== pluginUUID) return fail("plugin registered with the wrong UUID");
        socket = connection;
        log("plugin registered");
      });
    });
  });

  const info = {
    application: { font: "Segoe UI", language: "en", platform: "windows", platformVersion: release(), version: "7.6.1.0" },
    colors: {},
    devicePixelRatio: 2,
    devices: [{ id: DEVICE, name: "Simulated Stream Deck +", size: { columns: 4, rows: 2 }, type: 7 }],
    plugin: { uuid: manifest.UUID, version: manifest.Version },
  };
  plugin = spawn(process.execPath, [
    join(PLUGIN_DIR, manifest.CodePath),
    "-port", String(server.address().port),
    "-pluginUUID", pluginUUID,
    "-registerEvent", "registerPlugin",
    "-info", JSON.stringify(info),
  ], { cwd: PLUGIN_DIR, env: { ...process.env, AGENTCTRL_PIPE: pipe }, stdio: ["ignore", "pipe", "pipe"] });
  const output = (chunk) => {
    for (const line of chunk.toString().split(/\r?\n/).filter(Boolean)) {
      if (verbose) log(`plugin: ${line}`);
    }
  };
  plugin.stdout.on("data", output);
  plugin.stderr.on("data", output);
  plugin.once("exit", (code) => {
    if (finishing) return;
    fail(`plugin exited early with code ${code}${verbose ? "" : " (rerun with --verbose for its output)"}`);
    void finish();
  });

  if (!await waitFor(() => socket !== null, STARTUP_TIMEOUT_MS)) {
    fail("plugin never registered");
    return finish();
  }

  const send = (event, item, payload = {}) => socket.send(JSON.stringify({
    action: `${manifest.UUID}.${item.action}`,
    event,
    context: `context-${item.name}`,
    device: DEVICE,
    payload: {
      settings: {},
      coordinates: { column: item.column, row: item.row },
      isInMultiAction: false,
      ...(item.controller === "Encoder" ? { controller: "Encoder" } : {}),
      ...payload,
    },
  }));

  for (const item of LAYOUT) send("willAppear", item, { controller: item.controller });
  // Only the session keys and the dials draw anything; the other keys keep their manifest titles.
  const drawn = () => [...display].every(([name, shown]) => (
    DIAL_NAMES.includes(name) ? shown.feedback !== null : !name.startsWith("slot") || shown.title !== null
  ));
  if (!await waitFor(drawn, STARTUP_TIMEOUT_MS)) fail("the session keys or dial never drew anything");

  for (const step of steps) {
    const dial = LAYOUT.find((item) => item.name === (step.dial ?? "dial"));
    console.log(`\n== ${step.text}`);
    if (step.kind === "wait") {
      await delay(step.milliseconds);
      continue;
    }
    const requestsBefore = bridge.requests;
    if (step.kind === "press") {
      const key = LAYOUT.find((item) => item.name === step.key);
      send("keyDown", key);
      send("keyUp", key);
    } else if (step.kind === "turn") {
      send("dialRotate", dial, { ticks: step.ticks, pressed: false });
    } else if (step.kind === "spin") {
      for (let tick = 0; tick < Math.abs(step.ticks); tick += 1) {
        if (tick > 0) await delay(30);
        send("dialRotate", dial, { ticks: Math.sign(step.ticks), pressed: false });
      }
    } else {
      send("dialDown", dial);
      send("dialUp", dial);
    }
    await settle(step, requestsBefore);
  }
  await finish();
}

process.once("SIGINT", () => {
  fail("interrupted");
  void finish();
});

main().catch((error) => {
  console.error(error.message);
  plugin?.kill();
  process.exit(1);
});
