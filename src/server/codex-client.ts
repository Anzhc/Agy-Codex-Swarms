import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import readline from 'node:readline';
import { getCodexProbeDiagnostics, locateCodexBinary } from './codex-locator.js';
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
  /** Optional swarm ID used by CodexAppServerPool to isolate and shard processes per swarm. */
  swarmId?: string;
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

export interface CodexClientOptions {
  label?: string;
  skipInitialModelList?: boolean;
}

export interface CodexPoolOptions {
  maxWorkersPerProcess?: number;
  idleShardTtlMs?: number;
  clientFactory?: (opts?: CodexClientOptions) => CodexAppServerClient;
}

export interface CodexPoolStats {
  controlConnected: boolean;
  totalShards: number;
  maxWorkersPerProcess: number;
  shards: Array<{
    id: string;
    swarmId: string;
    connected: boolean;
    activeThreads: number;
    startingThreads: number;
  }>;
}

export const DEFAULT_MAX_WORKERS_PER_CODEX_SERVER = 6;
export const DEFAULT_IDLE_SHARD_TTL_MS = 60_000;

function configuredMaxWorkersPerServer(): number {
  const raw = Number(process.env.AGY_CODEX_SWARMS_MAX_WORKERS_PER_CODEX ?? '');
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_MAX_WORKERS_PER_CODEX_SERVER;
  return Math.max(1, Math.min(32, Math.floor(raw)));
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
  private readonly logPrefix: string;
  private readonly skipInitialModelList: boolean;

  constructor(opts: CodexClientOptions = {}) {
    super();
    this.logPrefix = opts.label ? `[agy-codex-swarms:codex:${opts.label}]` : '[agy-codex-swarms:codex]';
    this.skipInitialModelList = Boolean(opts.skipInitialModelList);
  }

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
        process.stderr.write(`${this.logPrefix} ${text}\n`);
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
      process.stderr.write(`${this.logPrefix} app-server error: ${err.message}\n`);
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

    if (!this.skipInitialModelList) {
      try {
        await this.listModels(true);
      } catch (err) {
        process.stderr.write(`${this.logPrefix} initial model/list failed: ${(err as Error).message}\n`);
      }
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

    const res = await this.call<Record<string, unknown>>('thread/start', params, 60000);
    const thread = res.thread as { id?: string } | undefined;
    if (!thread?.id) {
      throw new Error(`thread/start did not return thread.id: ${JSON.stringify(res)}`);
    }
    return { threadId: thread.id, raw: res };
  }

  async forkThread(params: {
    swarmId?: string;
    threadId: string;
    cwd?: string;
    model?: string;
    developerInstructions?: string;
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
    approvalPolicy?: 'never' | 'on-request' | 'untrusted';
    approvalsReviewer?: 'user' | 'auto_review';
    excludeTurns?: boolean;
    config?: Record<string, unknown>;
  }): Promise<{ threadId: string }> {
    const rpcParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
      if (k === 'swarmId' || v === undefined) continue;
      rpcParams[k] = v;
    }
    const res = await this.call<Record<string, unknown>>('thread/fork', rpcParams, 60000);
    const thread = res.thread as { id?: string } | undefined;
    if (!thread?.id) {
      throw new Error(`thread/fork did not return thread.id: ${JSON.stringify(res)}`);
    }
    return { threadId: thread.id };
  }

  async resumeThread(params: {
    swarmId?: string;
    threadId: string;
    cwd?: string;
    model?: string;
    developerInstructions?: string;
    sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
    approvalPolicy?: 'never' | 'on-request' | 'untrusted';
    approvalsReviewer?: 'user' | 'auto_review';
    excludeTurns?: boolean;
    config?: Record<string, unknown>;
  }): Promise<{ threadId: string }> {
    const rpcParams: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(params)) {
      if (k === 'swarmId' || v === undefined) continue;
      rpcParams[k] = v;
    }
    const res = await this.call<Record<string, unknown>>('thread/resume', rpcParams, 60000);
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

    const res = await this.call<Record<string, unknown>>('turn/start', params, 60000);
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

interface PoolShard {
  id: string;
  swarmId: string;
  client: CodexAppServerClient;
  threads: Set<string>;
  startingThreads: number;
  idleTimer: NodeJS.Timeout | null;
  retired: boolean;
}

/**
 * Per-swarm, worker-capped pool of `codex app-server` processes.
 * - Keeps swarms completely isolated so a busy marathon swarm never queues
 *   threads, shell commands, or Windows sandbox ACL setup for another swarm.
 * - Automatically shards large swarms across multiple `codex app-server`
 *   processes (default max 6 active workers per server).
 * - Uses a dedicated lightweight control client for model/quota/usage reads so
 *   telemetry never stalls behind worker turns.
 * - Reclaims idle worker shards automatically after `idleShardTtlMs`.
 */
export class CodexAppServerPool extends EventEmitter {
  readonly maxWorkersPerProcess: number;
  private readonly idleShardTtlMs: number;
  private readonly clientFactory: (opts?: CodexClientOptions) => CodexAppServerClient;
  private controlClient: CodexAppServerClient | null = null;
  private shardsBySwarm = new Map<string, PoolShard[]>();
  private threadToShard = new Map<string, PoolShard>();
  private pendingServerRequests = new Map<
    string | number,
    { shardId: string; client: CodexAppServerClient; originalId: string | number }
  >();
  private cachedModels: CodexModelInfo[] = [];
  private binaryInfo: CodexBinaryInfo | null = null;
  private nextShardSeq = 1;
  private shuttingDown = false;

  constructor(opts: CodexPoolOptions = {}) {
    super();
    this.maxWorkersPerProcess = Math.max(
      1,
      Math.min(32, Math.floor(opts.maxWorkersPerProcess ?? configuredMaxWorkersPerServer())),
    );
    this.idleShardTtlMs = Math.max(0, opts.idleShardTtlMs ?? DEFAULT_IDLE_SHARD_TTL_MS);
    this.clientFactory = opts.clientFactory ?? ((clientOpts) => new CodexAppServerClient(clientOpts));
  }

  private allShards(): PoolShard[] {
    const out: PoolShard[] = [];
    for (const list of this.shardsBySwarm.values()) out.push(...list);
    return out;
  }

  private getOrCreateControlClient(): CodexAppServerClient {
    if (this.controlClient) return this.controlClient;
    const client = this.clientFactory({
      label: 'control',
      skipInitialModelList: this.cachedModels.length > 0,
    });
    client.on('notification', (n: JsonRpcNotification) => {
      if (this.controlClient === client) this.emit('notification', n);
    });
    client.on('exit', () => {
      if (this.controlClient === client) {
        this.controlClient = null;
      }
    });
    this.controlClient = client;
    return client;
  }

  private syncMetadataFrom(client: CodexAppServerClient): void {
    const info = client.getBinaryInfo();
    if (info) this.binaryInfo = info;
    const models = client.getCachedModels();
    if (models.length > 0) this.cachedModels = models;
  }

  private clearIdleTimer(shard: PoolShard): void {
    if (shard.idleTimer) {
      clearTimeout(shard.idleTimer);
      shard.idleTimer = null;
    }
  }

  private scheduleIdleReclaim(shard: PoolShard): void {
    this.clearIdleTimer(shard);
    if (this.shuttingDown || shard.retired || shard.threads.size > 0 || shard.startingThreads > 0) return;
    if (this.idleShardTtlMs === 0) {
      this.retireShard(shard, false);
      return;
    }
    shard.idleTimer = setTimeout(() => {
      shard.idleTimer = null;
      if (shard.threads.size === 0 && shard.startingThreads === 0 && !shard.retired) {
        this.retireShard(shard, false);
      }
    }, this.idleShardTtlMs);
    shard.idleTimer.unref?.();
  }

  private dropPendingRequestsForShard(shardId: string): void {
    for (const [poolId, entry] of this.pendingServerRequests.entries()) {
      if (entry.shardId === shardId) this.pendingServerRequests.delete(poolId);
    }
  }

  private detachShard(shard: PoolShard): string[] {
    this.clearIdleTimer(shard);
    this.dropPendingRequestsForShard(shard.id);
    const affected = [...shard.threads];
    for (const tid of affected) {
      if (this.threadToShard.get(tid) === shard) this.threadToShard.delete(tid);
    }
    shard.threads.clear();
    const list = this.shardsBySwarm.get(shard.swarmId);
    if (list) {
      const next = list.filter((s) => s !== shard);
      if (next.length > 0) this.shardsBySwarm.set(shard.swarmId, next);
      else this.shardsBySwarm.delete(shard.swarmId);
    }
    return affected;
  }

  private retireShard(shard: PoolShard, emitExit: boolean, exitInfo?: { code: number | null; signal: NodeJS.Signals | null }): void {
    if (shard.retired) return;
    shard.retired = true;
    const affected = this.detachShard(shard);
    void shard.client.shutdown().catch(() => {});
    if (emitExit && affected.length > 0) {
      this.emit('exit', {
        code: exitInfo?.code ?? null,
        signal: exitInfo?.signal ?? null,
        swarmId: shard.swarmId,
        shardId: shard.id,
        threadIds: affected,
      });
    }
  }

  private createShard(swarmId: string): PoolShard {
    const seq = this.nextShardSeq++;
    const shortSwarm = swarmId.replace(/[^A-Za-z0-9_-]/g, '').slice(-8) || 'default';
    const id = `${shortSwarm}#${seq}`;
    const client = this.clientFactory({
      label: id,
      skipInitialModelList: this.cachedModels.length > 0,
    });
    const shard: PoolShard = {
      id,
      swarmId,
      client,
      threads: new Set<string>(),
      startingThreads: 0,
      idleTimer: null,
      retired: false,
    };

    client.on('notification', (n: JsonRpcNotification) => {
      if (!shard.retired) this.emit('notification', n);
    });
    client.on('serverRequest', (req: JsonRpcServerRequest) => {
      if (shard.retired) return;
      const poolId = `${shard.id}:${String(req.id)}`;
      this.pendingServerRequests.set(poolId, { shardId: shard.id, client, originalId: req.id });
      this.emit('serverRequest', { ...req, id: poolId });
    });
    client.on('exit', (info: { code?: number | null; signal?: NodeJS.Signals | null } = {}) => {
      if (shard.retired) return;
      shard.retired = true;
      const affected = this.detachShard(shard);
      if (affected.length > 0) {
        this.emit('exit', {
          code: info.code ?? null,
          signal: info.signal ?? null,
          swarmId: shard.swarmId,
          shardId: shard.id,
          threadIds: affected,
        });
      }
    });

    const list = this.shardsBySwarm.get(swarmId) ?? [];
    list.push(shard);
    this.shardsBySwarm.set(swarmId, list);
    return shard;
  }

  private reserveShard(swarmId: string): PoolShard {
    const key = swarmId.trim() || 'default';
    const existing = (this.shardsBySwarm.get(key) ?? []).filter((s) => !s.retired);
    let best: PoolShard | null = null;
    let bestLoad = Infinity;
    for (const shard of existing) {
      const load = shard.threads.size + shard.startingThreads;
      if (load < this.maxWorkersPerProcess && load < bestLoad) {
        best = shard;
        bestLoad = load;
      }
    }
    const chosen = best ?? this.createShard(key);
    this.clearIdleTimer(chosen);
    chosen.startingThreads += 1;
    return chosen;
  }

  private releaseReservation(shard: PoolShard): void {
    shard.startingThreads = Math.max(0, shard.startingThreads - 1);
    if (shard.threads.size === 0 && shard.startingThreads === 0) {
      this.scheduleIdleReclaim(shard);
    }
  }

  private bindThread(shard: PoolShard, threadId: string): void {
    const prev = this.threadToShard.get(threadId);
    if (prev && prev !== shard) {
      prev.threads.delete(threadId);
      if (prev.threads.size === 0 && prev.startingThreads === 0) this.scheduleIdleReclaim(prev);
    }
    this.clearIdleTimer(shard);
    shard.threads.add(threadId);
    this.threadToShard.set(threadId, shard);
  }

  getBinaryInfo(): CodexBinaryInfo | null {
    if (this.binaryInfo) return this.binaryInfo;
    const ctrlInfo = this.controlClient?.getBinaryInfo();
    if (ctrlInfo) {
      this.binaryInfo = ctrlInfo;
      return ctrlInfo;
    }
    for (const shard of this.allShards()) {
      const info = shard.client.getBinaryInfo();
      if (info) {
        this.binaryInfo = info;
        return info;
      }
    }
    return null;
  }

  getRuntimeBinaryInfo(forceRefresh = false): RuntimeBinaryInfo {
    try {
      const info = forceRefresh ? locateCodexBinary(true) : (this.getBinaryInfo() ?? locateCodexBinary());
      if (forceRefresh) this.binaryInfo = info;
      return {
        runtime: 'codex',
        available: true,
        ...info,
        checkedAt: getCodexProbeDiagnostics().checkedAt,
      };
    } catch (err) {
      return {
        runtime: 'codex',
        available: false,
        path: null,
        version: null,
        source: 'not-found',
        error: (err as Error).message,
        checkedAt: getCodexProbeDiagnostics().checkedAt,
      };
    }
  }

  getProbeDiagnostics() {
    return getCodexProbeDiagnostics().candidates;
  }

  isConnected(): boolean {
    if (this.controlClient?.isConnected()) return true;
    for (const shard of this.allShards()) {
      if (!shard.retired && shard.client.isConnected()) return true;
    }
    return false;
  }

  getCachedModels(): CodexModelInfo[] {
    return this.cachedModels;
  }

  getPoolStats(): CodexPoolStats {
    const shards = this.allShards()
      .filter((s) => !s.retired)
      .map((s) => ({
        id: s.id,
        swarmId: s.swarmId,
        connected: s.client.isConnected(),
        activeThreads: s.threads.size,
        startingThreads: s.startingThreads,
      }));
    return {
      controlConnected: Boolean(this.controlClient?.isConnected()),
      totalShards: shards.length,
      maxWorkersPerProcess: this.maxWorkersPerProcess,
      shards,
    };
  }

  async ensureStarted(): Promise<void> {
    const ctrl = this.getOrCreateControlClient();
    await ctrl.ensureStarted();
    this.syncMetadataFrom(ctrl);
  }

  async listModels(includeHidden = false): Promise<CodexModelInfo[]> {
    const ctrl = this.getOrCreateControlClient();
    const list = await ctrl.listModels(includeHidden);
    this.syncMetadataFrom(ctrl);
    return list;
  }

  async readAccountRateLimits(): Promise<Record<string, unknown>> {
    const ctrl = this.getOrCreateControlClient();
    return ctrl.readAccountRateLimits();
  }

  async readAccountTokenUsage(): Promise<Record<string, unknown>> {
    const ctrl = this.getOrCreateControlClient();
    return ctrl.readAccountTokenUsage();
  }

  async listRecentThreads(limit = 20) {
    const ctrl = this.getOrCreateControlClient();
    return ctrl.listRecentThreads(limit);
  }

  async startThread(opts: StartThreadOptions): Promise<{ threadId: string; raw: Record<string, unknown> }> {
    const swarmId = opts.swarmId?.trim() || 'default';
    const shard = this.reserveShard(swarmId);
    try {
      const res = await shard.client.startThread(opts);
      this.syncMetadataFrom(shard.client);
      this.bindThread(shard, res.threadId);
      return res;
    } finally {
      this.releaseReservation(shard);
    }
  }

  async forkThread(params: RuntimeForkOrResumeOptions): Promise<{ threadId: string }> {
    const swarmId = params.swarmId?.trim() || 'default';
    const parentShard = this.threadToShard.get(params.threadId);
    const parentLoad = parentShard && !parentShard.retired
      ? parentShard.threads.size + parentShard.startingThreads
      : Infinity;
    if (parentShard && !parentShard.retired && parentShard.swarmId === swarmId && parentLoad < this.maxWorkersPerProcess) {
      this.clearIdleTimer(parentShard);
      parentShard.startingThreads += 1;
      try {
        const res = await parentShard.client.forkThread(params);
        this.syncMetadataFrom(parentShard.client);
        this.bindThread(parentShard, res.threadId);
        return res;
      } finally {
        this.releaseReservation(parentShard);
      }
    }

    const shard = this.reserveShard(swarmId);
    try {
      const res = await shard.client.forkThread(params);
      this.syncMetadataFrom(shard.client);
      this.bindThread(shard, res.threadId);
      return res;
    } catch (err) {
      const msg = (err as Error).message || '';
      if (parentShard && !parentShard.retired && parentShard !== shard && /not found|not loaded|unknown thread/i.test(msg)) {
        this.clearIdleTimer(parentShard);
        parentShard.startingThreads += 1;
        try {
          const res = await parentShard.client.forkThread(params);
          this.syncMetadataFrom(parentShard.client);
          this.bindThread(parentShard, res.threadId);
          return res;
        } finally {
          this.releaseReservation(parentShard);
        }
      }
      throw err;
    } finally {
      this.releaseReservation(shard);
    }
  }

  async resumeThread(params: RuntimeForkOrResumeOptions): Promise<{ threadId: string }> {
    const existing = this.threadToShard.get(params.threadId);
    if (existing && !existing.retired) {
      this.clearIdleTimer(existing);
      existing.startingThreads += 1;
      try {
        const res = await existing.client.resumeThread(params);
        this.syncMetadataFrom(existing.client);
        this.bindThread(existing, res.threadId);
        return res;
      } finally {
        this.releaseReservation(existing);
      }
    }
    const swarmId = params.swarmId?.trim() || 'default';
    const shard = this.reserveShard(swarmId);
    try {
      const res = await shard.client.resumeThread(params);
      this.syncMetadataFrom(shard.client);
      this.bindThread(shard, res.threadId);
      return res;
    } finally {
      this.releaseReservation(shard);
    }
  }

  private requireShardForThread(threadId: string): PoolShard {
    const shard = this.threadToShard.get(threadId);
    if (!shard || shard.retired) {
      throw new Error(`Thread not loaded: ${threadId}`);
    }
    return shard;
  }

  async startTurn(opts: StartTurnOptions): Promise<{ turnId: string }> {
    const shard = this.requireShardForThread(opts.threadId);
    return shard.client.startTurn(opts);
  }

  async steerTurn(params: {
    threadId: string;
    expectedTurnId: string;
    images?: RuntimeImageInput[];
    text: string;
  }): Promise<{ turnId: string }> {
    const shard = this.requireShardForThread(params.threadId);
    return shard.client.steerTurn(params);
  }

  async interruptTurn(threadId: string, turnId: string): Promise<void> {
    const shard = this.threadToShard.get(threadId);
    if (!shard || shard.retired || !shard.client.isConnected()) return;
    await shard.client.interruptTurn(threadId, turnId);
  }

  async compactThread(threadId: string): Promise<void> {
    const shard = this.requireShardForThread(threadId);
    await shard.client.compactThread(threadId);
  }

  async unsubscribeThread(threadId: string): Promise<void> {
    const shard = this.threadToShard.get(threadId);
    if (!shard) return;
    this.threadToShard.delete(threadId);
    shard.threads.delete(threadId);
    try {
      if (!shard.retired && shard.client.isConnected()) {
        await shard.client.unsubscribeThread(threadId);
      }
    } finally {
      if (!shard.retired && shard.threads.size === 0 && shard.startingThreads === 0) {
        this.scheduleIdleReclaim(shard);
      }
    }
  }

  respondToServerRequest(id: string | number, result: Record<string, unknown>): void {
    const entry = this.pendingServerRequests.get(id);
    if (!entry) return;
    this.pendingServerRequests.delete(id);
    try {
      entry.client.respondToServerRequest(entry.originalId, result);
    } catch {
      // Shard may have exited while the request was pending.
    }
  }

  respondErrorToServerRequest(id: string | number, code: number, message: string): void {
    const entry = this.pendingServerRequests.get(id);
    if (!entry) return;
    this.pendingServerRequests.delete(id);
    try {
      entry.client.respondErrorToServerRequest(entry.originalId, code, message);
    } catch {
      // Shard may have exited while the request was pending.
    }
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    const tasks: Array<Promise<void>> = [];
    for (const shard of this.allShards()) {
      shard.retired = true;
      this.clearIdleTimer(shard);
      tasks.push(shard.client.shutdown().catch(() => {}));
    }
    this.shardsBySwarm.clear();
    this.threadToShard.clear();
    this.pendingServerRequests.clear();
    if (this.controlClient) {
      const ctrl = this.controlClient;
      this.controlClient = null;
      tasks.push(ctrl.shutdown().catch(() => {}));
    }
    await Promise.all(tasks);
  }
}

export type CodexClientLike = CodexAppServerClient | CodexAppServerPool;

/** Preserve the native client API for approvals, quota reads and existing consumers. */
export class CodexRuntimeAdapter extends EventEmitter implements WorkerRuntimeAdapter {
  readonly runtime = 'codex' as const;

  constructor(readonly client: CodexClientLike = new CodexAppServerPool()) {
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
