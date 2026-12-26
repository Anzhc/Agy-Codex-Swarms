import assert from 'node:assert/strict';
import { execFileSync, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { ResourceLockManager } from '../src/server/resource-locks.js';
import { assertNoUnknownKeys } from '../src/server/schema-strict.js';
import { AgyCliClient, resolveAgyModelFlag } from '../src/server/agy-client.js';
import { locateAgyBinary } from '../src/server/agy-locator.js';
import {
  BoardStore,
  canMemberPostChannel,
  canMemberReadChannel,
  computeMentionEdges,
  hasActiveSubOrchestrators,
  isMessageVisibleToMember,
  isObserverRole,
  isSwarmHierarchical,
  normalizeChannelId,
  normalizeGroupId,
  parseMentions,
} from '../src/server/board-store.js';
import type { BoardMessage, SwarmMember } from '../src/server/types.js';
import { compareVersions, parseCodexVersion } from '../src/server/codex-locator.js';
import { configuredDataDir, controlPath, defaultDataDir } from '../src/server/data-paths.js';
import { ControlIpcServer } from '../src/server/control-ipc.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import { formatWindowLabel, QuotaTracker } from '../src/server/quota-tracker.js';
import { defaultEffortForModel, inferRuntimeFromModel } from '../src/server/runtime-adapter.js';
import {
  createWorkerWorktree,
  findOutOfScopeFiles,
  globsOverlap,
  matchGlob,
  mergeManyWorktrees,
  pruneWorktrees,
  resetWorktreeToHead,
  ensureTeamIntegrationBranch,
  getWorktreeDiff,
  getWorktreeDiffAsync,
  invalidateWorktreeDiffCache,
  mergeBranchIntoTarget,
  mergeWorkerWorktree,
  removeTeamIntegrationBranch,
  removeWorkerWorktree,
  removeWorkerWorktreeAsync,
  sweepOrphanedWorktrees,
  syncWorkerWorktree,
} from '../src/server/worktree-manager.js';

test('parseCodexVersion & compareVersions order stable ahead of alpha and newer ahead of older', () => {
  const v159 = parseCodexVersion('codex-cli 0.159.2')!;
  const v163a = parseCodexVersion('codex-cli 0.163.0-alpha.10.2')!;
  const v163 = parseCodexVersion('codex-cli 0.163.0')!;
  const v177 = parseCodexVersion('codex-cli 0.177.4')!;
  assert.ok(v159 && v163a && v163 && v177);
  assert.ok(compareVersions(v177, v159) > 0);
  assert.ok(compareVersions(v163, v163a) > 0);
  assert.ok(compareVersions(v177, v163) > 0);
});

test('parseMentions & computeMentionEdges handle direct mentions and @all', () => {
  const res = parseMentions('Hey @Backend, sync with @Coordinator and @all (ignore email@backend.com)', [
    'backend',
    'tests',
  ]);
  assert.deepEqual(res.mentions.sort(), ['backend', 'coordinator']);
  assert.equal(res.all, true);

  const edges = computeMentionEdges(
    [
      { seq: 1, agent: 'coordinator', text: '@backend build api', time: '', mentions: ['backend'], all: false },
      { seq: 2, agent: 'backend', text: '@all ready', time: '', mentions: [], all: true },
    ],
    ['backend', 'tests'],
  );
  const c2b = edges.find((e) => e.from === 'coordinator' && e.to === 'backend');
  const b2t = edges.find((e) => e.from === 'backend' && e.to === 'tests');
  assert.equal(c2b?.direct, 1);
  assert.equal(b2t?.viaAll, 1);
});

test('normalizeGroupId, @#group mentions, shard prefixes, and viaGroup edges', () => {
  assert.equal(normalizeGroupId(' #Core API '), 'core-api');
  assert.throws(() => normalizeGroupId('all'));
  assert.throws(() => normalizeGroupId('unassigned'));

  const mkMember = (name: string, group: string | null, killed = false): SwarmMember => ({
    name,
    role: 'Worker',
    group,
    focus: `Owns ${name}`,
    model: 'gpt-6-luna',
    effort: 'low',
    threadId: null,
    activeTurnId: null,
    status: killed ? 'killed' : 'waiting',
    wakeMode: 'mentions',
    sandbox: 'read-only',
    approvalMode: 'auto_review',
    workspaceMode: 'inherit',
    cwd: '/tmp',
    worktreePath: null,
    branchName: null,
    lastReadSeq: 0,
    steps: 0,
    posts: 0,
    lastPostSeq: 0,
    lastPostTime: null,
    activity: null,
    activityKind: null,
    lastAssistantMessage: null,
    tokenUsage: null,
    error: null,
    createdAt: '',
    updatedAt: '',
    killed,
    queuedMessages: [],
  });

  const members: Record<string, SwarmMember> = {
    'api-1': mkMember('api-1', 'backend'),
    'api-2': mkMember('api-2', 'backend'),
    'old-be': mkMember('old-be', 'backend', true),
    ui: mkMember('ui', 'frontend'),
  };

  // @#backend expands to active backend members; already-direct @api-1 is not duplicated in viaGroup
  const gRes = parseMentions('Check in @api-1 and @#backend plus @#unknown', members, ['backend', 'frontend']);
  assert.deepEqual(gRes.mentions, ['api-1']);
  assert.deepEqual(gRes.groupMentions, ['backend']);
  assert.deepEqual(gRes.viaGroup, ['api-2']);

  // Numbered shard prefix @api resolves to api-1 and api-2
  const sRes = parseMentions('@api please sync with @ui', members);
  assert.deepEqual(sRes.mentions.sort(), ['api-1', 'api-2', 'ui']);

  const edges = computeMentionEdges(
    [
      {
        seq: 1,
        agent: 'ui',
        text: '@#backend need schema',
        time: '',
        mentions: [],
        groupMentions: ['backend'],
        viaGroup: ['api-1', 'api-2'],
        all: false,
      },
    ],
    ['api-1', 'api-2', 'ui'],
  );
  const uiToApi1 = edges.find((e) => e.from === 'ui' && e.to === 'api-1');
  const uiToApi2 = edges.find((e) => e.from === 'ui' && e.to === 'api-2');
  assert.equal(uiToApi1?.viaGroup, 1);
  assert.equal(uiToApi2?.viaGroup, 1);
  assert.equal(uiToApi1?.direct, 0);
});

test('BoardStore persists groups, member focus, and per-message memberStates timeline snapshots', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-groups-'));
  try {
    const store1 = new BoardStore(dir);
    const swarm = store1.createSwarm({
      id: 'swarm-grp',
      title: 'Grouped Swarm',
      workspaceDir: dir,
      groups: [{ id: 'backend', label: 'Backend API', description: 'Owns endpoints' }],
    });
    assert.ok(swarm.groups.backend);
    assert.equal(swarm.groups.backend.label, 'Backend API');

    store1.upsertGroup(swarm.id, { id: 'qa', label: 'QA', description: 'Integration tests' });
    const member: SwarmMember = {
      name: 'srv',
      role: 'API Dev',
      group: 'backend',
      focus: 'Auth routes',
      model: 'gpt-6-luna',
      effort: 'low',
      threadId: null,
      activeTurnId: null,
      status: 'working',
      wakeMode: 'mentions',
      sandbox: 'read-only',
      approvalMode: 'auto_review',
      workspaceMode: 'inherit',
      cwd: dir,
      worktreePath: null,
      branchName: null,
      lastReadSeq: 0,
      steps: 1,
      posts: 0,
      lastPostSeq: 0,
      lastPostTime: null,
      activity: 'Editing auth.ts',
      activityKind: 'command',
      lastAssistantMessage: null,
      tokenUsage: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      killed: false,
      queuedMessages: [],
    };
    store1.upsertMember(swarm.id, member);

    const m1 = store1.appendMessage(swarm.id, 'coordinator', '@#backend start work', 'brief');
    assert.deepEqual(m1.groupMentions, ['backend']);
    assert.deepEqual(m1.viaGroup, ['srv']);
    assert.equal(m1.memberStates?.srv?.status, 'working');
    assert.equal(m1.memberStates?.srv?.group, 'backend');

    // Move member to qa + waiting, then post again so timeline records state & group transition
    member.group = 'qa';
    member.status = 'waiting';
    store1.upsertMember(swarm.id, member);
    const m2 = store1.appendMessage(swarm.id, 'coordinator', 'Moved @srv to #qa', 'group_change');
    assert.equal(m2.memberStates?.srv?.group, 'qa');
    assert.equal(m2.memberStates?.srv?.status, 'waiting');

    // Reload from disk
    const store2 = new BoardStore(dir);
    const reloaded = store2.getSwarm('swarm-grp')!;
    assert.equal(Object.keys(reloaded.groups).length, 2);
    assert.equal(reloaded.members.srv.group, 'qa');
    assert.equal(reloaded.members.srv.focus, 'Auth routes');
    const msgs = store2.getMessages('swarm-grp');
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0].memberStates?.srv?.group, 'backend');
    assert.equal(msgs[1].memberStates?.srv?.group, 'qa');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('BoardStore persists and reloads swarms, messages, and worker events', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-store-'));
  try {
    const store1 = new BoardStore(dir);
    const swarm = store1.createSwarm({ id: 'swarm-1', title: 'Test Swarm', workspaceDir: dir });
    const msg = store1.appendMessage(swarm.id, 'coordinator', '@all hello world', 'brief');
    assert.equal(msg.seq, 1);
    store1.appendWorkerEvent(swarm.id, 'alpha', {
      id: 'e1',
      time: new Date().toISOString(),
      kind: 'system',
      summary: 'booted',
    });

    const store2 = new BoardStore(dir);
    assert.equal(store2.getActiveSwarmId(), 'swarm-1');
    assert.equal(store2.getMessages('swarm-1').length, 1);
    assert.equal(store2.getWorkerEvents('swarm-1', 'alpha').length, 1);

    // Conversation binding & archiving
    store2.bindConversation('swarm-1', 'conv-abc-123', 'Auth Refactor');
    const byConv = store2.getSwarmByConversationId('conv-abc-123');
    assert.equal(byConv?.id, 'swarm-1');
    assert.equal(byConv?.conversationTitle, 'Auth Refactor');
    assert.equal(store2.getSwarmByConversationId('conv-other'), null);
    store2.setArchived('swarm-1', true);
    assert.equal(store2.getSwarm('swarm-1')?.archived, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worktree manager creates, diffs, merges, and removes a worker worktree', () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-wt-'));
  const repoDir = join(root, 'repo');
  const dataDir = join(root, 'data');
  try {
    execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'hello.txt'), 'v1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const wt = createWorkerWorktree({
      workspaceDir: repoDir,
      dataDir,
      swarmId: 'swarm-test1234',
      workerName: 'worker-a',
    });
    writeFileSync(join(wt.worktreePath, 'hello.txt'), 'v1\nfrom worker-a\n', 'utf8');
    writeFileSync(join(wt.worktreePath, 'added.txt'), 'new file\n', 'utf8');

    const diff = getWorktreeDiff(repoDir, wt.worktreePath, wt.branchName);
    assert.ok(diff.changedFiles.includes('hello.txt'));
    assert.ok(diff.changedFiles.includes('added.txt'));

    const merged = mergeWorkerWorktree({
      workspaceDir: repoDir,
      worktreePath: wt.worktreePath,
      branchName: wt.branchName,
      workerName: 'worker-a',
    });
    assert.equal(merged.ok, true);
    assert.equal(merged.autoCommitted, true);
    assert.equal(readFileSync(join(repoDir, 'added.txt'), 'utf8').replace(/\r\n/g, '\n'), 'new file\n');

    const cleaned = removeWorkerWorktree(repoDir, wt.worktreePath, wt.branchName);
    assert.equal(cleaned.removed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('isMessageVisibleToMember & isObserverRole enforce group-scoped channels cleanly', () => {
  assert.equal(isObserverRole('monitor'), true);
  assert.equal(isObserverRole('Narrator'), true);
  assert.equal(isObserverRole('Worker', 'observer-1'), true);
  assert.equal(isObserverRole('Backend Dev', 'api-1'), false);

  const backendDev = { name: 'api-1', role: 'Backend Dev', group: 'backend' };
  const frontendDev = { name: 'ui-1', role: 'Frontend Dev', group: 'frontend' };
  const narrator = { name: 'mon', role: 'monitor', group: null };

  const scopedMsg: BoardMessage = {
    seq: 5,
    agent: 'db-1',
    text: 'Migration table ready',
    time: new Date().toISOString(),
    channel: 'backend',
    mentions: [],
    all: false,
  };
  assert.equal(isMessageVisibleToMember(scopedMsg, backendDev), true);
  assert.equal(isMessageVisibleToMember(scopedMsg, frontendDev), false);
  assert.equal(isMessageVisibleToMember(scopedMsg, narrator), true);

  // Explicit cross-group mention pierces channel scope
  const crossMention: BoardMessage = {
    ...scopedMsg,
    mentions: ['ui-1'],
  };
  assert.equal(isMessageVisibleToMember(crossMention, frontendDev), true);

  // Main channel visible to everyone
  const mainMsg: BoardMessage = { ...scopedMsg, channel: undefined };
  assert.equal(isMessageVisibleToMember(mainMsg, frontendDev), true);
});

test('BoardStore debounces saves, compacts disk event logs, lazy-loads archived boards, and caches edges', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-cache-'));
  try {
    const store1 = new BoardStore(dir);
    const active = store1.createSwarm({
      id: 'swarm-active',
      title: 'Active Swarm',
      workspaceDir: dir,
      groups: [{ id: 'backend', label: 'Backend', description: 'API' }],
    });
    store1.upsertMember(active.id, {
      name: 'api',
      role: 'Backend Dev',
      group: 'backend',
      focus: 'Endpoints',
      model: 'gpt-6-luna',
      effort: 'low',
      threadId: null,
      activeTurnId: null,
      status: 'waiting',
      wakeMode: 'mentions',
      sandbox: 'read-only',
      approvalMode: 'auto_review',
      workspaceMode: 'inherit',
      cwd: dir,
      worktreePath: null,
      branchName: null,
      lastReadSeq: 0,
      steps: 0,
      posts: 0,
      lastPostSeq: 0,
      lastPostTime: null,
      activity: null,
      activityKind: null,
      lastAssistantMessage: null,
      tokenUsage: null,
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      killed: false,
      queuedMessages: [],
    });
    const archived = store1.createSwarm({
      id: 'swarm-old',
      title: 'Old Archived Swarm',
      workspaceDir: dir,
    });

    // Populate messages on both swarms
    for (let i = 1; i <= 15; i += 1) {
      store1.appendMessage(active.id, i % 2 === 0 ? 'api' : 'coordinator', `@api message ${i}`, 'post', {
        channel: i % 3 === 0 ? 'backend' : undefined,
      });
    }
    for (let i = 1; i <= 5; i += 1) {
      store1.appendMessage(archived.id, 'coordinator', `archived post ${i}`, 'post');
    }
    store1.setArchived(archived.id, true);

    // Incremental edge cache matches fresh computeMentionEdges
    const edges1 = store1.getCachedEdges(active.id);
    store1.appendMessage(active.id, 'coordinator', '@api extra edge', 'post');
    const edges2 = store1.getCachedEdges(active.id);
    const c2a1 = edges1.find((e) => e.from === 'coordinator' && e.to === 'api')?.direct ?? 0;
    const c2a2 = edges2.find((e) => e.from === 'coordinator' && e.to === 'api')?.direct ?? 0;
    assert.equal(c2a2, c2a1 + 1);

    // Earlier pagination returns strictly earlier slice + accurate offset
    const page = store1.getEarlierMessages(active.id, { before: 11, limit: 5 });
    assert.equal(page.messages.length, 5);
    assert.equal(page.messages[0].seq, 7);
    assert.equal(page.messages[4].seq, 11);
    assert.equal(page.offset, 6);
    assert.equal(page.totalMessages, 16);

    // Append > 450 worker events to trigger automatic disk compaction back to 250 lines
    for (let i = 1; i <= 470; i += 1) {
      store1.appendWorkerEvent(active.id, 'api', {
        id: `ev-${i}`,
        time: new Date().toISOString(),
        kind: 'command',
        summary: `step ${i}`,
      });
    }
    store1.flushAll();

    const evFile = join(dir, 'swarms', active.id, 'events', 'api.jsonl');
    const diskLines = readFileSync(evFile, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    assert.ok(diskLines.length <= 270, `Expected compacted event log (~250-270 lines), got ${diskLines.length}`);
    assert.ok(diskLines[diskLines.length - 1].includes('step 470'), 'Latest event should be preserved after compaction');

    // Cold reload: archived board should stay lazy (not loaded into boardCache) until accessed
    const store2 = new BoardStore(dir);
    const statsBefore = store2.getStorageStats(true);
    assert.equal(statsBefore.swarms, 2);
    assert.equal(statsBefore.archived, 1);
    assert.equal(statsBefore.loadedBoards, 1, 'Archived board should remain unloaded on cold start');
    assert.ok(statsBefore.diskBytes > 0);

    // Summary still knows archived postCount & lastPost from 32KB EOF tail scan
    const summaries = store2.listSwarms();
    const archSummary = summaries.find((s) => s.id === archived.id);
    assert.equal(archSummary?.postCount, 5);
    assert.equal(archSummary?.lastPost?.seq, 5);

    // Accessing archived messages lazy-loads it cleanly
    const archMsgs = store2.getMessages(archived.id);
    assert.equal(archMsgs.length, 5);
    assert.equal(store2.getStorageStats(true).loadedBoards, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('worktree manager supports async cached diffs and mid-task sync from base branch', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-sync-'));
  const repoDir = join(root, 'repo');
  const dataDir = join(root, 'data');
  try {
    execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'base.txt'), 'line1\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const wt = createWorkerWorktree({
      workspaceDir: repoDir,
      dataDir,
      swarmId: 'swarm-sync1234',
      workerName: 'worker-sync',
    });

    // Worker edits worker.txt while base branch receives a new commit on base.txt
    writeFileSync(join(wt.worktreePath, 'worker.txt'), 'worker work\n', 'utf8');
    writeFileSync(join(repoDir, 'base.txt'), 'line1\nfrom-main\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'main update'], { cwd: repoDir });

    // Async diff caches result and invalidation refreshes cleanly
    const diff1 = await getWorktreeDiffAsync(repoDir, wt.worktreePath, wt.branchName);
    assert.ok(diff1.changedFiles.includes('worker.txt'));
    invalidateWorktreeDiffCache(wt.worktreePath);

    // Sync merges base branch into worker worktree cleanly (auto-checkpointing worker.txt)
    const synced = await syncWorkerWorktree({
      workspaceDir: repoDir,
      worktreePath: wt.worktreePath,
      branchName: wt.branchName,
      workerName: 'worker-sync',
      mode: 'merge',
    });
    assert.equal(synced.ok, true);
    assert.equal(synced.autoCommitted, true);
    assert.ok(readFileSync(join(wt.worktreePath, 'base.txt'), 'utf8').includes('from-main'));
    assert.ok(readFileSync(join(wt.worktreePath, 'worker.txt'), 'utf8').includes('worker work'));

    const cleaned = await removeWorkerWorktreeAsync(repoDir, wt.worktreePath, wt.branchName);
    assert.equal(cleaned.removed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('QuotaTracker tracks 5h/7d windows, computes active %/hr drain rate, handles resets, and persists', () => {
  assert.equal(formatWindowLabel(300), '5h');
  assert.equal(formatWindowLabel(10080), '7d');

  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-quota-'));
  try {
    const t0 = Date.UTC(2026, 11, 15, 10, 0, 0);
    const reset5h = Math.floor((t0 + 4 * 3600_000) / 1000);
    const reset7d = Math.floor((t0 + 6 * 86400_000) / 1000);

    const tracker = new QuotaTracker(dir);
    // Low-tier sub with both 5h and 7d windows; idle from 10:00 to 11:00 at 10%
    tracker.recordReadResponse(
      {
        ordinaryUsageAllowed: true,
        rateLimitResetCredits: { availableCount: 1 },
        rateLimits: {
          limitId: 'codex',
          planType: 'plus',
          primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: reset5h },
          secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: reset7d },
        },
      },
      t0,
    );
    tracker.recordReadResponse(
      {
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: 'codex',
          planType: 'plus',
          primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: reset5h },
          secondary: { usedPercent: 4, windowDurationMins: 10080, resetsAt: reset7d },
        },
      },
      t0 + 60 * 60_000,
    );
    // Active swarm burst: +15% on 5h window over 30 minutes (11:00 -> 11:30) => 30%/hr!
    const snap = tracker.recordReadResponse(
      {
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: 'codex',
          planType: 'plus',
          primary: { usedPercent: 25, windowDurationMins: 300, resetsAt: reset5h },
          secondary: { usedPercent: 6, windowDurationMins: 10080, resetsAt: reset7d },
        },
      },
      t0 + 90 * 60_000,
    );

    assert.equal(snap.available, true);
    assert.equal(snap.planType, 'plus');
    assert.equal(snap.primary?.windows.length, 2);
    assert.equal(snap.primary?.windows[0].label, '5h');
    assert.equal(snap.primary?.windows[1].label, '7d');

    const w5h = snap.primary!.windows[0];
    assert.equal(w5h.usedPercent, 25);
    assert.equal(w5h.remainingPercent, 75);
    assert.equal(w5h.rateSource, 'recent');
    assert.equal(w5h.drainRatePerHour, 30);
    assert.equal(w5h.hoursToLimit, 2.5);
    // 2.5h remaining to reset (11:30 -> 14:00 = 2.5h), check 35% burns faster than reset
    const snapFast = tracker.recordSparseNotification(
      {
        rateLimits: {
          limitId: 'codex',
          planType: null, // sparse update must NOT clear 'plus'
          primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: reset5h },
          secondary: { usedPercent: 8, windowDurationMins: 10080, resetsAt: reset7d },
        },
      },
      t0 + 105 * 60_000,
    );
    assert.equal(snapFast.planType, 'plus');
    assert.equal(snapFast.primary!.windows[0].willExceedBeforeReset, true);

    // After 5h window resets (new resetsAt, usedPercent drops back to 2%), rate must NOT be negative
    const nextReset5h = reset5h + 5 * 3600;
    const afterReset = tracker.recordReadResponse(
      {
        ordinaryUsageAllowed: true,
        rateLimits: {
          limitId: 'codex',
          planType: 'plus',
          primary: { usedPercent: 2, windowDurationMins: 300, resetsAt: nextReset5h },
          secondary: { usedPercent: 8, windowDurationMins: 10080, resetsAt: reset7d },
        },
      },
      (reset5h + 600) * 1000,
    );
    assert.ok((afterReset.primary!.windows[0].drainRatePerHour ?? 0) >= 0);

    // Flush & reload from disk
    tracker.flush();
    const reloaded = new QuotaTracker(dir).getSnapshot((reset5h + 600) * 1000);
    assert.equal(reloaded.available, true);
    assert.equal(reloaded.planType, 'plus');
    assert.equal(reloaded.primary?.windows[0].usedPercent, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('SwarmOrchestrator detects quota/stuck/high_context alerts, hot-swaps models, and emits delta snapshots', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-orch-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  const store = orch.store;
  try {
    const swarm = orch.initSwarm({
      title: 'Health & Delta Test',
      workspaceDir: dir,
      conversationId: 'conv-health',
      groups: [{ id: 'backend', label: 'Backend', description: 'API' }],
    });

    const staleIso = new Date(Date.now() - 12 * 60 * 1000).toISOString();
    const nowIso = new Date().toISOString();
    const mk = (overrides: Partial<SwarmMember> & { name: string }): SwarmMember => ({
      role: 'Worker',
      group: 'backend',
      focus: 'Test',
      model: 'gpt-6-luna',
      effort: 'low',
      threadId: 'thr-' + overrides.name,
      activeTurnId: null,
      status: 'waiting',
      wakeMode: 'mentions',
      sandbox: 'read-only',
      approvalMode: 'auto_review',
      workspaceMode: 'inherit',
      cwd: dir,
      worktreePath: null,
      branchName: null,
      lastReadSeq: 0,
      steps: 1,
      posts: 0,
      lastPostSeq: 0,
      lastPostTime: null,
      activity: null,
      activityKind: null,
      lastAssistantMessage: null,
      tokenUsage: null,
      error: null,
      errorKind: null,
      lastActivityAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      killed: false,
      queuedMessages: [],
      ...overrides,
    });

    store.upsertMember(
      swarm.id,
      mk({
        name: 'quota-bot',
        status: 'errored',
        error: '429 RESOURCE_EXHAUSTED: rate limit exceeded',
        errorKind: 'quota',
      }),
    );
    store.upsertMember(
      swarm.id,
      mk({
        name: 'stuck-bot',
        status: 'working',
        activeTurnId: 'turn-1',
        lastActivityAt: staleIso,
        tokenUsage: { input: 100, output: 10, cachedInput: 0, reasoning: 0, total: 220_000, contextUsed: 220_000, contextMax: 258_000 },
      }),
    );

    const alerts = orch.computeSystemAttention(swarm.id);
    assert.ok(alerts.some((a) => a.worker === 'quota-bot' && a.kind === 'quota'));
    assert.ok(alerts.some((a) => a.worker === 'stuck-bot' && a.kind === 'stuck'));
    assert.ok(alerts.some((a) => a.worker === 'stuck-bot' && a.kind === 'high_context'));

    // Hot-swap model clears errored state and updates model/effort
    const swapped = await orch.setWorkerModel({
      swarmId: swarm.id,
      worker: 'quota-bot',
      model: 'gpt-6.2-astra',
      effort: 'medium',
      reason: 'Fallback after quota',
    });
    assert.equal(swapped.prevModel, 'gpt-6-luna');
    assert.equal(swapped.member.model, 'gpt-6.2-astra');
    assert.equal(swapped.member.effort, 'medium');
    assert.equal(swapped.member.status, 'waiting');

    // Wake mode update
    const wm = orch.setWorkerWakeMode({ swarmId: swarm.id, worker: 'quota-bot', wakeMode: 'any' });
    assert.equal(wm.wakeMode, 'any');

    // Delta snapshot returns only newly appended message
    const full = orch.getSnapshot({ swarmId: swarm.id });
    assert.ok(full.swarm);
    const lastSeq = full.swarm.messages[full.swarm.messages.length - 1].seq;
    const totalBefore = full.swarm.totalMessages ?? full.swarm.messages.length;
    store.appendMessage(swarm.id, 'coordinator', 'Status check', 'post');
    const delta = orch.getSnapshot({ swarmId: swarm.id, sinceSeq: lastSeq, knownCount: totalBefore });
    assert.equal(delta.swarm?.delta, true);
    assert.equal(delta.swarm?.messages.length, 1);
    assert.equal(delta.swarm?.messages[0].text, 'Status check');
  } finally {
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('BoardStore enforces hierarchical channel ACLs (#leads, #overseer, #team) and overseer modes', () => {
  assert.equal(normalizeChannelId('team:backend'), 'backend');
  assert.equal(normalizeChannelId('#leads'), 'leads');
  assert.equal(normalizeChannelId('overseer'), 'overseer');
  assert.equal(normalizeChannelId('main'), undefined);
  assert.throws(() => normalizeGroupId('leads'));
  assert.throws(() => normalizeGroupId('overseer'));

  const leadBe = { name: 'be-lead', role: 'Lead', group: 'backend', tier: 'sub_orchestrator' as const };
  const devBe = { name: 'be-1', role: 'Worker', group: 'backend', tier: 'worker' as const };
  const devFe = { name: 'fe-1', role: 'Worker', group: 'frontend', tier: 'worker' as const };
  const obsRo = { name: 'watch', role: 'Overseer', group: null, tier: 'overseer' as const, overseerMode: 'read_only' as const };
  const obsAdv = { ...obsRo, overseerMode: 'advisory' as const };
  const obsAct = { ...obsRo, overseerMode: 'active' as const };

  // Read ACLs
  assert.equal(canMemberReadChannel('leads', leadBe, true), true);
  assert.equal(canMemberReadChannel('leads', devBe, true), false);
  assert.equal(canMemberReadChannel('overseer', leadBe, true), false);
  assert.equal(canMemberReadChannel('overseer', obsRo, true), true);
  assert.equal(canMemberReadChannel('backend', devBe, true), true);
  assert.equal(canMemberReadChannel('backend', devFe, true), false);
  assert.equal(canMemberReadChannel('backend', obsRo, true), true);

  // Even an explicit mention in #leads must NOT leak to workers
  const leadsMsg: BoardMessage = {
    seq: 1,
    agent: 'coordinator',
    text: '@be-lead check @be-1',
    time: new Date().toISOString(),
    channel: 'leads',
    mentions: ['be-lead', 'be-1'],
    all: false,
  };
  assert.equal(isMessageVisibleToMember(leadsMsg, leadBe, true), true);
  assert.equal(isMessageVisibleToMember(leadsMsg, devBe, true), false);

  // Post ACLs for overseer modes
  assert.equal(canMemberPostChannel('overseer', obsRo, true), true);
  assert.equal(canMemberPostChannel('leads', obsRo, true), false);
  assert.equal(canMemberPostChannel('leads', obsAdv, true), true);
  assert.equal(canMemberPostChannel('backend', obsAdv, true), false);
  assert.equal(canMemberPostChannel('backend', obsAct, true), true);
});

test('control discovery uses legacy IPC only until a new control file exists', t => {
  const home = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-paths-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const root = join(home, '.gemini', 'antigravity', 'plugin_data');
  const plugin = join(root, 'agy-codex-swarms');
  const standalone = join(home, '.agy-codex-swarms');
  const legacy = join(root, 'oaiswarm');
  assert.equal(defaultDataDir(home), plugin);
  assert.equal(configuredDataDir({ OAISWARM_DATA_DIR: legacy }), legacy);
  assert.equal(configuredDataDir({ AGY_CODEX_SWARMS_DATA_DIR: plugin, OAISWARM_DATA_DIR: legacy }), plugin);
  for (const dir of [legacy, standalone, plugin]) {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'control.json');
    writeFileSync(file, '{}');
    assert.equal(controlPath(undefined, home), file);
    assert.equal(defaultDataDir(home), dir === standalone ? standalone : plugin);
  }
  const explicit = join(home, 'custom');
  assert.equal(controlPath(explicit, home), join(explicit, 'control.json'));
});

test('worktree manager merges child branches into team integration branch without touching workspace & sweeps orphans', async () => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-teamwt-'));
  const repoDir = join(root, 'repo');
  const dataDir = join(root, 'data');
  try {
    execFileSync('git', ['init', repoDir], { stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'base.txt'), 'init\n', 'utf8');
    execFileSync('git', ['add', '.'], { cwd: repoDir });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir });

    const startBranch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();
    const legacyTeam = 'oaiswarm/hier1234/team-backend';
    execFileSync('git', ['branch', legacyTeam], { cwd: repoDir });
    assert.equal(ensureTeamIntegrationBranch(repoDir, 'swarm-hier1234', 'backend', undefined, legacyTeam), legacyTeam);
    assert.ok(removeTeamIntegrationBranch(repoDir, legacyTeam).removed);
    const teamBranch = ensureTeamIntegrationBranch(repoDir, 'swarm-hier1234', 'backend', undefined, legacyTeam);
    assert.equal(teamBranch, 'agy-codex-swarms/hier1234/team-backend');

    const childWt = createWorkerWorktree({
      workspaceDir: repoDir,
      dataDir,
      swarmId: 'swarm-hier1234',
      workerName: 'be-1',
      baseRef: teamBranch,
    });
    writeFileSync(join(childWt.worktreePath, 'api.ts'), 'export const ok = true;\n', 'utf8');

    // Leave an uncommitted local edit in user's workspaceDir — mergeBranchIntoTarget MUST NOT disturb it
    writeFileSync(join(repoDir, 'local-scratch.txt'), 'keep me\n', 'utf8');

    const merged = mergeBranchIntoTarget({
      workspaceDir: repoDir,
      dataDir,
      sourceWorktreePath: childWt.worktreePath,
      sourceBranch: childWt.branchName,
      targetBranch: teamBranch,
      workerName: 'be-1',
    });
    assert.equal(merged.ok, true);
    assert.equal(execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim(), startBranch);
    assert.equal(readFileSync(join(repoDir, 'local-scratch.txt'), 'utf8'), 'keep me\n');
    const teamFiles = execFileSync('git', ['ls-tree', '-r', '--name-only', teamBranch], { cwd: repoDir, encoding: 'utf8' });
    assert.ok(teamFiles.includes('api.ts'));

    // Cleanup child and sweep an orphan directory + leftover _merge- temp dir
    await removeWorkerWorktreeAsync(repoDir, childWt.worktreePath, childWt.branchName, true);
    const orphanDir = join(dataDir, 'worktrees', 'stale123', 'dead-worker');
    const tempMerge = join(dataDir, 'worktrees', '_merge-leftover');
    mkdirSync(orphanDir, { recursive: true });
    mkdirSync(tempMerge, { recursive: true });
    const swept = sweepOrphanedWorktrees(dataDir, [], [repoDir]);
    assert.equal(swept, 2);
    assert.equal(existsSync(orphanDir), false);
    assert.equal(existsSync(tempMerge), false);

    const rmTeam = removeTeamIntegrationBranch(repoDir, teamBranch, true);
    assert.equal(rmTeam.removed, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('AgyCliClient resolves model flags, degrades when agy missing, and falls back from ACP to stream-json once', async () => {
  assert.equal(inferRuntimeFromModel('gemini-4-neon'), 'gemini');
  assert.equal(inferRuntimeFromModel('gemini-helium'), 'gemini');
  assert.equal(inferRuntimeFromModel('helium'), 'gemini');
  assert.equal(inferRuntimeFromModel('gpt-6.3-astra'), 'codex');
  assert.equal(resolveAgyModelFlag('neon', 'xhigh'), 'gemini-4-neon-xhigh');
  assert.equal(resolveAgyModelFlag('helium', 'low'), 'gemini-helium-low');
  assert.equal(resolveAgyModelFlag('gemini-helium', 'xhigh'), 'gemini-helium-xhigh');
  assert.equal(resolveAgyModelFlag('gemini-4-carbon', 'medium'), 'gemini-4-carbon-medium');
  assert.equal(defaultEffortForModel('gpt-6.3-astra', 'medium'), 'xhigh');
  assert.equal(defaultEffortForModel('gemini-4-neon', 'medium'), 'xhigh');
  assert.equal(defaultEffortForModel('gemini-helium', 'medium'), 'xhigh');

  const missing = locateAgyBinary(true);
  assert.equal(missing.runtime, 'gemini');
  assert.equal(typeof missing.available, 'boolean');

  const mkProc = () => {
    const p = new EventEmitter() as ChildProcess & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      killed: boolean;
      kill: () => boolean;
    };
    p.stdin = new PassThrough();
    p.stdout = new PassThrough();
    p.stderr = new PassThrough();
    p.killed = false;
    p.kill = () => {
      p.killed = true;
      p.emit('exit', 0, 'SIGTERM');
      p.emit('close', 0, 'SIGTERM');
      return true;
    };
    return p;
  };

  const calls: string[][] = [];
  const client = new AgyCliClient({
    binaryInfo: { runtime: 'gemini', available: true, path: 'mock-agy', version: '0.5.0', source: 'mock' },
    spawnFn: ((_cmd: string, args: string[] = []) => {
      calls.push([...args]);
      const p = mkProc();
      if (args[0] === 'models') {
        queueMicrotask(() => {
          p.stdout.end('gemini-4-neon\ngemini-4-carbon\n');
          p.stderr.end();
          p.emit('exit', 0, null);
          p.emit('close', 0, null);
        });
      } else if (args[0] === 'acp') {
        // ACP fails immediately -> triggers stream-json fallback
        queueMicrotask(() => {
          p.stderr.end('unknown command: acp');
          p.stdout.end();
          p.emit('exit', 2, null);
          p.emit('close', 2, null);
        });
      } else {
        // stream-json fallback succeeds
        queueMicrotask(() => {
          p.stdout.write(JSON.stringify({ sessionId: 'sess-99', type: 'delta', text: 'Hello from Neon!' }) + '\n');
          p.stdout.end();
          p.stderr.end();
          p.emit('exit', 0, null);
          p.emit('close', 0, null);
        });
      }
      return p;
    }) as unknown as typeof import('node:child_process').spawn,
  });

  const events: Array<{ method: string; params: Record<string, unknown> }> = [];
  client.on('notification', (n) => events.push(n));

  await client.ensureStarted();
  const { threadId } = await client.startThread({
    model: 'gemini-4-neon',
    cwd: tmpdir(),
    sandbox: 'read-only',
    approvalPolicy: 'never',
  });
  await new Promise<void>((resolveDone, rejectDone) => {
    const timer = setTimeout(() => rejectDone(new Error('timed out waiting for turn/completed')), 4000);
    client.on('notification', (n) => {
      if (n.method === 'turn/completed') {
        clearTimeout(timer);
        resolveDone();
      }
    });
    void client.startTurn({ threadId, text: 'Say hi', effort: 'low' });
  });

  const turnCalls = calls.filter((a) => a[0] !== 'models');
  assert.equal(turnCalls.length, 2);
  assert.equal(turnCalls[0][0], 'acp');
  assert.ok(turnCalls[0].includes('--stdio'));
  assert.ok(turnCalls[0].includes('--include-default-customizations=false'));
  assert.ok(turnCalls[0].includes('--dangerously-skip-permissions'));
  assert.ok(turnCalls[1].includes('stream-json'));
  assert.ok(!turnCalls[1].includes('--mcp-config'));
  assert.equal(events.filter((e) => e.method === 'turn/completed').length, 1);
  assert.ok(events.some((e) => e.method === 'item/agentMessage/delta' && e.params.delta === 'Hello from Neon!'));
  await client.shutdown();
});

test('ControlIpcServer isolates per-worker bearer tokens to /worker-tools & /worker-tool only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-ipc-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  const ipc = new ControlIpcServer(orch);
  try {
    const info = await ipc.start();
    const swarm = orch.initSwarm({
      title: 'Hierarchy IPC Test',
      workspaceDir: dir,
      hierarchy: { maxDepth: 2, maxChildrenPerLead: 4, maxTotalWorkers: 12, mergeStrategy: 'team_branch' },
      groups: [{ id: 'backend', label: 'Backend', description: 'API' }],
    });
    assert.equal(isSwarmHierarchical(swarm), true);
    const now = new Date().toISOString();
    orch.store.upsertMember(swarm.id, {
      name: 'be-lead',
      role: 'Lead',
      group: 'backend',
      focus: 'API',
      runtime: 'gemini',
      tier: 'sub_orchestrator',
      parent: 'coordinator',
      model: 'gemini-4-neon',
      effort: 'medium',
      threadId: 'agy-1',
      activeTurnId: null,
      status: 'waiting',
      wakeMode: 'mentions',
      sandbox: 'read-only',
      approvalMode: 'auto_review',
      workspaceMode: 'inherit',
      cwd: dir,
      worktreePath: null,
      branchName: null,
      lastReadSeq: 0,
      steps: 0,
      posts: 0,
      lastPostSeq: 0,
      lastPostTime: null,
      activity: null,
      activityKind: null,
      lastAssistantMessage: null,
      tokenUsage: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      killed: false,
      queuedMessages: [],
    });

    const wTok = ipc.issueWorkerToken(swarm.id, 'be-lead');
    const toolsRes = await fetch(`${info.url}/worker-tools`, {
      headers: { Authorization: `Bearer ${wTok}` },
    });
    assert.equal(toolsRes.status, 200);
    const toolsJson = (await toolsRes.json()) as { tools: Array<{ name: string }> };
    const names = toolsJson.tools.map((t) => t.name);
    assert.ok(names.includes('team_spawn_worker'));
    assert.ok(names.includes('team_worktree'));
    assert.ok(!names.includes('overseer_read_channel'));

    // Worker token MUST be rejected on admin /snapshot endpoint
    const adminRes = await fetch(`${info.url}/snapshot`, {
      headers: { Authorization: `Bearer ${wTok}` },
    });
    assert.ok(adminRes.status === 401 || adminRes.status === 403);
  } finally {
    await ipc.stop();
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AgyCliClient separates context occupancy from cumulative turn usage and guards Gemini compaction alerts', async () => {
  const mkProc = () => {
    const p = new EventEmitter() as ChildProcess & {
      stdin: PassThrough;
      stdout: PassThrough;
      stderr: PassThrough;
      killed: boolean;
      kill: () => boolean;
    };
    p.stdin = new PassThrough();
    p.stdout = new PassThrough();
    p.stderr = new PassThrough();
    p.killed = false;
    p.kill = () => {
      if (!p.killed) {
        p.killed = true;
        p.stdout.end();
        p.stderr.end();
        p.emit('exit', 0, 'SIGTERM');
        p.emit('close', 0, 'SIGTERM');
      }
      return true;
    };
    return p;
  };

  let turn = 0;
  const client = new AgyCliClient({
    binaryInfo: { runtime: 'gemini', available: true, path: 'mock-agy', version: '1.5.25', source: 'mock' },
    spawnFn: ((_cmd: string, args: string[] = []) => {
      const p = mkProc();
      if (args[0] === 'models') {
        queueMicrotask(() => {
          p.stdout.end('gemini-4-neon\n');
          p.stderr.end();
          p.emit('exit', 0, null);
          p.emit('close', 0, null);
        });
        return p;
      }
      const rl = createInterface({ input: p.stdin });
      const send = (obj: Record<string, unknown>) => p.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...obj }) + '\n');
      rl.on('line', (line) => {
        const msg = JSON.parse(line) as { id?: number; method?: string };
        if (msg.method === 'initialize') {
          send({ id: msg.id, result: { protocolVersion: 1 } });
        } else if (msg.method === 'session/new' || msg.method === 'session/load') {
          send({ id: msg.id, result: { sessionId: 'sess-neon-1' } });
        } else if (msg.method === 'session/prompt') {
          turn += 1;
          if (turn === 1) {
            send({ method: 'session/update', params: { sessionId: 'sess-neon-1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Checking context telemetry first.' } } } });
            send({ method: 'session/update', params: { sessionId: 'sess-neon-1', update: { sessionUpdate: 'usage_update', used: 0, size: 1048576 } } });
            send({
              method: 'session/update',
              params: {
                sessionId: 'sess-neon-1',
                update: {
                  sessionUpdate: 'usage_update',
                  used: 313031,
                  size: 1048576,
                  _meta: {
                    antigravity: {
                      turnUsage: { inputTokens: 3200000, outputTokens: 38000, cachedReadTokens: 1200000, thoughtTokens: 12000, totalTokens: 3238000 },
                    },
                  },
                },
              },
            });
            send({
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 3200000, outputTokens: 38000, cachedReadTokens: 1200000, thoughtTokens: 12000, totalTokens: 3238000 },
              },
            });
          } else if (turn === 2) {
            // Turn 2: fresh occupancy without _meta.turnUsage, then cumulative turn result
            send({ method: 'session/update', params: { sessionId: 'sess-neon-1', update: { sessionUpdate: 'usage_update', used: 318000, size: 1048576 } } });
            send({
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 317000, outputTokens: 1000, cachedReadTokens: 300000, thoughtTokens: 400, totalTokens: 318000 },
              },
            });
          } else {
            // Turn 3: /compact reduces context occupancy cleanly in place
            send({ method: 'session/update', params: { sessionId: 'sess-neon-1', update: { sessionUpdate: 'usage_update', used: 42000, size: 1048576 } } });
            send({
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: { inputTokens: 40000, outputTokens: 2000, cachedReadTokens: 0, thoughtTokens: 100, totalTokens: 42000 },
              },
            });
          }
        }
      });
      return p;
    }) as unknown as typeof import('node:child_process').spawn,
  });

  const usageEvents: Array<Record<string, unknown>> = [];
  const completedReasoning: string[] = [];
  client.on('notification', (n) => {
    if (n.method === 'thread/tokenUsage/updated') usageEvents.push(n.params.tokenUsage as Record<string, unknown>);
    if (n.method === 'item/completed') {
      const item = n.params.item as { type?: string; summary?: string[] } | undefined;
      if (item?.type === 'reasoning' && Array.isArray(item.summary)) {
        completedReasoning.push(item.summary.join('\n'));
      }
    }
  });

  const runTurnAndWait = (threadId: string, prompt: string) =>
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
      void client.startTurn({ threadId, text: prompt, effort: 'low' });
    });

  await client.ensureStarted();
  const { threadId } = await client.startThread({ model: 'gemini-4-neon', cwd: tmpdir(), sandbox: 'read-only', approvalPolicy: 'never' });
  await runTurnAndWait(threadId, 'Pass 1');
  assert.deepEqual(completedReasoning, ['Checking context telemetry first.']);
  const afterTurn1 = usageEvents[usageEvents.length - 1] as {
    total: { totalTokens: number; cachedInputTokens: number; reasoningOutputTokens: number };
    last: { totalTokens: number };
    modelContextWindow: number;
  };
  assert.equal(afterTurn1.last.totalTokens, 313031);
  assert.equal(afterTurn1.total.totalTokens, 3238000);
  assert.equal(afterTurn1.total.cachedInputTokens, 1200000);
  assert.equal(afterTurn1.total.reasoningOutputTokens, 12000);
  assert.equal(afterTurn1.modelContextWindow, 1048576);

  await runTurnAndWait(threadId, 'Pass 2');
  const afterTurn2 = usageEvents[usageEvents.length - 1] as {
    total: { totalTokens: number };
    last: { totalTokens: number };
  };
  assert.equal(afterTurn2.last.totalTokens, 318000);
  assert.equal(afterTurn2.total.totalTokens, 3238000 + 318000);

  // Native Gemini /compact compacts in place and refreshes occupancy
  await client.compactThread(threadId);
  const afterCompact = usageEvents[usageEvents.length - 1] as { last: { totalTokens: number } };
  assert.equal(afterCompact.last.totalTokens, 42000);
  await client.shutdown();

  // Orchestrator preserves contextUsed on total-only updates, preserves total on last-only updates,
  // and tailors high_context alerts when a runtime lacks compactThread.
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-usage-'));
  let orch: SwarmOrchestrator | undefined;
  let orchReloaded: SwarmOrchestrator | undefined;
  try {
    orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
    const swarm = orch.initSwarm({ title: 'Usage Test', workspaceDir: dir, conversationId: 'conv-usage' });
    const now = new Date().toISOString();
    const baseMember = {
      role: 'worker', group: null, focus: null, effort: 'low', activeTurnId: null, status: 'waiting' as const,
      wakeMode: 'mentions' as const, sandbox: 'read-only' as const, approvalMode: 'never' as const,
      workspaceMode: 'inherit' as const, cwd: dir, worktreePath: null, branchName: null,
      lastReadSeq: 0, steps: 1, posts: 0, lastPostSeq: 0, lastPostTime: null,
      activity: null, activityKind: null, lastAssistantMessage: null, tokenUsage: null,
      error: null, errorKind: null, lastActivityAt: now, createdAt: now, updatedAt: now,
      killed: false, queuedMessages: [],
    };
    orch.store.upsertMember(swarm.id, { ...baseMember, name: 'neon', runtime: 'gemini', model: 'gemini-4-neon', threadId: 'agy-u1' }, { immediate: true });
    orch.store.upsertMember(swarm.id, { ...baseMember, name: 'astra', runtime: 'codex', model: 'gpt-6.3-astra', threadId: 'cdx-u1' }, { immediate: true });
    await orch.shutdown();
    orch = undefined;

    orchReloaded = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
    orchReloaded.gemini.emit('notification', {
      runtime: 'gemini',
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'agy-u1', tokenUsage: { last: { totalTokens: 313031 }, modelContextWindow: 1048576 } },
    });
    orchReloaded.gemini.emit('notification', {
      runtime: 'gemini',
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'agy-u1', tokenUsage: { total: { inputTokens: 3200000, outputTokens: 38000, totalTokens: 3238000 } } },
    });
    orchReloaded.gemini.emit('notification', {
      runtime: 'gemini',
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'agy-u1', tokenUsage: { last: { totalTokens: 315000 } } },
    });
    const neon = orchReloaded.store.getSwarm(swarm.id)!.members['neon'];
    assert.equal(neon.tokenUsage?.contextUsed, 315000);
    assert.equal(neon.tokenUsage?.contextMax, 1048576);
    assert.equal(neon.tokenUsage?.total, 3238000);
    assert.equal(orchReloaded.computeSystemAttention(swarm.id).some((a) => a.worker === 'neon' && a.kind === 'high_context'), false);

    // Genuine high context: BOTH Gemini and Codex support in-place compaction
    orchReloaded.gemini.emit('notification', {
      runtime: 'gemini',
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'agy-u1', tokenUsage: { last: { totalTokens: 900000 } } },
    });
    orchReloaded.codex.emit('notification', {
      method: 'thread/tokenUsage/updated',
      params: { threadId: 'cdx-u1', tokenUsage: { total: { totalTokens: 500000 }, last: { totalTokens: 220000 }, modelContextWindow: 258000 } },
    });
    const alerts = orchReloaded.computeSystemAttention(swarm.id);
    const neonAlert = alerts.find((a) => a.worker === 'neon' && a.kind === 'high_context');
    const astraAlert = alerts.find((a) => a.worker === 'astra' && a.kind === 'high_context');
    assert.ok(neonAlert);
    assert.match(neonAlert.summary, /compact recommended/i);
    assert.ok(astraAlert);
    assert.match(astraAlert.summary, /compact recommended/i);
  } finally {
    await orch?.shutdown();
    await orchReloaded?.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempRoot(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-scale-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
  return dir;
}

function waveRepo(t: TestContext) {
  const dataDir = tempRoot(t);
  const workspaceDir = join(dataDir, 'repo');
  mkdirSync(workspaceDir);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: workspaceDir, stdio: 'ignore' });
  git('init');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(workspaceDir, '.gitignore'), 'node_modules\n');
  writeFileSync(join(workspaceDir, 'base.txt'), 'base');
  git('add', '.');
  git('commit', '-m', 'base');
  const worker = (workerName: string) => ({
    workerName, ...createWorkerWorktree({ workspaceDir, dataDir, swarmId: 'wave', workerName }),
  });
  return { workspaceDir, dataDir, worker };
}

test('ownership globs distinguish segments, recursive paths and unowned edits', () => {
  assert.ok(matchGlob('src/**/a?.ts', '.\\src\\a1.ts'));
  assert.ok(matchGlob('src/**/a?.ts', 'src/lib/sub/ab.ts'));
  assert.ok(!matchGlob('src/*.ts', 'src/lib/a.ts'));
  assert.ok(!matchGlob('src/a?.ts', 'src/a12.ts'));
  assert.deepEqual(globsOverlap(['src/**', 'docs/'], ['src/api/*.ts', 'tests/**']), ['src/** <-> src/api/*.ts']);
  assert.deepEqual(findOutOfScopeFiles(['src/a', 'docs/a', 'test'], ['src/', 'test']), ['docs/a']);
  assert.deepEqual(findOutOfScopeFiles(['anything']), []);
});

test('stat-only diff reports scope and reset and cleanup preserve shared dependencies', async t => {
  const { workspaceDir, worker } = waveRepo(t);
  const deps = join(workspaceDir, 'node_modules');
  mkdirSync(deps);
  writeFileSync(join(deps, 'sentinel'), 'parent');
  let canJunction = true;
  try {
    const probeDst = join(workspaceDir, '.junction-probe');
    symlinkSync(deps, probeDst, process.platform === 'win32' ? 'junction' : 'dir');
    unlinkSync(probeDst);
  } catch {
    canJunction = false;
  }
  const wt = worker('writer');
  const link = join(wt.worktreePath, 'node_modules');
  assert.equal(wt.nodePath, deps);
  if (canJunction) {
    assert.equal(wt.depsBridged, 'junction');
    assert.ok(lstatSync(link).isSymbolicLink());
  } else {
    assert.equal(wt.depsBridged, 'node_path');
  }
  const base = join(wt.worktreePath, 'base.txt');
  const extra = join(wt.worktreePath, 'extra.txt');
  writeFileSync(base, 'changed');
  writeFileSync(extra, 'untracked');
  const diff = await getWorktreeDiffAsync(workspaceDir, wt.worktreePath, wt.branchName, false, null,
    { statOnly: true, ownedFiles: ['base.txt'] });
  assert.equal(diff.diff, '');
  assert.match(diff.stat, /base.txt/);
  assert.deepEqual(diff.outOfScopeFiles, ['extra.txt']);
  assert.match((await getWorktreeDiffAsync(workspaceDir, wt.worktreePath, wt.branchName)).diff, /changed/);
  const reset = resetWorktreeToHead({ workspaceDir, ...wt });
  assert.equal(reset.ok, false);
  assert.ok(reset.dirtyFiles?.includes('extra.txt'));
  assert.equal(readFileSync(base, 'utf8'), 'changed');
  assert.ok(resetWorktreeToHead({ workspaceDir, ...wt, force: true }).ok);
  assert.equal(readFileSync(base, 'utf8'), 'base');
  assert.ok(!existsSync(extra));
  if (canJunction) {
    assert.ok(lstatSync(link).isSymbolicLink());
    assert.equal(readFileSync(join(link, 'sentinel'), 'utf8'), 'parent');
  }
  assert.ok((await removeWorkerWorktreeAsync(workspaceDir, wt.worktreePath, wt.branchName)).removed);
  assert.ok(!existsSync(wt.worktreePath));
  assert.equal(readFileSync(join(deps, 'sentinel'), 'utf8'), 'parent');
});

test('prune measures orphan bytes without removing active directories', t => {
  const dataDir = tempRoot(t);
  const orphan = join(dataDir, 'worktrees', 'wave', 'old');
  const keep = join(dataDir, 'worktrees', 'wave', 'live');
  for (const dir of [orphan, keep]) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'payload'), '12345');
  }
  const result = pruneWorktrees({ dataDir, workspaceDirs: [], activeWorktreePaths: [keep] });
  assert.equal(result.removedCount, 1);
  assert.equal(result.freedBytes, 5);
  assert.ok(!existsSync(orphan));
  assert.ok(existsSync(join(keep, 'payload')));
});

test('merge_many previews without committing, blocks a violation, then integrates both workers', t => {
  const { workspaceDir, worker } = waveRepo(t);
  const items = ['api', 'ui'].map(name => {
    const wt = worker(name);
    writeFileSync(join(wt.worktreePath, name), name);
    return { ...wt, ownedFiles: [name], ownershipMode: 'block' as const };
  });
  const preview = mergeManyWorktrees({ workspaceDir, items, dryRun: true });
  assert.ok(preview.ok, preview.summary);
  assert.deepEqual(preview.merged, []);
  assert.equal(getWorktreeDiff(workspaceDir, items[0].worktreePath, items[0].branchName).commitCountAhead, 0);
  const blocked = mergeManyWorktrees({ workspaceDir, items: [items[0], { ...items[1], ownedFiles: ['docs/'] }] });
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.ownershipViolations, [{ worker: 'ui', files: ['ui'] }]);
  assert.deepEqual(blocked.merged, []);
  assert.ok(!existsSync(join(workspaceDir, 'api')));
  const wave = mergeManyWorktrees({ workspaceDir, items });
  assert.ok(wave.ok, JSON.stringify(wave.conflicts));
  assert.deepEqual(wave.merged, ['api', 'ui']);
  for (const name of wave.merged) assert.equal(readFileSync(join(workspaceDir, name), 'utf8'), name);
});

test('resource locks refresh leases, transfer FIFO and expire persistent leases', async t => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 });
  const locks = new ResourceLockManager();
  const req = { swarmId: 'wave', name: 'build', holder: 'a', ttlSeconds: 5 };
  const first = await locks.acquire(req);
  const second = locks.acquire({ ...req, holder: 'b' });
  const third = locks.acquire({ ...req, holder: 'c' });
  t.mock.timers.tick(1000);
  const refresh = await locks.acquire(req);
  assert.notEqual(refresh.expiresAt, first.expiresAt);
  assert.deepEqual(refresh.waiters, ['b', 'c']);
  t.mock.timers.tick(4000);
  assert.equal(locks.list('wave')[0].holder, 'a');
  await locks.acquire({ ...req, name: 'port', releaseOnTurnEnd: false });
  assert.deepEqual(locks.releaseAllForHolder('wave', 'a', { onlyTurnEnd: true }), ['build']);
  assert.equal((await second).holder, 'b');
  assert.ok(!locks.release('wave', 'build', 'c').released);
  assert.ok(locks.release('wave', 'build', 'b').released);
  assert.equal((await third).holder, 'c');
  assert.equal(locks.countActive('wave'), 2);
  t.mock.timers.tick(5000);
  assert.deepEqual(locks.list('wave'), []);
});

test('strict schemas suggest effort and text for common mistakes', () => {
  assert.throws(() => assertNoUnknownKeys({ reasoning_effort: 'high' }, ['effort'], 'add'), /reasoning_effort.*"effort"\?/);
  assert.throws(() => assertNoUnknownKeys({ message: 'hi' }, ['text'], 'post'), /message.*"text"\?/);
  assert.throws(() => assertNoUnknownKeys({ fast: true }, ['service_tier'], 'add'), /fast.*"service_tier"\?/);
  assertNoUnknownKeys({ text: 'hi' }, ['text'], 'post');
});

function testSwarm(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-reports-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  t.after(async () => {
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  });
  const swarm = orch.initSwarm({
    title: 'Reports', workspaceDir: dir, hierarchy: { maxTotalWorkers: 12 },
    groups: [{ id: 'api' }, { id: 'qa' }],
  });
  const adapter = orch.getRuntimeAdapter('codex');
  const prompts: string[] = [];
  let threads = 0;
  adapter.ensureStarted = async () => {};
  adapter.startThread = async () => ({ threadId: 'thread-' + ++threads });
  adapter.startTurn = async ({ text }) => ({ turnId: 'turn-' + prompts.push(text) });
  adapter.unsubscribeThread = async () => {};
  const spawn = async (name: string, options: Partial<Parameters<typeof orch.spawnWorkers>[0]> = {}) =>
    (await orch.spawnWorkers({ swarmId: swarm.id, name, brief: 'Test', group: 'api', ...options })).spawned[0];
  const complete = (member: SwarmMember) => orch.codex.emit('notification', {
    method: 'turn/completed', params: { threadId: member.threadId, turn: { status: 'completed' } },
  });
  return { orch, store: orch.store, swarm, swarmId: swarm.id, dir, spawn, complete, prompts };
}

test('a worker cap alone does not imply an active lead', async t => {
  const { swarm, spawn, complete, orch } = testSwarm(t);
  await spawn('writer');
  assert.equal(swarm.hierarchy?.maxTotalWorkers, 12);
  assert.equal(hasActiveSubOrchestrators(swarm), false);
  const lead = await spawn('lead', { tier: 'sub_orchestrator', group: 'qa' });
  assert.equal(hasActiveSubOrchestrators(swarm), true);
  complete(lead);
  await orch.killWorker({ worker: lead.name });
  assert.equal(hasActiveSubOrchestrators(swarm), false);
});

test('pinned contracts persist the latest version until unpinned', t => {
  const { store, swarmId, dir } = testSwarm(t);
  const input = { updatedBy: 'coordinator', title: 'API shape', content: 'v1' };
  const first = store.pinContract(swarmId, input);
  assert.equal(first.version, 1);
  const next = store.pinContract(swarmId, { ...input, id: first.id, content: 'v2' });
  assert.equal(next.version, 2);
  assert.deepEqual(new BoardStore(dir).listContracts(swarmId), [next]);
  assert.ok(store.unpinContract(swarmId, first.id));
  assert.deepEqual(store.listContracts(swarmId), []);
});

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function screenshot(dir: string) {
  const path = join(dir, 'pixel.png');
  writeFileSync(path, png);
  return { path, title: 'Preview', worker: 'designer', group: null, tag: 'Preview' };
}

test('artifact versions link to prior copies and deleting a flagged version preserves its source', t => {
  const { store, swarmId, dir } = testSwarm(t);
  const input = screenshot(dir);
  const first = store.submitArtifact(swarmId, input);
  const second = store.submitArtifact(swarmId, { ...input, tag: 'preview' });
  assert.equal(first.version, 1);
  assert.equal(second.version, 2);
  assert.equal(second.compareTo, first.id);
  assert.deepEqual(store.listArtifacts(swarmId, { latestOnly: true }).map(a => a.id), [second.id]);
  const file = join(dir, 'swarms', swarmId, 'artifacts', second.storedFilename!);
  assert.deepEqual(readFileSync(file), png);
  assert.ok(store.flagArtifact(swarmId, second.id, 'Check contrast')?.flagged);
  assert.equal(new BoardStore(dir).getArtifact(swarmId, second.id)?.flagNote, 'Check contrast');
  assert.ok(store.deleteArtifact(swarmId, second.id));
  assert.ok(!existsSync(file));
  assert.deepEqual(readFileSync(input.path), png);
  assert.deepEqual(readFileSync(store.resolveArtifactFilePath(swarmId, first.id)!.filePath), png);
});

test('wait includes team posts, hides killed members, and retains escalations in leads-only mode', async t => {
  const { orch, store, spawn, complete, swarmId } = testSwarm(t);
  complete(await spawn('old'));
  await orch.killWorker({ worker: 'old' });
  await spawn('api-dev');
  const sinceSeq = store.getHeadSeq(swarmId);
  const local = store.appendMessage(swarmId, 'api-dev', 'Testing', 'post', { channel: 'api' });
  const urgent = store.appendMessage(swarmId, 'api-dev', '@coordinator review', 'post', { channel: 'api' });
  const opts = { swarmId, sinceSeq, timeoutSeconds: 1 };
  const all = await orch.waitForEvent(opts);
  assert.equal(all.reason, 'mention');
  assert.deepEqual(all.newMessages.map(m => m.seq), [local.seq, urgent.seq]);
  assert.equal(all.killedOmittedCount, 1);
  assert.deepEqual(all.workers.map(w => w.name), ['api-dev']);
  const leads = await orch.waitForEvent({ ...opts, leadsOnly: true, includeKilled: true });
  assert.ok(leads.workers.some(w => w.name === 'old'));
  assert.deepEqual(leads.newMessages.map(m => m.seq), [urgent.seq]);
  assert.equal(leads.hiddenTeamPostCount, 1);
  assert.deepEqual(leads.hiddenTeamChannels, ['api']);
});

test('standby cleanup respects excluded groups and batch kill deduplicates names', async t => {
  const { orch, spawn, complete } = testSwarm(t);
  complete(await spawn('done'));
  complete(await spawn('review', { group: 'qa' }));
  complete(await spawn('verify', { group: 'qa' }));
  const active = await spawn('busy');
  assert.deepEqual(await orch.killStandbyWorkers({ excludeGroups: ['qa'] }), { killed: ['done'], errors: [] });
  assert.deepEqual(await orch.killWorkersBatch({ workers: ['review', 'review', 'verify'] }),
    { killed: ['review', 'verify'], errors: [] });
  assert.equal(active.status, 'working');
});

test('split reports peer overlaps without self-conflict on continue_slice, narrows ongoing slice, and spawns peer', async t => {
  const { orch, swarm, spawn, store } = testSwarm(t);
  const dev = await spawn('dev', { ownedFiles: ['src/**'] });
  await spawn('other', { ownedFiles: ['src/ui/**'] });
  const proposal = orch.proposeSplit({
    proposer: dev.name, rationale: 'Parallelize', continueSlice: 0,
    slices: [
      { name: 'dev', brief: 'Implement', focus: 'logic', ownedFiles: ['src/core/**'] },
      { name: 'view', brief: 'Render', focus: 'UI', ownedFiles: ['src/ui/**'] },
    ],
  });
  assert.equal(proposal.status, 'pending');
  assert.equal(proposal.continuingSlice, 0);
  assert.ok(proposal.conflicts.some(c => c.includes('@other') && c.includes('src/ui/**')));
  assert.ok(!proposal.conflicts.some(c => c.includes('@dev')));
  assert.equal(dev.status, 'working');
  assert.deepEqual(dev.ownedFiles, ['src/**']);
  assert.equal(store.getMember(swarm.id, 'view'), null);
  const ref = { proposalId: proposal.proposalId };
  const decision = await orch.approveSplit(ref);
  assert.equal(store.getProposal(swarm.id, ref.proposalId)?.status, 'approved');
  assert.deepEqual(decision.spawnedWorkers, ['view']);
  assert.deepEqual(dev.ownedFiles, ['src/core/**']);
  assert.deepEqual(swarm.members.view.ownedFiles, ['src/ui/**']);
  await assert.rejects(orch.approveSplit(ref), /already decided/);
});

test('a missing completion tag triggers a retry and bypass prevents further retries', async t => {
  const { spawn, complete, orch, swarmId, prompts } = testSwarm(t);
  const dev = await spawn('designer', { completionGate: { requiredTags: ['preview'] } });
  assert.deepEqual(orch.checkCompletionGate(swarmId, dev), ['tag preview']);
  complete(dev);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(dev.gateRetries, 1);
  assert.match(prompts[1], /retry 1.*tag preview/);
  orch.bypassGate({ worker: dev.name });
  assert.equal(dev.gateStatus, 'bypassed');
  assert.deepEqual(orch.checkCompletionGate(swarmId, dev), []);
  complete(dev);
  assert.equal(dev.gateRetries, 1);
  assert.equal(dev.status, 'waiting');
});

test('image inspection returns base64 while IPC wait and artifact-file return JSON and raw PNG respectively', async t => {
  const { orch, store, swarmId, dir } = testSwarm(t);
  const { id } = store.submitArtifact(swarmId, screenshot(dir));
  const ref = { swarmId, artifactId: id };
  assert.equal(orch.inspectArtifact(ref).image, undefined);
  assert.deepEqual(orch.inspectArtifact({ ...ref, includeImage: true }).image,
    { mimeType: 'image/png', data: png.toString('base64') });
  const post = store.appendMessage(swarmId, 'designer', '@coordinator preview ready', 'post');
  const ipc = new ControlIpcServer(orch);
  try {
    const { url, token } = await ipc.start();
    const headers = { Authorization: 'Bearer ' + token };
    const wait = await fetch(url + '/wait?swarm_id=' + swarmId + '&since_seq=0&timeout=1', { headers });
    assert.equal(wait.status, 200);
    const result = await wait.json();
    assert.equal(result.reason, 'mention');
    assert.equal(result.head, post.seq);
    const file = url + '/artifact-file?swarm_id=' + swarmId + '&id=' + id;
    const response = await fetch(file, { headers });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
    assert.equal((await fetch(file + '-unknown', { headers })).status, 404);
  } finally {
    await ipc.stop();
  }
});
