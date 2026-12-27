import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  CodexAppServerPool,
  type CodexAppServerClient,
  type CodexClientOptions,
  type JsonRpcServerRequest,
  type StartThreadOptions,
  type StartTurnOptions,
} from '../src/server/codex-client.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';

class FakeCodexClient extends EventEmitter {
  readonly label: string;
  readonly skipInitialModelList: boolean;
  connected = false;
  shutdownCount = 0;
  readonly startedThreads: string[] = [];
  readonly turns: Array<{ threadId: string; text: string }> = [];
  readonly unsubscribed: string[] = [];
  readonly responses: Array<{ id: string | number; result: Record<string, unknown> }> = [];
  private seq = 0;
  startDelayMs = 0;

  constructor(opts: CodexClientOptions = {}) {
    super();
    this.label = opts.label ?? 'fake';
    this.skipInitialModelList = Boolean(opts.skipInitialModelList);
  }

  getBinaryInfo() {
    return { path: 'codex', version: 'test', source: 'fake', isCmdShim: false };
  }

  getRuntimeBinaryInfo() {
    return { runtime: 'codex' as const, available: true, ...this.getBinaryInfo() };
  }

  isConnected() {
    return this.connected;
  }

  getCachedModels() {
    return [
      {
        runtime: 'codex' as const,
        id: 'gpt-6.3-astra',
        displayName: 'GPT-6.3 Astra',
        description: 'Test',
        isDefault: true,
        hidden: false,
        defaultReasoningEffort: 'xhigh',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      },
    ];
  }

  async ensureStarted() {
    this.connected = true;
  }

  async listModels() {
    this.connected = true;
    return this.getCachedModels();
  }

  async readAccountRateLimits() {
    this.connected = true;
    return { ok: true, from: this.label };
  }

  async startThread(_opts: StartThreadOptions) {
    this.connected = true;
    if (this.startDelayMs > 0) await new Promise((r) => setTimeout(r, this.startDelayMs));
    const threadId = `${this.label}-thr-${++this.seq}`;
    this.startedThreads.push(threadId);
    return { threadId, raw: {} };
  }

  async forkThread(params: { threadId: string }) {
    this.connected = true;
    const threadId = `${this.label}-fork-${++this.seq}`;
    this.startedThreads.push(threadId);
    return { threadId };
  }

  async resumeThread(params: { threadId: string }) {
    this.connected = true;
    return { threadId: params.threadId };
  }

  async startTurn(opts: StartTurnOptions) {
    this.turns.push({ threadId: opts.threadId, text: opts.text });
    return { turnId: `turn-${opts.threadId}-${this.turns.length}` };
  }

  async steerTurn(params: { threadId: string; expectedTurnId: string }) {
    return { turnId: params.expectedTurnId };
  }

  async interruptTurn() {}

  async compactThread() {}

  async unsubscribeThread(threadId: string) {
    this.unsubscribed.push(threadId);
  }

  respondToServerRequest(id: string | number, result: Record<string, unknown>) {
    this.responses.push({ id, result });
  }

  respondErrorToServerRequest(id: string | number, code: number, message: string) {
    this.responses.push({ id, result: { error: { code, message } } });
  }

  async shutdown() {
    this.connected = false;
    this.shutdownCount += 1;
  }

  crash(code = 1) {
    this.connected = false;
    this.emit('exit', { code, signal: null });
  }
}

test('CodexAppServerPool isolates swarms, shards parallel waves by maxWorkersPerProcess, and keeps control lane separate', async () => {
  const created: FakeCodexClient[] = [];
  const pool = new CodexAppServerPool({
    maxWorkersPerProcess: 2,
    idleShardTtlMs: 50,
    clientFactory: (opts) => {
      const c = new FakeCodexClient(opts);
      c.startDelayMs = 15; // Ensure concurrent startThread calls overlap in flight!
      created.push(c);
      return c as unknown as CodexAppServerClient;
    },
  });

  // Control metadata runs on its own control client, populating cachedModels.
  await pool.ensureStarted();
  const rl = await pool.readAccountRateLimits();
  assert.equal(rl.from, 'control');
  assert.equal(created.length, 1);
  assert.equal(created[0].label, 'control');

  // Swarm A spawns 5 workers concurrently -> must split across 3 shards (2 + 2 + 1) and skip redundant model/list!
  const swarmAThreads = await Promise.all(
    Array.from({ length: 5 }, (_, i) =>
      pool.startThread({
        swarmId: 'swarm-alpha',
        model: 'gpt-6.3-astra',
        cwd: `/tmp/a-${i}`,
        sandbox: 'workspace-write',
        approvalPolicy: 'on-request',
      }),
    ),
  );
  // Swarm B spawns 1 worker -> MUST get its own isolated shard, never sharing Swarm A's shards!
  const swarmBThread = await pool.startThread({
    swarmId: 'swarm-beta',
    model: 'gpt-6.3-astra',
    cwd: '/tmp/b-0',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  });

  const stats = pool.getPoolStats();
  assert.equal(stats.controlConnected, true);
  assert.equal(stats.totalShards, 4); // 3 for swarm-alpha + 1 for swarm-beta
  const alphaCounts = stats.shards
    .filter((s) => s.swarmId === 'swarm-alpha')
    .map((s) => s.activeThreads)
    .sort((a, b) => b - a);
  assert.deepEqual(alphaCounts, [2, 2, 1]);
  assert.deepEqual(
    stats.shards.filter((s) => s.swarmId === 'swarm-beta').map((s) => s.activeThreads),
    [1],
  );
  // Worker shards skip initial model/list once controlClient populated cachedModels.
  const workerClients = created.filter((c) => c.label !== 'control');
  assert.equal(workerClients.length, 4);
  assert.ok(workerClients.every((c) => c.skipInitialModelList));

  // Turn routing goes exclusively to the owning shard.
  await pool.startTurn({ threadId: swarmBThread.threadId, text: 'hello beta' });
  const betaClient = workerClients.find((c) => c.startedThreads.includes(swarmBThread.threadId))!;
  assert.deepEqual(betaClient.turns, [{ threadId: swarmBThread.threadId, text: 'hello beta' }]);

  // Unsubscribing Swarm B's only thread reclaims its shard after idleShardTtlMs!
  await pool.unsubscribeThread(swarmBThread.threadId);
  assert.equal(betaClient.shutdownCount, 0); // Still warm inside grace window
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(betaClient.shutdownCount, 1);
  assert.equal(pool.getPoolStats().totalShards, 3);

  // Unknown/reclaimed thread throws "Thread not loaded" so orchestrator auto-resumes on a fresh shard.
  await assert.rejects(
    pool.startTurn({ threadId: swarmBThread.threadId, text: 'after unload' }),
    /Thread not loaded/,
  );

  // Releasing Swarm A's threads cleanly shuts down pool.
  for (const t of swarmAThreads) await pool.unsubscribeThread(t.threadId);
  await pool.shutdown();
  assert.ok(created.every((c) => c.shutdownCount >= 1));
});

test('CodexAppServerPool routes colliding serverRequest IDs to exact originating shards and isolates shard crashes', async () => {
  const created: FakeCodexClient[] = [];
  const pool = new CodexAppServerPool({
    maxWorkersPerProcess: 1,
    idleShardTtlMs: 60_000,
    clientFactory: (opts) => {
      const c = new FakeCodexClient(opts);
      created.push(c);
      return c as unknown as CodexAppServerClient;
    },
  });

  const t1 = await pool.startThread({
    swarmId: 'swarm-1',
    model: 'gpt-6.3-astra',
    cwd: '/tmp/1',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  });
  const t2 = await pool.startThread({
    swarmId: 'swarm-2',
    model: 'gpt-6.3-astra',
    cwd: '/tmp/2',
    sandbox: 'workspace-write',
    approvalPolicy: 'on-request',
  });

  const [c1, c2] = created;
  const received: JsonRpcServerRequest[] = [];
  pool.on('serverRequest', (req: JsonRpcServerRequest) => received.push(req));

  // Both shards emit identical raw JSON-RPC id=1 simultaneously!
  c1.emit('serverRequest', { id: 1, method: 'item/tool/call', params: { threadId: t1.threadId } });
  c2.emit('serverRequest', { id: 1, method: 'item/tool/call', params: { threadId: t2.threadId } });
  assert.equal(received.length, 2);
  assert.notEqual(received[0].id, received[1].id, 'Pool must disambiguate colliding raw RPC IDs');

  pool.respondToServerRequest(received[1].id, { ok: 'from-c2' });
  pool.respondToServerRequest(received[0].id, { ok: 'from-c1' });
  assert.deepEqual(c1.responses, [{ id: 1, result: { ok: 'from-c1' } }]);
  assert.deepEqual(c2.responses, [{ id: 1, result: { ok: 'from-c2' } }]);

  // Crash shard 1 -> exit event MUST scope strictly to swarm-1 and t1.threadId, leaving swarm-2 healthy!
  const exits: Array<{ swarmId?: string; threadIds?: string[] }> = [];
  pool.on('exit', (ev) => exits.push(ev));
  c1.crash(137);
  assert.equal(exits.length, 1);
  assert.equal(exits[0].swarmId, 'swarm-1');
  assert.deepEqual(exits[0].threadIds, [t1.threadId]);
  assert.equal(pool.getPoolStats().totalShards, 1);

  // Swarm 2 still executes turns without interruption!
  const res2 = await pool.startTurn({ threadId: t2.threadId, text: 'still alive' });
  assert.ok(res2.turnId);

  await pool.shutdown();
});

test('SwarmOrchestrator isolates a single Codex shard exit to only the affected swarm/workers', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-pool-isolation-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  t.after(async () => {
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });

  const s1 = orch.initSwarm({ title: 'Swarm One', workspaceDir: dir, worktreeRoot: null });
  const s2 = orch.initSwarm({ title: 'Swarm Two', workspaceDir: dir, worktreeRoot: null });

  const now = new Date().toISOString();
  const baseMember = (name: string, threadId: string) => ({
    name,
    role: 'worker',
    group: null,
    focus: 'work',
    model: 'gpt-6.3-astra',
    effort: 'xhigh',
    runtime: 'codex' as const,
    threadId,
    activeTurnId: 'turn-1',
    status: 'working' as const,
    wakeMode: 'mentions' as const,
    sandbox: 'workspace-write' as const,
    approvalMode: 'auto_review' as const,
    workspaceMode: 'inherit' as const,
    cwd: dir,
    worktreePath: null,
    branchName: null,
    lastReadSeq: 0,
    steps: 1,
    posts: 0,
    lastPostSeq: 0,
    lastPostTime: null,
    activity: 'Working',
    activityKind: 'command',
    lastAssistantMessage: null,
    tokenUsage: null,
    error: null,
    createdAt: now,
    updatedAt: now,
    killed: false,
    queuedMessages: [],
  });
  orch.store.upsertMember(s1.id, baseMember('w-a', 'thr-a'), { immediate: true });
  orch.store.upsertMember(s2.id, baseMember('w-b', 'thr-b'), { immediate: true });

  // Scoped shard crash affecting ONLY Swarm One's thr-a:
  orch.codex.emit('exit', { code: 1, signal: null, swarmId: s1.id, shardId: 's1#1', threadIds: ['thr-a'] });

  assert.equal(orch.store.getMember(s1.id, 'w-a')?.status, 'errored');
  assert.equal(orch.store.getMember(s2.id, 'w-b')?.status, 'working', 'Other swarm worker must stay unaffected');
});
