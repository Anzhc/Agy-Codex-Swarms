import type { EventEmitter } from 'node:events';
import type { CodexModelInfo, RuntimeBinaryInfo, SandboxMode, ServiceTier, WorkerRuntime } from './types.js';

/** Only the worker's own scoped bridge token may be added after this step. */
export function workerEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of Object.keys(env)) {
    if (/^(AGY_SWARM_WORKER_TOKEN|(AGY_CODEX_SWARMS|OAISWARM)_(ADMIN|WAIT)_TOKEN)$/i.test(name)) delete env[name];
  }
  return env;
}

export interface RuntimeDynamicTool {
  type: 'function';
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface RuntimeNotification {
  runtime: WorkerRuntime;
  method: string;
  params: Record<string, unknown>;
}

export interface RuntimeImageInput {
  path: string;
  mimeType?: string;
}

export interface RuntimeStartThreadOptions {
  /** Optional swarm ID used to isolate and shard worker runtime processes per swarm. */
  swarmId?: string;
  model: string;
  cwd: string;
  sandbox: SandboxMode;
  approvalPolicy: 'never' | 'on-request' | 'untrusted';
  approvalsReviewer?: 'user' | 'auto_review';
  developerInstructions?: string;
  baseInstructions?: string;
  dynamicTools?: RuntimeDynamicTool[];
  serviceTier?: ServiceTier;
  ephemeral?: boolean;
  config?: Record<string, unknown>;
  /** Optional NODE_PATH passed when bridging workspace dependencies into worktrees. */
  nodePath?: string;
  /** Optional scoped bridge credentials so external CLI runtimes (e.g. agy) can call swarm tools over loopback IPC. */
  workerBridge?: {
    ipcUrl: string;
    workerToken: string;
    swarmId: string;
    workerName: string;
    bridgeScriptPath?: string;
    mcpConfigPath?: string;
  };
}

export interface RuntimeStartTurnOptions {
  threadId: string;
  text: string;
  effort?: string;
  model?: string;
  serviceTier?: ServiceTier;
  cwd?: string;
  images?: RuntimeImageInput[];
}

export interface RuntimeForkOrResumeOptions {
  /** Optional swarm ID used to isolate and shard worker runtime processes per swarm. */
  swarmId?: string;
  threadId: string;
  cwd?: string;
  model?: string;
  developerInstructions?: string;
  sandbox?: SandboxMode;
  approvalPolicy?: 'never' | 'on-request' | 'untrusted';
  approvalsReviewer?: 'user' | 'auto_review';
  excludeTurns?: boolean;
  config?: Record<string, unknown>;
  nodePath?: string;
  workerBridge?: RuntimeStartThreadOptions['workerBridge'];
}

/**
 * Unified backend contract implemented by Codex (`codex app-server`) and Gemini (`agy` CLI) runtimes.
 * Implementations emit:
 * - `'notification'`: `{ runtime, method, params }` (normalized to Codex v2 notification shapes:
 *   `turn/started`, `item/started`, `item/agentMessage/delta`, `item/reasoning/summaryTextDelta`,
 *   `item/completed`, `thread/tokenUsage/updated`, `turn/completed`, `error`, `account/rateLimits/updated`)
 * - `'exit'`: `{ code, signal }`
 */
export interface WorkerRuntimeAdapter extends EventEmitter {
  readonly runtime: WorkerRuntime;
  getBinaryInfo(): RuntimeBinaryInfo;
  isConnected(): boolean;
  ensureStarted(): Promise<void>;
  listModels(includeHidden?: boolean): Promise<CodexModelInfo[]>;
  getCachedModels(): CodexModelInfo[];
  startThread(opts: RuntimeStartThreadOptions): Promise<{ threadId: string; raw?: Record<string, unknown> }>;
  forkThread?(opts: RuntimeForkOrResumeOptions): Promise<{ threadId: string }>;
  resumeThread?(opts: RuntimeForkOrResumeOptions): Promise<{ threadId: string }>;
  startTurn(opts: RuntimeStartTurnOptions): Promise<{ turnId: string }>;
  steerTurn?(params: {
    threadId: string;
    expectedTurnId: string;
    text: string;
    images?: RuntimeImageInput[];
  }): Promise<{ turnId: string }>;
  interruptTurn(threadId: string, turnId: string): Promise<void>;
  compactThread?(threadId: string): Promise<void>;
  unsubscribeThread?(threadId: string): Promise<void>;
  shutdown(): Promise<void>;
}

/**
 * Default model catalog for Gemini workers launched via the Antigravity CLI (`agy`).
 */
export const DEFAULT_GEMINI_MODELS: CodexModelInfo[] = [
  {
    id: 'gemini-4-neon',
    displayName: 'Gemini 4 Neon',
    description: 'Primary Gemini model (default xhigh) for orchestration, sub-orchestrators, critique, ideation, code, writing, and intent.',
    runtime: 'gemini',
    isDefault: true,
    hidden: false,
    defaultReasoningEffort: 'xhigh',
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'gemini-helium',
    displayName: 'Gemini Helium',
    description: 'Very fast, low-cost Gemini model for quick discovery and simple non-development leads only.',
    runtime: 'gemini',
    isDefault: false,
    hidden: false,
    defaultReasoningEffort: 'xhigh',
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
  {
    id: 'gemini-4-carbon',
    displayName: 'Gemini 4 Carbon',
    description: 'Antigravity Gemini model — use only when explicitly requested by the user.',
    runtime: 'gemini',
    isDefault: false,
    hidden: false,
    defaultReasoningEffort: 'medium',
    supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
  },
];

export function defaultEffortForModel(modelId?: string | null, cliDefault?: string | null): string {
  const m = String(modelId ?? '').trim().toLowerCase();
  if (m === 'gpt-6.3-astra') return 'xhigh';
  if (m === 'gemini-4-neon' || m === 'neon') return 'xhigh';
  if (m === 'gemini-helium' || m === 'helium') return 'xhigh';
  const fallback = String(cliDefault ?? '').trim();
  return fallback || 'medium';
}

export function inferRuntimeFromModel(modelId?: string | null): WorkerRuntime {
  const m = String(modelId ?? '').trim().toLowerCase();
  if (
    m.startsWith('gemini-') ||
    m === 'neon' ||
    m === 'helium' ||
    m === 'carbon' ||
    m === 'hydrogen' ||
    m === 'argon' ||
    m === 'pro' ||
    m === 'flash'
  ) {
    return 'gemini';
  }
  return 'codex';
}
