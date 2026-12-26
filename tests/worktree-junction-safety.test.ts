import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse, relative } from 'node:path';
import test, { type TestContext } from 'node:test';

import {
  ReparsePointCleanupError,
  _setReparsePointUnlinkHookForTests,
  assertSafeWorktreeTarget,
  cancelDeferredCleanup,
  containsWorkspaceSourceLinks,
  createWorkerWorktree,
  createWorkerWorktreeAsync,
  directoryBytes,
  getWorktreeDiff,
  mergeManyWorktrees,
  mergeWorkerWorktree,
  pruneWorktrees,
  removeTeamIntegrationBranch,
  removeWorkerWorktree,
  removeWorkerWorktreeAsync,
  resetWorktreeToHead,
  safeRemoveDirectoryTree,
  stripWorktreeReparsePoints,
  syncWorkerWorktree,
  syncWorktreeFromWorker,
  validateWorktreeRoot,
} from '../src/server/worktree-manager.js';

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  // No inherited hook environment may redirect even the test's initial git init/add.
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

function createJunction(target: string, linkPath: string, useMklink = false): void {
  mkdirSync(dirname(linkPath), { recursive: true });
  if (useMklink && process.platform === 'win32') {
    execFileSync('cmd', ['/c', 'mklink', '/J', linkPath, target], { stdio: 'ignore', windowsHide: true });
    return;
  }
  symlinkSync(target, linkPath, process.platform === 'win32' ? 'junction' : 'dir');
}

function canCreateJunctions(baseDir: string): boolean {
  const probeTarget = join(baseDir, '.probe-target');
  const probeLink = join(baseDir, '.probe-link');
  mkdirSync(probeTarget, { recursive: true });
  try {
    createJunction(probeTarget, probeLink);
    unlinkSync(probeLink);
    return true;
  } catch {
    return false;
  } finally {
    rmdirSync(probeTarget);
  }
}

function makeMonorepoFixture(root: string): {
  repoDir: string;
  dataDir: string;
  sentinels: Record<string, string>;
} {
  const repoDir = join(root, 'repo');
  const dataDir = join(root, 'data');
  mkdirSync(join(repoDir, 'packages', 'avatar', 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'packages', 'core-types', 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'packages', 'geometry-core', 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'packages', 'renderer', 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'packages', 'standalone', 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'packages', 'foo', 'bar', 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'custom_root', 'sub'), { recursive: true });

  writeFileSync(
    join(repoDir, '.gitignore'),
    'node_modules/\n**/node_modules/\ncustom_root/**/node_modules/\n',
    'utf8',
  );
  writeFileSync(join(repoDir, 'pnpm-workspace.yaml'), 'packages:\n  - "packages/*"\n', 'utf8');

  const sentinels: Record<string, string> = {
    avatar: join(repoDir, 'packages', 'avatar', 'src', 'mesh.ts'),
    coreTypes: join(repoDir, 'packages', 'core-types', 'src', 'types.ts'),
    geometryCore: join(repoDir, 'packages', 'geometry-core', 'src', 'geo.ts'),
    pnpmStore: join(repoDir, 'node_modules', '.pnpm', 'three@0.170.0', 'keep.txt'),
    deepPkgNm: join(repoDir, 'packages', 'foo', 'bar', 'node_modules', 'deep', 'keep.txt'),
    customNm: join(repoDir, 'custom_root', 'sub', 'node_modules', 'dep', 'keep.txt'),
  };

  writeFileSync(sentinels.avatar, 'export const avatar = "DO_NOT_DELETE";\n', 'utf8');
  writeFileSync(sentinels.coreTypes, 'export type Core = "DO_NOT_DELETE";\n', 'utf8');
  writeFileSync(sentinels.geometryCore, 'export const geo = "DO_NOT_DELETE";\n', 'utf8');
  writeFileSync(join(repoDir, 'packages', 'renderer', 'src', 'index.ts'), 'export const r = 1;\n', 'utf8');
  writeFileSync(join(repoDir, 'packages', 'standalone', 'src', 'index.ts'), 'export const s = 1;\n', 'utf8');
  writeFileSync(join(repoDir, 'packages', 'foo', 'bar', 'src', 'index.ts'), 'export const fb = 1;\n', 'utf8');

  git(repoDir, 'init', '-b', 'main');
  git(repoDir, 'config', 'user.email', 'test@example.com');
  git(repoDir, 'config', 'user.name', 'Test');
  git(repoDir, 'config', 'core.autocrlf', 'false');
  git(repoDir, 'add', '.');
  git(repoDir, 'commit', '-m', 'init monorepo');

  // Ignored dependency directories in parent repo
  mkdirSync(dirname(sentinels.pnpmStore), { recursive: true });
  writeFileSync(sentinels.pnpmStore, 'pnpm-store-sentinel', 'utf8');
  mkdirSync(dirname(sentinels.deepPkgNm), { recursive: true });
  writeFileSync(sentinels.deepPkgNm, 'deep-pkg-sentinel', 'utf8');
  mkdirSync(dirname(sentinels.customNm), { recursive: true });
  writeFileSync(sentinels.customNm, 'custom-nm-sentinel', 'utf8');

  return { repoDir, dataDir, sentinels };
}

function assertSentinelsIntact(sentinels: Record<string, string>): void {
  const expected: Record<string, string> = {
    avatar: 'export const avatar = "DO_NOT_DELETE";\n',
    coreTypes: 'export type Core = "DO_NOT_DELETE";\n',
    geometryCore: 'export const geo = "DO_NOT_DELETE";\n',
    pnpmStore: 'pnpm-store-sentinel',
    deepPkgNm: 'deep-pkg-sentinel',
    customNm: 'custom-nm-sentinel',
  };
  for (const [label, filePath] of Object.entries(sentinels)) {
    assert.equal(existsSync(filePath), true, `Parent sentinel "${label}" was deleted: ${filePath}`);
    assert.equal(readFileSync(filePath, 'utf8'), expected[label], 'Parent sentinel changed: ' + label);
  }
}

/**
 * Recreates the exact live failure mode:
 * - worktree/node_modules is a REAL directory (NOT a symlink), containing nested junctions
 *   (.pnpm, @demo/avatar, @demo/core-types, three -> main repo)
 * - deeply nested monorepo package junction (packages/foo/bar/node_modules)
 * - custom non-MONOREPO_PARENTS junction (custom_root/sub/node_modules)
 * - untracked scratch subdir containing a junction to packages/geometry-core
 * - dangling/broken junction
 */
function plantNestedJunctionHazard(worktreePath: string, repoDir: string, useMklink = false): void {
  // Replace root node_modules if it was bridged as a junction so it becomes a REAL directory
  const wtNm = join(worktreePath, 'node_modules');
  const nmStat = lstatSync(wtNm, { throwIfNoEntry: false });
  if (nmStat?.isSymbolicLink()) unlinkSync(wtNm);
  mkdirSync(wtNm, { recursive: true });
  assert.equal(lstatSync(wtNm).isSymbolicLink(), false, 'node_modules must be a real directory for nested hazard test');

  createJunction(join(repoDir, 'node_modules', '.pnpm'), join(wtNm, '.pnpm'), useMklink);
  createJunction(join(repoDir, 'packages', 'avatar'), join(wtNm, '@demo', 'avatar'), useMklink);
  createJunction(join(repoDir, 'packages', 'core-types'), join(wtNm, '@demo', 'core-types'), false);
  createJunction(
    join(repoDir, 'packages', 'foo', 'bar', 'node_modules'),
    join(worktreePath, 'packages', 'foo', 'bar', 'node_modules'),
    useMklink,
  );
  createJunction(
    join(repoDir, 'custom_root', 'sub', 'node_modules'),
    join(worktreePath, 'custom_root', 'sub', 'node_modules'),
    false,
  );
  createJunction(
    join(repoDir, 'packages', 'geometry-core'),
    join(worktreePath, 'untracked-dir', 'nested-link'),
    useMklink,
  );

  // Dangling / broken junction whose target has already been deleted
  const deadTarget = join(worktreePath, '.tmp-dead-target');
  mkdirSync(deadTarget, { recursive: true });
  createJunction(deadTarget, join(worktreePath, 'dangling-junction'), false);
  rmdirSync(deadTarget);
}

test('nested junctions inside real node_modules and deep packages never delete parent files across all cleanup/reset paths', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-junc-safety-'));
  t.after(() => {
    safeRemoveDirectoryTree(root);
  });

  if (!canCreateJunctions(root)) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') {
      assert.fail('AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS=1 set, but junctions cannot be created in this environment');
    }
    t.skip('Directory junctions are blocked in this sandbox environment');
    return;
  }

  const { repoDir, dataDir, sentinels } = makeMonorepoFixture(root);

  // 1. removeWorkerWorktreeAsync (including Windows mklink /J junctions)
  const w1 = await createWorkerWorktreeAsync({
    workspaceDir: repoDir, dataDir, swarmId: 'junc-test', workerName: 'astra-async', shareDeps: 'none',
  });
  plantNestedJunctionHazard(w1.worktreePath, repoDir, true);
  const rm1 = await removeWorkerWorktreeAsync(repoDir, w1.worktreePath, w1.branchName, true);
  assert.equal(rm1.removed, true, rm1.note);
  assert.equal(existsSync(w1.worktreePath), false);
  assertSentinelsIntact(sentinels);

  // 2. Synchronous removeWorkerWorktree
  const w2 = await createWorkerWorktreeAsync({
    workspaceDir: repoDir, dataDir, swarmId: 'junc-test', workerName: 'astra-sync', shareDeps: 'none',
  });
  plantNestedJunctionHazard(w2.worktreePath, repoDir, true);
  const rm2 = removeWorkerWorktree(repoDir, w2.worktreePath, w2.branchName, true);
  assert.equal(rm2.removed, true, rm2.note);
  assert.equal(existsSync(w2.worktreePath), false);
  assertSentinelsIntact(sentinels);

  // 3. resetWorktreeToHead (must strip ALL nested junctions before git clean -fd)
  const w3 = await createWorkerWorktreeAsync({
    workspaceDir: repoDir, dataDir, swarmId: 'junc-test', workerName: 'astra-reset', shareDeps: 'none',
  });
  plantNestedJunctionHazard(w3.worktreePath, repoDir, true);
  writeFileSync(join(w3.worktreePath, 'untracked-dir', 'junk.txt'), 'junk', 'utf8');
  const resetRes = resetWorktreeToHead({
    workspaceDir: repoDir, worktreePath: w3.worktreePath, branchName: w3.branchName, force: true, shareDeps: 'none',
  });
  assert.equal(resetRes.ok, true, resetRes.summary);
  assert.equal(existsSync(join(w3.worktreePath, 'untracked-dir')), false);
  assert.equal(lstatSync(join(w3.worktreePath, 'node_modules', '.pnpm'), { throwIfNoEntry: false }), undefined);
  assert.equal(lstatSync(join(w3.worktreePath, 'node_modules', '@demo', 'avatar'), { throwIfNoEntry: false }), undefined);
  assertSentinelsIntact(sentinels);

  // 4. createWorkerWorktreeAsync pre-clean over an existing worktree path full of nested junctions
  plantNestedJunctionHazard(w3.worktreePath, repoDir, true);
  const w3Recreated = await createWorkerWorktreeAsync({
    allowPreclean: true,
    workspaceDir: repoDir, dataDir, swarmId: 'junc-test', workerName: 'astra-reset', shareDeps: 'none',
  });
  assert.equal(w3Recreated.worktreePath, w3.worktreePath);
  assert.equal(existsSync(w3Recreated.worktreePath), true);
  assertSentinelsIntact(sentinels);
  const rm3 = await removeWorkerWorktreeAsync(repoDir, w3Recreated.worktreePath, w3Recreated.branchName, true);
  assert.equal(rm3.removed, true, rm3.note);

  // 5. pruneWorktrees over an orphaned worktree containing nested junctions + dangling junction
  const orphan = join(dataDir, 'worktrees', 'orphan-swarm', 'stale-worker');
  mkdirSync(orphan, { recursive: true });
  writeFileSync(join(orphan, 'local.txt'), '1234567', 'utf8');
  plantNestedJunctionHazard(orphan, repoDir, true);
  const pruned = pruneWorktrees({ dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [] });
  assert.equal(pruned.removedCount, 1);
  assert.equal(pruned.stillLocked.length, 0);
  assert.equal(existsSync(orphan), false);
  assertSentinelsIntact(sentinels);

  // Git worktree list should contain only the main checkout (no stale entries left behind)
  const wtList = git(repoDir, 'worktree', 'list', '--porcelain');
  const listedWorktrees = wtList.split(/\r?\n/).filter((l) => l.startsWith('worktree '));
  assert.equal(listedWorktrees.length, 1);
});

test('directoryBytes and pruneWorktrees never follow junctions or cyclic links when measuring size', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-dirbytes-'));
  t.after(() => {
    safeRemoveDirectoryTree(root);
  });

  if (!canCreateJunctions(root)) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') {
      assert.fail('AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS=1 set, but junctions cannot be created in this environment');
    }
    t.skip('Directory junctions are blocked in this sandbox environment');
    return;
  }

  const heavyDir = join(root, 'heavy-target');
  mkdirSync(heavyDir, { recursive: true });
  writeFileSync(join(heavyDir, 'blob.bin'), Buffer.alloc(65536, 0x41));

  const dataDir = join(root, 'data');
  const orphan = join(dataDir, 'worktrees', 'wave', 'old-worker');
  mkdirSync(join(orphan, 'node_modules'), { recursive: true });
  writeFileSync(join(orphan, 'payload.txt'), '1234567', 'utf8'); // exactly 7 bytes

  createJunction(heavyDir, join(orphan, 'node_modules', 'heavy'));
  createJunction(orphan, join(orphan, 'cyclic-self'));

  assert.equal(directoryBytes(orphan), 7);

  const res = pruneWorktrees({ dataDir, workspaceDirs: [], activeWorktreePaths: [] });
  assert.equal(res.removedCount, 1);
  assert.equal(res.freedBytes, 7);
  assert.equal(existsSync(orphan), false);
  assert.equal(readFileSync(join(heavyDir, 'blob.bin')).length, 65536);
});

test('fail-closed: if any nested symlink/junction fails to unlink, all cleanup/reset/pre-clean paths abort without deleting files', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-failclosed-'));
  t.after(() => {
    _setReparsePointUnlinkHookForTests(null);
    safeRemoveDirectoryTree(root);
  });

  if (!canCreateJunctions(root)) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') {
      assert.fail('AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS=1 set, but junctions cannot be created in this environment');
    }
    t.skip('Directory junctions are blocked in this sandbox environment');
    return;
  }

  const { repoDir, dataDir, sentinels } = makeMonorepoFixture(root);
  const wt = await createWorkerWorktreeAsync({
    workspaceDir: repoDir, dataDir, swarmId: 'failclosed', workerName: 'stuck-worker', shareDeps: 'none',
  });
  plantNestedJunctionHazard(wt.worktreePath, repoDir, false);
  const localFile = join(wt.worktreePath, 'local-keep.txt');
  writeFileSync(localFile, 'must-not-be-deleted-when-aborted', 'utf8');

  const stuckLink = join(wt.worktreePath, 'node_modules', '@demo', 'avatar');
  _setReparsePointUnlinkHookForTests((linkPath) => {
    if (linkPath.endsWith(relative(wt.worktreePath, stuckLink))) {
      throw Object.assign(new Error('Simulated EACCES on nested junction'), { code: 'EACCES' });
    }
  });

  // Direct strip must throw ReparsePointCleanupError
  assert.throws(() => stripWorktreeReparsePoints(wt.worktreePath), ReparsePointCleanupError);

  // 1. removeWorkerWorktreeAsync must abort fail-closed (no fallback rmSync, no deferred cleanup, local file untouched)
  const asyncRes = await removeWorkerWorktreeAsync(repoDir, wt.worktreePath, wt.branchName, true);
  assert.equal(asyncRes.removed, false);
  assert.equal(asyncRes.deferred, undefined);
  assert.match(asyncRes.note, /Refusing recursive cleanup/i);
  assert.equal(existsSync(localFile), true);
  assertSentinelsIntact(sentinels);

  // 2. removeWorkerWorktree (sync) must abort fail-closed
  const syncRes = removeWorkerWorktree(repoDir, wt.worktreePath, wt.branchName, true);
  assert.equal(syncRes.removed, false);
  assert.equal(syncRes.deferred, undefined);
  assert.match(syncRes.note, /Refusing recursive cleanup/i);
  assert.equal(existsSync(localFile), true);
  assertSentinelsIntact(sentinels);

  // 3. resetWorktreeToHead must abort BEFORE git clean -fd (local untracked file must survive)
  const resetRes = resetWorktreeToHead({
    workspaceDir: repoDir, worktreePath: wt.worktreePath, branchName: wt.branchName, force: true, shareDeps: 'none',
  });
  assert.equal(resetRes.ok, false);
  assert.match(resetRes.summary, /Refusing recursive cleanup/i);
  assert.equal(existsSync(localFile), true);
  assertSentinelsIntact(sentinels);

  // 4. pruneWorktrees must abort and report stillLocked without deleting local file
  const pruneRes = pruneWorktrees({ dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [] });
  assert.equal(pruneRes.removedCount, 0);
  assert.ok(pruneRes.stillLocked.some((p) => p.toLowerCase() === wt.worktreePath.toLowerCase()));
  assert.equal(existsSync(localFile), true);
  assertSentinelsIntact(sentinels);

  // 5. createWorkerWorktreeAsync pre-clean must reject with ReparsePointCleanupError without deleting local file
  await assert.rejects(
    () =>
      createWorkerWorktreeAsync({
        allowPreclean: true,
        workspaceDir: repoDir, dataDir, swarmId: 'failclosed', workerName: 'stuck-worker', shareDeps: 'none',
      }),
    ReparsePointCleanupError,
  );
  assert.equal(existsSync(localFile), true);
  assertSentinelsIntact(sentinels);

  // Once the lock clears, cleanup succeeds cleanly and parent sentinels remain intact
  _setReparsePointUnlinkHookForTests(null);
  const finalRm = await removeWorkerWorktreeAsync(repoDir, wt.worktreePath, wt.branchName, true);
  assert.equal(finalRm.removed, true, finalRm.note);
  assert.equal(existsSync(wt.worktreePath), false);
  assertSentinelsIntact(sentinels);
});

test('hybrid pnpm bridges resolve workspace packages locally and survive reset, removal and prune', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-pnpm-bridge-'));
  t.after(() => {
    _setReparsePointUnlinkHookForTests(null);
    safeRemoveDirectoryTree(root);
  });

  if (!canCreateJunctions(root)) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') {
      assert.fail('AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS=1 set, but junctions cannot be created in this environment');
    }
    t.skip('Directory junctions are blocked in this sandbox environment');
    return;
  }

  const { repoDir, dataDir, sentinels } = makeMonorepoFixture(root);

  // Root node_modules initially has ONLY external deps (no workspace links)
  mkdirSync(join(repoDir, 'node_modules', 'vitest'), { recursive: true });
  writeFileSync(join(repoDir, 'node_modules', 'vitest', 'index.js'), 'module.exports = 1;\n', 'utf8');

  // packages/renderer/node_modules has pnpm-style @demo/avatar -> ../../avatar workspace junction
  const rendererNm = join(repoDir, 'packages', 'renderer', 'node_modules');
  mkdirSync(join(rendererNm, 'three'), { recursive: true });
  writeFileSync(join(rendererNm, 'three', 'index.js'), 'module.exports = "three";\n', 'utf8');
  createJunction(join(repoDir, 'packages', 'avatar'), join(rendererNm, '@demo', 'avatar'), true);
  mkdirSync(join(rendererNm, '@demo', 'external'));
  writeFileSync(join(rendererNm, '@demo', 'external', 'keep'), 'scoped dependency');
  writeFileSync(join(rendererNm, '.modules.yaml'), 'skip regular files');

  // packages/standalone/node_modules has ONLY external deps (no workspace links)
  const standaloneNm = join(repoDir, 'packages', 'standalone', 'node_modules');
  mkdirSync(join(standaloneNm, 'util-pkg'), { recursive: true });
  writeFileSync(join(standaloneNm, 'util-pkg', 'index.js'), 'module.exports = "util";\n', 'utf8');

  assert.equal(containsWorkspaceSourceLinks(rendererNm, repoDir), true);
  assert.equal(containsWorkspaceSourceLinks(standaloneNm, repoDir), false);
  assert.equal(containsWorkspaceSourceLinks(join(repoDir, 'node_modules'), repoDir), false);

  const w1 = await createWorkerWorktreeAsync({
    workspaceDir: repoDir, dataDir, swarmId: 'pnpm-bridge', workerName: 'worker-1', shareDeps: 'junction',
  });

  const relNm = 'packages/renderer/node_modules';
  const avatar = 'packages/avatar';
  const checkHybrid = (path: string) => {
    const nm = join(path, relNm);
    const scope = join(nm, '@demo');
    for (const dir of [nm, scope]) assert.ok(lstatSync(dir).isDirectory());
    for (const [link, target] of [
      [join(scope, 'avatar'), join(path, avatar)],
      [join(scope, 'external'), join(rendererNm, '@demo', 'external')],
      [join(nm, 'three'), join(rendererNm, 'three')],
    ]) {
      assert.ok(lstatSync(link).isSymbolicLink(), link);
      assert.equal(fs.realpathSync(link), fs.realpathSync(target));
    }
    assert.equal(existsSync(join(nm, '.modules.yaml')), false);
    assert.equal(readFileSync(join(nm, 'three', 'index.js'), 'utf8'), 'module.exports = "three";\n');
  };
  const checkParent = () => {
    assertSentinelsIntact(sentinels);
    assert.equal(fs.realpathSync(join(rendererNm, '@demo', 'avatar')), fs.realpathSync(join(repoDir, avatar)));
    assert.equal(readFileSync(join(rendererNm, '@demo', 'external', 'keep'), 'utf8'), 'scoped dependency');
    assert.equal(readFileSync(join(rendererNm, 'three', 'index.js'), 'utf8'), 'module.exports = "three";\n');
    assert.equal(readFileSync(join(repoDir, 'node_modules', 'vitest', 'index.js'), 'utf8'), 'module.exports = 1;\n');
  };
  checkHybrid(w1.worktreePath);
  assert.ok(w1.bridgedPaths?.includes(relNm));
  assert.ok(!(w1.nodePath ?? '').includes(rendererNm));
  const mesh = join(w1.worktreePath, avatar, 'src', 'mesh.ts');
  writeFileSync(mesh, 'worker-only edit');
  assert.equal(readFileSync(join(w1.worktreePath, relNm, '@demo', 'avatar', 'src', 'mesh.ts'), 'utf8'), 'worker-only edit');
  checkParent();

  // packages/standalone/node_modules and clean root node_modules STILL bridge normally
  assert.ok(lstatSync(join(w1.worktreePath, 'packages', 'standalone', 'node_modules')).isSymbolicLink());
  assert.ok(lstatSync(join(w1.worktreePath, 'node_modules')).isSymbolicLink());

  // Both scoped and unscoped root links should resolve inside the worker.
  createJunction(join(repoDir, 'packages', 'core-types'), join(repoDir, 'node_modules', '@demo', 'core-types'), true);
  createJunction(join(repoDir, avatar), join(repoDir, 'node_modules', 'avatar'));
  const missing = join(repoDir, 'packages', 'missing');
  mkdirSync(missing);
  createJunction(missing, join(repoDir, 'node_modules', 'missing'));
  assert.equal(containsWorkspaceSourceLinks(join(repoDir, 'node_modules'), repoDir), true);

  const w2 = await createWorkerWorktreeAsync({
    workspaceDir: repoDir, dataDir, swarmId: 'pnpm-bridge', workerName: 'worker-2', shareDeps: 'junction',
  });
  checkHybrid(w2.worktreePath);
  const nm = join(w2.worktreePath, 'node_modules');
  assert.ok(lstatSync(nm).isDirectory());
  assert.ok(lstatSync(join(nm, '@demo')).isDirectory());
  assert.equal(fs.realpathSync(join(nm, 'avatar')), fs.realpathSync(join(w2.worktreePath, avatar)));
  assert.equal(fs.realpathSync(join(nm, '@demo', 'core-types')), fs.realpathSync(join(w2.worktreePath, 'packages/core-types')));
  assert.equal(fs.realpathSync(join(nm, '.pnpm')), fs.realpathSync(join(repoDir, 'node_modules', '.pnpm')));
  assert.equal(lstatSync(join(nm, 'missing'), { throwIfNoEntry: false }), undefined);
  const manifest = JSON.parse(readFileSync(join(dirname(w2.worktreePath), '.worker-2.junctions.json'), 'utf8'));
  assert.ok(manifest.paths.includes('node_modules') && manifest.paths.includes(relNm));
  assert.ok(!(w2.nodePath ?? '').includes(join(repoDir, 'node_modules')));
  assert.ok(lstatSync(join(w2.worktreePath, 'packages', 'standalone', 'node_modules')).isSymbolicLink());

  const stuck = join(w1.worktreePath, relNm, '@demo', 'avatar');
  _setReparsePointUnlinkHookForTests(path => {
    if (path.endsWith(relative(w1.worktreePath, stuck))) throw new Error('nested workspace link locked');
  });
  const reset = () => resetWorktreeToHead({ ...w1, workspaceDir: repoDir, dataDir, force: true, shareDeps: 'junction' });
  const prune = () => pruneWorktrees({ dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [w2.worktreePath] });
  assert.match(reset().summary, /nested workspace link locked/);
  assert.equal(prune().removedCount, 0);
  assert.equal((await removeWorkerWorktreeAsync(repoDir, w1.worktreePath, w1.branchName, true)).removed, false);
  assert.equal(readFileSync(mesh, 'utf8'), 'worker-only edit');
  checkParent();
  _setReparsePointUnlinkHookForTests(null);
  const resetResult = reset();
  assert.ok(resetResult.ok, resetResult.summary);
  checkHybrid(w1.worktreePath);
  checkParent();
  assert.equal(prune().removedCount, 1);
  assert.equal(existsSync(w1.worktreePath), false);
  checkParent();
  const unlinked = new Set<string>();
  _setReparsePointUnlinkHookForTests(path => { unlinked.add(path); });
  const removed = await removeWorkerWorktreeAsync(repoDir, w2.worktreePath, w2.branchName, true);
  assert.ok(removed.removed, removed.note);
  for (const link of [join(nm, '.pnpm'), join(nm, 'avatar'), join(nm, '@demo', 'core-types'),
    join(w2.worktreePath, relNm, '@demo', 'avatar'), join(w2.worktreePath, relNm, 'three')]) {
    assert.ok([...unlinked].some(path => path.endsWith(relative(w2.worktreePath, link))), link);
  }
  checkParent();
});

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-guard-'));
  t.after(() => safeRemoveDirectoryTree(root));
  const { repoDir, dataDir, sentinels } = makeMonorepoFixture(root);
  const params = { workspaceDir: repoDir, dataDir, swarmId: 'wave', workerName: 'worker', shareDeps: 'none' as const };
  return { root, repoDir, dataDir, sentinels, params };
}

test('nested pnpm workspace links stay local through reset while safe siblings still bridge', t => {
  const { root, repoDir, params, sentinels } = fixture(t);
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  const pnpm = 'node_modules/.pnpm';
  const links = [
    pnpm + '/node_modules/avatar',
    pnpm + '/node_modules/@demo/avatar',
    pnpm + '/renderer@1/node_modules/@demo/avatar',
    'node_modules/standalone/node_modules/avatar',
  ];
  for (const rel of links) createJunction(join(repoDir, 'packages/avatar'), join(repoDir, rel));
  createJunction(join(repoDir, pnpm, 'renderer@1'), join(repoDir, pnpm, 'alias'));
  const wt = createWorkerWorktree({ ...params, shareDeps: 'junction' });
  const local = join(wt.worktreePath, 'packages/avatar');
  const verify = () => {
    assert.ok(lstatSync(join(wt.worktreePath, pnpm)).isDirectory());
    assert.ok(lstatSync(join(wt.worktreePath, pnpm, 'node_modules')).isDirectory());
    assert.ok(lstatSync(join(wt.worktreePath, pnpm, 'three@0.170.0')).isSymbolicLink());
    assert.equal(lstatSync(join(wt.worktreePath, pnpm, 'alias'), { throwIfNoEntry: false }), undefined);
    for (const rel of links) {
      const dep = join(wt.worktreePath, rel);
      assert.equal(fs.realpathSync(dep), fs.realpathSync(local));
      writeFileSync(join(dep, 'src/mesh.ts'), rel);
      assert.equal(readFileSync(join(local, 'src/mesh.ts'), 'utf8'), rel);
    }
    assertSentinelsIntact(sentinels);
  };
  verify();
  const reset = resetWorktreeToHead({ ...params, ...wt, shareDeps: 'junction', force: true });
  assert.ok(reset.ok, reset.summary);
  verify();
  safeRemoveDirectoryTree(wt.worktreePath);
  assertSentinelsIntact(sentinels);
});

test('global and scoped prune skip default buckets overlapping any configured custom root', t => {
  const { repoDir, dataDir, params } = fixture(t);
  const bucket = join(dataDir, 'worktrees');
  const shared = join(bucket, 'shared');
  const nested = join(bucket, 'other', 'deep', 'custom');
  for (const root of [bucket, shared, nested]) {
    assert.throws(() => validateWorktreeRoot(root, repoDir, dataDir), /default worktrees/);
    assert.throws(() => createWorkerWorktree({ ...params, worktreeRoot: root }), /default worktrees/);
  }
  const unrelated = [
    join(shared, 'photos'), join(bucket, 'other', 'sibling'), join(nested, 'docs'),
    join(bucket, '.oaiswarm-rm-active', 'project'), join(bucket, 'stale', '.oaiswarm-rm-active'),
    join(bucket, '.agy-codex-swarms-rm-active', 'project'), join(bucket, 'stale', '.agy-codex-swarms-rm-active'),
  ];
  for (const path of unrelated) {
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'keep'), 'personal files');
  }
  const stale = join(bucket, 'stale', 'worker');
  mkdirSync(stale, { recursive: true });
  const input = { dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [], worktreeRoots: [bucket, shared, nested] };
  assert.deepEqual(pruneWorktrees({ ...input, dryRun: true }).candidates, [stale]);
  assert.equal(pruneWorktrees({ ...input, swarmId: 'shared' }).removedCount, 0);
  assert.equal(pruneWorktrees(input).removedCount, 1);
  assert.equal(existsSync(stale), false);
  for (const path of unrelated) assert.equal(readFileSync(join(path, 'keep'), 'utf8'), 'personal files');
});

test('unrelated junction sidecars remain untouched through creation, reset and removal', t => {
  const { repoDir, dataDir, params } = fixture(t);
  const dir = join(dataDir, 'worktrees', 'wave');
  mkdirSync(dir, { recursive: true });
  const occupied = join(dir, '.worker.junctions.json');
  const legacy = '["unrelated"]';
  writeFileSync(occupied, legacy);
  const wt = createWorkerWorktree(params);
  assert.equal(basename(wt.worktreePath), 'worker-g2');
  const sibling = join(dir, '.worker-g2.junctions.json');
  writeFileSync(sibling, legacy);
  assert.ok(resetWorktreeToHead({ ...params, ...wt, force: true }).ok);
  assert.ok(removeWorkerWorktree(repoDir, wt.worktreePath, wt.branchName, true, { dataDir }).removed);
  for (const path of [occupied, sibling]) assert.equal(readFileSync(path, 'utf8'), legacy);
});

test('custom roots isolate sibling and in-workspace checkouts with a local, literal ignore rule', async t => {
  const { root, repoDir, dataDir, params, sentinels } = fixture(t);
  const sibling = join(root, 'workers');
  const inside = join(repoDir, '.agy-codex-swarms [local]', 'trees');
  const exclude = join(repoDir, '.git/info/exclude');
  const ignore = readFileSync(join(repoDir, '.gitignore'));
  writeFileSync(exclude, '# existing entry');
  assert.equal(validateWorktreeRoot(sibling, repoDir), sibling);
  assert.equal(readFileSync(exclude, 'utf8'), '# existing entry');
  assert.equal(validateWorktreeRoot(inside, repoDir), inside);
  const rules = readFileSync(exclude, 'utf8');
  assert.ok(rules.startsWith('# existing entry\n'));
  assert.equal(validateWorktreeRoot(inside, repoDir), inside);
  assert.equal(readFileSync(exclude, 'utf8'), rules);
  assert.deepEqual(readFileSync(join(repoDir, '.gitignore')), ignore);

  const a = createWorkerWorktree({ ...params, worktreeRoot: sibling });
  const b = await createWorkerWorktreeAsync({ ...params, worktreeRoot: inside, workerName: 'inside' });
  assert.equal(a.worktreePath, join(sibling, 'wave', 'worker'));
  assert.equal(b.worktreePath, join(inside, 'wave', 'inside'));
  git(repoDir, 'check-ignore', '-q', '--', '.agy-codex-swarms [local]/trees');
  git(repoDir, 'add', '-A');
  assert.equal(git(repoDir, 'status', '--porcelain'), '');
  assert.equal(git(repoDir, 'clean', '-nd'), '');
  assert.equal(readFileSync(exclude, 'utf8'), rules);
  const local = join(b.worktreePath, 'dirty');
  writeFileSync(local, 'retained');
  const resetInput = { ...params, ...b, force: true };
  assert.equal(resetWorktreeToHead({ ...resetInput, worktreeRoot: sibling }).ok, false);
  assert.equal(readFileSync(local, 'utf8'), 'retained');
  const reset = resetWorktreeToHead({ ...resetInput, worktreeRoot: inside });
  assert.ok(reset.ok, reset.summary);
  assert.equal(existsSync(local), false);
  assert.equal(removeWorkerWorktree(repoDir, a.worktreePath, a.branchName, true, { dataDir }).removed, false);
  assert.equal(removeWorkerWorktree(repoDir, b.worktreePath, b.branchName, true, { worktreeRoot: sibling }).removed, false);
  const protectedPaths = [join(b.worktreePath, 'packages/avatar')];
  assert.equal((await removeWorkerWorktreeAsync(repoDir, b.worktreePath, b.branchName, true,
    { worktreeRoot: inside, protectedPaths })).removed, false);

  const orphan = createWorkerWorktree({ ...params, workerName: 'old', worktreeRoot: inside });
  git(orphan.worktreePath, 'branch', '-m', 'oaiswarm/wave/old');
  const other = createWorkerWorktree({ ...params, workerName: 'old2' });
  const unrelated = join(sibling, 'wave', 'photos');
  mkdirSync(unrelated);
  writeFileSync(join(unrelated, 'keep'), 'not a worker');
  assert.equal(removeWorkerWorktree(repoDir, unrelated, null, false, { worktreeRoot: sibling }).removed, false);
  const input = {
    dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [b.worktreePath], swarmId: 'wave',
    worktreeRoots: [sibling, sibling, inside, inside, join(dataDir, 'worktrees')],
  };
  const paths = [a.worktreePath, orphan.worktreePath, other.worktreePath];
  const dry = pruneWorktrees({ ...input, dryRun: true });
  assert.deepEqual(dry.candidates, paths);
  assert.ok(paths.every(path => existsSync(path)));
  const result = pruneWorktrees(input);
  assert.equal(result.removedCount, 3, JSON.stringify(result));
  assert.ok(paths.every(path => !existsSync(path)));
  assert.equal(readFileSync(join(unrelated, 'keep'), 'utf8'), 'not a worker');
  assert.ok(existsSync(b.worktreePath));
  const rm = await removeWorkerWorktreeAsync(repoDir, b.worktreePath, b.branchName, true, { dataDir, worktreeRoot: inside });
  assert.ok(rm.removed, rm.note);
  assert.equal(existsSync(b.worktreePath), false);
  assertSentinelsIntact(sentinels);
});

test('custom roots reject workspace ancestors, Git metadata, tracked paths, files and redirected ancestors', t => {
  const { root, repoDir, dataDir, params, sentinels } = fixture(t);
  const exclude = join(repoDir, '.git/info/exclude');
  const before = readFileSync(exclude);
  for (const path of ['', '  ', parse(repoDir).root, root, repoDir, join(repoDir, '.git'), join(repoDir, '.git/objects'),
    join(repoDir, 'packages'), join(repoDir, 'packages/avatar'), sentinels.avatar]) {
    assert.throws(() => validateWorktreeRoot(path, repoDir), path);
  }
  if (process.platform === 'win32') {
    assert.throws(() => validateWorktreeRoot(join(repoDir, 'PACKAGES'), repoDir), /tracked/);
    const drive = parse(repoDir).root.toUpperCase() === 'G:\\' ? 'C:\\' : 'G:\\';
    assert.throws(() => validateWorktreeRoot(join(drive, 'workers'), repoDir));
  }
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  const link = join(repoDir, 'redirect');
  createJunction(join(repoDir, 'packages'), link);
  assert.throws(() => validateWorktreeRoot(link, repoDir));
  assert.throws(() => validateWorktreeRoot(join(link, 'avatar', 'new'), repoDir));
  const custom = join(root, 'custom');
  createJunction(repoDir, join(custom, 'wave'));
  assert.throws(() => createWorkerWorktree({ ...params, worktreeRoot: custom, workerName: 'packages', allowPreclean: true }));
  const pruned = pruneWorktrees({ dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [],
    worktreeRoots: [custom, link, repoDir], swarmId: 'wave' });
  assert.equal(pruned.removedCount, 0);
  assert.equal(removeWorkerWorktree(repoDir, join(custom, 'wave/packages'), null, false, { worktreeRoot: custom }).removed, false);
  assert.deepEqual(readFileSync(exclude), before);
  assertSentinelsIntact(sentinels);
});

test('validation refuses redirected Git excludes before writing to a workspace file', t => {
  const { repoDir, sentinels } = fixture(t);
  const exclude = join(repoDir, '.git/info/exclude');
  unlinkSync(exclude);
  try {
    fs.linkSync(sentinels.avatar, exclude);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPERM' && process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS !== '1') {
      t.skip('Hardlinks are blocked in this sandbox environment');
      return;
    }
    throw err;
  }
  assert.throws(() => validateWorktreeRoot(join(repoDir, '.agy-codex-swarms-worktrees'), repoDir), /info\/exclude/);
  assertSentinelsIntact(sentinels);
});

test('inherited GIT_WORK_TREE cannot redirect worker clean or hard reset to the parent', async t => {
  const { repoDir, dataDir, params, sentinels } = fixture(t);
  const local = join(repoDir, 'parent-only.txt');
  writeFileSync(local, 'untracked parent edit');
  const tracked = join(repoDir, 'packages', 'renderer', 'src', 'index.ts');
  writeFileSync(tracked, 'uncommitted parent edit');
  const key = process.platform === 'win32' ? 'git_work_tree' : 'GIT_WORK_TREE';
  const before = process.env[key];
  try {
    process.env[key] = repoDir;
    const wt = await createWorkerWorktreeAsync(params);
    const junk = join(wt.worktreePath, 'delete-me');
    writeFileSync(junk, 'worker edit');
    const result = resetWorktreeToHead({ ...wt, workspaceDir: repoDir, dataDir, force: true, shareDeps: 'none' });
    assert.ok(result.ok, result.summary);
    assert.equal(existsSync(junk), false);
    assert.equal(readFileSync(local, 'utf8'), 'untracked parent edit');
    assert.equal(readFileSync(tracked, 'utf8'), 'uncommitted parent edit');
    assertSentinelsIntact(sentinels);
  } finally {
    if (before === undefined) delete process.env[key];
    else process.env[key] = before;
  }
});

test('removal refuses workspace roots, ancestors, files, protected descendants and non-swarm branches', async t => {
  const { root, repoDir, dataDir, sentinels } = fixture(t);
  const safety = { workspaceDirs: [repoDir] };
  for (const path of ['', repoDir, root, sentinels.avatar]) {
    assert.throws(() => assertSafeWorktreeTarget(path, safety));
    assert.equal(removeWorkerWorktree(repoDir, path, null).removed, false);
    assert.equal((await removeWorkerWorktreeAsync(repoDir, path, null)).removed, false);
  }
  const bucket = join(dataDir, 'worktrees', 'wave');
  const directory = join(bucket, 'worker');
  const protectedFile = join(directory, 'keep');
  mkdirSync(directory, { recursive: true });
  writeFileSync(protectedFile, 'kept');
  for (const path of [dirname(bucket), root, join(dataDir, 'other'), bucket + '/contain/../escape']) {
    assert.throws(() => assertSafeWorktreeTarget(path, { dataDir }));
  }
  assert.equal(removeWorkerWorktree(repoDir, directory, null, false, { dataDir, protectedPaths: [protectedFile] }).removed, false);
  assert.equal(readFileSync(protectedFile, 'utf8'), 'kept');
  git(repoDir, 'checkout', '-b', 'user-work');
  for (const result of [
    removeTeamIntegrationBranch(repoDir, 'main', true),
    removeWorkerWorktree(repoDir, null, 'main', true),
    await removeWorkerWorktreeAsync(repoDir, null, 'main', true),
  ]) {
    assert.equal(result.removed, false);
    assert.match(result.note, /Refused to delete non-swarm branch main/);
  }
  assert.ok(git(repoDir, 'show-ref', '--verify', 'refs/heads/main'));
  assertSentinelsIntact(sentinels);
});

test('junction above a worker blocks creation, removal and scoped prune', async t => {
  const { root, dataDir, repoDir, params, sentinels } = fixture(t);
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  const bucket = join(dataDir, 'worktrees', 'wave');
  createJunction(repoDir, bucket);
  const path = join(bucket, 'packages');
  assert.throws(() => assertSafeWorktreeTarget(path, { dataDir }), ReparsePointCleanupError);
  assert.throws(() => createWorkerWorktree({ ...params, workerName: 'packages', allowPreclean: true }), ReparsePointCleanupError);
  await assert.rejects(createWorkerWorktreeAsync({ ...params, workerName: 'packages' }), ReparsePointCleanupError);
  const result = await removeWorkerWorktreeAsync(repoDir, path, null, false, { dataDir });
  assert.equal(result.removed, false);
  assert.equal(result.deferred, undefined);
  const prune = pruneWorktrees({ dataDir, workspaceDirs: [repoDir], activeWorktreePaths: [], swarmId: 'wave' });
  assert.equal(prune.removedCount, 0);
  assertSentinelsIntact(sentinels);
});

test('migrated worktrees keep their legacy checkout through diff, sync, merge and cleanup', async t => {
  const { root, repoDir, params } = fixture(t);
  const dataDir = join(root, 'plugin_data', 'agy-codex-swarms');
  const worktreePath = join(root, 'plugin_data', 'oaiswarm', 'worktrees', 'wave', 'worker');
  const branchName = 'oaiswarm/wave/worker';
  const legacy = { ...params, dataDir, worktreePath, branchName };
  git(repoDir, 'worktree', 'add', '-b', branchName, worktreePath, 'HEAD');
  const current = createWorkerWorktree({ ...params, dataDir });
  assert.equal(current.branchName, 'agy-codex-swarms/wave/worker');
  assert.throws(() => createWorkerWorktree({ ...params, dataDir, branchName: 'oaiswarm/wave/new' }), /must start/);

  const reset = resetWorktreeToHead(legacy);
  assert.ok(reset.ok, reset.summary);
  writeFileSync(join(worktreePath, 'legacy.txt'), 'retained');
  assert.deepEqual(getWorktreeDiff(repoDir, worktreePath, branchName).changedFiles, ['legacy.txt']);
  const sync = syncWorkerWorktree(legacy);
  assert.ok(sync.ok, sync.summary);
  assert.equal(git(worktreePath, 'log', '-1', '--format=%s'), 'agy-codex-swarms(worker): checkpoint before sync');
  const merge = mergeWorkerWorktree(legacy);
  assert.ok(merge.ok, merge.summary);
  assert.equal(git(repoDir, 'log', '-1', '--format=%s'), 'Merge agy-codex-swarms worker worker (' + branchName + ')');
  assert.equal(readFileSync(join(repoDir, 'legacy.txt'), 'utf8'), 'retained');

  const unregistered = join(dirname(worktreePath), 'personal');
  mkdirSync(unregistered);
  writeFileSync(join(unregistered, 'keep'), 'safe');
  assert.equal(removeWorkerWorktree(repoDir, unregistered, 'oaiswarm/wave/personal', true, { dataDir }).removed, false);
  assert.equal(readFileSync(join(unregistered, 'keep'), 'utf8'), 'safe');
  const removed = await removeWorkerWorktreeAsync(repoDir, worktreePath, branchName, false, { dataDir });
  assert.ok(removed.removed, removed.note);
  assert.equal(existsSync(worktreePath), false);
  assert.equal(git(repoDir, 'branch', '--list', branchName), '');
  assert.equal(git(current.worktreePath, 'branch', '--show-current'), current.branchName);
});

test('respawn allocates fresh directory and branch generations, preserving retained edits and branches', async t => {
  const { repoDir, params } = fixture(t);
  assert.throws(() => createWorkerWorktree({ ...params, workerName: '   ' }), /Invalid/);
  const original = createWorkerWorktree(params);
  const keep = join(original.worktreePath, 'uncommitted');
  writeFileSync(keep, 'retained');
  git(repoDir, 'branch', original.branchName + '-g2');
  const [third, fourth] = await Promise.all([createWorkerWorktreeAsync(params), createWorkerWorktreeAsync(params)]);
  const fifth = createWorkerWorktree({ ...params, allowPreclean: false });
  for (const [index, wt] of [third, fourth, fifth].sort((a, b) => a.worktreePath.localeCompare(b.worktreePath)).entries()) {
    const suffix = '-g' + (index + 3);
    assert.equal(wt.worktreePath, original.worktreePath + suffix);
    assert.equal(wt.branchName, original.branchName + suffix);
  }
  assert.equal(readFileSync(keep, 'utf8'), 'retained');
  assert.ok(git(repoDir, 'show-ref', '--verify', 'refs/heads/' + original.branchName + '-g2'));
  await assert.rejects(createWorkerWorktreeAsync({ ...params, branchName: original.branchName }), /already exists/);
  const teamName = createWorkerWorktree({ ...params, workerName: 'team-blue' });
  assert.equal(teamName.branchName, 'agy-codex-swarms/wave/worker-team-blue');
});

test('deferred cleanup respects cancellation, keeps .git until last, and never reaps a replacement', t => {
  const { repoDir, params, dataDir } = fixture(t);
  const wt = createWorkerWorktree(params);
  const locked = join(wt.worktreePath, 'nested', 'locked');
  mkdirSync(dirname(locked));
  writeFileSync(locked, 'retained');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const original = fs.unlinkSync;
  const hook = t.mock.method(fs, 'unlinkSync', (path: fs.PathLike) => {
    if (String(path).endsWith(relative(wt.worktreePath, locked))) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
    original(path);
  });
  syncBuiltinESMExports();
  try {
    const remove = () => removeWorkerWorktree(repoDir, wt.worktreePath, wt.branchName, true, { dataDir });
    assert.equal(remove().deferred, true);
    assert.ok(existsSync(join(wt.worktreePath, '.git')));
    assert.ok(git(repoDir, 'show-ref', '--verify', 'refs/heads/' + wt.branchName));
    cancelDeferredCleanup(wt.worktreePath);
    hook.mock.mockImplementation(original);
    t.mock.timers.tick(16000);
    assert.equal(readFileSync(locked, 'utf8'), 'retained');
    hook.mock.mockImplementation(() => { throw new Error('EBUSY'); });
    assert.equal(remove().deferred, true);
    hook.mock.mockImplementation(original);
    t.mock.timers.tick(4000);
    assert.equal(existsSync(wt.worktreePath), false);
    mkdirSync(wt.worktreePath, { recursive: true });
    const fresh = join(wt.worktreePath, 'replacement');
    writeFileSync(fresh, 'fresh');
    t.mock.timers.tick(12000);
    assert.equal(readFileSync(fresh, 'utf8'), 'fresh');
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
    cancelDeferredCleanup(wt.worktreePath);
  }
});

test('merge refuses a pre-existing workspace merge before checkpointing or aborting', t => {
  const { repoDir, params } = fixture(t);
  const wt = createWorkerWorktree(params);
  const workerHead = git(wt.worktreePath, 'rev-parse', 'HEAD');
  writeFileSync(join(wt.worktreePath, 'uncommitted'), 'worker edit');
  git(repoDir, 'checkout', '-b', 'user-branch');
  writeFileSync(join(repoDir, 'user-file'), 'merge in progress');
  git(repoDir, 'add', 'user-file');
  git(repoDir, 'commit', '-m', 'user commit');
  git(repoDir, 'checkout', 'main');
  git(repoDir, 'merge', '--no-ff', '--no-commit', 'user-branch');
  const mergeHead = git(repoDir, 'rev-parse', 'MERGE_HEAD');
  const result = mergeWorkerWorktree({ ...wt, workspaceDir: repoDir, workerName: 'worker' });
  assert.equal(result.ok, false);
  assert.match(result.summary, /MERGE_HEAD/);
  assert.equal(git(repoDir, 'rev-parse', 'MERGE_HEAD'), mergeHead);
  assert.equal(readFileSync(join(repoDir, 'user-file'), 'utf8'), 'merge in progress');
  assert.equal(git(wt.worktreePath, 'rev-parse', 'HEAD'), workerHead);
  assert.equal(git(wt.worktreePath, 'diff', '--cached', '--name-only'), '');
});

test('merge wave checks ownership before checkpoints and ignores a tag sharing the branch name', t => {
  const { repoDir, params } = fixture(t);
  const wt = createWorkerWorktree(params);
  const original = git(wt.worktreePath, 'rev-parse', 'HEAD');
  git(repoDir, 'tag', wt.branchName, original);
  writeFileSync(join(wt.worktreePath, 'outside.txt'), 'new content');
  const item = { ...wt, workerName: 'worker', ownedFiles: ['docs/**'], ownershipMode: 'block' as const };
  const blocked = mergeManyWorktrees({ workspaceDir: repoDir, items: [item] });
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.ownershipViolations, [{ worker: 'worker', files: ['outside.txt'] }]);
  assert.equal(git(wt.worktreePath, 'rev-parse', 'HEAD'), original);
  assert.equal(git(wt.worktreePath, 'diff', '--cached', '--name-only'), '');
  const merged = mergeManyWorktrees({ workspaceDir: repoDir, items: [{ ...item, ownedFiles: ['outside.txt'] }] });
  assert.equal(merged.ok, true, JSON.stringify(merged.conflicts));
  assert.equal(readFileSync(join(repoDir, 'outside.txt'), 'utf8'), 'new content');
});

test('sync and merge skip bridge paths and refuse mismatched checkouts or operations', t => {
  const { root, repoDir, params } = fixture(t);
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  mkdirSync(join(repoDir, 'cache'));
  writeFileSync(join(repoDir, 'cache', 'payload'), 'shared cache');
  const wt = createWorkerWorktree({ ...params, shareDeps: 'junction', sharePaths: ['cache'] });
  assert.ok(wt.bridgedPaths?.includes('cache'));
  const input = { ...wt, workspaceDir: repoDir, workerName: 'worker' };
  const file = join(wt.worktreePath, 'worker.txt');
  writeFileSync(file, 'first');
  assert.equal(mergeWorkerWorktree({ ...input, worktreePath: repoDir }).ok, false);
  assert.equal(syncWorkerWorktree({ ...input, branchName: 'main' }).ok, false);
  const marker = join(git(wt.worktreePath, 'rev-parse', '--absolute-git-dir'), 'CHERRY_PICK_HEAD');
  writeFileSync(marker, git(wt.worktreePath, 'rev-parse', 'HEAD') + '\n');
  assert.equal(syncWorkerWorktree(input).ok, false);
  assert.ok(existsSync(marker));
  unlinkSync(marker);
  const sync = syncWorkerWorktree({ ...input, mode: 'rebase' });
  assert.ok(sync.ok, sync.summary);
  assert.equal(sync.autoCommitted, true);
  assert.equal(git(wt.worktreePath, 'ls-files', 'cache', 'node_modules'), '');
  writeFileSync(file, 'second');
  const merge = mergeWorkerWorktree(input);
  assert.ok(merge.ok, merge.summary);
  assert.equal(readFileSync(join(repoDir, 'worker.txt'), 'utf8'), 'second');
  assert.equal(git(repoDir, 'ls-files', 'cache', 'node_modules'), '');
  assert.equal(readFileSync(join(repoDir, 'cache', 'payload'), 'utf8'), 'shared cache');
});

test('preserveUncommitted merges disjoint edits without a checkpoint and refuses overlap or staged work', t => {
  const { repoDir, params } = fixture(t);
  const wt = createWorkerWorktree(params);
  const input = { ...params, ...wt, preserveUncommitted: true };
  const dirty = 'packages/renderer/src/index.ts';
  const incoming = 'packages/standalone/src/index.ts';
  const scratch = join(wt.worktreePath, 'new.txt');
  writeFileSync(join(wt.worktreePath, dirty), 'worker WIP\n');
  writeFileSync(scratch, 'unsaved draft');
  const before = git(wt.worktreePath, 'status', '--porcelain');
  writeFileSync(join(repoDir, incoming), 'main update\n');
  git(repoDir, 'commit', '-am', 'disjoint update');
  const synced = syncWorkerWorktree(input);
  assert.ok(synced.ok, synced.summary);
  assert.equal(synced.autoCommitted, false);
  assert.equal(git(wt.worktreePath, 'rev-parse', 'HEAD'), git(repoDir, 'rev-parse', 'HEAD'));
  assert.equal(git(wt.worktreePath, 'status', '--porcelain'), before);
  assert.equal(readFileSync(join(wt.worktreePath, incoming), 'utf8'), 'main update\n');
  assert.equal(readFileSync(join(wt.worktreePath, dirty), 'utf8'), 'worker WIP\n');
  assert.equal(readFileSync(scratch, 'utf8'), 'unsaved draft');

  git(wt.worktreePath, 'add', 'new.txt');
  const staged = syncWorkerWorktree(input);
  assert.equal(staged.ok, false);
  assert.equal(staged.autoCommitted, false);
  assert.deepEqual(staged.conflicts, ['new.txt']);
  assert.equal(git(wt.worktreePath, 'diff', '--cached', '--name-only'), 'new.txt');
  git(wt.worktreePath, 'restore', '--staged', 'new.txt');
  const head = git(wt.worktreePath, 'rev-parse', 'HEAD');
  writeFileSync(join(repoDir, dirty), 'overlap\n');
  git(repoDir, 'commit', '-am', 'overlap');
  const refused = syncWorkerWorktree(input);
  assert.equal(refused.ok, false);
  assert.equal(refused.autoCommitted, false);
  assert.deepEqual(refused.conflicts, [dirty]);
  assert.equal(git(wt.worktreePath, 'rev-parse', 'HEAD'), head);
  assert.equal(git(wt.worktreePath, 'status', '--porcelain'), before);
  assert.equal(readFileSync(join(wt.worktreePath, dirty), 'utf8'), 'worker WIP\n');
});

test('dirty merge aborts its own conflicts and preserves an existing MERGE_HEAD and unrelated edits', t => {
  const { repoDir, params } = fixture(t);
  const wt = createWorkerWorktree(params);
  const file = 'packages/renderer/src/index.ts';
  const local = join(wt.worktreePath, 'packages/standalone/src/index.ts');
  for (const repo of [repoDir, wt.worktreePath]) {
    writeFileSync(join(repo, file), repo + '\n');
    git(repo, 'commit', '-am', 'diverge');
  }
  writeFileSync(local, 'worker-only edit');
  const input = { ...params, ...wt, preserveUncommitted: true };
  const marker = join(git(wt.worktreePath, 'rev-parse', '--absolute-git-dir'), 'MERGE_HEAD');
  const main = git(repoDir, 'rev-parse', 'HEAD');
  writeFileSync(marker, main + '\n');
  assert.equal(syncWorkerWorktree(input).ok, false);
  assert.equal(readFileSync(marker, 'utf8'), main + '\n');
  unlinkSync(marker);
  const result = syncWorkerWorktree(input);
  assert.equal(result.ok, false);
  assert.deepEqual(result.conflicts, [file]);
  assert.equal(existsSync(marker), false);
  assert.equal(git(wt.worktreePath, 'ls-files', '-u'), '');
  assert.equal(readFileSync(local, 'utf8'), 'worker-only edit');
  assert.equal(readFileSync(join(wt.worktreePath, file), 'utf8'), wt.worktreePath + '\n');
});

test('default sync checkpoints bypass pre-commit hooks and signing', t => {
  const { repoDir, params } = fixture(t);
  const wt = createWorkerWorktree(params);
  const hooks = join(repoDir, '.git/hooks');
  mkdirSync(hooks, { recursive: true });
  writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  git(repoDir, 'config', 'core.hooksPath', hooks);
  git(repoDir, 'config', 'commit.gpgsign', 'true');
  git(repoDir, 'config', 'gpg.program', 'no-such-signing-program');
  writeFileSync(join(wt.worktreePath, 'new.txt'), 'checkpoint');
  const result = syncWorkerWorktree({ ...params, ...wt });
  assert.ok(result.ok, result.summary);
  assert.equal(result.autoCommitted, true);
  assert.equal(git(wt.worktreePath, 'show', 'HEAD:new.txt'), 'checkpoint');
});

function workerPair(t: TestContext) {
  const { root, repoDir, params, sentinels } = fixture(t);
  const source = createWorkerWorktree({ ...params, workerName: 'source' });
  const target = createWorkerWorktree({ ...params, workerName: 'target' });
  const input = {
    workspaceDir: repoDir,
    sourceWorkerName: 'source', sourceBranchName: source.branchName, sourceWorktreePath: source.worktreePath,
    targetWorkerName: 'target', targetBranchName: target.branchName, targetWorktreePath: target.worktreePath,
  };
  return { root, repoDir, input, src: source.worktreePath, dst: target.worktreePath, sentinels };
}

test('worker sync shares selected committed, staged, dirty and untracked files without modifying source or main', t => {
  const { repoDir, src, dst, input, sentinels } = workerPair(t);
  const tracked = 'packages/renderer/src/index.ts';
  const binary = 'tracked.bin';
  const fresh = 'notes/new [1].bin';
  const bytes = Buffer.from([0, 1, 2, 255, 31, 13, 10]);
  const text = 'worker WIP  \nno final newline  ';
  writeFileSync(join(src, binary), bytes);
  git(src, 'add', binary);
  git(src, 'commit', '-m', 'source binary');
  writeFileSync(join(src, tracked), 'staged content');
  git(src, 'add', tracked);
  writeFileSync(join(src, tracked), text);
  mkdirSync(join(src, 'notes'));
  writeFileSync(join(src, fresh), bytes);
  writeFileSync(join(src, 'private'), 'do not copy');
  writeFileSync(join(dst, 'other.txt'), 'target local');
  const snapshot = (repo: string) => [
    git(repo, 'rev-parse', 'HEAD'), git(repo, '--no-optional-locks', 'status', '--porcelain', '-uall'),
    git(repo, 'diff', '--binary', 'HEAD'), git(repo, 'diff', '--binary', '--cached'),
    readFileSync(join(git(repo, 'rev-parse', '--absolute-git-dir'), 'index')),
  ];
  const before = [snapshot(src), snapshot(repoDir)];
  const targetHead = git(dst, 'rev-parse', 'HEAD');
  const result = syncWorktreeFromWorker({ ...input, files: [tracked, binary, fresh] });
  assert.ok(result.ok, result.summary);
  assert.equal(result.sourceWorker, 'source');
  assert.equal(result.targetWorker, 'target');
  assert.deepEqual(result.appliedFiles.sort(), [tracked, binary, fresh].sort());
  assert.equal(readFileSync(join(dst, tracked), 'utf8'), text);
  assert.deepEqual(readFileSync(join(dst, binary)), bytes);
  assert.deepEqual(readFileSync(join(dst, fresh)), bytes);
  assert.equal(existsSync(join(dst, 'private')), false);
  assert.equal(readFileSync(join(dst, 'other.txt'), 'utf8'), 'target local');
  assert.equal(git(dst, 'rev-parse', 'HEAD'), targetHead);
  assert.equal(git(dst, 'diff', '--cached', '--name-only'), '');
  assert.deepEqual([snapshot(src), snapshot(repoDir)], before);
  assert.deepEqual(readFileSync(join(src, fresh)), bytes);
  assert.equal(existsSync(join(repoDir, fresh)), false);
  assertSentinelsIntact(sentinels);
});

test('worker sync checks dirty overlaps, patch applicability and Git state before any target writes', t => {
  const { repoDir, src, dst, input } = workerPair(t);
  const file = 'packages/renderer/src/index.ts';
  writeFileSync(join(src, file), 'from source');
  writeFileSync(join(src, 'new.txt'), 'source only');
  writeFileSync(join(dst, file), 'local edits');
  const conflict = syncWorktreeFromWorker(input);
  assert.equal(conflict.ok, false);
  assert.deepEqual(conflict.conflicts, [file]);
  assert.deepEqual(conflict.appliedFiles, []);
  assert.equal(readFileSync(join(dst, file), 'utf8'), 'local edits');
  assert.equal(existsSync(join(dst, 'new.txt')), false);
  git(dst, 'commit', '-am', 'divergent target');
  const rejected = syncWorktreeFromWorker(input);
  assert.equal(rejected.ok, false);
  assert.match(rejected.summary, /patch check failed/i);
  assert.equal(readFileSync(join(dst, file), 'utf8'), 'local edits');
  assert.equal(existsSync(join(dst, 'new.txt')), false);
  for (const repo of [src, dst]) {
    const marker = join(git(repo, 'rev-parse', '--absolute-git-dir'), 'CHERRY_PICK_HEAD');
    writeFileSync(marker, git(repo, 'rev-parse', 'HEAD') + '\n');
    const op = syncWorktreeFromWorker({ ...input, files: ['new.txt'], force: true });
    assert.equal(op.ok, false);
    assert.match(op.summary, /CHERRY_PICK_HEAD/);
    assert.ok(existsSync(marker));
    unlinkSync(marker);
  }
  assert.equal(syncWorktreeFromWorker({ ...input, sourceBranchName: 'other' }).ok, false);
  assert.equal(syncWorktreeFromWorker({ ...input, targetWorktreePath: repoDir, targetBranchName: 'main' }).ok, false);
  assert.equal(syncWorktreeFromWorker({ ...input, files: ['../new.txt'] }).ok, false);
  assert.equal(existsSync(join(dst, 'new.txt')), false);
  writeFileSync(join(dst, 'new.txt'), 'existing');
  const onlyNew = { ...input, files: ['new.txt'] };
  assert.deepEqual(syncWorktreeFromWorker(onlyNew).conflicts, ['new.txt']);
  assert.ok(syncWorktreeFromWorker({ ...onlyNew, force: true }).ok);
  assert.equal(readFileSync(join(dst, 'new.txt'), 'utf8'), 'source only');
  // Even if the workspace switches branches, a linked checkout of main is protected.
  git(repoDir, 'switch', '-c', 'integration');
  git(dst, 'switch', 'main');
  const onMain = syncWorktreeFromWorker({ ...input, targetBranchName: 'main', files: [file], force: true });
  assert.equal(onMain.ok, false);
  assert.equal(readFileSync(join(dst, file), 'utf8'), 'export const r = 1;\n');
});

test('worker sync refuses ignored replacements for tracked modifications and deletions, including forced sync', t => {
  const { src, dst, input, sentinels } = workerPair(t);
  const file = 'packages/renderer/src/index.ts';
  const old = readFileSync(join(dst, file));
  git(dst, 'rm', '--', file);
  fs.appendFileSync(join(dst, '.gitignore'), '/' + file + '\n');
  git(dst, 'commit', '-am', 'drop and ignore local generated file');
  mkdirSync(dirname(join(dst, file)), { recursive: true });
  writeFileSync(join(dst, file), old);
  assert.equal(git(dst, 'status', '--porcelain'), '');
  writeFileSync(join(src, 'extra.txt'), 'no partial copy');
  writeFileSync(join(src, file), 'incoming edit');
  for (const force of [false, true]) {
    if (force) unlinkSync(join(src, file));
    const res = syncWorktreeFromWorker({ ...input, force });
    assert.equal(res.ok, false);
    assert.deepEqual(res.conflicts, [file]);
    assert.deepEqual(res.appliedFiles, []);
    assert.deepEqual(readFileSync(join(dst, file)), old);
    assert.equal(existsSync(join(dst, 'extra.txt')), false);
  }
  assertSentinelsIntact(sentinels);
});

test('a locked untracked source fails before applying the tracked patch or any untracked file', t => {
  const { src, dst, input } = workerPair(t);
  const file = 'packages/renderer/src/index.ts';
  const old = readFileSync(join(dst, file));
  writeFileSync(join(src, file), 'incoming edit');
  writeFileSync(join(src, 'a.txt'), 'readable');
  const locked = join(src, 'b.txt');
  writeFileSync(locked, 'locked');
  const read = fs.readFileSync;
  const hook = t.mock.method(fs, 'readFileSync', ((...args: Parameters<typeof read>) => {
    if (args[0] === locked) throw Object.assign(new Error('Source locked'), { code: 'EBUSY' });
    return read(...args);
  }) as typeof read);
  syncBuiltinESMExports();
  try {
    const res = syncWorktreeFromWorker(input);
    assert.equal(res.ok, false);
    assert.match(res.summary, /Source locked/);
    assert.deepEqual(res.appliedFiles, []);
    assert.deepEqual(readFileSync(join(dst, file)), old);
    assert.equal(git(dst, 'status', '--porcelain'), '');
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('worker sync skips source junctions and refuses target junctions and hardlinks even when forced', t => {
  const { root, repoDir, src, dst, input, sentinels } = workerPair(t);
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  createJunction(join(repoDir, 'packages/avatar'), join(src, 'alias'));
  const file = 'packages/renderer/src/index.ts';
  writeFileSync(join(src, file), 'from worker');
  mkdirSync(join(src, 'outside'));
  writeFileSync(join(src, 'outside/mesh.ts'), 'must not reach parent');
  createJunction(join(repoDir, 'packages/avatar/src'), join(dst, 'outside'));
  const before = readFileSync(join(dst, file));
  const blocked = syncWorktreeFromWorker({ ...input, force: true });
  assert.equal(blocked.ok, false);
  assert.deepEqual(blocked.appliedFiles, []);
  assert.deepEqual(readFileSync(join(dst, file)), before);
  unlinkSync(join(dst, 'outside'));
  mkdirSync(join(dst, 'outside'));
  fs.linkSync(sentinels.avatar, join(dst, 'outside/mesh.ts'));
  assert.equal(syncWorktreeFromWorker({ ...input, force: true }).ok, false);
  assert.deepEqual(readFileSync(join(dst, file)), before);
  unlinkSync(join(dst, 'outside/mesh.ts'));
  const copied = syncWorktreeFromWorker(input);
  assert.ok(copied.ok, copied.summary);
  assert.equal(existsSync(join(dst, 'alias')), false);
  assertSentinelsIntact(sentinels);
});

test('prune dry run and scoped deletion protect descendants, workspace roots and locked worktrees', t => {
  const { repoDir, dataDir, params } = fixture(t);
  const locked = createWorkerWorktree(params);
  git(repoDir, 'worktree', 'lock', '--reason', 'keep this checkout', locked.worktreePath);
  const stale = createWorkerWorktree({ ...params, workerName: 'stale' });
  const root = join(dataDir, 'worktrees');
  const merge = join(root, '_merge-x', 'active');
  const other = join(root, 'other', 'worker');
  const temp = join(root, '_merge-unrelated');
  const active = join(root, 'wave', 'active', 'cwd');
  const protectedPath = join(root, 'wave', 'retained', 'subdir');
  const workspace = join(root, 'wave', 'container', 'workspace');
  const keep = [active, protectedPath, workspace, merge, other, temp];
  for (const dir of keep) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'sentinel'), 'keep ' + dir);
  }
  const input = {
    dataDir, workspaceDirs: [repoDir, workspace], activeWorktreePaths: [merge, active],
    protectedPaths: [protectedPath], forceDeleteBranches: true,
  };
  const scoped = { ...input, swarmId: 'wave' };
  const bytes = directoryBytes(stale.worktreePath);
  const dry = pruneWorktrees({ ...scoped, dryRun: true });
  assert.equal(dry.dryRun, true);
  assert.deepEqual(dry.candidates, [stale.worktreePath]);
  assert.equal(dry.removedCount, 0);
  assert.equal(dry.freedBytes, bytes);
  assert.equal(dry.prunedGitWorktrees, false);
  assert.ok(existsSync(stale.worktreePath));
  assert.ok(git(repoDir, 'show-ref', '--verify', 'refs/heads/' + stale.branchName));
  const pruned = pruneWorktrees(scoped);
  assert.equal(pruned.removedCount, 1);
  assert.equal(pruned.freedBytes, bytes);
  assert.equal(existsSync(stale.worktreePath), false);
  assert.equal(git(repoDir, 'branch', '--list', stale.branchName), '');
  assert.ok(existsSync(locked.worktreePath));
  assert.ok(git(repoDir, 'show-ref', '--verify', 'refs/heads/' + locked.branchName));
  for (const dir of keep) assert.equal(readFileSync(join(dir, 'sentinel'), 'utf8'), 'keep ' + dir);
  const global = pruneWorktrees(input);
  assert.equal(global.removedCount, 2);
  for (const dir of [merge, active, protectedPath, workspace]) {
    assert.equal(readFileSync(join(dir, 'sentinel'), 'utf8'), 'keep ' + dir);
  }
  assert.ok(existsSync(locked.worktreePath));
});

test('quarantine and in-place removal stop when a listed directory changes into a junction in either pass', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-quarantine-'));
  t.after(() => safeRemoveDirectoryTree(root));
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  const external = join(root, 'parent');
  mkdirSync(external);
  writeFileSync(join(external, 'file.ts'), 'parent sentinel');
  const read = fs.readdirSync;
  const rename = fs.renameSync;
  for (const busy of [false, true]) {
    for (const pass of [1, 2]) {
      const tree = join(root, 'worker-' + pass + '-' + busy);
      const inside = join('node_modules', '@scope');
      const scope = join(tree, inside);
      mkdirSync(scope, { recursive: true });
      writeFileSync(join(scope, 'file.ts'), 'worker sentinel');
      let listed = 0;
      let active = '';
      const busyHook = t.mock.method(fs, 'renameSync', (src: fs.PathLike, dst: fs.PathLike) => {
        if (busy && src === tree) throw Object.assign(new Error('Busy'), { code: 'EBUSY' });
        rename(src, dst);
      });
      const hook = t.mock.method(fs, 'readdirSync', ((...args: Parameters<typeof read>) => {
        const entries = read(...args);
        const dir = String(args[0]);
        if (dir.endsWith(inside) && ++listed === pass) {
          active = dirname(dirname(dir));
          assert.equal(dirname(active), root);
          rename(dir, join(active, 'kept'));
          createJunction(external, dir);
        }
        return entries;
      }) as typeof read);
      syncBuiltinESMExports();
      try {
        assert.throws(() => safeRemoveDirectoryTree(tree), ReparsePointCleanupError);
        if (busy) assert.equal(active, tree);
        else assert.match(basename(active), /^\.agy-codex-swarms-rm-/);
        assert.equal(readFileSync(join(external, 'file.ts'), 'utf8'), 'parent sentinel');
        assert.equal(readFileSync(join(tree, 'kept/file.ts'), 'utf8'), 'worker sentinel');
        assert.ok(lstatSync(scope).isSymbolicLink());
      } finally {
        hook.mock.restore();
        busyHook.mock.restore();
        syncBuiltinESMExports();
      }
      safeRemoveDirectoryTree(tree);
      assert.equal(readFileSync(join(external, 'file.ts'), 'utf8'), 'parent sentinel');
    }
  }
  assert.deepEqual(fs.readdirSync(root), ['parent']);
});

test('an old-name replacement survives while removal operates on the quarantine', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-replacement-'));
  t.after(() => safeRemoveDirectoryTree(root));
  const tree = join(root, 'worker');
  mkdirSync(tree);
  writeFileSync(join(tree, 'file'), 'old');
  const rename = fs.renameSync;
  const hook = t.mock.method(fs, 'renameSync', (from: fs.PathLike, to: fs.PathLike) => {
    rename(from, to);
    if (from === tree) {
      mkdirSync(tree);
      writeFileSync(join(tree, 'file'), 'new');
    }
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => safeRemoveDirectoryTree(tree), /Replacement checkout retained/);
    assert.equal(readFileSync(join(tree, 'file'), 'utf8'), 'new');
    assert.deepEqual(fs.readdirSync(root), ['worker']);
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('volume-mount Dirent and lstat disagreement blocks stripping, recursive deletion and pruning', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-volume-'));
  t.after(() => safeRemoveDirectoryTree(root));
  const bucket = join(root, 'worktrees', 'wave');
  const worker = join(bucket, 'worker');
  const mount = join(worker, 'mount');
  mkdirSync(mount, { recursive: true });
  writeFileSync(join(mount, 'keep'), 'volume data');
  // Reproduce the libuv Volume{GUID} signature without mounting a real volume.
  let simulatedMount = mount;
  const original = fs.readdirSync;
  const hook = t.mock.method(fs, 'readdirSync', ((...args: Parameters<typeof original>) => {
    const entries = original(...args);
    for (const entry of entries) {
      if (typeof entry === 'object' && 'name' in entry && String(entry.name) === basename(simulatedMount)) {
        entry.isSymbolicLink = () => true;
      }
    }
    return entries;
  }) as typeof original);
  syncBuiltinESMExports();
  try {
    assert.throws(() => stripWorktreeReparsePoints(worker), ReparsePointCleanupError);
    assert.throws(() => safeRemoveDirectoryTree(worker), ReparsePointCleanupError);
    for (simulatedMount of [mount, worker, bucket]) {
      const result = pruneWorktrees({ dataDir: root, workspaceDirs: [], activeWorktreePaths: [] });
      assert.equal(result.removedCount, 0);
      assert.ok(result.stillLocked.length);
      assert.equal(readFileSync(join(mount, 'keep'), 'utf8'), 'volume data');
    }
  } finally {
    hook.mock.restore();
    syncBuiltinESMExports();
  }
});

test('squash conflict resets its own unmerged index and preserves unrelated workspace edits', t => {
  const { repoDir, params, sentinels } = fixture(t);
  const wt = createWorkerWorktree(params);
  const rel = 'packages/renderer/src/index.ts';
  writeFileSync(join(wt.worktreePath, rel), 'worker change\n');
  writeFileSync(join(repoDir, rel), 'main branch change\n');
  git(repoDir, 'add', rel);
  git(repoDir, 'commit', '-m', 'conflicting workspace commit');
  const local = join(repoDir, 'packages', 'standalone', 'src', 'index.ts');
  writeFileSync(local, 'uncommitted local change\n');
  const merge = mergeWorkerWorktree({ ...wt, workspaceDir: repoDir, workerName: 'worker', squash: true });
  assert.equal(merge.ok, false);
  assert.deepEqual(merge.conflicts, [rel]);
  assert.equal(git(repoDir, 'ls-files', '-u'), '');
  assert.equal(readFileSync(join(repoDir, rel), 'utf8'), 'main branch change\n');
  assert.equal(readFileSync(local, 'utf8'), 'uncommitted local change\n');
  assertSentinelsIntact(sentinels);
});

test('source links at node_modules itself or in .pnpm/node_modules cannot enter through sharePaths', t => {
  const { repoDir, params, root } = fixture(t);
  if (!canCreateJunctions(root)) return t.skip('Junctions unavailable');
  const src = join(repoDir, 'packages', 'avatar');
  const alias = join(repoDir, 'source-alias');
  createJunction(src, alias);
  const nm = join(repoDir, 'node_modules');
  createJunction(src, join(nm, '.pnpm', 'node_modules', 'avatar'));
  assert.equal(containsWorkspaceSourceLinks(alias, repoDir), true);
  assert.equal(containsWorkspaceSourceLinks(nm, repoDir), true);
  const wt = createWorkerWorktree({ ...params, shareDeps: 'node_path', sharePaths: ['source-alias', 'node_modules'] });
  assert.equal(wt.bridgedPaths, undefined);
  assert.equal(wt.nodePath, undefined);
});

test('successful removal leaves unrelated offline worktree registrations alone', t => {
  const { repoDir, params, dataDir } = fixture(t);
  const offline = createWorkerWorktree({ ...params, workerName: 'offline' });
  const current = createWorkerWorktree(params);
  // Leave a registered checkout whose directory is unavailable.
  safeRemoveDirectoryTree(offline.worktreePath);
  const removed = removeWorkerWorktree(repoDir, current.worktreePath, current.branchName, true, { dataDir });
  assert.ok(removed.removed, removed.note);
  assert.ok(git(repoDir, 'worktree', 'list', '--porcelain').includes('branch refs/heads/' + offline.branchName));
});
