import type { AgentctlConfig, AgentctlPaths } from "../config.js";
import type { ReasoningLevel, ReasoningResult } from "../core/reasoning.js";
import type { HarnessId, NormalizedSession, SessionCapabilities } from "../core/session.js";
import type { Logger } from "../logging.js";

export interface AdapterContext {
  readonly config: AgentctlConfig;
  readonly paths: AgentctlPaths;
  readonly logger: Logger;
  readonly signal: AbortSignal;
}

export interface AdapterActionResult {
  readonly harness: HarnessId;
  readonly action: string;
  readonly message: string;
  readonly verified: boolean;
}

export interface AdapterDoctorResult {
  readonly harness: HarnessId;
  readonly available: boolean;
  readonly authenticated: boolean | null;
  readonly liveSessions: number;
  readonly warnings: readonly string[];
  readonly details: Readonly<Record<string, unknown>>;
}

export interface HarnessAdapter {
  readonly id: HarnessId;
  capabilities(context: AdapterContext): Promise<SessionCapabilities>;
  listSessions(context: AdapterContext): Promise<readonly NormalizedSession[]>;
  isFocused?(context: AdapterContext): Promise<boolean>;
  focus?(context: AdapterContext): Promise<AdapterActionResult>;
  launch?(context: AdapterContext): Promise<AdapterActionResult>;
  newSession?(context: AdapterContext): Promise<AdapterActionResult>;
  openSession?(session: NormalizedSession, context: AdapterContext): Promise<AdapterActionResult>;
  setReasoning?(
    level: ReasoningLevel,
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<ReasoningResult>;
  getReasoning?(
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<ReasoningResult>;
  getForegroundReasoning?(context: AdapterContext): Promise<ReasoningResult | null>;
  setExecutionMode?(
    session: NormalizedSession | null,
    context: AdapterContext,
  ): Promise<AdapterActionResult>;
  doctor(context: AdapterContext): Promise<AdapterDoctorResult>;
}

export interface AdapterFailure {
  readonly harness: HarnessId;
  readonly code: string;
  readonly message: string;
}

export interface AdapterCollection {
  readonly sessions: readonly NormalizedSession[];
  readonly failures: readonly AdapterFailure[];
}
