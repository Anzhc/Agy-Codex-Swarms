import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { BoardStore, reconstructMemberStates } from '../src/server/board-store.js';
import { ControlIpcServer } from '../src/server/control-ipc.js';
import { boundMcpResult, createAgyCodexSwarmsMcpServer } from '../src/server/mcp-server.js';
import { SwarmOrchestrator, type SpawnWorkerOptions } from '../src/server/orchestrator.js';
import type { RuntimeStartTurnOptions } from '../src/server/runtime-adapter.js';
import type { SwarmMember } from '../src/server/types.js';

function setup(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-marathon-'));
  const dataDir = join(root, 'data');
  const workspaceDir = join(root, 'repo');
  mkdirSync(workspaceDir);
  const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: workspaceDir });
  t.after(async () => {
    await orch.shutdown();
    rmSync(root, { recursive: true, force: true });
  });

  // Run the production spawn, delivery and event paths with an in-process runtime.
  const instructions: string[] = [];
  const starts: RuntimeStartTurnOptions[] = [];
  const steers: string[] = [];
  const runtime = orch.getRuntimeAdapter();
  orch.ensureCodexReady = async () => {};
  runtime.ensureStarted = async () => {};
  runtime.startThread = async opts => ({ threadId: 'thread-' + instructions.push(opts.developerInstructions ?? '') });
  runtime.startTurn = async opts => ({ turnId: 'turn-' + starts.push(opts) });
  runtime.steerTurn = async opts => {
    steers.push(opts.text);
    return { turnId: opts.expectedTurnId };
  };
  const spawn = async (name: string, opts: Partial<SpawnWorkerOptions> = {}) =>
    (await orch.spawnWorkers({ name, brief: 'Test assignment', ...opts })).spawned[0];
  const finish = (member: SwarmMember) => orch.codex.emit('notification', {
    method: 'turn/completed',
    params: { threadId: member.threadId, turn: { id: member.activeTurnId, status: 'completed' } },
  });
  return { root, dataDir, workspaceDir, orch, store: orch.store, spawn, finish, instructions, starts, steers };
}

async function mcp(t: TestContext, orch: SwarmOrchestrator) {
  const server = createAgyCodexSwarmsMcpServer({ orchestrator: orch });
  const client = new Client({ name: 'marathon-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(async () => {
    await client.close();
    await server.close();
  });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, JSON.stringify(result.content).slice(0, 500));
    assert.ok(result.structuredContent);
    return result;
  };
}

test('the MCP panel tool opens the renamed board sidecar', async t => {
  const { orch } = setup(t);
  orch.initSwarm({ worktreeRoot: null });
  const call = await mcp(t, orch);
  const result = await call('codex_swarm_open', {});
  assert.equal((result.structuredContent as { sidecarPill: string }).sidecarPill, '[Codex Swarm](sidecar://agy-codex-swarms/board/)');
});

test('board deltas survive reload and replay ranges carry unchanged members and remove killed workers', async t => {
  const { orch, dataDir, store, spawn } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const alpha = await spawn('alpha');
  const beta = await spawn('beta');
  const post = () => store.appendMessage(id, 'coordinator', 'checkpoint', 'post');
  post();
  const unchanged = post();
  assert.equal(unchanged.memberStatesIsDelta, true);
  assert.deepEqual(Object.keys(unchanged.memberStates ?? {}), []);
  alpha.steps += 3;
  const changed = post();
  assert.equal(changed.memberStatesIsDelta, true);
  assert.deepEqual(Object.keys(changed.memberStates ?? {}), ['alpha']);
  beta.killed = true;
  beta.status = 'killed';
  store.upsertMember(id, beta, { immediate: true });
  const removed = post();
  assert.equal(removed.memberStates?.beta, null);
  const reloaded = new BoardStore(dataDir);
  const messages = reloaded.getAllMessages(id);
  assert.deepEqual(Object.keys(messages.at(-2)?.memberStates ?? {}), ['alpha']);
  assert.equal(messages.at(-1)?.memberStates?.beta, null);
  const replay = reconstructMemberStates(messages);
  assert.deepEqual(reloaded.getReplayStates(id), replay);
  assert.equal(replay[unchanged.seq].alpha.steps, undefined);
  assert.equal(replay[changed.seq].alpha.steps, 3);
  assert.ok(replay[changed.seq].beta);
  assert.equal(replay[removed.seq].beta, undefined);
  assert.deepEqual(reloaded.getReplayStates(id, { sinceSeq: changed.seq, upToSeq: changed.seq }),
    { [changed.seq]: replay[changed.seq] });

  const legacy = { ...messages[0], memberStates: { old: replay[changed.seq].alpha } };
  const mixed = reconstructMemberStates([legacy, changed, { ...legacy, seq: removed.seq, memberStates: {} }]);
  assert.deepEqual(Object.keys(mixed[changed.seq]).sort(), ['alpha', 'old']);
  assert.deepEqual(mixed[removed.seq], {});

  const snapshot = orch.getSnapshot(id).swarm!;
  assert.equal(snapshot.hasReplayStates, true);
  assert.ok(snapshot.messages.every(m => !('memberStates' in m) && !('memberStatesIsDelta' in m)));
  const full = orch.getSnapshot({ swarmId: id, includeMemberStates: true }).swarm!;
  for (const message of full.messages) assert.deepEqual(message.memberStates, replay[message.seq]);
  const tail = orch.getSnapshot({ swarmId: id, includeMemberStates: true, tail: 2 }).swarm!;
  assert.deepEqual(tail.messages[0].memberStates, replay[changed.seq]);
  assert.equal(store.getAllMessages(id).at(-1)?.memberStates?.beta, null);
});

test('stale or evicted message cursors fall back to the requested tail while valid deltas stay incremental', t => {
  const { store, orch } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  for (let i = 0; i < 100; i++) store.appendMessage(id, 'coordinator', 'post ' + i, 'post');
  for (const knownCount of [0, 20, 102, undefined]) {
    const snap = orch.getSnapshot({ swarmId: id, sinceSeq: 98, knownCount, tail: 8 }).swarm!;
    assert.equal(snap.delta, undefined);
    assert.equal(snap.messages.length, 8);
    assert.equal(snap.messagesOffset, 93);
    assert.equal(snap.messages[0].seq, 94);
  }
  const delta = orch.getSnapshot({ swarmId: id, sinceSeq: 98, knownCount: 98, tail: 8 }).swarm!;
  assert.equal(delta.delta, true);
  assert.deepEqual(delta.messages.map(m => m.seq), [99, 100, 101]);
});

test('per-chat snapshots skip unrelated summaries, attention, and approvals even for a missing conversation', async t => {
  const { orch, store, spawn } = setup(t);
  const ids: string[] = [];
  for (const chat of ['first', 'second']) {
    const swarm = orch.initSwarm({ conversationId: chat, worktreeRoot: null });
    ids.push(swarm.id);
    const worker = await spawn('dev');
    orch.codex.emit('serverRequest', {
      id: chat, method: 'item/commandExecution/requestApproval',
      params: { threadId: worker.threadId, turnId: worker.activeTurnId, command: chat },
    });
  }
  const global = orch.getSnapshot({ compactSwarms: true });
  assert.equal(global.swarms.length, 2);
  assert.equal(global.allApprovals.length, 2);
  assert.ok(global.swarms.every(s => !s.archived && !s.workerPreviews?.length && !s.edges?.length));
  const list = t.mock.method(store, 'listSwarms');
  const stats = t.mock.method(store, 'getStorageStats');
  const attention = t.mock.method(orch, 'computeSystemAttention');
  const scoped = orch.getSnapshot({ conversationId: 'first', includeOtherSwarms: false });
  assert.deepEqual(scoped.swarms.map(s => s.id), [ids[0]]);
  assert.deepEqual(scoped.allApprovals.map(a => a.swarmId), [ids[0]]);
  assert.deepEqual(scoped.swarm?.approvals.map(a => a.rpcId), ['first']);
  assert.equal(scoped.storageStats, undefined);
  const empty = orch.getSnapshot({ conversationId: 'missing', includeOtherSwarms: false });
  assert.equal(empty.swarm, null);
  assert.equal(empty.activeSwarmId, null);
  assert.deepEqual(empty.swarms, []);
  assert.deepEqual(empty.allApprovals, []);
  assert.equal(list.mock.callCount(), 0);
  assert.equal(stats.mock.callCount(), 0);
  assert.deepEqual(attention.mock.calls.map(c => c.arguments[0]), [ids[0]]);
  const opts = { conversationId: 'first', includeOtherSwarms: false };
  assert.notEqual(orch.getSnapshot({ ...opts, includeMemberStates: true }).etag, scoped.etag);
  assert.notEqual(orch.getSnapshot({ ...opts, includeOtherSwarms: true }).etag, scoped.etag);
});

test('approval resolution rejects a different swarm before dequeueing and IPC forbids conflicting selectors', async t => {
  const { orch, spawn } = setup(t);
  const first = orch.initSwarm({ conversationId: 'first', worktreeRoot: null });
  await spawn('dev');
  const second = orch.initSwarm({ conversationId: 'second', worktreeRoot: null });
  const worker = await spawn('dev');
  const replies: unknown[] = [];
  orch.codex.respondToServerRequest = (_, result) => { replies.push(result.decision); };
  orch.codex.emit('serverRequest', {
    id: 1, method: 'item/commandExecution/requestApproval',
    params: { threadId: worker.threadId, turnId: worker.activeTurnId, command: 'test' },
  });
  const pending = () => orch.getSnapshot({ swarmId: second.id, includeOtherSwarms: false }).swarm!.approvals;
  const approvalId = pending()[0].id;
  assert.throws(() => orch.resolveApproval({ approvalId, swarmId: first.id, decision: 'accept' }),
    { message: `Approval ${approvalId} does not belong to swarm ${first.id}` });
  assert.equal(pending()[0].id, approvalId);
  assert.equal(worker.status, 'needs_approval');
  assert.deepEqual(replies, []);

  const ipc = new ControlIpcServer(orch);
  try {
    const { url, token } = await ipc.start();
    const approve = (conversationId: string, swarmId: string) => fetch(url + '/control', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'approve', conversationId, swarmId, approvalId }),
    });
    const mismatch = await approve('first', second.id);
    assert.equal(mismatch.status, 403);
    assert.deepEqual(await mismatch.json(), { error: 'swarmId does not match conversationId' });
    const otherApproval = await approve('first', first.id);
    assert.equal(otherApproval.ok, false);
    assert.match(await otherApproval.text(), /does not belong to swarm/);
    assert.equal(pending()[0].id, approvalId);
    assert.deepEqual(replies, []);
    const accepted = await approve('second', second.id);
    assert.equal(accepted.status, 200);
    await accepted.text();
    assert.deepEqual(replies, ['accept']);
    assert.deepEqual(pending(), []);
  } finally {
    await ipc.stop();
  }
});

test('MCP status hides dead groups and supports compact per-chat and explicit fleet views', async t => {
  const { orch, spawn } = setup(t);
  const call = await mcp(t, orch);
  const { id } = orch.initSwarm({ conversationId: 'here', worktreeRoot: null });
  await spawn('writer', { group: 'live' });
  const old = await spawn('old', { group: 'retired' });
  old.killed = true;
  old.status = 'killed';
  const other = orch.initSwarm({ conversationId: 'elsewhere', worktreeRoot: null });
  const status = async (args: Record<string, unknown>) => (await call('codex_swarm_status', {
    conversation_id: 'here', ...args,
  })).structuredContent as {
    swarms: { id: string }[];
    swarm: { groups: { id: string }[]; workspaceDir?: string; members: { name: string; model?: string }[] };
  };
  const standard = await status({});
  assert.deepEqual(standard.swarms.map(s => s.id), [id]);
  assert.deepEqual(standard.swarm.groups.map(g => g.id), ['live']);
  assert.ok(standard.swarm.members[0].model);
  const compact = await status({ compact: true, include_other_swarms: false });
  assert.deepEqual(compact.swarms.map(s => s.id), [id]);
  assert.deepEqual(compact.swarm.members.map(m => m.name), ['writer']);
  assert.equal(compact.swarm.members[0].model, undefined);
  assert.equal(compact.swarm.workspaceDir, undefined);
  const fleet = await status({ include_other_swarms: true });
  assert.deepEqual(new Set(fleet.swarms.map(s => s.id)), new Set([id, other.id]));
  assert.ok(orch.store.listSwarms().every(s => !s.archived));
});

test('MCP shrinking keeps the newest fleet entries and latest board messages', () => {
  const swarms = Array.from({ length: 80 }, (_, i) => ({ id: 'swarm-' + i, title: 'X'.repeat(10_000) }));
  const messages = Array.from({ length: 80 }, (_, seq) => ({ seq }));
  const { structuredContent } = boundMcpResult('ok', { swarms, swarm: { messages } });
  const kept = structuredContent.swarms as typeof swarms;
  assert.ok(kept.length < swarms.length);
  assert.equal(kept[0].id, 'swarm-0');
  assert.equal((structuredContent.swarm as { messages: typeof messages }).messages.at(-1)?.seq, 79);
});

test('ui_snapshot fits 360 KiB and retains the selected swarm and fleet on a 26-swarm, 350-post board', async t => {
  const { orch, store, spawn } = setup(t);
  const call = await mcp(t, orch);
  for (let i = 1; i <= 25; i++) {
    orch.initSwarm({ conversationId: 'chat-' + i, worktreeRoot: null });
    await spawn('other', { focus: 'F'.repeat(1000) });
  }
  const { id } = orch.initSwarm({ title: 'Newest', worktreeRoot: null });
  await spawn('active');
  for (let i = 0; i < 350; i++) store.appendMessage(id, 'coordinator', 'status ' + i + 'x'.repeat(8500), 'post');
  const result = await call('ui_snapshot', { swarm_id: id, since_seq: 7, known_count: 900 });
  const bytes = Buffer.byteLength(JSON.stringify(result));
  assert.ok(bytes <= 360 * 1024, 'Oversized UI snapshot of ' + bytes + ' bytes');
  const snap = result.structuredContent as {
    swarm: { id: string; totalMessages: number; messages: { seq: number }[] };
    swarms: { id: string }[];
  };
  assert.equal(snap.swarm.id, id);
  assert.equal(snap.swarm.totalMessages, store.getHeadSeq(id));
  assert.equal(snap.swarm.messages.at(-1)?.seq, snap.swarm.totalMessages);
  assert.equal(snap.swarms[0].id, id);
  assert.ok(snap.swarms.length > 1);
  assert.equal(store.listSwarms().filter(s => !s.archived).length, 26);
});

test('worker reads truncate large posts by default in both flat and team channels and allow full text', async t => {
  const { orch, store, spawn } = setup(t);
  const text = 'report '.repeat(4000);
  for (const hierarchical of [false, true]) {
    const { id } = orch.initSwarm({ worktreeRoot: null, hierarchy: hierarchical ? { maxDepth: 2 } : undefined });
    await spawn('reader', { group: 'dev' });
    const message = store.appendMessage(id, 'coordinator', text, 'post', { channel: 'dev' });
    const read = async (opts: Record<string, unknown> = {}) => {
      const result = await orch.executeWorkerTool(id, 'reader', 'swarm_read', { since_seq: message.seq - 1, ...opts });
      return (result.messages as Array<{ text: string; fullChars?: number; truncated?: boolean }>)[0];
    };
    const preview = await read();
    assert.equal(preview.fullChars, text.length);
    assert.equal(preview.truncated, true);
    assert.equal(preview.text, text.slice(0, 3000) + '… [truncated 25000 chars; pass full=true to read verbatim]');
    assert.equal((await read({ max_chars_per_message: 100 })).text.indexOf('…'), 100);
    assert.equal((await read({ max_chars_per_message: 24_000 })).text.indexOf('…'), 24_000);
    const original = await read({ full: true, max_chars_per_message: 100 });
    assert.equal(original.text, text);
    assert.equal(original.truncated, undefined);
  }
});

test('spawn seeds only contracts included in the brief and later wakeups and steers inject each update once', async t => {
  const { orch, spawn, finish, instructions, starts, steers } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const pin = (content: string) => orch.pinContract({ swarmId: id, id: 'api', title: 'API', content });
  pin('Original spec');
  orch.pinContract({ id: 'unrelated', title: 'Other', content: 'Unrelated spec' });
  const worker = await spawn('dev', { contracts: ['api'] });
  assert.match(instructions[0], /Original spec/);
  assert.doesNotMatch(instructions[0], /Unrelated spec/);
  const ping = () => orch.postBoardMessage({ agent: 'coordinator', text: '@dev check' });
  await ping();
  assert.doesNotMatch(steers[0], /Original spec/);
  pin('Updated spec');
  await ping();
  assert.match(steers[1], /\[api v2\] API\nUpdated spec/);
  finish(worker);
  await ping();
  assert.doesNotMatch(starts[1].text, /Updated spec/);
  finish(worker);
  pin('Final spec');
  await ping();
  assert.match(starts[2].text, /Final spec/);
  await ping();
  assert.doesNotMatch(steers.at(-1)!, /Final spec/);
  assert.deepEqual((worker as SwarmMember & { injectedContractVersions: object }).injectedContractVersions, { api: 3 });
});

test('contracts that overflow the initial brief remain eligible on the next steer', async t => {
  const { orch, spawn, instructions, steers } = setup(t);
  orch.initSwarm({ worktreeRoot: null });
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  for (const id of ids) orch.pinContract({ id, title: id, content: id.repeat(1800) });
  await spawn('dev');
  assert.ok(!instructions[0].includes('[f v1]'));
  await orch.steerWorker({ worker: 'dev', text: 'continue' });
  await orch.steerWorker({ worker: 'dev', text: 'finish' });
  for (const id of ids) {
    const marker = '[' + id + ' v1]';
    assert.equal([instructions[0], ...steers].filter(prompt => prompt.includes(marker)).length, 1);
  }
  assert.doesNotMatch(steers[1], /Updated pinned contract/);
});

test('artifacts resolve in checkout first, then parent workspace, and reject external files and escaping links', async t => {
  const { orch, root, workspaceDir, spawn } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const worker = await spawn('dev');
  worker.cwd = join(root, 'checkout');
  mkdirSync(worker.cwd);
  const shot = join('.cache', 'shot.png');
  mkdirSync(join(workspaceDir, '.cache'));
  writeFileSync(join(workspaceDir, shot), 'from parent');
  const submit = async (path: string) => {
    const { artifact } = await orch.executeWorkerTool(id, 'dev', 'swarm_submit_artifact', { title: 'Preview', path });
    return (artifact as { sourcePath: string }).sourcePath;
  };
  assert.equal(await submit(shot), realpathSync(join(workspaceDir, shot)));
  mkdirSync(join(worker.cwd, '.cache'));
  writeFileSync(join(worker.cwd, shot), 'from worker');
  assert.equal(await submit(shot), realpathSync(join(worker.cwd, shot)));
  assert.equal(await submit(join(workspaceDir, shot)), realpathSync(join(workspaceDir, shot)));
  writeFileSync(join(root, 'outside.txt'), 'private');
  await assert.rejects(submit('../outside.txt'), /outside worker workspace/);
  await assert.rejects(submit('.cache'), /Expected a local file/);
  const external = join(root, 'external');
  mkdirSync(external);
  writeFileSync(join(external, 'link.txt'), 'external');
  for (const dir of [workspaceDir, worker.cwd]) {
    try {
      symlinkSync(external, join(dir, 'link'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EPERM' && process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS !== '1') {
        break;
      }
      throw err;
    }
    await assert.rejects(submit(join(dir, 'link', 'link.txt')), /outside worker workspace/);
  }
});

test('swarm_lock wait_seconds blocks past 90s and transfers the lease in FIFO order up to 270s', async t => {
  const { orch, spawn } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  for (const name of ['first', 'second', 'third']) await spawn(name);
  const desc = orch.getWorkerToolsForMember(id, 'first').find(tool => tool.name === 'swarm_lock')!.description;
  assert.match(desc, /wait_seconds.*270.*FIFO/);
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const lock = (name: string, action = 'acquire') => orch.executeWorkerTool(id, name, 'swarm_lock', {
    action, name: 'gpu', wait_seconds: 270, ttl_seconds: 500,
  });
  assert.equal((await lock('first')).acquired, true);
  const second = lock('second');
  const third = lock('third');
  assert.deepEqual(orch.listLocks(id)[0].waiters, ['second', 'third']);
  now += 269_000;
  await lock('first', 'release');
  assert.equal((await second).acquired, true);
  assert.equal(orch.listLocks(id)[0].holder, 'second');
  assert.deepEqual(orch.listLocks(id)[0].waiters, ['third']);
  await lock('second', 'release');
  const last = await third;
  assert.equal(last.acquired, true);
  assert.equal(last.waitedMs, 269_000);
  assert.equal(last.holder, 'third');
});

test('after_turn queues text and images without steering and starts the next turn at completion', async t => {
  const { orch, spawn, finish, starts, steers, workspaceDir } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const worker = await spawn('dev');
  const file = join(workspaceDir, 'preview.png');
  writeFileSync(file, 'preview');
  const post = await orch.postBoardMessage({
    swarmId: id, agent: 'coordinator', text: '@dev next task', deliver: 'after_turn',
    attachments: [{ kind: 'image', path: file }],
  });
  assert.deepEqual(post.queued, ['dev']);
  assert.deepEqual(post.steered, []);
  assert.equal(steers.length, 0);
  assert.equal(starts.length, 1);
  assert.equal(worker.queuedMessages.length, 1);
  finish(worker);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(starts.length, 2);
  assert.match(starts[1].text, /next task/);
  assert.equal(starts[1].images?.[0].path, realpathSync(file));
  assert.equal(worker.queuedMessages.length, 0);
});

test('pause holds mentions across turn completion and idle, resume drains once with the latest contract', async t => {
  const { orch, spawn, finish, starts, steers, dataDir } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const worker = await spawn('dev');
  const ref = { swarmId: id, worker: worker.name };
  assert.equal(orch.pauseWorker({ ...ref, reason: 'review' }).paused, true);
  const post = (text: string) => orch.postBoardMessage({ swarmId: id, agent: 'coordinator', text });
  assert.deepEqual((await post('@dev while active')).queued, ['dev']);
  finish(worker);
  assert.deepEqual((await post('@dev while idle')).queued, ['dev']);
  assert.equal((await orch.steerWorker({ ...ref, text: 'third' })).outcome, 'queued');
  assert.equal(steers.length, 0);
  assert.equal(starts.length, 1);
  const idle = await orch.waitForEvent({ swarmId: id, waitForAllIdle: true, timeoutSeconds: 1 });
  assert.equal(idle.reason, 'all_idle');
  assert.equal(idle.workers[0].paused, true);
  assert.equal(idle.workers[0].idleForSec, null);
  const saved = new BoardStore(dataDir).getMember(id, 'dev');
  assert.equal(saved?.paused, true);
  assert.equal(saved?.queuedMessages.length, 3);
  orch.pinContract({ id: 'api', title: 'API', content: 'New protocol' });
  const result = await orch.resumeWorker({ ...ref, text: 'fourth' });
  assert.equal(result.paused, false);
  assert.equal(result.delivered, 4);
  assert.equal(starts.length, 2);
  assert.match(starts[1].text, /New protocol.*while active.*while idle.*third.*fourth/s);
  assert.equal(worker.queuedMessages.length, 0);
  assert.deepEqual(new BoardStore(dataDir).getMember(id, 'dev')?.queuedMessages, []);
  assert.equal((await orch.resumeWorker(ref)).delivered, 0);
  assert.equal(starts.length, 2);
});

test('pausing during thread creation defers the initial assignment and keeps it ahead of later posts', async t => {
  const { orch, spawn, starts } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const ref = { swarmId: id, worker: 'dev' };
  orch.getRuntimeAdapter().startThread = async () => {
    orch.pauseWorker(ref);
    await orch.postBoardMessage({ swarmId: id, agent: 'coordinator', text: '@dev extra details' });
    return { threadId: 'paused-thread' };
  };
  const worker = await spawn('dev');
  assert.equal(worker.status, 'waiting');
  assert.equal(starts.length, 0);
  assert.equal((await orch.resumeWorker(ref)).delivered, 2);
  assert.match(starts[0].text, /Test assignment.*extra details/s);
});

test('set_scope updates live ownership and rejects blocking conflicts atomically', async t => {
  const { orch, spawn, starts, dataDir } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const call = await mcp(t, orch);
  const target = await spawn('author');
  await spawn('peer', { ownedFiles: ['src/**'] });
  await call('codex_swarm_control', {
    swarm_id: id, worker: 'author', action: 'set_scope', owned_files: ['docs/**'], focus: 'Docs', ownership_mode: 'block',
  });
  assert.equal(target.status, 'working');
  assert.equal(starts.length, 2);
  assert.equal(target.focus, 'Docs');
  assert.equal(target.ownershipMode, 'block');
  assert.deepEqual(new BoardStore(dataDir).getMember(id, target.name)?.ownedFiles, ['docs/**']);
  const conflicting = { swarmId: id, worker: 'author', ownedFiles: ['src/index.ts'], focus: 'Other' };
  assert.throws(() => orch.setWorkerScope(conflicting), /Ownership overlap/);
  assert.deepEqual(target.ownedFiles, ['docs/**']);
  assert.equal(target.focus, 'Docs');
  const warned = orch.setWorkerScope({ ...conflicting, ownershipMode: 'warn' });
  assert.equal(warned.ownershipWarnings.length, 1);
  assert.equal(target.focus, 'Other');
  target.killed = true;
  assert.throws(() => orch.setWorkerScope(conflicting), /killed/);
});

test('waitForEvent measures inactivity from worker events, including deltas, instead of administrative updates', async t => {
  const { orch, spawn, finish } = setup(t);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  const worker = await spawn('dev');
  const read = async () => (await orch.waitForEvent({ swarmId: id, signal: AbortSignal.abort() })).workers[0];
  assert.ok(worker.lastEventAt);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  worker.lastEventAt = new Date(now - 41_600).toISOString();
  orch.pauseWorker({ worker: 'dev' });
  assert.equal((await read()).idleForSec, 42);
  assert.equal((await read()).paused, true);
  orch.codex.emit('notification', { method: 'item/agentMessage/delta', params: { threadId: worker.threadId, delta: 'hi' } });
  assert.equal((await read()).idleForSec, 0);
  worker.lastEventAt = null;
  worker.status = 'starting';
  worker.updatedAt = new Date(now - 15_000).toISOString();
  assert.equal((await read()).idleForSec, 15);
  finish(worker);
  assert.equal((await read()).idleForSec, null);
});

test('a persisted custom root under the default bucket blocks cleanup and the entire prune before any scan', async t => {
  const { dataDir, workspaceDir, orch, store, spawn, finish } = setup(t);
  const root = join(dataDir, 'worktrees', 'shared');
  const checkout = join(root, 'wave', 'dev');
  const unrelated = join(dataDir, 'worktrees', 'old', 'photos');
  for (const path of [checkout, unrelated]) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'keep.txt'), 'keep');
  }
  const invalidRoot = /default worktrees directory/;
  assert.throws(() => orch.initSwarm({ worktreeRoot: root }), invalidRoot);
  const { id } = orch.initSwarm({ worktreeRoot: null });
  assert.throws(() => orch.initSwarm({ swarmId: id, worktreeRoot: root }), invalidRoot);
  const member = await spawn('dev');
  finish(member);
  Object.assign(member, { workspaceMode: 'worktree', cwd: checkout, worktreePath: checkout, branchName: 'worker' });
  store.upsertMember(id, member, { immediate: true });
  store.flushAll();
  const file = join(dataDir, 'swarms', id, 'members.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  writeFileSync(file, JSON.stringify({ ...saved, worktreeRoot: root }));
  const restored = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: workspaceDir });
  try {
    for (const server of [orch, restored]) {
      for (const dryRun of [true, false]) {
        const result = server.pruneWorktrees({ dryRun });
        assert.match(result.summary, /^Prune aborted: invalid worktree root/);
        assert.equal(result.removedCount, 0);
        if (dryRun) assert.deepEqual(result.candidates, []);
      }
    }
    const ref = { swarmId: id, worker: 'dev' };
    assert.throws(() => restored.resetWorktreeToHead({ ...ref, force: true }), invalidRoot);
    await assert.rejects(restored.cleanupWorktree(ref), invalidRoot);
    restored.getRuntimeAdapter().ensureStarted = async () => {};
    await assert.rejects(restored.spawnWorkers({
      swarmId: id, workspace: 'worktree', name: 'extra', brief: 'test',
    }), invalidRoot);
    const killed = await restored.killWorker({ ...ref, removeWorktree: true });
    assert.ok(killed.killed);
    assert.match(killed.worktreeNote ?? '', invalidRoot);
    for (const path of [checkout, unrelated]) assert.equal(readFileSync(join(path, 'keep.txt'), 'utf8'), 'keep');
  } finally {
    await restored.shutdown();
  }
});

test('prune checks a second server’s root against its own workspace without writing Git excludes', t => {
  const { orch, root, dataDir, workspaceDir } = setup(t);
  orch.initSwarm({ worktreeRoot: null });
  const remoteDir = join(root, 'remote');
  execFileSync('git', ['init', '-q', remoteDir], { cwd: workspaceDir });
  const other = new BoardStore(dataDir);
  const remote = other.createSwarm({
    id: 'remote', title: 'Other server', workspaceDir: remoteDir, worktreeRoot: join(root, 'external'),
  });
  assert.equal(orch.store.getSwarm(remote.id), null);
  assert.doesNotMatch(orch.pruneWorktrees({ dryRun: true }).summary, /^Prune aborted/);
  const exclude = join(remoteDir, '.git', 'info', 'exclude');
  const before = existsSync(exclude) ? readFileSync(exclude, 'utf8') : undefined;
  other.updateSwarm(remote.id, { worktreeRoot: join(remoteDir, 'unignored') });
  assert.match(orch.pruneWorktrees({ dryRun: true }).summary, /^Prune aborted: .*not ignored/);
  assert.equal(existsSync(exclude) ? readFileSync(exclude, 'utf8') : undefined, before);
});

test('custom-root checkouts support disjoint sync, same-team sharing, reset and cleanup without changing main', async t => {
  const { orch, store, root, dataDir, workspaceDir, spawn, finish } = setup(t);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspaceDir, stdio: 'pipe' });
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  writeFileSync(join(workspaceDir, 'app.ts'), 'initial\n');
  git('add', 'app.ts');
  git('commit', '-m', 'initial');

  const worktreeRoot = join(root, 'workers');
  const previous = process.env.AGY_CODEX_SWARMS_WORKTREE_ROOT;
  process.env.AGY_CODEX_SWARMS_WORKTREE_ROOT = '  ' + worktreeRoot + '  ';
  try {
    assert.throws(() => orch.initSwarm({ worktreeRoot: workspaceDir }), /workspace/);
    assert.equal(orch.initSwarm({ worktreeRoot: null }).worktreeRoot, null);
    orch.initSwarm({ hierarchy: { maxDepth: 2, mergeStrategy: 'top_level' } });
  } finally {
    if (previous === undefined) delete process.env.AGY_CODEX_SWARMS_WORKTREE_ROOT;
    else process.env.AGY_CODEX_SWARMS_WORKTREE_ROOT = previous;
  }
  const { id } = store.getSwarm()!;
  assert.equal(orch.initSwarm({ swarmId: id }).worktreeRoot, worktreeRoot);
  assert.equal(orch.getSnapshot(id).swarm?.worktreeRoot, worktreeRoot);
  assert.equal(new BoardStore(dataDir).getSwarm(id)?.worktreeRoot, worktreeRoot);
  assert.ok(store.readAllReferencedPathsFromDisk().worktreeRoots.has(worktreeRoot));

  await spawn('lead', { tier: 'sub_orchestrator', group: 'one' });
  await spawn('other', { tier: 'sub_orchestrator', group: 'two' });
  await spawn('outsider', { parent: 'other' });
  const source = await spawn('source', { parent: 'lead', workspace: 'worktree' });
  const target = await spawn('target', { parent: 'lead', workspace: 'worktree' });
  assert.ok(source.cwd.startsWith(worktreeRoot));
  assert.ok(target.cwd.startsWith(worktreeRoot));
  finish(source);
  finish(target);
  const share = (worker: string, from_worker: string) =>
    orch.executeWorkerTool(id, 'lead', 'team_worktree', { worker, from_worker, action: 'sync_from_worker', files: ['app.ts'] });
  await assert.rejects(share('target', 'outsider'), /direct children/);
  await assert.rejects(share('outsider', 'source'), /direct child/);
  await assert.rejects(share('target', 'target'), /different workers/);
  source.killed = true;
  await assert.rejects(share('target', 'source'), /live direct children/);
  source.killed = false;
  writeFileSync(join(source.cwd, 'app.ts'), 'source edit\n');
  writeFileSync(join(source.cwd, 'skip.ts'), 'private');
  const copied = await share('target', 'source');
  assert.equal(copied.ok, true, String(copied.summary));
  assert.equal(readFileSync(join(target.cwd, 'app.ts'), 'utf8'), 'source edit\n');
  assert.ok(!existsSync(join(target.cwd, 'skip.ts')));
  assert.equal(readFileSync(join(workspaceDir, 'app.ts'), 'utf8'), 'initial\n');

  writeFileSync(join(workspaceDir, 'new.ts'), 'upstream\n');
  git('add', 'new.ts');
  git('commit', '-m', 'disjoint update');
  const ref = { swarmId: id, worker: target.name };
  const synced = orch.syncWorktree({ ...ref, preserveUncommitted: true });
  assert.ok(synced.ok, synced.summary);
  assert.equal(synced.autoCommitted, false);
  assert.equal(readFileSync(join(target.cwd, 'new.ts'), 'utf8'), 'upstream\n');
  assert.equal(readFileSync(join(target.cwd, 'app.ts'), 'utf8'), 'source edit\n');
  assert.ok(orch.resetWorktreeToHead({ ...ref, force: true }).ok);
  assert.equal(readFileSync(join(target.cwd, 'app.ts'), 'utf8'), 'initial\n');
  assert.ok((await orch.cleanupWorktree(ref)).removed);
  assert.ok(!existsSync(target.cwd));
  assert.equal(readFileSync(join(source.cwd, 'app.ts'), 'utf8'), 'source edit\n');
  assert.equal(readFileSync(join(workspaceDir, 'app.ts'), 'utf8'), 'initial\n');
});
