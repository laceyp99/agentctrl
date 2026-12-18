import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import { T3Client } from "./adapters/t3-client.js";
import { T3FileReader } from "./adapters/t3-local.js";
import { T3Adapter } from "./adapters/t3.js";
import { loadConfig, resolveAgentctrlPaths } from "./config.js";
import { AgentController } from "./controller.js";
import { JsonLineLogger } from "./logging.js";
import { NodeCommandRunner } from "./platform/process.js";
import { spawnPowerShellHost, UiHost } from "./platform/ui-host.js";
import { NativeWindowsPlatform } from "./platform/windows.js";
import { SessionAggregator } from "./services/aggregator.js";
import { T3_PROCESS_NAME, t3ExecutablePath } from "./services/t3-auth.js";
import { StateStore } from "./state.js";

export async function createApplication(environment: NodeJS.ProcessEnv) {
  const paths = resolveAgentctrlPaths(environment.AGENTCTRL_DATA_DIR);
  const config = await loadConfig(paths, environment);
  const logger = new JsonLineLogger({ file: paths.logFile });
  const runner = new NodeCommandRunner();
  const hostScript = fileURLToPath(new URL("../scripts/windows/t3-ui-host.ps1", import.meta.url));
  const platform = new NativeWindowsPlatform(runner, new UiHost(spawnPowerShellHost(hostScript, T3_PROCESS_NAME), { logger }));
  const localAppData = environment.LOCALAPPDATA || `${environment.USERPROFILE || homedir()}\\AppData\\Local`;
  const adapter = new T3Adapter({
    client: new T3Client(),
    platform,
    runner,
    executable: t3ExecutablePath(localAppData),
    files: new T3FileReader(config.t3.runtimeFile),
  });
  const stateStore = new StateStore(paths, logger);
  const aggregator = new SessionAggregator({ adapter, platform, stateStore, config, paths, logger });
  const controller = new AgentController({
    adapter,
    aggregator,
    stateStore,
    config,
    paths,
    logger,
    platform,
    runner,
    environment,
  });
  return { controller, adapter, aggregator, stateStore, config, paths, logger, runner, platform };
}
