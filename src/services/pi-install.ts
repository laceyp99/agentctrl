import { copyFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface PiInstallationResult {
  readonly installed: true;
  readonly extensionFile: string;
  readonly restartRequired: true;
}

export function piExtensionTarget(homeDirectory: string): string {
  return join(homeDirectory, ".pi", "agent", "extensions", "agentctl.js");
}

export async function installPiExtension(homeDirectory: string): Promise<PiInstallationResult> {
  const source = fileURLToPath(new URL("../integrations/pi-extension.js", import.meta.url));
  const target = piExtensionTarget(homeDirectory);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
  return { installed: true, extensionFile: target, restartRequired: true };
}
