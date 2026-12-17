import { homedir } from "node:os";

import { T3Client } from "./adapters/t3-client.js";
import { T3Adapter } from "./adapters/t3.js";
import { loadConfig, resolveAgentctlPaths } from "./config.js";
import { AgentController } from "./controller.js";
import { JsonLineLogger } from "./logging.js";
import { NodeCommandRunner } from "./platform/process.js";
import { NativeWindowsPlatform } from "./platform/windows.js";
import { SessionAggregator } from "./services/aggregator.js";
import { t3ExecutablePath } from "./services/t3-auth.js";
import { StateStore } from "./state.js";

export async function createApplication(environment: NodeJS.ProcessEnv) {
  const paths = resolveAgentctlPaths(environment.AGENTCTL_DATA_DIR);
  const config = await loadConfig(paths, environment);
  const logger = new JsonLineLogger({ file: paths.logFile });
  const runner = new NodeCommandRunner();
  const platform = new NativeWindowsPlatform(runner, undefined, logger);
  const localAppData = environment.LOCALAPPDATA || `${environment.USERPROFILE || homedir()}\\AppData\\Local`;
  const adapter = new T3Adapter({
    client: new T3Client(),
    platform,
    runner,
    executable: t3ExecutablePath(localAppData),
  });
  const stateStore = new StateStore(paths, logger);
  const aggregator = new SessionAggregator({ adapter, stateStore, config, paths, logger });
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
