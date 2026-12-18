import { access, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { writeJsonAtomic, type AgentctrlConfig, type AgentctrlPaths } from "../config.js";
import { AgentctrlError } from "../core/errors.js";
import type { CommandRunner } from "../platform/process.js";

export interface T3AuthorizationResult {
  readonly authorized: true;
  readonly label: "agentctrl";
  readonly expiresIn: "365d";
  readonly secretFile: string;
}

/** Windows process name of the installed T3 Code Nightly desktop app. */
export const T3_PROCESS_NAME = "T3 Code (Nightly)";

/** The only T3 permissions agentctrl needs: read threads and run thread commands. */
export const T3_TOKEN_SCOPES = ["orchestration:read", "orchestration:operate"] as const;

export function t3ExecutablePath(localAppData: string): string {
  return join(localAppData, "Programs", "t3code", `${T3_PROCESS_NAME}.exe`);
}

export async function authorizeT3(options: {
  readonly config: AgentctrlConfig;
  readonly paths: AgentctrlPaths;
  readonly runner: CommandRunner;
  readonly localAppData: string;
  readonly childEnvironment: NodeJS.ProcessEnv;
}): Promise<T3AuthorizationResult> {
  const installation = join(options.localAppData, "Programs", "t3code");
  const electron = t3ExecutablePath(options.localAppData);
  const archive = join(installation, "resources", "server.asar");
  const serverEntry = join(archive, "apps", "server", "dist", "bin.mjs");
  try {
    await Promise.all([access(electron), access(archive)]);
  } catch (error) {
    throw new AgentctrlError("UNAVAILABLE", "The installed T3 authorization CLI was not found.", {
      installation,
    }, { cause: error });
  }
  const baseDirectory = dirname(dirname(options.config.t3.runtimeFile));
  const result = await options.runner.run(electron, [
    serverEntry,
    "auth", "session", "issue",
    "--base-dir", baseDirectory,
    "--ttl", "365d",
    "--label", "agentctrl",
    ...T3_TOKEN_SCOPES.flatMap((scope) => ["--scope", scope]),
    "--token-only",
    "--log-level", "none",
  ], {
    timeoutMs: 15_000,
    environment: { ...options.childEnvironment, ELECTRON_RUN_AS_NODE: "1" },
  });
  const token = result.stdout.trim();
  if (result.exitCode !== 0 || token.length < 32 || /\s/.test(token)) {
    throw new AgentctrlError("EXTERNAL_FAILURE", "T3 could not issue a scoped bearer session.", {
      exitCode: result.exitCode,
    });
  }
  let current: Record<string, unknown> = {};
  try {
    const value = JSON.parse(await readFile(options.paths.secretFile, "utf8")) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) current = value as Record<string, unknown>;
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      throw new AgentctrlError("CONFIGURATION", "Existing agentctrl secrets are invalid.", {}, { cause: error });
    }
  }
  await writeJsonAtomic(options.paths.secretFile, {
    ...current,
    schemaVersion: 1,
    t3BearerToken: token,
  });
  return {
    authorized: true,
    label: "agentctrl",
    expiresIn: "365d",
    secretFile: options.paths.secretFile,
  };
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error;
}
