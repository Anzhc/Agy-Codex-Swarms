import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { locateCodexBinary } from './codex-locator.js';
import type { CodexBinaryInfo, CodexModelInfo, RuntimeBinaryInfo } from './types.js';
import { workerEnv, type RuntimeForkOrResumeOptions, type RuntimeImageInput, type WorkerRuntimeAdapter } from './runtime-adapter.js';

export interface JsonRpcServerRequest {
  id: string | number;
  method: string;
  params: Record<string, unknown>;
}

export interface JsonRpcNotification {
  method: string;
  params: Record<string, unknown>;
}

export interface DynamicToolDefinition {
  type: 'function';
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface StartThreadOptions {
  model: string;
  cwd: string;
  sandbox: 'read-only' | 'workspace-write' | 'danger-full-access';
  approvalPolicy: 'never' | 'on-request' | 'untrusted';
  approvalsReviewer?: 'user' | 'auto_review';
  developerInstructions?: string;
  baseInstructions?: string;
  dynamicTools?: DynamicToolDefinition[];
  serviceTier?: 'default' | 'fast';
  ephemeral?: boolean;
  config?: Record<string, unknown>;
}

export interface StartTurnOptions {
  threadId: string;
  text: string;
  effort?: string;
  model?: string;
  serviceTier?: 'default' | 'fast';
  cwd?: string;
  images?: RuntimeImageInput[];
}

function turnInput(opts: Pick<StartTurnOptions, 'text' | 'images'>) {
  return [
    { type: 'text', text: opts.text },
    ...(opts.images ?? []).map(img => ({ type: 'localImage', path: img.path })),
  ];
}

interface PendingRpc {
  method: string;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export class CodexAppServerClient extends EventEmitter {
  private proc: ChildProcess | null = null;
  private procGeneration = 0;
  private binaryInfo: CodexBinaryInfo | null = null;
  private startPromise: Promise<void> | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRpc>();
  private connected = false;
  private cachedModels: CodexModelInfo[] = [];

  getBinaryInfo(): CodexBinaryInfo | null {
    return this.binaryInfo;
  }

  getRuntimeBinaryInfo(): RuntimeBinaryInfo {
    try {
      return { runtime: 'codex', available: true, ...(this.binaryInfo ?? locateCodexBinary()) };
    } catch (err) {
      return {
        runtime: 'codex', available: false, path: null, version: null,
        source: 'not-found', error: (err as Error).message,
      };
    }
  }

  isConnected(): boolean {
    return this.connected && this.proc !== null && !this.proc.killed;
  }

  getCachedModels(): CodexModelInfo[] {
    return this.cachedModels;
  }

  async ensureStarted(): Promise<void> {
    if (this.isConnected()) return;
    if (this.startPromise) return this.startPromise;
    const starting = this.startInternal().finally(() => {
      if (this.startPromise === starting) this.startPromise = null;
    });
    this.startPromise = starting;
    return starting;
  }

  private disconnect(err: Error, terminate = false): void {
    const proc = this.proc;
    this.proc = null;
    this.connected = false;
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(err);
    }
    this.pending.clear();
    if (terminate && proc && !proc.killed && proc.exitCode == null && proc.signalCode == null) {
      // Detach first. Even a synchronous exit must not reach the worker error handler.
      try { proc.stdin?.end(); } catch { /* pipe closed */ }
      try { proc.kill(); } catch { /* process already gone */ }
    }
  }

  private async startInternal(): Promise<void> {
    const info = locateCodexBinary();
    this.binaryInfo = info;

    const proc = spawn(info.path, ['app-server', '--listen', 'stdio://'], {
      env: workerEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      shell: info.isCmdShim,
    });
    const gen = ++this.procGeneration;
    this.proc = proc;
    const isCurrent = () => gen === this.procGeneration && this.proc === proc;

    const rl = readline.createInterface({ input: proc.stdout! });
    rl.on('line', (line) => {
      if (isCurrent()) this.handleLine(line);
    });

    proc.stderr?.on('data', (chunk: Buffer) => {
      if (!isCurrent()) return;
      const text = chunk.toString('utf8').trim();
      if (text) {
        process.stderr.write(`[agy-codex-swarms:codex] ${text}\n`);
      }
    });

    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      if (!isCurrent()) return;
      this.disconnect(new Error(`codex app-server exited (code=${code}, signal=${signal})`));
      this.emit('exit', { code, signal });
    };
    proc.on('exit', onExit);
    proc.on('close', onExit);

    const onError = (err: Error) => {
      if (!isCurrent()) return;
      process.stderr.write(`[agy-codex-swarms:codex] app-server error: ${err.message}\n`);
      const wasConnected = this.connected;
      this.disconnect(err, true);
      if (wasConnected) this.emit('exit', { code: null, signal: null });
    };
    proc.on('error', onError);
    proc.stdin?.on('error', onError);
    rl.on('error', onError);

    try {
      await this.callRaw('initialize', {
        clientInfo: {
          name: 'agy-codex-swarms',
          title: 'Agy-Codex-Swarms Antigravity Harness',
          version: '0.3.0',
        },
        capabilities: {
          experimentalApi: true,
        },
      });
      if (!isCurrent()) throw new Error('codex app-server stopped during initialization');
      this.sendRaw({ jsonrpc: '2.0', method: 'initialized' });
      this.connected = true;
    } catch (err) {
      if (isCurrent()) this.disconnect(err as Error, true);
      throw err;
    }

    try {
      await this.listModels(true);
    } catch (err) {
      process.stderr.write(`[agy-codex-swarms:codex] initial model/list failed: ${(err as Error).message}\n`);
    }
  }

  private handleLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;

    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      return;
    }

    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === 'string';

    // Response to our client request
    if (hasId && !hasMethod) {
      const idNum = Number(msg.id);
      const req = this.pending.get(idNum);
      if (!req) return;
      this.pending.delete(idNum);
      clearTimeout(req.timer);
      if (msg.error) {
        const errObj = msg.error as { message?: string; code?: number; data?: unknown };
        req.reject(
          new Error(
            `${req.method} failed (${errObj.code ?? 'error'}): ${errObj.message ?? JSON.stringify(errObj)}`,
          ),
        );
      } else {
        req.resolve(msg.result);
      }
      return;
    }

    // Incoming request from Codex app-server (dynamic tool calls, approvals, user input)
    if (hasId && hasMethod) {
      const serverReq: JsonRpcServerRequest = {
        id: msg.id as string | number,
        method: msg.method as string,
        params: (msg.params as Record<string, unknown>) ?? {},
      };
      this.emit('serverRequest', serverReq);
      return;
    }

    // Server notification
    if (hasMethod) {
      const notif: JsonRpcNotification = {
        method: msg.method as string,
        params: (msg.params as Record<string, unknown>) ?? {},
      };
      this.emit('notification', notif);
    }
  }

  private sendRaw(payload: Record<string, unknown>): void {
    if (!this.proc || !this.proc.stdin || this.proc.stdin.destroyed) {
      throw new Error('codex app-server stdin is not available');
    }
    this.proc.stdin.write(JSON.stringify(payload) + '\n');
  }

  private callRaw<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 30000,
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`RPC timeout (${timeoutMs}ms) calling ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        method,
        resolve: resolve as (v: unknown) => void,
        reject,
        timer,
      });
      try {
        this.sendRaw({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err as Error);
      }
    });
  }

  async call<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = 30000,
  ): Promise<T> {
    await this.ensureStarted();
    return this.callRaw<T>(method, params, timeoutMs);
  }

  respondToServerRequest(id: string | number, result: Record<string, unknown>): void {
    this.sendRaw({ jsonrpc: '2.0', id, result });
  }

  respondErrorToServerRequest(id: string | number, code: number, message: string): void {
    this.sendRaw({ jsonrpc: '2.0', id, error: { code, message } });
  }

  async listModels(includeHidden = false): Promise<CodexModelInfo[]> {
    const res = await this.call<{ data?: Array<Record<string, unknown>> }>('model/list', {
      limit: 50,
      includeHidden,
    });
    const list: CodexModelInfo[] = (res.data ?? []).map((m) => ({
      runtime: 'codex',
      id: String(m.id ?? m.model ?? ''),
      displayName: String(m.displayName ?? m.id ?? ''),
      description: String(m.description ?? ''),
      isDefault: Boolean(m.isDefault),
      hidden: Boolean(m.hidden),
      defaultReasoningEffort: String(m.defaultReasoningEffort ?? 'medium'),
      supportedReasoningEfforts: Array.isArray(m.supportedReasoningEfforts)
        ? (m.supportedReasoningEfforts as Array<{ reasoningEffort?: string }>)
            .map((e) => String(e.reasoningEffort ?? ''))
            .filter(Boolean)
        : ['low', 'medium', 'high'],
    }));
    this.cachedModels = list;
    return includeHidden ? list : list.filter((m) => !m.hidden);
  }

  async startThread(opts: StartThreadOptions): Promise<{ threadId: string; raw: Record<string, unknown> }> {
    const params: Record<string, unknown> = {
      model: opts.model,
      cwd: opts.cwd,
      sandbox: opts.sandbox,
      approvalPolicy: opts.approvalPolicy,
      ephemeral: opts.ephemeral ?? false,
    };
    if (opts.approvalsReviewer) params.approvalsReviewer = opts.approvalsReviewer;
    if (opts.developerInstructions) params.developerInstructions = opts.developerInstructions;
    if (opts.baseInstructions) params.baseInstructions = opts.baseInstructions;
    if (opts.dynamicTools && opts.dynamicTools.length > 0) params.dynamicTools = opts.dynamicTools;
    if (opts.serviceTier === 'fast') params.serviceTier = 'fast';
    if (opts.config) params.config = opts.config;

    const res = await this.call<Record<string, unknown>>('thread/start', params, 45000);
    const thread = res.thread as { id?: string } | undefined;
    if (!thread?.id) {
      throw new Error(`thread/start did not return thread.id: ${JSON.stringify(res)}`);
    }
    return { threadId: thread.id, raw: res };
  }

  async forkThread(params: {
    threadId: string;
    cwd?: string;
    model?: string;
    developerInstructions?: string;
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
    approvalPolicy?: 'never' | 'on-request' | 'untrusted';
    approvalsReviewer?: 'user' | 'auto_review';
    excludeTurns?: boolean;
  }): Promise<{ threadId: string }> {
    const res = await this.call<Record<string, unknown>>('thread/fork', params, 45000);
    const thread = res.thread as { id?: string } | undefined;
    if (!thread?.id) {
      throw new Error(`thread/fork did not return thread.id: ${JSON.stringify(res)}`);
    }
    return { threadId: thread.id };
  }

  async resumeThread(params: {
    threadId: string;
    cwd?: string;
    model?: string;
    developerInstructions?: string;
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
    approvalPolicy?: 'never' | 'on-request' | 'untrusted';
    approvalsReviewer?: 'user' | 'auto_review';
    excludeTurns?: boolean;
  }): Promise<{ threadId: string }> {
    const res = await this.call<Record<string, unknown>>('thread/resume', params, 45000);
    const thread = res.thread as { id?: string } | undefined;
    return { threadId: thread?.id ?? params.threadId };
  }

  async compactThread(threadId: string): Promise<void> {
    await this.call('thread/compact/start', { threadId }, 45000);
  }

  async unsubscribeThread(threadId: string): Promise<void> {
    await this.call('thread/unsubscribe', { threadId }, 10000);
  }

  async readAccountRateLimits(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>(
      'account/rateLimits/read',
      { excludeResetCreditDetails: true },
      15000,
    );
  }

  async readAccountTokenUsage(): Promise<Record<string, unknown>> {
    return this.call<Record<string, unknown>>('account/usage/read', {}, 15000);
  }

  async listRecentThreads(limit = 20): Promise<Array<{
    id: string;
    createdAt: number;
    updatedAt: number;
    statusType: string;
    source: string;
    originator: string | null;
  }>> {
    const res = await this.call<{ data?: Array<Record<string, unknown>> }>(
      'thread/list',
      {
        limit: Math.max(1, Math.min(50, limit)),
        sortKey: 'updated_at',
        useStateDbOnly: true,
        sourceKinds: ['cli', 'vscode', 'exec', 'appServer'],
      },
      10000,
    );
    const items = Array.isArray(res?.data) ? res.data : [];
    const out: Array<{
      id: string;
      createdAt: number;
      updatedAt: number;
      statusType: string;
      source: string;
      originator: string | null;
    }> = [];
    for (const row of items) {
      if (!row || typeof row !== 'object') continue;
      const id = String(row.id ?? '');
      if (!id) continue;
      const createdAt = Number(row.createdAt ?? 0);
      const updatedAt = Number(row.updatedAt ?? createdAt);
      const st = row.status && typeof row.status === 'object' ? (row.status as { type?: string }).type : undefined;
      const src =
        typeof row.source === 'string'
          ? row.source
          : row.source && typeof row.source === 'object'
            ? Object.keys(row.source as Record<string, unknown>)[0] ?? 'unknown'
            : 'unknown';
      out.push({
        id,
        createdAt: Number.isFinite(createdAt) ? createdAt : 0,
        updatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
        statusType: String(st ?? 'unknown'),
        source: src,
        originator: row.originator ? String(row.originator) : null,
      });
    }
    return out;
  }

  async startTurn(opts: StartTurnOptions): Promise<{ turnId: string }> {
    const params: Record<string, unknown> = {
      threadId: opts.threadId,
      input: turnInput(opts),
    };
    if (opts.effort) params.effort = opts.effort;
    if (opts.model) params.model = opts.model;
    if (opts.serviceTier) params.serviceTier = opts.serviceTier;
    if (opts.cwd) params.cwd = opts.cwd;

    const res = await this.call<Record<string, unknown>>('turn/start', params, 45000);
    const turn = res.turn as { id?: string } | undefined;
    return { turnId: turn?.id ?? '' };
  }

  async steerTurn(params: {
    threadId: string;
    expectedTurnId: string;
    images?: RuntimeImageInput[];
    text: string;
  }): Promise<{ turnId: string }> {
    const res = await this.call<Record<string, unknown>>(
      'turn/steer',
      {
        threadId: params.threadId,
        expectedTurnId: params.expectedTurnId,
        input: turnInput(params),
      },
      20000,
    );
    return { turnId: String(res.turnId ?? params.expectedTurnId) };
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    await this.call('turn/interrupt', { threadId, turnId }, 15000);
  }

  async shutdown(): Promise<void> {
    this.startPromise = null;
    this.disconnect(new Error('codex app-server shut down'), true);
  }
}

/** Preserve the native client API for approvals, quota reads and existing consumers. */
export class CodexRuntimeAdapter extends EventEmitter implements WorkerRuntimeAdapter {
  readonly runtime = 'codex' as const;

  constructor(readonly client = new CodexAppServerClient()) {
    super();
    client.on('notification', (event: JsonRpcNotification) =>
      this.emit('notification', { ...event, runtime: this.runtime }));
    client.on('exit', (event) => this.emit('exit', event));
  }

  getBinaryInfo() { return this.client.getRuntimeBinaryInfo(); }
  isConnected() { return this.client.isConnected(); }
  ensureStarted() { return this.client.ensureStarted(); }
  getCachedModels() { return this.client.getCachedModels(); }
  listModels(includeHidden = false) { return this.client.listModels(includeHidden); }
  startThread(opts: StartThreadOptions) { return this.client.startThread(opts); }
  forkThread(opts: RuntimeForkOrResumeOptions) { return this.client.forkThread(opts); }
  resumeThread(opts: RuntimeForkOrResumeOptions) { return this.client.resumeThread(opts); }
  startTurn(opts: StartTurnOptions) { return this.client.startTurn(opts); }
  steerTurn(params: Parameters<CodexAppServerClient['steerTurn']>[0]) { return this.client.steerTurn(params); }
  interruptTurn(threadId: string, turnId: string) { return this.client.interruptTurn(threadId, turnId); }
  compactThread(threadId: string) { return this.client.compactThread(threadId); }
  unsubscribeThread(threadId: string) { return this.client.unsubscribeThread(threadId); }
  shutdown() { return this.client.shutdown(); }
}
