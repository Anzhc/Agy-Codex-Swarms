import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAgyCodexSwarmsMcpServer } from '../src/server/mcp-server.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import { ResourceLockManager } from '../src/server/resource-locks.js';

test('concurrent locks admit compatible jobs up to min(concurrency) and queue excess jobs', async () => {
  const locks = new ResourceLockManager();

  // First worker requests concurrency=2; second with concurrency=3 runs alongside it (effective=2).
  const a = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', concurrency: 2 });
  assert.equal(a.acquired, true);
  assert.deepEqual(a.holders, ['a']);
  assert.equal(a.effectiveConcurrency, 2);
  assert.equal(a.activeCount, 1);

  const b = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'b', concurrency: 3 });
  assert.equal(b.acquired, true);
  assert.deepEqual(b.holders, ['a', 'b']);
  assert.equal(b.effectiveConcurrency, 2);
  assert.equal(b.activeCount, 2);

  // Third worker allows 3, but 'a' caps the active cohort at 2 -> queues.
  const cNoWait = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'c', concurrency: 3, waitSeconds: 0 });
  assert.equal(cNoWait.acquired, false);
  assert.deepEqual(cNoWait.holders, ['a', 'b']);
  assert.equal(cNoWait.effectiveConcurrency, 2);

  const cWait = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'c', concurrency: 3, waitSeconds: 30 });
  const dWait = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'd', concurrency: 3, waitSeconds: 30 });
  assert.deepEqual(locks.list('s')[0].waiters, ['c', 'd']);

  // Releasing 'a' leaves only 'b' (concurrency=3) -> effective ceiling becomes 3, admitting BOTH c and d!
  assert.equal(locks.release('s', 'gpu', 'a').released, true);
  const [cRes, dRes] = await Promise.all([cWait, dWait]);
  assert.equal(cRes.acquired, true);
  assert.equal(dRes.acquired, true);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['b', 'c', 'd']);
  assert.equal(locks.list('s')[0].effectiveConcurrency, 3);

  locks.shutdown();
});

test('solo (concurrency=1) waits for standalone execution while compatible concurrent jobs bypass it', async () => {
  const locks = new ResourceLockManager();

  // 'a' holds with concurrency=2 (1 of 2 slots active).
  await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', concurrency: 2 });

  // 'solo' demands concurrency=1 -> cannot share with 'a', queues at index 0.
  let soloDone = false;
  const soloPromise = locks
    .acquire({ swarmId: 's', name: 'gpu', holder: 'solo', concurrency: 1, waitSeconds: 30 })
    .then(res => {
      soloDone = true;
      return res;
    });

  // 'b' arrives behind 'solo' with concurrency=2 -> bypasses 'solo' and joins 'a' immediately!
  const b = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'b', concurrency: 2, waitSeconds: 0 });
  assert.equal(b.acquired, true);
  assert.deepEqual(b.holders, ['a', 'b']);
  assert.equal(soloDone, false);

  // Now slots are full (2/2). 'c' (concurrency=3) arrives behind 'solo' -> queues after 'solo'.
  let cDone = false;
  const cPromise = locks
    .acquire({ swarmId: 's', name: 'gpu', holder: 'c', concurrency: 3, waitSeconds: 30 })
    .then(res => {
      cDone = true;
      return res;
    });
  assert.deepEqual(locks.list('s')[0].waiters, ['solo', 'c']);

  // 'a' releases -> 'b' (concurrency=2) still holds 1/2 -> 'solo' still cannot run, so 'c' bypasses 'solo'!
  locks.release('s', 'gpu', 'a');
  const cRes = await cPromise;
  assert.equal(cRes.acquired, true);
  assert.equal(cDone, true);
  assert.equal(soloDone, false);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['b', 'c']);
  assert.deepEqual(locks.list('s')[0].waiters, ['solo']);

  // 'b' releases, leaving only 'c' -> 'solo' still waits until 'c' finishes.
  locks.release('s', 'gpu', 'b');
  await new Promise<void>(r => setImmediate(r));
  assert.equal(soloDone, false);

  // 'c' releases -> lock is empty -> 'solo' runs standalone!
  locks.release('s', 'gpu', 'c');
  const soloRes = await soloPromise;
  assert.equal(soloRes.acquired, true);
  assert.deepEqual(soloRes.holders, ['solo']);
  assert.equal(soloRes.effectiveConcurrency, 1);

  // While 'solo' runs standalone, concurrent jobs 'd(2)' and 'e(3)' MUST wait.
  const dPromise = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'd', concurrency: 2, waitSeconds: 30 });
  const ePromise = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'e', concurrency: 3, waitSeconds: 30 });
  assert.deepEqual(locks.list('s')[0].waiters, ['d', 'e']);

  // When 'solo' finishes, BOTH 'd(2)' and 'e(3)' wake up concurrently!
  locks.release('s', 'gpu', 'solo');
  const [dRes, eRes] = await Promise.all([dPromise, ePromise]);
  assert.equal(dRes.acquired, true);
  assert.equal(eRes.acquired, true);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['d', 'e']);
  assert.equal(locks.list('s')[0].effectiveConcurrency, 2);

  locks.shutdown();
});

test('queued concurrency=2 waiter does not join a 2-active cohort, while concurrency=3 behind it bypasses into slot 3', async () => {
  const locks = new ResourceLockManager();

  await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', concurrency: 3 });
  await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'b', concurrency: 3 });
  // Active cohort is 2/3. 'w2' only allows 2 total concurrent jobs -> cannot join 2 active holders (would make 3).
  const w2Promise = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'w2', concurrency: 2, waitSeconds: 30 });
  // 'w3' allows 3 -> bypasses 'w2' and takes slot 3/3 immediately!
  const w3 = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'w3', concurrency: 3, waitSeconds: 0 });
  assert.equal(w3.acquired, true);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['a', 'b', 'w3']);
  assert.deepEqual(locks.list('s')[0].waiters, ['w2']);

  // Release 'a' (still 2/3) -> 'w2' still cannot join (would be 3 > 2).
  locks.release('s', 'gpu', 'a');
  assert.deepEqual(locks.list('s')[0].waiters, ['w2']);

  // Release 'b' (now 1/3) -> 'w2' joins 'w3' (2/2)!
  locks.release('s', 'gpu', 'b');
  const w2Res = await w2Promise;
  assert.equal(w2Res.acquired, true);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['w3', 'w2']);
  assert.equal(locks.list('s')[0].effectiveConcurrency, 2);

  locks.shutdown();
});

test('lease renewal preserves omitted concurrency, wakes waiters on relaxation, and rejects unsafe tightening', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10_000 });
  const locks = new ResourceLockManager();

  const a1 = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', concurrency: 2, ttlSeconds: 10 });
  await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'b', concurrency: 3, ttlSeconds: 20 });
  const cPromise = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'c', concurrency: 3, waitSeconds: 30 });

  // Omitting concurrency on renewal preserves a's concurrency=2 and extends TTL.
  t.mock.timers.tick(2000);
  const aRenew = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', ttlSeconds: 10 });
  assert.equal(aRenew.concurrency, 2);
  assert.notEqual(aRenew.expiresAt, a1.expiresAt);
  assert.deepEqual(locks.list('s')[0].waiters, ['c']);

  // Tightening below activeCount (2) fails without dropping a's lease.
  await assert.rejects(
    locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', concurrency: 1 }),
    /Cannot lower concurrency on "gpu" to 1 while 2 holders are active/,
  );
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['a', 'b']);

  // Relaxing a's concurrency to 3 raises effectiveConcurrency to 3 and wakes 'c' immediately!
  const aRelax = await locks.acquire({ swarmId: 's', name: 'gpu', holder: 'a', concurrency: 3, ttlSeconds: 10 });
  assert.equal(aRelax.effectiveConcurrency, 3);
  const cRes = await cPromise;
  assert.equal(cRes.acquired, true);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['a', 'b', 'c']);

  // Independent TTL expiry: after 10s 'a' expires while 'b' (8s left) and 'c' (170s left) stay active.
  t.mock.timers.tick(10_000);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['b', 'c']);

  // forceUnlock(swarmId, name, holder) unlocks one holder; forceUnlock(swarmId, name) unlocks all and wakes solo waiter.
  const soloPromise = locks.acquire({ swarmId: 's', name: 'gpu', holder: 'solo', concurrency: 1, waitSeconds: 30 });
  const singleUnlock = locks.forceUnlock('s', 'gpu', 'b');
  assert.equal(singleUnlock.unlocked, true);
  assert.deepEqual(locks.list('s')[0].holders.map(h => h.holder), ['c']);
  const allUnlock = locks.forceUnlock('s', 'gpu');
  assert.equal(allUnlock.unlocked, true);
  assert.equal((await soloPromise).holder, 'solo');

  locks.shutdown();
});

test('swarm_lock tool and MCP list_locks/unlock integrate per-request concurrency end-to-end', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-lock-concurrency-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  t.after(async () => {
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const swarm = orch.initSwarm({ title: 'Concurrent Locks', workspaceDir: dir, worktreeRoot: null });
  const adapter = orch.getRuntimeAdapter('codex');
  let nextId = 0;
  adapter.ensureStarted = async () => {};
  adapter.startThread = async () => ({ threadId: 'thr-' + (++nextId) });
  adapter.startTurn = async ({ threadId }) => ({ turnId: 'turn-' + threadId });
  adapter.unsubscribeThread = adapter.interruptTurn = async () => {};
  for (const name of ['w1', 'w2', 'solo', 'w3']) {
    await orch.spawnWorkers({ swarmId: swarm.id, name, workspace: 'inherit', brief: 'Work' });
  }

  const r1 = await orch.executeWorkerTool(swarm.id, 'w1', 'swarm_lock', { name: 'rtx4070', concurrency: 2 });
  assert.equal(r1.acquired, true);
  const soloPending = orch.executeWorkerTool(swarm.id, 'solo', 'swarm_lock', {
    name: 'rtx4070', concurrency: 1, wait_seconds: 30,
  });
  // w2 bypasses solo and shares rtx4070 with w1.
  const r2 = await orch.executeWorkerTool(swarm.id, 'w2', 'swarm_lock', { name: 'rtx4070', concurrency: 3 });
  assert.equal(r2.acquired, true);
  assert.deepEqual(r2.holders, ['w1', 'w2']);
  assert.equal(r2.effectiveConcurrency, 2);

  // Verify MCP list_locks and targeted single-holder unlock.
  const server = createAgyCodexSwarmsMcpServer({ orchestrator: orch });
  const client = new Client({ name: 'lock-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });

  const listRes = await client.callTool({
    name: 'codex_swarm_control',
    arguments: { swarm_id: swarm.id, action: 'list_locks' },
  });
  assert.ok(!listRes.isError);
  const listText = (listRes.content as Array<{ text?: string }>)[0]?.text ?? '';
  assert.match(listText, /rtx4070 \(2\/2\): @w1 \(c=2\), @w2 \(c=3\) \[waiting: @solo\]/);

  // Targeted unlock of w1 leaves w2 holding; then unlocking w2 lets solo run!
  const unlockW1 = await client.callTool({
    name: 'codex_swarm_control',
    arguments: { swarm_id: swarm.id, action: 'unlock', lock_name: 'rtx4070', worker: 'w1' },
  });
  assert.ok(!unlockW1.isError);
  assert.deepEqual(orch.listLocks(swarm.id)[0].holders.map(h => h.holder), ['w2']);

  await orch.executeWorkerTool(swarm.id, 'w2', 'swarm_lock', { action: 'release', name: 'rtx4070' });
  const soloRes = await soloPending;
  assert.equal(soloRes.acquired, true);
  assert.deepEqual(soloRes.holders, ['solo']);
  assert.equal(soloRes.effectiveConcurrency, 1);
});
