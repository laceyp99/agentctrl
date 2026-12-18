#!/usr/bin/env node
import { fileURLToPath } from "node:url";

import { createApplication } from "./app.js";
import { jsonSuccess, type JsonFailure } from "./core/contract.js";
import { toAgentctrlError } from "./core/errors.js";
import { parseCommandLine } from "./dispatcher.js";
import { serveDispatcher } from "./server.js";

async function main(): Promise<void> {
  try {
    const request = parseCommandLine(process.argv.slice(2));
    const application = await createApplication(process.env);
    try {
      if (request.command === "serve") {
        const pipeName = process.env.AGENTCTRL_PIPE?.trim() || undefined;
        application.platform.warm();
        await serveDispatcher(application.controller.dispatcher, pipeName, fileURLToPath(import.meta.url), application.logger);
        return;
      }
      const result = jsonSuccess(await application.controller.dispatcher.dispatch(request));
      process.stdout.write(`${JSON.stringify(result, null, request.options.json ? 0 : 2)}\n`);
    } finally {
      application.platform.dispose();
    }
  } catch (error) {
    const normalized = toAgentctrlError(error);
    const result: JsonFailure = {
      ok: false,
      error: { code: normalized.code, message: normalized.message, details: normalized.details },
    };
    process.stderr.write(`${JSON.stringify(result)}\n`);
    process.exitCode = normalized.exitCode;
  }
}

await main();
