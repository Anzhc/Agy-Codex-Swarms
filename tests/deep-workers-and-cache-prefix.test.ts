import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  buildDeveloperInstructions,
  canSpawnDeepWorkers,
  MAX_DEEP_WORKERS_PER_PARENT,
  SwarmOrchestrator,
} from '../src/server/orchestrator.js';
import {
  canMemberPostChannel,
  canMemberReadChannel,
  deepChannelForParent,
  isDeepChannel,
  isMessageVisibleToMember,
} from '../src/server/board-store.js';
import { createAgyCodexSwarmsMcpServer } from '../src/server/mcp-server.js';
import type {
  RuntimeForkOrResumeOptions,
  RuntimeStartThreadOptions,
  RuntimeStartTurnOptions,
  WorkerRuntimeAdapter,
} from '../src/server/runtime-adapter.js';
import type { CodexModelInfo, RuntimeBinaryInfo } from '../src/server/types.js';

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function initGitRepo(dir: string): void {
  const git = (args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'pipe', windowsHide: true });
  git(['init', '-b', 'main']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test User']);
  writeFileSync(join(dir, 'README.md'), '# Test Repo\n', 'utf8');
  writeFileSync(join(dir, 'app.ts'), 'export const value = 1;\n', 'utf8');
  git(['add', '.']);
  git(['commit', '-m', 'Initial commit']);
}

class FakeCodexAdapter extends EventEmitter implements WorkerRuntimeAdapter {
  readonly runtime = 'codex' as const;
  startedCalls: RuntimeStartThreadOptions[] = [];
  forkedCalls: RuntimeForkOrResumeOptions[] = [];
  resumedCalls: RuntimeForkOrResumeOptions[] = [];
  turnCalls: RuntimeStartTurnOptions[] = [];
  unsubscribed: string[] = [];
  private threadSeq = 0;
  private turnSeq = 0;
  private loadedThreads = new Set<string>();
  failNextTurnNotLoaded = new Set<string>();

  getBinaryInfo(): RuntimeBinaryInfo {
    return {
      runtime: 'codex',
      available: true,
      path: 'fake-codex',
      version: '0.180.0-test',
      source: 'test',
      checkedAt: new Date().toISOString(),
    };
  }

  isConnected(): boolean {
    return true;
  }

  async ensureStarted(): Promise<void> {}

  getCachedModels(): CodexModelInfo[] {
    return [
      {
        id: 'gpt-6.3-astra',
        displayName: 'GPT-6.3 Astra',
        description: 'Test Codex model',
        isDefault: true,
        hidden: false,
        defaultReasoningEffort: 'xhigh',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
        runtime: 'codex',
      },
    ];
  }

  async listModels(): Promise<CodexModelInfo[]> {
    return this.getCachedModels();
  }

  async startThread(opts: RuntimeStartThreadOptions): Promise<{ threadId: string }> {
    this.startedCalls.push(opts);
    const threadId = `fake-thread-${++this.threadSeq}`;
    this.loadedThreads.add(threadId);
    return { threadId };
  }

  async forkThread(opts: RuntimeForkOrResumeOptions): Promise<{ threadId: string }> {
    this.forkedCalls.push(opts);
    const threadId = `fake-fork-${++this.threadSeq}`;
    this.loadedThreads.add(threadId);
    return { threadId };
  }

  async resumeThread(opts: RuntimeForkOrResumeOptions): Promise<{ threadId: string }> {
    this.resumedCalls.push(opts);
    this.loadedThreads.add(opts.threadId);
    return { threadId: opts.threadId };
  }

  async startTurn(opts: RuntimeStartTurnOptions): Promise<{ turnId: string }> {
    if (this.failNextTurnNotLoaded.has(opts.threadId)) {
      this.failNextTurnNotLoaded.delete(opts.threadId);
      throw new Error(`Thread not loaded: ${opts.threadId}`);
    }
    this.turnCalls.push(opts);
    return { turnId: `fake-turn-${++this.turnSeq}` };
  }

  async interruptTurn(): Promise<void> {}
  async compactThread(): Promise<void> {}
  async unsubscribeThread(threadId: string): Promise<void> {
    this.loadedThreads.delete(threadId);
    this.unsubscribed.push(threadId);
  }
  async shutdown(): Promise<void> {}
}

function attachFakeCodex(orch: SwarmOrchestrator): FakeCodexAdapter {
  const fake = new FakeCodexAdapter();
  const orig = orch.getRuntimeAdapter.bind(orch);
  orch.getRuntimeAdapter = ((rt?: 'codex' | 'gemini') => (rt === 'gemini' ? orig('gemini') : fake)) as typeof orch.getRuntimeAdapter;
  return fake;
}

function setWorkerWaiting(orch: SwarmOrchestrator, swarmId: string, name: string): void {
  const m = orch.store.getMember(swarmId, name)!;
  m.status = 'waiting';
  m.activeTurnId = null;
  m.activity = null;
  orch.store.upsertMember(swarmId, m, { immediate: true });
}

test('Codex native multi_agent config override defaults to false and persists via Debug toggle', async () => {
  const dataDir = tempDir('agy-deep-cfg-data-');
  const wsDir = tempDir('agy-deep-cfg-ws-');
  try {
    const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: wsDir });
    const fake = attachFakeCodex(orch);

    assert.equal(orch.getDebugSettings().allowNativeSubagents, false);
    assert.equal(orch.getDebugDiagnostics().server.allowNativeSubagents, false);

    const swarm = orch.initSwarm({ title: 'Config Test', workspaceDir: wsDir });
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'astra-1',
      brief: 'Audit module',
      model: 'gpt-6.3-astra',
      effort: 'ultra',
      runtime: 'codex',
    });

    assert.equal(fake.startedCalls.length, 1);
    assert.deepEqual(fake.startedCalls[0].config, {
      agents: { enabled: false },
      features: { multi_agent: false, multi_agent_v2: false },
    });

    // Trigger thread resume and verify config is passed + developerInstructions is omitted!
    const m = orch.store.getMember(swarm.id, 'astra-1')!;
    setWorkerWaiting(orch, swarm.id, 'astra-1');
    fake.failNextTurnNotLoaded.add(m.threadId!);
    await orch.postBoardMessage({ swarmId: swarm.id, agent: 'coordinator', text: '@astra-1 check again' });

    assert.equal(fake.resumedCalls.length, 1);
    assert.deepEqual(fake.resumedCalls[0].config, {
      agents: { enabled: false },
      features: { multi_agent: false, multi_agent_v2: false },
    });
    assert.equal(
      Object.prototype.hasOwnProperty.call(fake.resumedCalls[0], 'developerInstructions'),
      false,
      'Codex resumeThread must omit developerInstructions to preserve KV prefix cache',
    );

    // Flip Debug toggle to true and verify persistence across restart + config removal
    const updated = orch.updateDebugSettings({ allowNativeSubagents: true });
    assert.equal(updated.allowNativeSubagents, true);
    assert.equal(orch.getDebugDiagnostics().server.allowNativeSubagents, true);
    assert.equal(existsSync(join(dataDir, 'runtime-settings.json')), true);

    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'astra-2',
      brief: 'Second worker',
      model: 'gpt-6.3-astra',
      effort: 'ultra',
      runtime: 'codex',
    });
    assert.equal(fake.startedCalls[1].config, undefined);

    await orch.shutdown();

    // Fresh orchestrator loads persisted runtime-settings.json
    const orch2 = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: wsDir });
    assert.equal(orch2.getDebugSettings().allowNativeSubagents, true);
    assert.equal(orch2.getDebugDiagnostics().server.allowNativeSubagents, true);

    // Verify ui_control(action="set_debug_settings") updates settings and codex_swarm_add rejects allow_native_subagents
    const server = createAgyCodexSwarmsMcpServer({ orchestrator: orch2 }) as unknown as {
      _registeredTools: Record<string, { handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown>; inputSchema?: { safeParse?: (v: unknown) => { success: boolean } } }>;
    };
    const uiCtrl = server._registeredTools['ui_control'];
    assert.ok(uiCtrl);
    await uiCtrl.handler({ action: 'set_debug_settings', allow_native_subagents: false }, {});
    assert.equal(orch2.getDebugSettings().allowNativeSubagents, false);

    const addTool = server._registeredTools['codex_swarm_add'];
    const badParse = addTool.inputSchema?.safeParse?.({ name: 'x', brief: 'y', allow_native_subagents: true });
    assert.equal(badParse?.success, false, 'allow_native_subagents must NOT be exposed on model-facing codex_swarm_add');

    await orch2.shutdown();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});

test('canSpawnDeepWorkers eligibility and tool allowlists enforce tier, runtime, effort, and no-nesting', async () => {
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'worker', effort: 'max' }), true);
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'worker', effort: 'ultra' }), true);
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'worker', effort: 'persistent' }), true);
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'sub_orchestrator', effort: 'ultra' }), true);
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'worker', effort: 'xhigh' }), false);
  assert.equal(canSpawnDeepWorkers({ runtime: 'gemini', tier: 'worker', effort: 'ultra' }), false);
  assert.equal(canSpawnDeepWorkers({ runtime: 'gemini', tier: 'sub_orchestrator', effort: 'max' }), false);
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'deep_worker', effort: 'ultra' }), false);
  assert.equal(canSpawnDeepWorkers({ runtime: 'codex', tier: 'overseer', effort: 'ultra' }), false);

  const dataDir = tempDir('agy-deep-tools-data-');
  const wsDir = tempDir('agy-deep-tools-ws-');
  try {
    const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: wsDir });
    attachFakeCodex(orch);
    const swarm = orch.initSwarm({ title: 'Eligibility', workspaceDir: wsDir });

    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'ultra-w',
      brief: 'Complex task',
      model: 'gpt-6.3-astra',
      effort: 'ultra',
      runtime: 'codex',
    });
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'xhigh-w',
      brief: 'Normal task',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      runtime: 'codex',
    });

    const ultraTools = orch.getWorkerToolsForMember(swarm.id, 'ultra-w').map((t) => t.name);
    const xhighTools = orch.getWorkerToolsForMember(swarm.id, 'xhigh-w').map((t) => t.name);
    assert.ok(ultraTools.includes('deep_spawn_worker'));
    assert.ok(ultraTools.includes('deep_worktree'));
    assert.ok(ultraTools.includes('deep_control'));
    assert.ok(ultraTools.includes('deep_post'));
    assert.ok(ultraTools.includes('deep_read'));
    assert.ok(ultraTools.includes('deep_status'));
    assert.equal(xhighTools.includes('deep_spawn_worker'), false);

    // xhigh worker cannot execute deep_spawn_worker
    await assert.rejects(
      () => orch.executeWorkerTool(swarm.id, 'xhigh-w', 'deep_spawn_worker', { name: 'h1', brief: 'help' }),
      /not permitted/,
    );

    // ultra worker spawns a deep_worker
    const spawned = await orch.executeWorkerTool(swarm.id, 'ultra-w', 'deep_spawn_worker', {
      name: 'helper-1',
      brief: 'Analyze edge cases',
      effort: 'ultra',
    });
    assert.equal(spawned.channel, 'deep:ultra-w');

    const deepTools = orch.getWorkerToolsForMember(swarm.id, 'helper-1').map((t) => t.name);
    assert.ok(deepTools.includes('swarm_post'));
    assert.ok(deepTools.includes('swarm_read'));
    assert.ok(deepTools.includes('swarm_status'));
    assert.ok(deepTools.includes('swarm_ask_parent'));
    assert.equal(deepTools.includes('deep_spawn_worker'), false, 'deep_worker must never nest');
    assert.equal(deepTools.includes('swarm_propose_split'), false);
    assert.equal(deepTools.includes('swarm_ask_coordinator'), false);

    await assert.rejects(
      () => orch.executeWorkerTool(swarm.id, 'helper-1', 'deep_spawn_worker', { name: 'nested', brief: 'nope' }),
      /not permitted/,
    );

    await orch.shutdown();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});

test('Deep-worker budgets (max 4/parent, maxTotalWorkers, bypasses maxDepth), fork_context, worktree pull_into_parent, and auto-cleanup', async () => {
  const dataDir = tempDir('agy-deep-git-data-');
  const wsDir = tempDir('agy-deep-git-ws-');
  try {
    initGitRepo(wsDir);
    const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: wsDir });
    const fake = attachFakeCodex(orch);

    const swarm = orch.initSwarm({
      title: 'Deep Git Swarm',
      workspaceDir: wsDir,
      hierarchy: { maxDepth: 2, maxChildrenPerLead: 2, maxTotalWorkers: 7, mergeStrategy: 'top_level' },
    });

    // Spawn a sub_orchestrator (depth 1) and an ultra leaf worker (depth 2 === maxDepth) in a worktree
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'lead-a',
      tier: 'sub_orchestrator',
      group: 'core',
      brief: 'Lead core team',
      model: 'gpt-6.3-astra',
      effort: 'ultra',
      runtime: 'codex',
    });
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'leaf-ultra',
      tier: 'worker',
      parent: 'lead-a',
      group: 'core',
      brief: 'Implement feature',
      model: 'gpt-6.3-astra',
      effort: 'ultra',
      runtime: 'codex',
      workspace: 'worktree',
      sandbox: 'workspace-write',
      ownedFiles: ['app.ts', 'helper.ts'],
    });

    const leaf = orch.store.getMember(swarm.id, 'leaf-ultra')!;
    assert.ok(leaf.worktreePath && leaf.branchName);

    // 1. Option B enforcement: inherit + workspace-write must be rejected
    await assert.rejects(
      () => orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_spawn_worker', {
        name: 'bad-write',
        brief: 'Unsafe inherit write',
        workspace: 'inherit',
        sandbox: 'workspace-write',
      }),
      /workspace="worktree"/,
    );

    // 2. Default deep_worker: read-only in parent's live worktree cwd (bypasses maxDepth = 2!)
    await orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_spawn_worker', {
      name: 'ro-1',
      brief: 'Inspect parent worktree',
    });
    const ro1 = orch.store.getMember(swarm.id, 'ro-1')!;
    assert.equal(ro1.tier, 'deep_worker');
    assert.equal(ro1.parent, 'leaf-ultra');
    assert.equal(ro1.sandbox, 'read-only');
    assert.equal(ro1.workspaceMode, 'inherit');
    assert.equal(ro1.approvalMode, leaf.approvalMode, 'deep_worker should inherit parent approvalMode');
    assert.equal(ro1.cwd, leaf.cwd, 'Read-only deep_worker must share parent worktree cwd');

    // 3. fork_context=true calls forkThread WITHOUT developerInstructions, WITH multi_agent=false config, and sends role override in turn 1
    await orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_spawn_worker', {
      name: 'fork-2',
      brief: 'Continue warm analysis',
      fork_context: true,
      effort: 'ultra',
    });
    assert.equal(fake.forkedCalls.length, 1);
    assert.equal(fake.forkedCalls[0].threadId, leaf.threadId);
    assert.equal(
      Object.prototype.hasOwnProperty.call(fake.forkedCalls[0], 'developerInstructions'),
      false,
      'deep_worker fork_context must omit developerInstructions to preserve warm KV cache',
    );
    assert.deepEqual(fake.forkedCalls[0].config, {
      agents: { enabled: false },
      features: { multi_agent: false, multi_agent_v2: false },
    });
    const forkTurn = fake.turnCalls[fake.turnCalls.length - 1];
    assert.ok(forkTurn.text.includes('[Deep-Worker Mode — Role Override]'));
    assert.ok(forkTurn.text.includes('#deep:leaf-ultra'));

    // 4. Worktree deep_worker + pull_into_parent copies helper edits cleanly into parent worktree!
    await orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_spawn_worker', {
      name: 'wt-3',
      brief: 'Write helper.ts',
      workspace: 'worktree',
      owned_files: ['helper.ts'],
    });
    const wt3 = orch.store.getMember(swarm.id, 'wt-3')!;
    assert.equal(wt3.sandbox, 'workspace-write');
    assert.equal(wt3.workspaceMode, 'worktree');
    assert.ok(wt3.worktreePath && wt3.worktreePath !== leaf.worktreePath);
    writeFileSync(join(wt3.worktreePath!, 'helper.ts'), 'export const helped = 42;\n', 'utf8');

    const pulled = await orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_worktree', {
      action: 'pull_into_parent',
      worker: 'wt-3',
    });
    assert.equal(pulled.ok, true);
    assert.equal(readFileSync(join(leaf.worktreePath!, 'helper.ts'), 'utf8'), 'export const helped = 42;\n');

    // 5. 4th deep_worker succeeds; 5th hits per-parent cap of 4
    await orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_spawn_worker', {
      name: 'ro-4',
      brief: 'Fourth helper',
    });
    assert.equal(MAX_DEEP_WORKERS_PER_PARENT, 4);
    await assert.rejects(
      () => orch.executeWorkerTool(swarm.id, 'leaf-ultra', 'deep_spawn_worker', {
        name: 'ro-5',
        brief: 'Too many helpers for one parent',
      }),
      /at most 4 concurrent deep-workers/,
    );

    // 6. Total active workers right now = lead-a (1) + leaf-ultra (1) + 4 deep_workers = 6; maxTotalWorkers = 7
    // lead-a spawns 1 deep_worker -> 7 total (allowed), 2nd -> exceeds maxTotalWorkers!
    await orch.executeWorkerTool(swarm.id, 'lead-a', 'deep_spawn_worker', {
      name: 'lead-helper-1',
      brief: 'Lead deep helper',
    });
    await assert.rejects(
      () => orch.executeWorkerTool(swarm.id, 'lead-a', 'deep_spawn_worker', {
        name: 'lead-helper-2',
        brief: 'Exceeds total cap',
      }),
      /maxTotalWorkers exceeded/,
    );

    // 7. Auto-cleanup: killing leaf-ultra with removeWorktree=true first kills all 4 of its deep-workers and cleans up its own worktree!
    const leafWorktreeBefore = leaf.worktreePath!;
    const wt3WorktreeBefore = wt3.worktreePath!;
    const killRes = await orch.killWorker({ swarmId: swarm.id, worker: 'leaf-ultra', removeWorktree: true, forceDeleteBranch: true });
    assert.equal(killRes.killed, true);
    for (const childName of ['ro-1', 'fork-2', 'wt-3', 'ro-4']) {
      assert.equal(orch.store.getMember(swarm.id, childName)?.killed, true, `@${childName} must be auto-killed with parent`);
    }
    assert.equal(existsSync(leafWorktreeBefore), false, 'Parent worktree should clean up cleanly after inherit deep-workers are killed');
    assert.equal(existsSync(wt3WorktreeBefore), false, 'Worktree deep-worker checkout should be removed on parent kill');

    await orch.shutdown();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});

test('Private deep:<parent> channel isolation, Board/Read/Wait hiding, and recycle auto-cleanup', async () => {
  const dataDir = tempDir('agy-deep-acl-data-');
  const wsDir = tempDir('agy-deep-acl-ws-');
  try {
    const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: wsDir });
    attachFakeCodex(orch);

    const swarm = orch.initSwarm({ title: 'ACL Test', workspaceDir: wsDir });
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'parent-u',
      brief: 'Parent work',
      model: 'gpt-6.3-astra',
      effort: 'ultra',
      runtime: 'codex',
    });
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'peer-x',
      brief: 'Peer work',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      runtime: 'codex',
    });
    await orch.executeWorkerTool(swarm.id, 'parent-u', 'deep_spawn_worker', {
      name: 'deep-a',
      brief: 'Check private details',
    });

    const parent = orch.store.getMember(swarm.id, 'parent-u')!;
    const peer = orch.store.getMember(swarm.id, 'peer-x')!;
    const deep = orch.store.getMember(swarm.id, 'deep-a')!;
    const privateCh = deepChannelForParent('parent-u');
    assert.equal(isDeepChannel(privateCh), true);

    // Channel ACL matrix
    assert.equal(canMemberReadChannel(privateCh, parent, false), true);
    assert.equal(canMemberReadChannel(privateCh, deep, false), true);
    assert.equal(canMemberReadChannel(privateCh, peer, false), false);
    assert.equal(canMemberPostChannel(privateCh, parent, false), true);
    assert.equal(canMemberPostChannel(privateCh, deep, false), true);
    assert.equal(canMemberPostChannel(privateCh, peer, false), false);
    assert.equal(canMemberPostChannel('main', deep, false), false);
    assert.equal(canMemberReadChannel('main', deep, false), false);

    // deep-a posts private message to parent-u
    setWorkerWaiting(orch, swarm.id, 'parent-u');
    const postRes = await orch.executeWorkerTool(swarm.id, 'deep-a', 'swarm_post', {
      text: '@parent-u Found secret bug in parser (not for @coordinator)',
    });
    assert.equal(postRes.channel, privateCh);

    // peer-x cannot see deep message via swarm_read
    const peerRead = await orch.executeWorkerTool(swarm.id, 'peer-x', 'swarm_read', { since_seq: 0 }) as {
      messages: Array<{ text: string; channel: string }>;
    };
    assert.equal(peerRead.messages.some((m) => m.channel === privateCh), false);

    // parent-u sees it via deep_read, NOT mixed into normal swarm_read
    const deepRead = await orch.executeWorkerTool(swarm.id, 'parent-u', 'deep_read', { since_seq: 0 }) as {
      messages: Array<{ text: string; channel: string }>;
    };
    assert.ok(deepRead.messages.some((m) => m.text.includes('Found secret bug')));
    const mainRead = await orch.executeWorkerTool(swarm.id, 'parent-u', 'swarm_read', { since_seq: 0 }) as {
      messages: Array<{ text: string; channel: string }>;
    };
    assert.equal(mainRead.messages.some((m) => m.channel === privateCh), false);

    // deep-a cannot see #main messages
    await orch.postBoardMessage({ swarmId: swarm.id, agent: 'coordinator', text: '@peer-x public main message' });
    const deepChildRead = await orch.executeWorkerTool(swarm.id, 'deep-a', 'swarm_read', { since_seq: 0 }) as {
      messages: Array<{ text: string; channel: string }>;
    };
    assert.equal(deepChildRead.messages.some((m) => m.text.includes('public main message')), false);
    assert.equal(isMessageVisibleToMember({
      seq: 999,
      time: new Date().toISOString(),
      agent: 'coordinator',
      text: 'public main message',
      mentions: [],
      all: true,
      channel: 'main',
    }, deep, false), false);

    // MCP codex_swarm_read hides deep:* by default and with leads_only=true, shows with include_deep=true or channel=deep:parent-u
    const mcp = createAgyCodexSwarmsMcpServer({ orchestrator: orch }) as unknown as {
      _registeredTools: Record<string, { handler: (args: Record<string, unknown>, extra: unknown) => Promise<{ structuredContent?: { messages?: Array<{ channel?: string; text: string }> } }> }>;
    };
    const readTool = mcp._registeredTools['codex_swarm_read'];
    const defRead = await readTool.handler({ swarm_id: swarm.id, since_seq: 0 }, {});
    assert.equal(defRead.structuredContent?.messages?.some((m) => isDeepChannel(m.channel)), false);

    const leadsRead = await readTool.handler({ swarm_id: swarm.id, since_seq: 0, leads_only: true }, {});
    assert.equal(leadsRead.structuredContent?.messages?.some((m) => isDeepChannel(m.channel)), false);

    const incRead = await readTool.handler({ swarm_id: swarm.id, since_seq: 0, include_deep: true }, {});
    assert.equal(incRead.structuredContent?.messages?.some((m) => m.channel === privateCh), true);

    const chRead = await readTool.handler({ swarm_id: swarm.id, since_seq: 0, channel: privateCh }, {});
    assert.equal(chRead.structuredContent?.messages?.every((m) => m.channel === privateCh), true);
    assert.ok((chRead.structuredContent?.messages?.length ?? 0) >= 2);

    // waitForEvent excludes deep:* messages by default
    setWorkerWaiting(orch, swarm.id, 'parent-u');
    setWorkerWaiting(orch, swarm.id, 'peer-x');
    setWorkerWaiting(orch, swarm.id, 'deep-a');
    const waitRes = await orch.waitForEvent({ swarmId: swarm.id, sinceSeq: 0, timeoutSeconds: 1 });
    assert.equal(waitRes.newMessages.some((m) => isDeepChannel(m.channel)), false);

    // Recycling parent-u auto-kills deep-a
    await orch.recycleWorker({ swarmId: swarm.id, worker: 'parent-u', text: 'Next fresh task' });
    assert.equal(orch.store.getMember(swarm.id, 'deep-a')?.killed, true);

    await orch.shutdown();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});

test('Prefix-stable buildDeveloperInstructions (sorted contracts, identity at tail, no peerList) and setWorkerScope envelope delivery', async () => {
  const dataDir = tempDir('agy-prefix-data-');
  const wsDir = tempDir('agy-prefix-ws-');
  try {
    const orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: wsDir });
    const fake = attachFakeCodex(orch);

    const swarm = orch.initSwarm({ title: 'Prefix Cache Test', workspaceDir: wsDir });
    // Pin contracts in non-alphabetical order
    orch.pinContract({ swarmId: swarm.id, id: 'z-rules', title: 'Z Rules', content: 'Rule Z content' });
    orch.pinContract({ swarmId: swarm.id, id: 'a-api', title: 'A API', content: 'API A content' });

    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'worker-a',
      brief: 'First sibling',
      focus: 'Focus A',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      runtime: 'codex',
      ownedFiles: ['src/a.ts'],
    });
    await orch.spawnWorkers({
      swarmId: swarm.id,
      name: 'worker-b',
      brief: 'Second sibling',
      focus: 'Focus B',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      runtime: 'codex',
      ownedFiles: ['src/b.ts'],
    });

    assert.equal(fake.startedCalls.length, 2);
    const devA = fake.startedCalls[0].developerInstructions!;
    const devB = fake.startedCalls[1].developerInstructions!;

    // Both start with the exact same static protocol + deterministically sorted contracts up to "## Your Identity & Scope"
    const marker = '## Your Identity & Scope';
    const idxA = devA.indexOf(marker);
    const idxB = devB.indexOf(marker);
    assert.ok(idxA > 200, 'Expected substantial static + contract prefix before identity tail');
    assert.equal(devA.slice(0, idxA), devB.slice(0, idxB), 'Sibling workers must share an identical prompt prefix');

    // Contracts must be sorted by id: [a-api v1] before [z-rules v1]
    assert.ok(devA.indexOf('[a-api v1]') < devA.indexOf('[z-rules v1]'));

    // Identity and ownedFiles sit at the tail (after marker), and volatile peerList is NOT inside developerInstructions
    assert.ok(devA.slice(idxA).includes('@worker-a'));
    assert.ok(devA.slice(idxA).includes('src/a.ts'));
    assert.equal(devB.includes('Current peer workers:'), false);

    // Meanwhile, flat-swarm turn-1 user prompt for worker-b DOES include "Current peers: @worker-a"
    const turnB = fake.turnCalls[1].text;
    assert.ok(turnB.includes('Current peers: @worker-a'));

    // Direct call to buildDeveloperInstructions matches deterministic prefix for fresh copies
    const freshA = buildDeveloperInstructions(swarm, { ...orch.store.getMember(swarm.id, 'worker-a')!, injectedContractVersions: {} });
    assert.equal(freshA.slice(0, freshA.indexOf(marker)), devA.slice(0, idxA));

    // setWorkerScope delivers updated ownedFiles & focus in the worker's next wakeup envelope (once, then cleared)
    setWorkerWaiting(orch, swarm.id, 'worker-a');
    orch.setWorkerScope({
      swarmId: swarm.id,
      worker: 'worker-a',
      ownedFiles: ['src/a.ts', 'src/extra.ts'],
      ownershipMode: 'block',
      focus: 'Expanded A focus',
    });

    await orch.postBoardMessage({ swarmId: swarm.id, agent: 'coordinator', text: '@worker-a please include extra.ts' });
    const wakeupTurn = fake.turnCalls[fake.turnCalls.length - 1];
    assert.ok(wakeupTurn.text.includes('Scope update from @coordinator:'));
    assert.ok(wakeupTurn.text.includes('src/extra.ts'));
    assert.ok(wakeupTurn.text.includes('Expanded A focus'));

    // Subsequent wakeup should NOT repeat the already-delivered scope update
    setWorkerWaiting(orch, swarm.id, 'worker-a');
    await orch.postBoardMessage({ swarmId: swarm.id, agent: 'coordinator', text: '@worker-a second ping' });
    const secondWakeup = fake.turnCalls[fake.turnCalls.length - 1];
    assert.equal(secondWakeup.text.includes('Scope update from @coordinator:'), false);

    await orch.shutdown();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(wsDir, { recursive: true, force: true });
  }
});
