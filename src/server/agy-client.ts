import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { inferMimeType } from './board-store.js';
import { getAgyProbeDiagnostics, locateAgyBinary, locateAgyBinaryAsync } from './agy-locator.js';
import { DEFAULT_GEMINI_MODELS, workerEnv } from './runtime-adapter.js';
import type {
  RuntimeForkOrResumeOptions, RuntimeImageInput, RuntimeNotification, RuntimeStartThreadOptions,
  RuntimeStartTurnOptions, WorkerRuntimeAdapter,
} from './runtime-adapter.js';
import type { CodexModelInfo, RuntimeBinaryInfo } from './types.js';

type Json = Record<string, unknown>;
type Bridge = NonNullable<RuntimeStartThreadOptions['workerBridge']>;
type Notify = (method: string, params: Json) => void;

interface UsageCounters {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
}

const EMPTY_USAGE: UsageCounters = {
  inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0, totalTokens: 0,
};

const DEFAULT_ACP_IDLE_TIMEOUT_MS = 10 * 60 * 1000;

interface AcpInFlight {
  id: number;
  method: string;
  output?: TurnOutput;
  timer?: NodeJS.Timeout;
  resolve: (result: Json) => void;
  reject: (err: Error) => void;
}

class AcpPersistentSession {
  readonly proc: ChildProcess;
  readonly cwd: string;
  readonly lines: ReturnType<typeof createInterface>;
  initialized = false;
  sessionLoaded = false;
  closed = false;
  appliedModel = '';
  availableModels: string[] = [];
  configOptions: Json[] = [];
  private requestId = 0;
  private stderr = '';
  private idleTimer: NodeJS.Timeout | null = null;
  private inFlight: AcpInFlight | null = null;

  constructor(
    proc: ChildProcess,
    private st: AgyThreadState,
    private idleTimeoutMs: number,
  ) {
    this.proc = proc;
    this.cwd = st.cwd;
    this.lines = createInterface({ input: proc.stdout! });

    proc.once('error', (err) => this.handleClose(err));
    proc.stdin?.on('error', (err) => this.handleClose(err));
    this.lines.on('error', (err) => this.handleClose(err));
    proc.stderr?.on('data', (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4096);
    });
    onProcessEnd(proc, (code, signal) => {
      const msg = this.stderr.trim() || `agy acp exited unexpectedly (${signal ?? code})`;
      this.handleClose(new Error(msg));
    });
    this.lines.on('line', (line) => {
      if (this.closed) return;
      this.handleMessage(parseLine(line));
    });
  }

  isAlive(): boolean {
    return (
      !this.closed &&
      this.proc.exitCode == null &&
      this.proc.signalCode == null &&
      !this.proc.killed &&
      Boolean(this.proc.stdin && !this.proc.stdin.destroyed && !this.proc.stdin.writableEnded)
    );
  }

  clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  armIdleTimer(): void {
    this.clearIdleTimer();
    if (this.closed || this.idleTimeoutMs <= 0) return;
    this.idleTimer = setTimeout(() => this.close(), this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  sendRaw(payload: Json): void {
    if (!this.isAlive() || !this.proc.stdin) {
      throw new Error('agy acp stdin closed');
    }
    this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...payload }) + '\n');
  }

  request(method: string, params: Json, timeoutMs?: number, output?: TurnOutput): Promise<Json> {
    if (!this.isAlive()) {
      return Promise.reject(new Error('agy acp session is closed'));
    }
    if (this.inFlight) {
      return Promise.reject(new Error(`agy acp busy with ${this.inFlight.method}`));
    }
    this.clearIdleTimer();
    const id = ++this.requestId;
    return new Promise<Json>((resolve, reject) => {
      const entry: AcpInFlight = { id, method, output, resolve, reject };
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (this.inFlight === entry) {
            this.inFlight = null;
            this.close();
            reject(new Error(`agy acp timeout during ${method}`));
          }
        }, timeoutMs);
      }
      this.inFlight = entry;
      try {
        this.sendRaw({ id, method, params });
      } catch (err) {
        if (entry.timer) clearTimeout(entry.timer);
        if (this.inFlight === entry) this.inFlight = null;
        this.close();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  cancelActive(sessionId: string | null): void {
    const active = this.inFlight;
    if (!active) return;
    if (sessionId && this.isAlive()) {
      try {
        this.sendRaw({ method: 'session/cancel', params: { sessionId } });
      } catch {
        this.close();
        return;
      }
      const killTimer = setTimeout(() => {
        if (this.inFlight === active) this.close();
      }, 1500);
      killTimer.unref?.();
    } else {
      this.close();
    }
  }

  close(): void {
    this.handleClose();
  }

  private handleClose(err?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.clearIdleTimer();
    this.lines.close();
    if (this.st.acpSession === this) this.st.acpSession = null;
    if (this.st.activeProc === this.proc) this.st.activeProc = null;
    const pending = this.inFlight;
    this.inFlight = null;
    if (pending) {
      if (pending.timer) clearTimeout(pending.timer);
      if (this.st.interrupted && !err) {
        pending.resolve({ stopReason: 'cancelled' });
      } else {
        pending.reject(err ?? new Error('agy acp session closed'));
      }
    }
    terminateProcessTree(this.proc);
  }

  private handleMessage(msg: Json): void {
    const params = object(msg.params);
    if (msg.method === 'session/update') {
      if (
        this.inFlight?.method === 'session/prompt' &&
        this.inFlight.output &&
        (!params.sessionId || params.sessionId === this.st.sessionId)
      ) {
        this.inFlight.output.update(object(params.update));
      }
      return;
    }
    if (msg.method && msg.id != null) {
      if (msg.method === 'session/request_permission') {
        const options = Array.isArray(params.options) ? params.options.map(object) : [];
        const allow = !this.st.interrupted && autoApprove(this.st) &&
          options.find((o) => o.kind === 'allow_once' || o.kind === 'allow_always');
        const outcome = allow ? { outcome: 'selected', optionId: allow.optionId } : { outcome: 'cancelled' };
        try {
          this.sendRaw({ id: msg.id, result: { outcome } });
        } catch {
          this.close();
        }
      } else {
        try {
          this.sendRaw({ id: msg.id, error: { code: -32601, message: 'Method not supported' } });
        } catch {
          this.close();
        }
      }
      return;
    }

    const active = this.inFlight;
    if (!active || Number(msg.id) !== active.id) return;
    this.inFlight = null;
    if (active.timer) clearTimeout(active.timer);
    if (msg.error) {
      active.reject(new Error(String(object(msg.error).message ?? 'agy acp request failed')));
    } else {
      active.resolve(object(msg.result));
    }
  }
}

interface AgyThreadState extends RuntimeStartThreadOptions {
  threadId: string;
  sessionId: string | null;
  effort?: string;
  activeProc: ChildProcess | null;
  acpSession: AcpPersistentSession | null;
  activeTurnId: string | null;
  acpMode: boolean;
  mcpConfigPath: string | null;
  tempMcpConfig: boolean;
  instructionsSent: boolean;
  interrupted: boolean;
  committedUsage: UsageCounters | null;
  lastContextUsed: number;
  contextWindow?: number;
  cancel?: () => void;
}

export function resolveAgyModelFlag(model: string, effort?: string): string {
  if (/^(neon|carbon|hydrogen|argon)$/.test(model)) model = 'gemini-4-' + model;
  else if (model === 'helium') model = 'gemini-helium';
  if (!effort) return model;
  if (/^gemini-4-(neon|carbon|hydrogen)$/.test(model) || model === 'gemini-helium') {
    return `${model}-${effort}`;
  }
  return model;
}

function object(value: unknown): Json {
  return value && typeof value === 'object' ? value as Json : {};
}

function parseLine(line: string): Json {
  try { return object(JSON.parse(line)); } catch { return {}; }
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(text).join('');
  const block = object(value);
  return text(block.text ?? block.content ?? '');
}

function acpPrompt(prompt: string, images: RuntimeImageInput[] = []): Json[] {
  const blocks: Json[] = [{ type: 'text', text: prompt }];
  for (const img of images) {
    try {
      const stat = statSync(img.path);
      if (!stat.isFile() || stat.size > 15 * 1024 * 1024) continue;
      blocks.push({
        type: 'image', data: readFileSync(img.path).toString('base64'),
        mimeType: img.mimeType || inferMimeType(img.path, 'image'),
      });
    } catch {
      // A missing or unreadable attachment should not prevent sending the prompt.
    }
  }
  return blocks;
}

function bridgeEnv(bridge: Bridge) {
  return { AGY_SWARM_IPC_URL: bridge.ipcUrl, AGY_SWARM_WORKER_TOKEN: bridge.workerToken };
}

function bridgeServer(bridge: Bridge) {
  const script = bridge.bridgeScriptPath ?? fileURLToPath(new URL('./worker-bridge-mcp.mjs', import.meta.url));
  return { command: 'node', args: [script], env: bridgeEnv(bridge) };
}

function autoApprove(st: AgyThreadState): boolean {
  return st.approvalPolicy === 'never' ||
    (st.approvalPolicy === 'on-request' && st.approvalsReviewer === 'auto_review');
}

function terminateProcessTree(proc: ChildProcess): void {
  const running = () => proc.exitCode == null && proc.signalCode == null && !proc.killed;
  if (!running()) return;
  const killChild = () => {
    if (!running()) return;
    try { proc.stdin?.end(); } catch { /* pipe already closed */ }
    try { proc.kill(); } catch { /* process already gone */ }
  };
  // Keep the parent alive until taskkill has enumerated its descendants.
  if (process.platform === 'win32' && typeof proc.pid === 'number' && proc.pid > 0) {
    try {
      const taskkill = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
      execFile(taskkill, ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, err => {
        if (err) killChild();
      });
      return;
    } catch {
      // Fall back to terminating just the child if taskkill cannot be started.
    }
  }
  killChild();
}

// Prefer 'close' so the final stdout chunk is processed. A grandchild can
// inherit a pipe and keep it open indefinitely after the CLI itself exits.
function onProcessEnd(proc: ChildProcess, callback: (code: number | null, signal: NodeJS.Signals | null) => void) {
  let timer: NodeJS.Timeout | undefined;
  const close = (code: number | null, signal: NodeJS.Signals | null) => {
    clearTimeout(timer);
    proc.off('close', close);
    callback(code, signal);
  };
  proc.once('close', close);
  proc.once('exit', (code, signal) => { timer = setTimeout(close, 250, code, signal); });
}

function finiteNumber(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function parseUsageCounters(value: unknown): UsageCounters | null {
  const u = object(value);
  const inputTokens = finiteNumber(u.inputTokens ?? u.input_tokens ?? u.promptTokenCount);
  const outputTokens = finiteNumber(u.outputTokens ?? u.output_tokens ?? u.candidatesTokenCount);
  const cachedInputTokens = finiteNumber(
    u.cachedInputTokens ?? u.cached_input_tokens ?? u.cachedReadTokens ?? u.cache_read_tokens ?? u.cachedContentTokenCount,
  );
  const reasoningOutputTokens = finiteNumber(
    u.reasoningOutputTokens ?? u.reasoning_tokens ?? u.thoughtTokens ?? u.thinking_tokens ?? u.thoughtsTokenCount,
  );
  const totalTokens = finiteNumber(u.totalTokens ?? u.total_tokens ?? u.totalTokenCount);
  if (inputTokens == null && outputTokens == null && cachedInputTokens == null && reasoningOutputTokens == null && totalTokens == null) {
    return null;
  }
  const inp = inputTokens ?? 0;
  const out = outputTokens ?? 0;
  return {
    inputTokens: inp,
    outputTokens: out,
    cachedInputTokens: cachedInputTokens ?? 0,
    reasoningOutputTokens: reasoningOutputTokens ?? 0,
    totalTokens: totalTokens ?? inp + out,
  };
}

function addUsage(a: UsageCounters, b: UsageCounters): UsageCounters {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedInputTokens: a.cachedInputTokens + b.cachedInputTokens,
    reasoningOutputTokens: a.reasoningOutputTokens + b.reasoningOutputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
  };
}

/** Both protocols describe the same message, reasoning and tool lifecycle. */
class TurnOutput {
  finalText = '';
  turnUsage: UsageCounters | null = null;
  private tools = new Map<string, string>();
  private thoughtBuffer = '';

  constructor(
    private notify: Notify,
    private baseUsage: UsageCounters | null = null,
    public lastContextUsed = 0,
    public contextWindow?: number,
  ) {}

  flushThought() {
    const cleaned = this.thoughtBuffer.trim();
    this.thoughtBuffer = '';
    if (cleaned) {
      this.notify('item/completed', {
        item: { type: 'reasoning', id: 'rsn-' + randomUUID().slice(0, 8), summary: [cleaned] },
      });
    }
  }

  private emitUsage(last?: Json | null) {
    const tokenUsage: Json = {};
    if (this.baseUsage || this.turnUsage) {
      tokenUsage.total = addUsage(this.baseUsage ?? EMPTY_USAGE, this.turnUsage ?? EMPTY_USAGE);
    }
    if (last) tokenUsage.last = last;
    else if (this.lastContextUsed > 0) tokenUsage.last = { totalTokens: this.lastContextUsed };
    if (this.contextWindow != null && this.contextWindow > 0) {
      tokenUsage.modelContextWindow = this.contextWindow;
    }
    if (tokenUsage.total || tokenUsage.last || tokenUsage.modelContextWindow != null) {
      this.notify('thread/tokenUsage/updated', { tokenUsage });
    }
  }

  private recordUsage(event: Json, type: unknown, isTurnResult: boolean) {
    const structured = object(event.tokenUsage);
    if ((structured.total && typeof structured.total === 'object') || (structured.last && typeof structured.last === 'object')) {
      const lastObj = object(structured.last);
      const lastTok = finiteNumber(lastObj.totalTokens);
      if (lastTok != null && lastTok > 0) this.lastContextUsed = lastTok;
      const win = finiteNumber(structured.modelContextWindow ?? structured.size);
      if (win != null && win > 0) this.contextWindow = win;
      this.notify('thread/tokenUsage/updated', { tokenUsage: structured });
      return;
    }

    // ACP usage_update reports current context occupancy (`used` / `size`),
    // plus optional cumulative per-turn totals under `_meta.antigravity.turnUsage`.
    if (type === 'usage_update') {
      const used = finiteNumber(event.used);
      const size = finiteNumber(event.size ?? event.modelContextWindow);
      if (used != null && used > 0) this.lastContextUsed = used;
      if (size != null && size > 0) this.contextWindow = size;
      const metaTurn = parseUsageCounters(object(object(event._meta).antigravity).turnUsage ?? event.usage ?? event.usageMetadata);
      if (metaTurn) this.turnUsage = metaTurn;
      this.emitUsage(this.lastContextUsed > 0 ? { totalTokens: this.lastContextUsed } : used === 0 ? { totalTokens: 0 } : null);
      return;
    }

    // agy stream-json emits per-step usage on `step_update` and cumulative turn usage on `result`.
    if (event.event === 'step_update') {
      const step = object(event.step_update);
      const stepCounters = parseUsageCounters(step.usage);
      if (stepCounters) {
        if (stepCounters.totalTokens > 0) this.lastContextUsed = stepCounters.totalTokens;
        if (step.state === 'DONE') this.turnUsage = addUsage(this.turnUsage ?? EMPTY_USAGE, stepCounters);
        this.emitUsage({ ...stepCounters });
      }
      return;
    }

    // Turn-end summaries carry cumulative usage across all steps of the turn,
    // never current context occupancy (unless they explicitly supply `used`).
    if (isTurnResult || type === 'result' || type === 'final') {
      const payload = event.event === 'result' && event.result && typeof event.result === 'object' ? object(event.result) : event;
      const raw = payload.usage ?? payload.usageMetadata ?? payload;
      const rawObj = object(raw);
      const counters = parseUsageCounters(rawObj);
      const used = finiteNumber(rawObj.used ?? payload.used);
      const size = finiteNumber(rawObj.modelContextWindow ?? rawObj.size ?? payload.modelContextWindow ?? payload.size);
      if (size != null && size > 0) this.contextWindow = size;
      if (used != null && used > 0) this.lastContextUsed = used;
      if (counters) this.turnUsage = counters;
      if (counters || (used != null && used > 0) || (size != null && size > 0)) this.emitUsage();
      return;
    }

    const raw = event.usage ?? event.usageMetadata ??
      (event.inputTokens != null || event.totalTokens != null || event.input_tokens != null ||
        event.total_tokens != null || event.used != null ? event : null);
    if (!raw) return;
    const rawObj = object(raw);
    const size = finiteNumber(rawObj.modelContextWindow ?? rawObj.size);
    if (size != null && size > 0) this.contextWindow = size;
    const used = finiteNumber(rawObj.used);
    const counters = parseUsageCounters(rawObj);
    if (used != null && used > 0) this.lastContextUsed = used;
    else if (counters && counters.totalTokens > 0) this.lastContextUsed = counters.totalTokens;
    if (counters) this.turnUsage = counters;
    this.emitUsage(used != null ? { totalTokens: used } : counters ? { ...counters } : null);
  }

  update(event: Json, isTurnResult = false) {
    const type = event.sessionUpdate ?? event.type ?? event.event;
    this.recordUsage(event, type, isTurnResult);

    if (type === 'message' || type === 'assistant') {
      const message = object(event.message);
      if ((message.role ?? event.role) === 'user') return;
      const content = message.content ?? event.content;
      if (Array.isArray(content)) {
        for (const block of content) this.update(typeof block === 'string' ? { type: 'text', text: block } : object(block));
        return;
      }
    }

    switch (type) {
      case 'agent_message_chunk':
      case 'delta':
      case 'text':
      case 'assistant':
      case 'message': {
        const delta = text(event.text ?? (typeof event.delta === 'boolean' ? null : event.delta) ?? event.content ?? event.message);
        if (delta) {
          this.flushThought();
          this.finalText += delta;
          this.notify('item/agentMessage/delta', { delta });
        }
        break;
      }
      case 'agent_thought_chunk':
      case 'thought':
      case 'reasoning':
      case 'thinking': {
        const delta = text(event.text ?? event.content ?? event.thought ?? event.reasoning ?? event.thinking ?? event.delta);
        if (delta) {
          this.thoughtBuffer = (this.thoughtBuffer + delta).slice(-12000);
          this.notify('item/reasoning/summaryTextDelta', { delta });
        }
        break;
      }
      case 'tool_call':
      case 'tool_use':
      case 'tool_call_update':
      case 'tool_result': {
        this.flushThought();
        const id = String(event.toolCallId ?? event.tool_call_id ?? event.tool_use_id ?? event.tool_id ?? event.id ?? randomUUID());
        const name = String(event.name ?? event.tool_name ?? event.title ?? this.tools.get(id) ?? 'tool');
        const outText = text(event.rawOutput ?? event.output ?? event.result ?? event.content);
        const item = { type: 'mcpToolCall', id, name, ...(outText ? { output: outText } : {}) };
        if (type === 'tool_use' || type === 'tool_call') {
          this.tools.set(id, name);
          this.notify('item/started', { item });
        }
        if (type === 'tool_result' || event.status === 'completed' || event.status === 'failed') {
          this.tools.delete(id);
          this.notify('item/completed', { item: { ...item, status: event.status ?? 'completed' } });
        }
        break;
      }
      case 'result':
      case 'final':
        this.flushThought();
        this.finalText = text(event.result ?? event.text ?? event.content ?? event.message ?? event.final) || this.finalText;
        break;
    }
  }
}

export class AgyCliClient extends EventEmitter implements WorkerRuntimeAdapter {
  readonly runtime = 'gemini' as const;
  private threads = new Map<string, AgyThreadState>();
  private models = [...DEFAULT_GEMINI_MODELS];
  private started = false;
  private starting?: Promise<void>;
  private spawnFn: typeof spawn;

  constructor(private opts: {
    binaryInfo?: RuntimeBinaryInfo;
    spawnFn?: typeof spawn;
    acpTimeoutMs?: number;
    acpIdleTimeoutMs?: number;
    preferStreamJson?: boolean;
  } = {}) {
    super();
    this.spawnFn = opts.spawnFn ?? spawn;
  }

  getBinaryInfo(forceRefresh = false) {
    return this.opts.binaryInfo ?? locateAgyBinary(forceRefresh);
  }

  getProbeDiagnostics() {
    return this.opts.binaryInfo ? [] : getAgyProbeDiagnostics();
  }

  async recheckBinary(): Promise<{ info: RuntimeBinaryInfo; models: CodexModelInfo[] }> {
    const info = this.opts.binaryInfo ?? await locateAgyBinaryAsync(true);
    if (!info.available || !info.path) {
      this.started = false;
      return { info, models: this.models };
    }
    this.started = true;
    await this.refreshModels().catch(() => {
      // Discovery is optional. Older CLIs may not implement the models command.
    });
    return { info, models: this.models };
  }

  isConnected() {
    return this.started && this.getBinaryInfo().available;
  }

  async ensureStarted() {
    if (this.starting) return this.starting;
    if (this.isConnected()) return;
    let info = this.getBinaryInfo();
    if ((!info.available || !info.path) && !this.opts.binaryInfo) {
      // Automatically re-probe once asynchronously so a transient startup miss recovers seamlessly.
      info = await locateAgyBinaryAsync(true);
    }
    if (!info.available || !info.path) {
      throw new Error(info.error || 'Install the Antigravity CLI (agy), sign in with Google, or set AGY_BIN.');
    }
    this.started = true;
    this.starting = this.refreshModels().catch(() => {
      // Discovery is optional. Older CLIs may not implement the models command.
    }).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  getCachedModels() { return this.models; }

  async listModels(includeHidden = false) {
    return includeHidden ? this.models : this.models.filter(m => !m.hidden);
  }

  /** Read live Gemini + 3P quota via non-interactive `agy usage --json` (never blocks the event loop). */
  async readUsageLimits(timeoutMs = 15_000): Promise<Record<string, unknown>> {
    const info = this.getBinaryInfo();
    if (!info.available || !info.path) {
      throw new Error(info.error || 'Antigravity CLI (agy) is not available');
    }
    const isCmdShim = Boolean(info.isCmdShim);
    const cmd = isCmdShim && process.platform === 'win32' ? `"${info.path}"` : info.path;
    const raw = await new Promise<string>((resolve, reject) => {
      const proc = this.spawnFn(cmd, ['usage', '--json'], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: isCmdShim,
      });
      let stdout = '';
      let stderr = '';
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(stdout);
      };
      const timer = setTimeout(() => {
        terminateProcessTree(proc);
        done(new Error(`agy usage --json timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      timer.unref?.();
      proc.stdout?.on('data', (chunk) => {
        if (stdout.length < 1024 * 1024) stdout += chunk.toString('utf8');
      });
      proc.stderr?.on('data', (chunk) => {
        if (stderr.length < 8192) stderr += chunk.toString('utf8');
      });
      proc.once('error', (err) => done(err));
      onProcessEnd(proc, (code, signal) => {
        if (code === 0) done();
        else done(new Error((stderr || stdout || `agy usage failed (${signal ?? code})`).trim().slice(0, 400)));
      });
    });
    const trimmed = raw.trim();
    if (!trimmed) throw new Error('agy usage --json returned empty output');
    const firstBrace = trimmed.indexOf('{');
    const jsonText = firstBrace >= 0 ? trimmed.slice(firstBrace) : trimmed;
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('agy usage --json returned invalid JSON');
    }
    return parsed;
  }

  private async refreshModels() {
    const proc = this.launch(['models']);
    proc.stdin?.on('error', () => {}).end();
    proc.stderr?.resume();
    let output = '';
    proc.stdout?.on('data', chunk => { output += chunk; });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { terminateProcessTree(proc); resolve(); }, 5000);
      proc.once('error', err => { clearTimeout(timer); reject(err); });
      onProcessEnd(proc, code => {
        clearTimeout(timer);
        if (code === 0) resolve();
        else reject(new Error('agy models failed'));
      });
    });
    const models = new Map(DEFAULT_GEMINI_MODELS.map(m => [m.id, m]));
    for (const [id] of output.matchAll(/\bgemini-[\w.-]*\w\b/g)) {
      if (models.has(id)) continue;
      models.set(id, {
        id, displayName: id, runtime: 'gemini', isDefault: false, hidden: false,
        description: 'Available via Antigravity CLI', defaultReasoningEffort: '', supportedReasoningEfforts: [],
      });
    }
    this.models = [...models.values()];
  }

  async startThread(opts: RuntimeStartThreadOptions) {
    return this.resumeThread({ ...opts, threadId: 'agy-' + randomUUID().slice(0, 12) });
  }

  async resumeThread(opts: RuntimeForkOrResumeOptions & Pick<RuntimeStartThreadOptions, 'workerBridge' | 'nodePath'>) {
    await this.ensureStarted();
    const { threadId } = opts;
    const prev = this.threads.get(threadId);
    if (prev?.activeTurnId) throw new Error('Cannot resume an active Gemini thread');
    const bridge = opts.workerBridge ?? prev?.workerBridge;
    const existingSessionId = prev?.sessionId ?? (threadId.startsWith('agy-') ? null : threadId);
    const st: AgyThreadState = {
      threadId, sessionId: existingSessionId,
      model: opts.model ?? prev?.model ?? DEFAULT_GEMINI_MODELS[0].id,
      effort: prev?.effort, cwd: opts.cwd ?? prev?.cwd ?? process.cwd(),
      sandbox: opts.sandbox ?? prev?.sandbox ?? 'workspace-write',
      approvalPolicy: opts.approvalPolicy ?? prev?.approvalPolicy ?? 'on-request',
      approvalsReviewer: opts.approvalsReviewer ?? prev?.approvalsReviewer,
      developerInstructions: opts.developerInstructions ?? prev?.developerInstructions,
      nodePath: opts.nodePath ?? prev?.nodePath,
      workerBridge: bridge, activeProc: null, acpSession: null, activeTurnId: null,
      acpMode: prev?.acpMode ?? !this.opts.preferStreamJson,
      mcpConfigPath: bridge?.mcpConfigPath ?? null, tempMcpConfig: false,
      instructionsSent: Boolean(prev?.instructionsSent || existingSessionId), interrupted: false,
      committedUsage: prev?.committedUsage ?? null,
      lastContextUsed: prev?.lastContextUsed ?? 0,
      contextWindow: prev?.contextWindow,
    };
    if (bridge && (!bridge.mcpConfigPath || (bridge.bridgeScriptPath && existsSync(bridge.bridgeScriptPath)))) {
      const path = join(tmpdir(), 'agy-codex-swarms-' + randomUUID() + '.json');
      const config = { mcpServers: { swarm: bridgeServer(bridge) } };
      writeFileSync(path, JSON.stringify(config), { mode: 0o600, flag: 'wx' });
      st.mcpConfigPath = path;
      st.tempMcpConfig = true;
    }
    if (prev) {
      prev.acpSession?.close();
      this.removeConfig(prev);
    }
    this.threads.set(threadId, st);
    return { threadId };
  }

  private removeConfig(st: AgyThreadState) {
    if (st.tempMcpConfig && st.mcpConfigPath) rmSync(st.mcpConfigPath, { force: true });
  }

  async startTurn(opts: RuntimeStartTurnOptions) {
    const { threadId } = opts;
    const st = this.threads.get(threadId);
    if (!st) throw new Error('Unknown Gemini thread: ' + threadId);
    if (st.activeTurnId) throw new Error('Gemini thread already has an active turn');
    const turnId = 'turn-' + randomUUID().slice(0, 8);
    st.activeTurnId = turnId;
    st.interrupted = false;
    st.model = opts.model ?? st.model;
    st.cwd = opts.cwd ?? st.cwd;
    st.effort = opts.effort ?? st.effort;

    const notify: Notify = (method, params) => {
      this.emit('notification', {
        runtime: this.runtime, method, params: { threadId, ...params },
      } satisfies RuntimeNotification);
    };
    const output = new TurnOutput(notify, st.committedUsage, st.lastContextUsed, st.contextWindow);
    let prompt = opts.text;
    if (!st.instructionsSent && st.developerInstructions) {
      prompt = '[System / Swarm Instructions]\n' + st.developerInstructions + '\n\n---\n\n' + prompt;
    }

    notify('turn/started', { turn: { id: turnId } });
    // Return the id before even a synchronous launch failure can complete the turn.
    setImmediate(async () => {
      let error: { message: string } | undefined;
      try {
        if (!st.interrupted) await this.runTurn(st, prompt, output, opts.images);
      } catch (err) {
        if (!st.interrupted) error = { message: err instanceof Error ? err.message : String(err) };
      }
      const status = st.interrupted ? 'interrupted' : error ? 'failed' : 'completed';
      if (output.turnUsage) st.committedUsage = addUsage(st.committedUsage ?? EMPTY_USAGE, output.turnUsage);
      if (output.lastContextUsed > 0) st.lastContextUsed = output.lastContextUsed;
      if (output.contextWindow != null && output.contextWindow > 0) st.contextWindow = output.contextWindow;
      st.activeTurnId = null;
      output.flushThought();
      const text = output.finalText.trim();
      if (text) {
        notify('item/completed', { item: { type: 'agentMessage', id: 'msg-' + randomUUID().slice(0, 8), text } });
      }
      notify('turn/completed', { turn: { id: turnId, status, error } });
    });
    return { turnId };
  }

  private launch(args: string[], st?: AgyThreadState): ChildProcess {
    const info = this.getBinaryInfo();
    if (!info.path) throw new Error(info.error || 'Missing agy binary');
    const bridge = st?.workerBridge;
    const env = workerEnv();
    if (st?.nodePath) env.NODE_PATH = [st.nodePath, env.NODE_PATH].filter(Boolean).join(delimiter);
    if (bridge) {
      Object.assign(env, bridgeEnv(bridge), { AGY_SWARM_ID: bridge.swarmId, AGY_SWARM_WORKER: bridge.workerName });
    }

    // Node joins shell arguments without quoting. Launch an npm shim's JS
    // entry point directly so multiline prompts never pass through cmd.exe.
    let command = info.path;
    if (info.isCmdShim && process.platform === 'win32') {
      command = '"' + command + '"';
      if (args[0] === '-p') {
        const shim = readFileSync(info.path, 'utf8');
        const entry = /"%_prog%"\s+"%dp0%[\\/]([^"]+\.[cm]?js)"\s+%\*/i.exec(shim)?.[1];
        if (entry && /SET "_prog=node"/i.test(shim)) {
          return this.spawnFn(process.execPath, [join(dirname(info.path), entry), ...args], {
            cwd: st?.cwd, env, stdio: 'pipe', windowsHide: true, shell: false,
          });
        }
        if (args.some(arg => /["%!\r\n]/.test(arg))) {
          throw new Error('This prompt requires the native agy.exe for stream-json. Set AGY_BIN to its path.');
        }
        args = args.map(arg => '"' + arg + '"');
      }
    }
    return this.spawnFn(command, args, {
      cwd: st?.cwd, env, stdio: 'pipe', windowsHide: true, shell: info.isCmdShim ?? false,
    });
  }

  private async runTurn(st: AgyThreadState, prompt: string, output: TurnOutput, images?: RuntimeImageInput[]) {
    const model = resolveAgyModelFlag(st.model, st.effort);
    if (st.acpMode) {
      let initialized = false;
      try {
        await this.runAcpTurn(st, prompt, model, output, images, () => { initialized = true; });
        return;
      } catch (err) {
        // Never replay a prompt which may already have run tools.
        if (initialized || st.interrupted) throw err;
        st.acpMode = false;
      }
    }

    const args = ['-p', prompt, '--output-format', 'stream-json', '--model', model];
    if (st.sessionId) args.push('--resume', st.sessionId);
    if (st.mcpConfigPath) args.push('--settings', st.mcpConfigPath);
    if (autoApprove(st)) args.push('--dangerously-skip-permissions');
    st.instructionsSent = true;
    await this.runStreamJsonProcess(st, args, output);
  }

  private async ensureAcpSession(
    st: AgyThreadState,
    model: string,
    onInitialized: () => void,
  ): Promise<AcpPersistentSession> {
    const existing = st.acpSession;
    if (existing && existing.isAlive() && existing.sessionLoaded && existing.cwd === st.cwd) {
      existing.clearIdleTimer();
      onInitialized();
      return existing;
    }
    existing?.close();

    const acpArgs = ['acp', '--stdio', '--include-default-customizations=false'];
    if (autoApprove(st)) acpArgs.push('--dangerously-skip-permissions');
    const proc = this.launch(acpArgs, st);
    const session = new AcpPersistentSession(
      proc,
      st,
      this.opts.acpIdleTimeoutMs ?? DEFAULT_ACP_IDLE_TIMEOUT_MS,
    );
    st.acpSession = session;
    st.activeProc = proc;
    const timeoutMs = this.opts.acpTimeoutMs ?? 30000;

    try {
      if (st.interrupted) throw new Error('Gemini turn interrupted before ACP initialization');
      await session.request(
        'initialize',
        { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'agy-codex-swarms', version: '1.0.0' } },
        timeoutMs,
      );
      if (st.interrupted) throw new Error('Gemini turn interrupted during ACP initialization');
      session.initialized = true;
      onInitialized();

      const mcpServers = [];
      if (st.workerBridge) {
        const { command, args, env } = bridgeServer(st.workerBridge);
        mcpServers.push({
          name: 'swarm',
          command,
          args,
          env: Object.entries(env).map(([name, value]) => ({ name, value })),
        });
      }
      const sessionParams = { cwd: st.cwd, mcpServers, model };
      const result = st.sessionId
        ? await session.request('session/load', { ...sessionParams, sessionId: st.sessionId }, timeoutMs)
        : await session.request('session/new', sessionParams, timeoutMs);
      if (st.interrupted) throw new Error('Gemini turn interrupted during ACP session setup');

      if (typeof result.sessionId === 'string') st.sessionId = result.sessionId;
      if (!st.sessionId) throw new Error('agy acp did not return a sessionId');

      const models = object(result.models);
      session.appliedModel = typeof models.currentModelId === 'string' ? models.currentModelId : model;
      session.availableModels = Array.isArray(models.availableModels)
        ? models.availableModels.map((m) => String(object(m).modelId ?? ''))
        : [];
      session.configOptions = Array.isArray(result.configOptions) ? result.configOptions.map(object) : [];
      session.sessionLoaded = true;
      return session;
    } catch (err) {
      session.close();
      throw err;
    }
  }

  private async applyAcpModelIfNeeded(session: AcpPersistentSession, st: AgyThreadState, model: string): Promise<void> {
    if (!st.sessionId || session.appliedModel === model) return;
    const timeoutMs = this.opts.acpTimeoutMs ?? 30000;
    const tryConfig = async (method: string, params: Json) => {
      try {
        await session.request(method, params, timeoutMs);
      } catch {
        // Older or restricted ACP servers may reject optional config mutations.
      }
    };
    if (session.availableModels.includes(model)) {
      await tryConfig('session/set_model', { sessionId: st.sessionId, modelId: model });
    } else {
      const baseModel = model.replace(/-(low|medium|high|xhigh|max)$/, '');
      const modelOpt = session.configOptions.find((c) => c.id === 'model');
      const modelVals = Array.isArray(modelOpt?.options)
        ? modelOpt.options.map((o) => String(object(o).value ?? ''))
        : [];
      if (modelVals.includes(baseModel) && modelOpt?.currentValue !== baseModel) {
        await tryConfig('session/set_config_option', { sessionId: st.sessionId, configId: 'model', value: baseModel });
        if (st.interrupted) return;
      }
      const effort = /-(low|medium|high|xhigh|max)$/.exec(model)?.[1] ?? st.effort;
      const effortOpt = session.configOptions.find((c) => c.id === 'thought_level');
      const effortVals = Array.isArray(effortOpt?.options)
        ? effortOpt.options.map((o) => String(object(o).value ?? ''))
        : [];
      if (effort && effortVals.includes(effort) && effortOpt?.currentValue !== effort) {
        await tryConfig('session/set_config_option', {
          sessionId: st.sessionId,
          configId: 'thought_level',
          value: effort,
        });
      }
    }
    if (!st.interrupted) session.appliedModel = model;
  }

  private async runAcpTurn(
    st: AgyThreadState,
    prompt: string,
    model: string,
    output: TurnOutput,
    images: RuntimeImageInput[] | undefined,
    onInitialized: () => void,
  ): Promise<void> {
    // session/cancel only applies to a prompt. During startup, abort the pending
    // handshake or model configuration by closing the process and its request.
    st.cancel = () => st.acpSession?.close();
    let session: AcpPersistentSession | undefined;
    try {
      session = await this.ensureAcpSession(st, model, onInitialized);
      if (st.interrupted) return;
      st.activeProc = session.proc;
      await this.applyAcpModelIfNeeded(session, st, model);
      if (st.interrupted) return;
      st.cancel = () => session?.cancelActive(st.sessionId);
      st.instructionsSent = true;
      const result = await session.request(
        'session/prompt',
        { sessionId: st.sessionId, prompt: acpPrompt(prompt, images) },
        undefined,
        output,
      );
      if (st.interrupted) return;
      output.update(result, true);
      if (result.stopReason === 'cancelled') st.interrupted = true;
    } finally {
      st.cancel = undefined;
      if (session?.isAlive()) session.armIdleTimer();
      else session?.close();
    }
  }

  private runStreamJsonProcess(st: AgyThreadState, args: string[], output: TurnOutput): Promise<void> {
    const proc = this.launch(args, st);
    st.activeProc = proc;
    return new Promise((resolve, reject) => {
      let settled = false;
      let stderr = '';
      let streamError = '';
      const lines = createInterface({ input: proc.stdout! });
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        lines.close();
        st.activeProc = null;
        st.cancel = undefined;
        terminateProcessTree(proc);
        if (error) reject(error);
        else resolve();
      };

      proc.once('error', finish);
      proc.stdin?.on('error', finish);
      lines.on('error', finish);
      proc.stderr?.on('data', (chunk) => {
        stderr = (stderr + chunk).slice(-4096);
      });
      onProcessEnd(proc, (code, signal) => {
        if (settled) return;
        if (code === 0 && !streamError) finish();
        else finish(new Error(streamError || stderr.trim() || 'agy exited unexpectedly (' + (signal ?? code) + ')'));
      });

      st.cancel = () => finish();

      lines.on('line', (line) => {
        if (settled || st.interrupted) return;
        const event = parseLine(line);
        const id = event.conversationId ?? event.session_id ?? event.sessionId;
        if (typeof id === 'string' && id) st.sessionId = id;
        if (event.type === 'error' || event.is_error || event.status === 'error') {
          streamError = text(event.message ?? object(event.error).message ?? event.error ?? event.result) || 'agy turn failed';
        } else {
          output.update(event);
        }
      });
      proc.stdin?.end();
    });
  }

  async compactThread(threadId: string) {
    const st = this.threads.get(threadId);
    if (!st) throw new Error('Unknown Gemini thread: ' + threadId);
    if (st.activeTurnId) throw new Error('Gemini thread already has an active turn');
    if (!st.sessionId) return;
    await this.ensureStarted();
    const compactId = 'compact-' + randomUUID().slice(0, 8);
    st.activeTurnId = compactId;
    st.interrupted = false;
    const notify: Notify = (method, params) => {
      if (method === 'thread/tokenUsage/updated') {
        this.emit('notification', { runtime: this.runtime, method, params: { threadId, ...params } } satisfies RuntimeNotification);
      }
    };
    const output = new TurnOutput(notify, st.committedUsage, st.lastContextUsed, st.contextWindow);
    try {
      await this.runTurn(st, '/compact', output);
      if (output.turnUsage) st.committedUsage = addUsage(st.committedUsage ?? EMPTY_USAGE, output.turnUsage);
      if (output.lastContextUsed > 0) st.lastContextUsed = output.lastContextUsed;
      if (output.contextWindow != null && output.contextWindow > 0) st.contextWindow = output.contextWindow;
    } finally {
      if (st.activeTurnId === compactId) st.activeTurnId = null;
    }
  }

  async interruptTurn(threadId: string, turnId: string) {
    const st = this.threads.get(threadId);
    if (!st || st.activeTurnId !== turnId || st.interrupted) return;
    st.interrupted = true;
    st.cancel?.();
  }

  async unsubscribeThread(threadId: string) {
    const st = this.threads.get(threadId);
    if (!st) return;
    if (st.activeTurnId) await this.interruptTurn(threadId, st.activeTurnId);
    st.acpSession?.close();
    this.threads.delete(threadId);
    this.removeConfig(st);
  }

  async shutdown() {
    this.started = false;
    await Promise.all([...this.threads.keys()].map(id => this.unsubscribeThread(id)));
  }
}
