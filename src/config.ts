import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";

import { AgentctlError } from "./core/errors.js";

export interface AgentctlPaths {
  readonly dataDir: string;
  readonly configFile: string;
  readonly stateFile: string;
  readonly logFile: string;
  readonly secretFile: string;
  /** The last project icon seen for each project; see ProjectIconMemory. */
  readonly iconDir: string;
}

export interface AgentctlConfig {
  readonly schemaVersion: 2;
  readonly editor: { readonly command: string; readonly arguments: readonly string[] };
  readonly t3: { readonly runtimeFile: string; readonly timeoutMs: number };
}

export function defaultDataDirectory(environment: NodeJS.ProcessEnv = process.env): string {
  const localAppData = environment.LOCALAPPDATA;
  return join(localAppData && localAppData.trim() ? localAppData : homedir(), "agentctl");
}

export function resolveAgentctlPaths(dataDir = defaultDataDirectory()): AgentctlPaths {
  const absolute = resolve(dataDir);
  return {
    dataDir: absolute,
    configFile: join(absolute, "config.json"),
    stateFile: join(absolute, "state.json"),
    logFile: join(absolute, "agentctl.log"),
    secretFile: join(absolute, "secrets.json"),
    iconDir: join(absolute, "icons"),
  };
}

export function defaultConfig(environment: NodeJS.ProcessEnv = process.env): AgentctlConfig {
  const profile = environment.USERPROFILE ?? homedir();
  return {
    schemaVersion: 2,
    editor: { command: "code.cmd", arguments: ["--reuse-window"] },
    t3: {
      runtimeFile: join(profile, ".t3", "userdata", "server-runtime.json"),
      timeoutMs: 10_000,
    },
  };
}

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function parseConfig(value: unknown, fallback: AgentctlConfig): AgentctlConfig {
  if (!isRecord(value)) {
    throw new AgentctlError("CONFIGURATION", "The agentctl config must be a JSON object.");
  }
  if (value.schemaVersion !== undefined && value.schemaVersion !== 2) {
    throw new AgentctlError("CONFIGURATION", "Unsupported agentctl config schema version; see config.example.json.", {
      schemaVersion: value.schemaVersion,
    });
  }
  const editor = isRecord(value.editor) ? value.editor : {};
  const t3 = isRecord(value.t3) ? value.t3 : {};
  return {
    schemaVersion: 2,
    editor: {
      command: typeof editor.command === "string" && editor.command.trim()
        ? editor.command
        : fallback.editor.command,
      arguments: Array.isArray(editor.arguments) && editor.arguments.every((item) => typeof item === "string")
        ? editor.arguments
        : fallback.editor.arguments,
    },
    t3: {
      runtimeFile: typeof t3.runtimeFile === "string" && t3.runtimeFile.trim()
        ? resolve(t3.runtimeFile)
        : fallback.t3.runtimeFile,
      timeoutMs: positiveInteger(t3.timeoutMs, fallback.t3.timeoutMs),
    },
  };
}

export async function loadConfig(
  paths: AgentctlPaths = resolveAgentctlPaths(),
  environment: NodeJS.ProcessEnv = process.env,
): Promise<AgentctlConfig> {
  const fallback = defaultConfig(environment);
  try {
    return parseConfig(JSON.parse(await readFile(paths.configFile, "utf8")) as unknown, fallback);
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return fallback;
    if (error instanceof AgentctlError) throw error;
    throw new AgentctlError("CONFIGURATION", "Could not read the agentctl config.", {
      path: paths.configFile,
    }, { cause: error });
  }
}

export async function writeJsonAtomic(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporary, path);
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
