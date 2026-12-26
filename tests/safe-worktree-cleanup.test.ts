import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs, {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createAgyCodexSwarmsMcpServer } from '../src/server/mcp-server.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import { runSafeWorktreeRm } from '../src/server/safe-worktree-rm.js';
import {
  JUNCTION_WORKTREE_LOCK_PREFIX, JUNCTION_WORKTREE_LOCK_REASON, _setReparsePointUnlinkHookForTests,
  createWorkerWorktree, listLinkedWorktrees, pruneWorktrees, removeWorkerWorktree, removeWorkerWorktreeAsync,
  safeRemoveDirectoryTree, type WorktreePruneResult,
} from '../src/server/worktree-manager.js';

function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

function initRepo(repo: string) {
  mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.email', 'fixture@example.com');
  git(repo, 'config', 'user.name', 'Test');
  git(repo, 'config', 'commit.gpgsign', 'false');
  writeFileSync(join(repo, '.gitignore'), 'models\n.cache\n.oaiswarm-worktrees\n');
  git(repo, 'add', '.gitignore');
  git(repo, 'commit', '-qm', 'base');
}

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agy-clean-'));
  const repo = join(root, 'main repo');
  const dataDir = join(root, 'data');
  let orch: SwarmOrchestrator | undefined;
  t.after(async () => {
    _setReparsePointUnlinkHookForTests(null);
    await orch?.shutdown();
    safeRemoveDirectoryTree(root);
  });
  initRepo(repo);
  const sharePaths = ['models', '.cache'];
  for (const dir of sharePaths) {
    mkdirSync(join(repo, dir));
    writeFileSync(join(repo, dir, 'sentinel'), 'keep-' + dir);
  }
  const verify = () => {
    for (const dir of sharePaths) assert.equal(readFileSync(join(repo, dir, 'sentinel'), 'utf8'), 'keep-' + dir);
  };
  let junctions = true;
  try {
    symlinkSync(join(repo, 'models'), join(root, 'probe'), process.platform === 'win32' ? 'junction' : 'dir');
    unlinkSync(join(root, 'probe'));
  } catch (err) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') throw err;
    junctions = false;
    t.diagnostic('Sandbox blocks junctions. Testing remaining cleanup safeguards without bridges.');
  }
  const create = (workerName: string, share = false) => {
    const result = createWorkerWorktree({
      workspaceDir: repo, dataDir, swarmId: 'wave', workerName, sharePaths: share ? sharePaths : undefined,
    });
    if (share && junctions) {
      for (const name of sharePaths) assert.ok(lstatSync(join(result.worktreePath, name)).isSymbolicLink());
    }
    return result;
  };
  const list = () => listLinkedWorktrees(repo);
  const cli = (...args: string[]) => runSafeWorktreeRm(['--repo', repo, '--data-dir', dataDir, '--json', ...args]);
  const start = () => orch = new SwarmOrchestrator({ dataDir, defaultWorkspaceDir: repo });
  return { root, repo, dataDir, sharePaths, junctions, verify, create, list, cli, start };
}

test('junction tripwire blocks raw Git, stays on failed unlink and is released after safe removal', async t => {
  const { repo, dataDir, create, verify, list, junctions } = fixture(t);
  if (!junctions) return t.skip('Directory links unavailable');
  const wt = create('guard', true);
  const entry = () => list().find(e => e.path === wt.worktreePath)!;
  if (process.platform === 'win32') {
    assert.equal(entry().locked, true);
    assert.equal(entry().isManagedLock, true);
    assert.equal(entry().lockReason, JUNCTION_WORKTREE_LOCK_REASON);
    assert.ok(entry().lockReason?.startsWith(JUNCTION_WORKTREE_LOCK_PREFIX));
    // Only try raw Git on this verified locked, disposable test fixture.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    const raw = spawnSync('git', ['worktree', 'remove', '--force', wt.worktreePath],
      { cwd: repo, windowsHide: true, encoding: 'utf8', env });
    assert.notEqual(raw.status, 0);
    assert.ok(raw.stderr.includes(JUNCTION_WORKTREE_LOCK_REASON), raw.stderr);
    verify();
  } else {
    assert.equal(entry().locked, false);
    git(repo, 'worktree', 'lock', '--reason', JUNCTION_WORKTREE_LOCK_REASON, wt.worktreePath);
  }
  _setReparsePointUnlinkHookForTests(() => { throw new Error('EBUSY'); });
  assert.equal(removeWorkerWorktree(repo, wt.worktreePath, wt.branchName).removed, false);
  assert.ok(entry().isManagedLock);
  assert.ok(existsSync(wt.worktreePath));
  verify();
  _setReparsePointUnlinkHookForTests(null);
  assert.equal(removeWorkerWorktree(repo, wt.worktreePath, wt.branchName).removed, true);
  assert.equal(entry(), undefined);
  const asyncWt = create('async', true);
  assert.ok((await removeWorkerWorktreeAsync(repo, asyncWt.worktreePath, asyncWt.branchName)).removed);
  const orphan = create('orphan', true);
  const result = pruneWorktrees({ dataDir, workspaceDirs: [repo], activeWorktreePaths: [] });
  assert.equal(result.removedCount, 1);
  assert.ok(result.prunedGitWorktrees);
  assert.equal(existsSync(orphan.worktreePath), false);
  assert.equal(list().length, 1);
  verify();
});

test('deferred removal keeps its managed lock until the busy file can be deleted', t => {
  const { repo, create, list, verify } = fixture(t);
  const wt = create('deferred', true);
  const entry = () => list().find(e => e.path === wt.worktreePath);
  if (!entry()?.locked) git(repo, 'worktree', 'lock', '--reason', JUNCTION_WORKTREE_LOCK_REASON, wt.worktreePath);
  writeFileSync(join(wt.worktreePath, 'busy-file'), 'open handle');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = fs.unlinkSync;
  const hook = t.mock.method(fs, 'unlinkSync', (path: fs.PathLike) => {
    if (String(path).endsWith('busy-file')) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    original(path);
  });
  syncBuiltinESMExports();
  try {
    assert.ok(removeWorkerWorktree(repo, wt.worktreePath, wt.branchName).deferred);
    assert.ok(entry()?.isManagedLock);
    assert.ok(existsSync(join(wt.worktreePath, '.git')));
    hook.mock.mockImplementation(original);
    t.mock.timers.tick(4000);
    assert.equal(entry(), undefined);
    assert.equal(existsSync(wt.worktreePath), false);
    verify();
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
    t.mock.timers.reset();
  }
});

test('bare and user-provided Git locks survive single removal, both prune modes and explicit forced CLI cleanup', async t => {
  const { repo, dataDir, create, list, cli } = fixture(t);
  for (const [worker, reason] of [['bare', ''], ['personal', 'keep this checkout']]) {
    const wt = create(worker);
    assert.equal(list().find(e => e.path === wt.worktreePath)?.locked, false);
    git(repo, 'worktree', 'lock', ...(reason ? ['--reason', reason] : []), wt.worktreePath);
    const snapshot = list();
    const entry = snapshot.find(e => e.path === wt.worktreePath)!;
    assert.ok(entry.locked && !entry.isManagedLock);
    assert.equal(entry.lockReason, reason || null);
    assert.equal(removeWorkerWorktree(repo, wt.worktreePath, wt.branchName, true).removed, false);
    assert.equal((await removeWorkerWorktreeAsync(repo, wt.worktreePath, wt.branchName, true)).removed, false);
    for (const includeKilled of [true, false]) {
      const result = pruneWorktrees({ dataDir, workspaceDirs: [repo], activeWorktreePaths: [], includeKilled, force: true });
      assert.equal(result.removedCount, 0);
    }
    assert.equal(cli('--path', wt.worktreePath, '--force', '--delete-branches').ok, false);
    assert.deepEqual(list(), snapshot);
    assert.ok(existsSync(wt.worktreePath));
  }
});

async function connected(t: TestContext, orch: SwarmOrchestrator) {
  const server = createAgyCodexSwarmsMcpServer({ orchestrator: orch });
  const client = new Client({ name: 'cleanup-test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), server.connect(b)]);
  t.after(async () => { await client.close(); await server.close(); });
  return async <T = WorktreePruneResult>(args: Record<string, unknown>) => {
    const res = await client.callTool({ name: 'codex_swarm_worktree', arguments: args });
    assert.ok(!res.isError, JSON.stringify(res.content));
    return res.structuredContent as T;
  };
}

test('MCP prune protects live workers, preserves edits and legacy junction targets, and persists killed cleanup', async t => {
  const { repo, root, dataDir, start, verify, sharePaths, junctions } = fixture(t);
  const orch = start();
  const call = await connected(t, orch);
  const swarm = orch.initSwarm({ workspaceDir: repo, sharePaths, shareDeps: 'junction', conversationId: 'test' });
  const adapter = orch.getRuntimeAdapter('codex');
  let nextId = 0;
  adapter.ensureStarted = async () => {};
  adapter.startThread = async () => ({ threadId: 'thread-' + (++nextId) });
  adapter.startTurn = async ({ threadId }) => ({ turnId: 'turn-' + threadId });
  adapter.unsubscribeThread = adapter.interruptTurn = async () => {};
  const spawn = async (name: string, kill = true) => {
    const member = (await orch.spawnWorkers({ swarmId: swarm.id, name, workspace: 'worktree', brief: 'Test' })).spawned[0];
    assert.ok(member.worktreePath);
    if (junctions) assert.ok(lstatSync(join(member.worktreePath, 'models')).isSymbolicLink());
    if (kill) await orch.killWorker({ swarmId: swarm.id, worker: name });
    return member;
  };
  const clean = await spawn('clean');
  const dirty = await spawn('dirty');
  const ahead = await spawn('ahead');
  const working = await spawn('busy', false);
  const cleanPath = clean.worktreePath!;
  writeFileSync(join(dirty.cwd, 'pending'), 'keep me');
  git(ahead.cwd, 'commit', '--allow-empty', '-qm', 'ahead');
  const legacy = join(repo, '.oaiswarm-worktrees', 'legacy');
  git(repo, 'worktree', 'add', '-qb', 'oaiswarm/older/legacy', legacy);
  if (junctions) symlinkSync(join(repo, 'models'), join(legacy, 'models'), process.platform === 'win32' ? 'junction' : 'dir');
  const secondRepo = join(root, 'other');
  initRepo(secondRepo);
  const other = join(root, 'foreign');
  git(secondRepo, 'worktree', 'add', '-qb', 'agy-codex-swarms/other/other', other);
  orch.initSwarm({ workspaceDir: secondRepo, conversationId: 'other' });
  const roster = () => JSON.parse(readFileSync(join(dataDir, 'swarms', swarm.id, 'members.json'), 'utf8')).members;

  const args = { action: 'prune', workspace_dir: join(repo, 'models'), include_killed: true };
  assert.equal((await call({ action: 'prune', include_killed: false })).removedCount, 0);
  const preview = await call({ ...args, dry_run: true });
  assert.deepEqual(preview.candidates?.sort(), [cleanPath, legacy].sort());
  assert.ok(preview.skippedDirty?.some(row => row.worker === 'dirty' && row.dirtyFiles === 1));
  assert.ok(preview.skippedDirty?.some(row => row.worker === 'ahead' && row.unmergedCommits === 1));
  assert.equal(roster().clean.worktreePath, cleanPath);
  assert.ok(existsSync(cleanPath));
  const scoped = orch.pruneWorktrees({ swarmId: swarm.id, includeKilled: true, dryRun: true });
  assert.deepEqual(scoped.candidates, [cleanPath]);
  const result = await call(args);
  assert.equal(result.removedCount, 2, JSON.stringify(result));
  assert.deepEqual(result.cleanedWorkers, ['clean']);
  assert.equal(result.skippedDirty?.length, 2);
  assert.equal(roster().clean.worktreePath, null);
  assert.equal(roster().clean.branchName, null);
  assert.equal(existsSync(legacy), false);
  assert.equal(existsSync(cleanPath), false);
  assert.ok(existsSync(ahead.cwd) && existsSync(join(dirty.cwd, 'pending')));
  verify();
  const aheadBranch = ahead.branchName!;
  const forced = await call({ ...args, force: true });
  assert.equal(forced.removedCount, 2);
  assert.equal(existsSync(dirty.cwd) || existsSync(ahead.cwd), false);
  assert.ok(git(repo, 'branch', '--list', aheadBranch), 'unmerged branch retained by -d');
  assert.equal(roster().ahead.branchName, null);
  assert.ok(existsSync(working.cwd) && existsSync(other));
  verify();

  const killed = await spawn('killed');
  const idle = await spawn('idle', false);
  orch.codex.emit('notification', { method: 'turn/completed', params: { threadId: idle.threadId, turn: { status: 'completed' } } });
  const batch = await call<Awaited<ReturnType<typeof orch.cleanupWorktrees>>>({
    action: 'cleanup', swarm_id: swarm.id, workers: ['killed', 'KILLED', 'busy', 'idle'],
  });
  assert.equal(batch.results.length, 3);
  assert.equal(batch.removedCount, 2, JSON.stringify(batch));
  assert.equal(batch.failedCount, 1);
  assert.equal(batch.deferredCount, 0);
  assert.match(batch.results[1].note, /working/);
  assert.equal(existsSync(killed.cwd) || existsSync(idle.cwd), false);
  assert.ok(existsSync(working.cwd));
  verify();

  const missing = await spawn('missing');
  safeRemoveDirectoryTree(missing.cwd);
  const recovered = orch.pruneWorktrees({ includeKilled: true, workspaceDir: repo });
  assert.ok(recovered.cleanedWorkers?.includes('missing'));
  assert.equal(roster().missing.worktreePath, null);
  assert.equal(roster().missing.branchName, null);
  assert.ok(!listLinkedWorktrees(repo).some(e => e.path === missing.cwd));
});

test('offline CLI reports locks and changes, protects unindexed live and retired paths and verifies explicit requests', t => {
  const { repo, root, dataDir, cli, create, list, verify } = fixture(t);
  const live = create('live');
  const nested = create('nested');
  const retired = create('retired');
  const clean = create('clean', true);
  const dirty = create('dirty', true);
  const unrelated = join(root, 'personal');
  git(repo, 'worktree', 'add', '-qb', 'personal', unrelated);
  writeFileSync(join(dirty.worktreePath, 'edit'), 'dirty');
  git(dirty.worktreePath, 'commit', '--allow-empty', '-qm', 'unmerged');
  const dir = join(dataDir, 'swarms', 'wave');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'members.json');
  const roster = JSON.stringify({
    workspaceDir: repo, retiredWorktrees: [{ path: retired.worktreePath }],
    members: {
      live: { ...live, killed: false, cwd: live.worktreePath },
      inherited: { killed: false, cwd: join(nested.worktreePath, 'subdir') },
      clean: { ...clean, killed: true },
    },
  });
  writeFileSync(file, roster);
  const args = ['--repo', repo, '--data-dir', dataDir, '--json'];
  const output = execFileSync(process.execPath, ['--import', 'tsx', resolve('src/server/safe-worktree-rm.ts'), ...args, '--dry-run'],
    { windowsHide: true, encoding: 'utf8' });
  const preview = JSON.parse(output) as WorktreePruneResult;
  assert.deepEqual(preview.candidates, [clean.worktreePath]);
  assert.equal(preview.details?.find(d => d.path === clean.worktreePath)?.locked, list().find(e => e.path === clean.worktreePath)?.locked);
  assert.equal(preview.skippedDirty?.[0].dirtyFiles, 1);
  assert.equal(preview.skippedDirty?.[0].unmergedCommits, 1);
  assert.equal(readFileSync(file, 'utf8'), roster);
  assert.ok(existsSync(clean.worktreePath));
  const result = cli('--all-dead');
  assert.equal(result.removedCount, 1, JSON.stringify(result));
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).members.clean.worktreePath, null);
  assert.equal(existsSync(clean.worktreePath), false);
  assert.ok(git(repo, 'branch', '--list', clean.branchName));
  assert.ok(existsSync(join(dirty.worktreePath, 'edit')));
  verify();
  const refused = [repo, join(repo, 'models'), live.worktreePath, nested.worktreePath, retired.worktreePath, unrelated];
  const refusal = cli(...refused.flatMap(path => ['--path', path]), '--force');
  assert.equal(refusal.ok, false);
  assert.equal(refusal.removedCount, 0);
  assert.equal(refusal.details?.length, refused.length);
  for (const path of refused) assert.ok(existsSync(path));
  const forced = cli('--path', dirty.worktreePath, '--force', '--delete-branches');
  assert.equal(forced.ok, true, JSON.stringify(forced));
  assert.equal(forced.removedCount, 1);
  assert.equal(git(repo, 'branch', '--list', dirty.branchName), '');
  assert.equal(existsSync(dirty.worktreePath), false);
  verify();
  writeFileSync(file, '{');
  assert.throws(() => cli('--all-dead', '--force'), /Cannot safely read worker state/);
  assert.ok(existsSync(live.worktreePath));
});

test('fresh repo-scoped prune checks Git operations, leaves unverified checkouts alone and protects unrelated offline metadata', async t => {
  const { start, list, repo, root, create } = fixture(t);
  const orch = start();
  const inProgress = create('operation');
  const corrupt = create('broken');
  const offline = create('offline');
  const legacy = join(root, 'plugin_data', 'oaiswarm', 'worktrees', 'old', 'legacy');
  git(repo, 'worktree', 'add', '-qb', 'oaiswarm/old/legacy', legacy);
  safeRemoveDirectoryTree(offline.worktreePath);
  // Git for Windows hides the pointer file, which cannot be opened in create mode.
  writeFileSync(join(corrupt.worktreePath, '.git'), 'not a git checkout', { flag: 'r+' });
  const marker = git(inProgress.worktreePath, 'rev-parse', '--git-path', 'MERGE_HEAD');
  writeFileSync(resolve(inProgress.worktreePath, marker), git(repo, 'rev-parse', 'HEAD') + '\n');
  const options = { includeKilled: true, workspaceDir: repo };
  const preview = await orch.pruneWorktreesAsync({ ...options, dryRun: true });
  assert.deepEqual(preview.candidates, [legacy]);
  assert.match(preview.skippedDirty?.[0].reason ?? '', /MERGE_HEAD/);
  const result = await orch.pruneWorktreesAsync(options);
  assert.equal(result.removedCount, 1);
  assert.equal(result.prunedGitWorktrees, false);
  assert.ok(list().some(entry => entry.path === offline.worktreePath));
  assert.ok(existsSync(inProgress.worktreePath));
  const forced = orch.pruneWorktrees({ ...options, force: true });
  assert.equal(forced.removedCount, 1);
  assert.equal(existsSync(inProgress.worktreePath), false);
  assert.ok(existsSync(corrupt.worktreePath));
  assert.ok(forced.stillLocked.includes(corrupt.worktreePath));
});
