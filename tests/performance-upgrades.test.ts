import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { AgyCliClient } from '../src/server/agy-client.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import {
  createWorkerWorktreeAsync,
  removeWorkerWorktreeAsync,
  resetWorktreeToHead,
} from '../src/server/worktree-manager.js';

function mkMockProc() {
  const p = new EventEmitter() as EventEmitter & {
    stdin: PassThrough;
    stdout: PassThrough;
    stderr: PassThrough;
    killed: boolean;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: () => boolean;
  };
  p.stdin = new PassThrough();
  p.stdout = new PassThrough();
  p.stderr = new PassThrough();
  p.killed = false;
  p.exitCode = null;
  p.signalCode = null;
  p.kill = () => {
    if (!p.killed) {
      p.killed = true;
      p.exitCode = 0;
      p.stdout.end();
      p.stderr.end();
      p.emit('exit', 0, 'SIGTERM');
      p.emit('close', 0, 'SIGTERM');
    }
    return true;
  };
  return p;
}

test('AgyCliClient reuses warm persistent ACP process across turns, model switch, and /compact, and recovers after exit', async () => {
  let acpSpawns = 0;
  let activeProc: ReturnType<typeof mkMockProc> | null = null;
  const methodsSeen: string[] = [];

  const client = new AgyCliClient({
    binaryInfo: { runtime: 'gemini', available: true, path: 'mock-agy', version: '1.6.1', source: 'mock' },
    acpIdleTimeoutMs: 60_000,
    spawnFn: ((_cmd: string, args: string[] = []) => {
      const p = mkMockProc();
      if (args[0] === 'models') {
        queueMicrotask(() => {
          p.stdout.end('gemini-4-neon-xhigh\ngemini-helium-xhigh\n');
          p.stderr.end();
          p.exitCode = 0;
          p.emit('exit', 0, null);
          p.emit('close', 0, null);
        });
        return p;
      }
      acpSpawns += 1;
      activeProc = p;
      const rl = createInterface({ input: p.stdin });
      const send = (obj: Record<string, unknown>) => p.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line) as { id?: number; method?: string; params?: Record<string, unknown> };
        if (msg.method) methodsSeen.push(msg.method);
        if (msg.method === 'initialize') {
          send({ id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === 'session/new' || msg.method === 'session/load') {
          send({
            id: msg.id,
            result: {
              sessionId: 'warm-sess-1',
              models: {
                currentModelId: 'gemini-4-neon-xhigh',
                availableModels: [{ modelId: 'gemini-4-neon-xhigh' }, { modelId: 'gemini-helium-xhigh' }],
              },
            },
          });
        } else if (msg.method === 'session/set_model') {
          send({ id: msg.id, result: {} });
        } else if (msg.method === 'session/prompt') {
          send({
            method: 'session/update',
            params: { sessionId: 'warm-sess-1', update: { sessionUpdate: 'agent_message_chunk', text: 'ok' } },
          });
          send({ id: msg.id, result: { stopReason: 'end_turn' } });
        }
      });
      return p;
    }) as unknown as typeof import('node:child_process').spawn,
  });

  const runTurn = (threadId: string, prompt: string, model = 'gemini-4-neon', effort = 'xhigh') =>
    new Promise<void>((resolveDone, rejectDone) => {
      const timer = setTimeout(() => rejectDone(new Error('timed out')), 4000);
      const onNotif = (n: { method: string }) => {
        if (n.method === 'turn/completed') {
          clearTimeout(timer);
          client.off('notification', onNotif);
          resolveDone();
        }
      };
      client.on('notification', onNotif);
      void client.startTurn({ threadId, text: prompt, model, effort });
    });

  await client.ensureStarted();
  const { threadId } = await client.startThread({
    model: 'gemini-4-neon',
    cwd: tmpdir(),
    sandbox: 'read-only',
    approvalPolicy: 'never',
  });

  await runTurn(threadId, 'Turn 1');
  await runTurn(threadId, 'Turn 2');
  await runTurn(threadId, 'Turn 3 with switch', 'gemini-helium', 'xhigh');
  await client.compactThread(threadId);

  // All 4 operations reused the single warm ACP process!
  assert.equal(acpSpawns, 1);
  assert.equal(methodsSeen.filter((m) => m === 'initialize').length, 1);
  assert.equal(methodsSeen.filter((m) => m === 'session/new').length, 1);
  assert.equal(methodsSeen.filter((m) => m === 'session/set_model').length, 1);
  assert.equal(methodsSeen.filter((m) => m === 'session/prompt').length, 4);

  // Simulate unexpected idle exit -> next turn transparently reconnects via session/load
  activeProc!.kill();
  await new Promise((r) => setTimeout(r, 20));
  await runTurn(threadId, 'Turn 4 after crash');
  assert.equal(acpSpawns, 2);
  assert.equal(methodsSeen.filter((m) => m === 'session/load').length, 1);

  await client.shutdown();
});

test('createWorkerWorktreeAsync creates parallel worktrees, bridges monorepo node_modules + sharePaths, and unlinks safely', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-asyncwt-'));
  const repoDir = join(root, 'repo');
  const dataDir = join(root, 'data');
  try {
    execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    mkdirSync(join(repoDir, 'packages', 'core'), { recursive: true });
    writeFileSync(join(repoDir, '.gitignore'), 'node_modules/\npackages/*/node_modules/\nassets/cache/\n', 'utf8');
    writeFileSync(join(repoDir, 'packages', 'core', 'index.ts'), 'export const x = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    // Create ignored root node_modules, monorepo package node_modules, and custom asset folder in parent workspace
    mkdirSync(join(repoDir, 'node_modules', 'demo'), { recursive: true });
    writeFileSync(join(repoDir, 'node_modules', 'demo', 'keep.txt'), 'root-dep', 'utf8');
    mkdirSync(join(repoDir, 'packages', 'core', 'node_modules', 'sub'), { recursive: true });
    writeFileSync(join(repoDir, 'packages', 'core', 'node_modules', 'sub', 'keep.txt'), 'pkg-dep', 'utf8');
    mkdirSync(join(repoDir, 'assets', 'cache'), { recursive: true });
    writeFileSync(join(repoDir, 'assets', 'cache', 'model.bin'), 'binary-data', 'utf8');

    // Parallel async creation of 3 worktrees simultaneously (must not collide on .git locks)
    const [w1, w2, w3] = await Promise.all([
      createWorkerWorktreeAsync({
        workspaceDir: repoDir, dataDir, swarmId: 'swarm-para', workerName: 'w1',
        shareDeps: 'junction', sharePaths: ['assets/cache'],
      }),
      createWorkerWorktreeAsync({
        workspaceDir: repoDir, dataDir, swarmId: 'swarm-para', workerName: 'w2',
        shareDeps: 'junction', sharePaths: ['assets/cache'],
      }),
      createWorkerWorktreeAsync({
        workspaceDir: repoDir, dataDir, swarmId: 'swarm-para', workerName: 'w3',
        shareDeps: 'junction', sharePaths: ['assets/cache'],
      }),
    ]);

    for (const wt of [w1, w2, w3]) {
      assert.equal(existsSync(join(wt.worktreePath, 'packages', 'core', 'index.ts')), true);
      if (lstatSync(join(wt.worktreePath, 'node_modules'), { throwIfNoEntry: false })?.isSymbolicLink()) {
        assert.equal(readFileSync(join(wt.worktreePath, 'packages', 'core', 'node_modules', 'sub', 'keep.txt'), 'utf8'), 'pkg-dep');
        assert.equal(readFileSync(join(wt.worktreePath, 'assets', 'cache', 'model.bin'), 'utf8'), 'binary-data');
      }
    }

    // Resetting worktree must preserve parent workspace files & re-bridge junctions cleanly
    writeFileSync(join(w1.worktreePath, 'temp-untracked.txt'), 'junk', 'utf8');
    const resetRes = resetWorktreeToHead({
      workspaceDir: repoDir, worktreePath: w1.worktreePath, branchName: w1.branchName,
      force: true, shareDeps: 'junction', sharePaths: ['assets/cache'],
    });
    assert.equal(resetRes.ok, true);
    assert.equal(existsSync(join(w1.worktreePath, 'temp-untracked.txt')), false);

    // Removing all worktrees must NEVER delete parent workspace files
    await Promise.all([
      removeWorkerWorktreeAsync(repoDir, w1.worktreePath, w1.branchName, true),
      removeWorkerWorktreeAsync(repoDir, w2.worktreePath, w2.branchName, true),
      removeWorkerWorktreeAsync(repoDir, w3.worktreePath, w3.branchName, true),
    ]);
    assert.equal(readFileSync(join(repoDir, 'node_modules', 'demo', 'keep.txt'), 'utf8'), 'root-dep');
    assert.equal(readFileSync(join(repoDir, 'packages', 'core', 'node_modules', 'sub', 'keep.txt'), 'utf8'), 'pkg-dep');
    assert.equal(readFileSync(join(repoDir, 'assets', 'cache', 'model.bin'), 'utf8'), 'binary-data');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('waitForEvent wakeOnUrgent wakes wait_for_all_idle early on errors and questions while batching normal posts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-waiturgent-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  try {
    const swarm = orch.initSwarm({ title: 'Urgent Wait Test', workspaceDir: dir });
    const now = new Date().toISOString();
    const mk = (name: string) => ({
      name, role: 'worker', group: null, focus: 'work', model: 'gpt-6.3-astra', effort: 'xhigh',
      threadId: 'thr-' + name, activeTurnId: 'turn-' + name, status: 'working' as const,
      wakeMode: 'mentions' as const, sandbox: 'workspace-write' as const, approvalMode: 'auto_review' as const,
      workspaceMode: 'inherit' as const, cwd: dir, worktreePath: null, branchName: null,
      lastReadSeq: 0, steps: 0, posts: 0, lastPostSeq: 0, lastPostTime: null,
      activity: 'Working', activityKind: 'command', lastAssistantMessage: null, tokenUsage: null,
      error: null, createdAt: now, updatedAt: now, killed: false, queuedMessages: [],
    });
    orch.store.upsertMember(swarm.id, mk('w1'), { immediate: true });
    orch.store.upsertMember(swarm.id, mk('w2'), { immediate: true });
    const head0 = orch.store.getHeadSeq(swarm.id);

    // Park wait_for_all_idle (wakeOnUrgent defaults to true)
    const waitPromise = orch.waitForEvent({
      swarmId: swarm.id,
      sinceSeq: head0,
      waitForAllIdle: true,
      timeoutSeconds: 10,
    });

    // Normal post from w1 mentioning @coordinator while w2 is still working should NOT wake wait_for_all_idle
    await orch.postBoardMessage({ swarmId: swarm.id, agent: 'w1', text: '@coordinator halfway done', kind: 'post' });
    // Explicit question from w1 MUST wake immediately!
    await orch.postBoardMessage({ swarmId: swarm.id, agent: 'w1', text: '@coordinator blocked on API schema?', kind: 'question' });

    const res = await waitPromise;
    assert.equal(res.reason, 'mention');
    assert.ok(res.newMessages.some((m) => m.kind === 'question'));
  } finally {
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('completion_gate verify_command auto-retries failing worker before waking coordinator and passes when fixed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-verify-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  try {
    const swarm = orch.initSwarm({ title: 'Verify Gate Test', workspaceDir: dir });
    const flagFile = join(dir, 'ok.flag');
    const now = new Date().toISOString();
    const starts: string[] = [];
    // Stub codex adapter startTurn so auto-retry runs cleanly in-process
    const codexAny = orch.codex as unknown as {
      ensureStarted: () => Promise<void>;
      startTurn: (opts: { text: string }) => Promise<{ turnId: string }>;
    };
    codexAny.ensureStarted = async () => {};
    codexAny.startTurn = async (opts) => {
      starts.push(opts.text);
      // Simulate worker fixing the failure on retry!
      writeFileSync(flagFile, 'fixed', 'utf8');
      return { turnId: 'turn-retry-1' };
    };

    const member = {
      name: 'verifier', role: 'worker', group: null, focus: 'fix', model: 'gpt-6.3-astra', effort: 'xhigh',
      threadId: 'thr-ver', activeTurnId: 'turn-1', status: 'working' as const,
      wakeMode: 'mentions' as const, sandbox: 'workspace-write' as const, approvalMode: 'auto_review' as const,
      workspaceMode: 'inherit' as const, cwd: dir, worktreePath: null, branchName: null,
      completionGate: {
        verifyCommand: `node -e "const fs=require('fs'); if(!fs.existsSync('ok.flag')){console.error('MISSING_FLAG'); process.exit(1);}"`,
        verifyTimeoutSeconds: 15,
        maxRetries: 2,
      },
      gateStatus: 'pending' as const,
      gateRetries: 0,
      lastReadSeq: 0, steps: 0, posts: 0, lastPostSeq: 0, lastPostTime: null,
      activity: 'Working', activityKind: 'command', lastAssistantMessage: 'Done!', tokenUsage: null,
      error: null, createdAt: now, updatedAt: now, killed: false, queuedMessages: [],
    };
    orch.store.upsertMember(swarm.id, member, { immediate: true });
    (orch as unknown as { threadIndex: Map<string, { swarmId: string; workerName: string }> }).threadIndex.set(
      'thr-ver',
      { swarmId: swarm.id, workerName: 'verifier' },
    );

    const handle = (orch as unknown as { handleNotification: (n: { method: string; params: Record<string, unknown> }) => void }).handleNotification.bind(orch);

    // Turn 1 completes while ok.flag is missing -> verify_command fails -> auto-retries worker!
    handle({ method: 'turn/completed', params: { threadId: 'thr-ver', turn: { status: 'completed' } } });
    await new Promise((r) => setTimeout(r, 1200));

    assert.equal(starts.length, 1);
    assert.ok(starts[0].includes('MISSING_FLAG'));
    assert.equal(orch.store.getMember(swarm.id, 'verifier')?.gateRetries, 1);
    assert.equal(orch.store.getMember(swarm.id, 'verifier')?.gateStatus, 'pending');

    // Turn 2 completes now that ok.flag exists -> verify_command passes -> gateStatus becomes 'passed'!
    handle({ method: 'turn/completed', params: { threadId: 'thr-ver', turn: { status: 'completed' } } });
    await new Promise((r) => setTimeout(r, 1200));

    assert.equal(orch.store.getMember(swarm.id, 'verifier')?.gateStatus, 'passed');
    assert.equal(orch.store.getMember(swarm.id, 'verifier')?.status, 'waiting');
  } finally {
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Live contract propagation, hierarchical error encapsulation, stat-only worker read, and 1-call recycleWorker', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-perf-'));
  const repoDir = join(root, 'repo');
  const dataDir = join(root, 'data');
  const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: repoDir });
  try {
    execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'app.ts'), 'export const v = 1;\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const swarm = orch.initSwarm({
      title: 'Perf & Hierarchy Test',
      workspaceDir: repoDir,
      hierarchy: { maxDepth: 2, maxChildrenPerLead: 4, maxTotalWorkers: 8, mergeStrategy: 'top_level' },
      groups: [{ id: 'backend', label: 'Backend', description: 'API' }],
    });
    const deliveredPrompts: Array<{ threadId: string; text: string }> = [];
    const codexAny = orch.codex as unknown as {
      ensureStarted: () => Promise<void>;
      startTurn: (opts: { threadId: string; text: string }) => Promise<{ turnId: string }>;
    };
    codexAny.ensureStarted = async () => {};
    codexAny.startTurn = async (opts) => {
      deliveredPrompts.push({ threadId: opts.threadId, text: opts.text });
      return { turnId: 'turn-stub' };
    };

    const wt = await createWorkerWorktreeAsync({
      workspaceDir: repoDir, dataDir, swarmId: swarm.id, workerName: 'be-1',
    });
    writeFileSync(join(wt.worktreePath, 'app.ts'), 'export const v = 2;\n', 'utf8');

    const now = new Date().toISOString();
    orch.store.upsertMember(swarm.id, {
      name: 'be-lead', role: 'sub_orchestrator', group: 'backend', focus: 'Lead', tier: 'sub_orchestrator',
      parent: 'coordinator', model: 'gpt-6.3-astra', effort: 'xhigh', threadId: 'thr-lead', activeTurnId: null,
      status: 'waiting', wakeMode: 'mentions', sandbox: 'read-only', approvalMode: 'auto_review',
      workspaceMode: 'inherit', cwd: repoDir, worktreePath: null, branchName: null,
      lastReadSeq: 0, steps: 0, posts: 0, lastPostSeq: 0, lastPostTime: null,
      activity: null, activityKind: null, lastAssistantMessage: null, tokenUsage: null,
      error: null, createdAt: now, updatedAt: now, killed: false, queuedMessages: [],
    }, { immediate: true });
    orch.store.upsertMember(swarm.id, {
      name: 'be-1', role: 'worker', group: 'backend', focus: 'Old focus', tier: 'worker',
      parent: 'be-lead', model: 'gpt-6.3-astra', effort: 'xhigh', threadId: 'thr-be1', activeTurnId: null,
      status: 'waiting', wakeMode: 'mentions', sandbox: 'workspace-write', approvalMode: 'auto_review',
      workspaceMode: 'worktree', cwd: wt.worktreePath, worktreePath: wt.worktreePath, branchName: wt.branchName,
      seenContracts: {},
      lastReadSeq: 0, steps: 2, posts: 1, lastPostSeq: 0, lastPostTime: null,
      activity: null, activityKind: null, lastAssistantMessage: null, tokenUsage: null,
      error: null, createdAt: now, updatedAt: now, killed: false, queuedMessages: [],
    }, { immediate: true });

    const threadIdx = (orch as unknown as { threadIndex: Map<string, { swarmId: string; workerName: string }> }).threadIndex;
    threadIdx.set('thr-lead', { swarmId: swarm.id, workerName: 'be-lead' });
    threadIdx.set('thr-be1', { swarmId: swarm.id, workerName: 'be-1' });

    // 1. Stat-only getWorkerDetailAsync omits full raw diff patch while keeping changedFiles + stat
    const statDetail = await orch.getWorkerDetailAsync({ swarmId: swarm.id, worker: 'be-1', statOnlyDiff: true });
    assert.deepEqual(statDetail.diff?.changedFiles, ['app.ts']);
    assert.equal(statDetail.diff?.diff, '');

    // 2. Pin a new contract -> recycleWorker automatically resets worktree, updates focus/ownedFiles, and injects the updated contract!
    orch.pinContract({ swarmId: swarm.id, id: 'api-v2', title: 'API Contract', content: 'Return JSON { ok: true }' });
    const rec = await orch.recycleWorker({
      swarmId: swarm.id,
      worker: 'be-1',
      text: 'Implement v2 endpoint',
      focus: 'New focus',
      ownedFiles: ['app.ts'],
      resetWorktree: true,
      force: true,
    });
    assert.ok(rec.resetSummary);
    assert.equal(readFileSync(join(wt.worktreePath, 'app.ts'), 'utf8').trim(), 'export const v = 1;');
    assert.equal(orch.store.getMember(swarm.id, 'be-1')?.focus, 'New focus');
    const lastBe1Prompt = deliveredPrompts.find((p) => p.threadId === 'thr-be1')?.text ?? '';
    assert.ok(lastBe1Prompt.includes('Updated pinned contract(s)'));
    assert.ok(lastBe1Prompt.includes('[api-v2 v1] API Contract'));
    assert.equal(orch.store.getMember(swarm.id, 'be-1')?.seenContracts?.['api-v2'], 1);

    // 3. Hierarchical error encapsulation: child failure under live be-lead alerts be-lead, NOT @coordinator!
    let rootErroredWake = false;
    orch.on('waitSignal', (reason) => {
      if (reason === 'worker_errored') rootErroredWake = true;
    });
    const handle = (orch as unknown as { handleNotification: (n: { method: string; params: Record<string, unknown> }) => void }).handleNotification.bind(orch);
    handle({ method: 'turn/completed', params: { threadId: 'thr-be1', turn: { status: 'failed', error: { message: 'boom' } } } });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(rootErroredWake, false);
    const msgs = orch.store.getMessages(swarm.id, { sinceSeq: 0 });
    assert.ok(msgs.some((m) => m.channel === 'backend' && m.text.includes('@be-lead') && m.text.includes('boom')));
    assert.ok(!msgs.some((m) => m.text.includes('@coordinator Turn failed')));

    // 4. Batched heterogeneous wave spawn rejects duplicate names and blocking ownership overlaps upfront
    await assert.rejects(
      () => orch.spawnWorkerBatch([
        { swarmId: swarm.id, name: 'dup', brief: 'a' },
        { swarmId: swarm.id, name: 'dup', brief: 'b' },
      ]),
      /Duplicate worker name/,
    );
    await assert.rejects(
      () => orch.spawnWorkerBatch([
        { swarmId: swarm.id, name: 'x1', brief: 'a', ownedFiles: ['src/**'], ownershipMode: 'block' },
        { swarmId: swarm.id, name: 'x2', brief: 'b', ownedFiles: ['src/api.ts'], ownershipMode: 'block' },
      ]),
      /Ownership overlap/,
    );
  } finally {
    await orch.shutdown();
    rmSync(root, { recursive: true, force: true });
  }
});
