import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

import { workerEnv } from './runtime-adapter.js';
import type { KilledWorktree } from './board-store.js';
import type { OwnershipMode, ShareDepsMode } from './types.js';

export function normalizeRepoPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
}

// Retry only the most recent wildcard. A globstar consumes complete path
// segments, while a single star consumes characters within one segment.
function matchTokens(
  pattern: string[] | string,
  value: string[] | string,
  wildcard: string,
  matches: (token: string, part: string) => boolean,
): boolean {
  let p = 0, i = 0, star = -1, retry = 0;
  while (i < value.length) {
    if (pattern[p] === wildcard) {
      star = p++;
      retry = i;
    } else if (p < pattern.length && matches(pattern[p], value[i])) {
      p++;
      i++;
    } else if (star >= 0) {
      p = star + 1;
      i = ++retry;
    } else return false;
  }
  while (pattern[p] === wildcard) p++;
  return p === pattern.length;
}

export function matchGlob(pattern: string, filePath: string): boolean {
  const glob = normalizeRepoPath(pattern);
  const parts = normalizeRepoPath(filePath).split('/');
  const tokens = (glob.endsWith('/') ? glob + '**' : glob).split('/');
  return matchTokens(tokens, parts, '**', (segment, part) =>
    matchTokens(segment, part, '*', (token, char) => token === '?' || token === char));
}

export function findOutOfScopeFiles(changedFiles: string[], ownedFiles?: string[]): string[] {
  if (!ownedFiles?.length) return [];
  return changedFiles.filter(file => !ownedFiles.some(glob => matchGlob(glob, file)));
}

export function globsOverlap(a: string[], b: string[]): string[] {
  const overlaps = new Set<string>();
  for (const left of a) {
    const x = normalizeRepoPath(left);
    const prefix = x.split(/[?*]/, 1)[0];
    for (const right of b) {
      const y = normalizeRepoPath(right);
      const other = y.split(/[?*]/, 1)[0];
      if (x === y || matchGlob(x, y) || matchGlob(y, x) ||
          ((x.endsWith('*') || y.endsWith('*')) && (prefix.startsWith(other) || other.startsWith(prefix)))) {
        overlaps.add(left + ' <-> ' + right);
      }
    }
  }
  return [...overlaps];
}

const execFileAsync = promisify(execFile);

export interface WorktreeInfo {
  worktreePath: string;
  branchName: string;
  baseRef: string;
  depsBridged?: ShareDepsMode;
  nodePath?: string;
  bridgedPaths?: string[];
}

export interface WorktreeDiffResult {
  branchName: string | null;
  worktreePath: string;
  statusShort: string;
  stat: string;
  diff: string;
  changedFiles: string[];
  outOfScopeFiles?: string[];
  commitCountAhead: number;
}

export interface WorktreeMergeResult {
  ok: boolean;
  mergedBranch: string;
  baseBranch: string;
  autoCommitted: boolean;
  summary: string;
  conflicts?: string[];
}

export interface WorktreeSyncResult {
  ok: boolean;
  branchName: string;
  baseBranch: string;
  mode: 'merge' | 'rebase';
  autoCommitted: boolean;
  summary: string;
  conflicts?: string[];
}

export interface WorktreeSyncFromWorkerResult {
  ok: boolean;
  targetWorker: string;
  sourceWorker: string;
  appliedFiles: string[];
  conflicts?: string[];
  summary: string;
}

const DIFF_CACHE_TTL_MS = 3000;
const diffCache = new Map<string, { at: number; result: WorktreeDiffResult }>();

export function invalidateWorktreeDiffCache(worktreePath?: string): void {
  if (!worktreePath) {
    diffCache.clear();
    return;
  }
  for (const key of diffCache.keys()) {
    if (key.startsWith(`${worktreePath}\0`)) diffCache.delete(key);
  }
}

// Git hooks can pass repository-local settings that override cwd, even for clean/reset.
const gitLocalEnv = new Set([
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_SUPER_PREFIX', 'GIT_INTERNAL_SUPER_PREFIX', 'GIT_SHALLOW_FILE',
  'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG', 'GIT_PREFIX', 'GIT_IMPLICIT_WORK_TREE',
  'GIT_GRAFT_FILE', 'GIT_REPLACE_REF_BASE', 'GIT_NO_REPLACE_OBJECTS', 'GIT_LITERAL_PATHSPECS',
  'GIT_GLOB_PATHSPECS', 'GIT_NOGLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS',
]);

function gitEnv(): NodeJS.ProcessEnv {
  const env = workerEnv();
  for (const key of Object.keys(env)) {
    const name = process.platform === 'win32' ? key.toUpperCase() : key;
    if (gitLocalEnv.has(name) || /^GIT_CONFIG_(KEY|VALUE)_\d+$/.test(name)) delete env[key];
  }
  return env;
}

async function runGitAsync(cwd: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      env: gitEnv(),
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });
    return { ok: true, stdout: String(stdout ?? '').trimEnd(), stderr: '' };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout ?? '').trimEnd(),
      stderr: String(e.stderr ?? e.message ?? '').trimEnd(),
    };
  }
}

function runGit(cwd: string, args: string[], input?: string | Buffer): { ok: boolean; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      env: gitEnv(),
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
      input,
      stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    });
    return { ok: true, stdout: stdout.trimEnd(), stderr: '' };
  } catch (err) {
    const e = err as { stdout?: Buffer | string; stderr?: Buffer | string; message?: string };
    return {
      ok: false,
      stdout: String(e.stdout ?? '').trimEnd(),
      stderr: String(e.stderr ?? e.message ?? '').trimEnd(),
    };
  }
}

export function isGitRepoWithHead(workspaceDir: string): { isRepo: boolean; hasHead: boolean; root?: string; branch?: string } {
  const top = runGit(workspaceDir, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { isRepo: false, hasHead: false };
  const head = runGit(workspaceDir, ['rev-parse', '--verify', 'HEAD']);
  const branch = runGit(workspaceDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return {
    isRepo: true,
    hasHead: head.ok,
    root: top.stdout.trim(),
    branch: branch.ok ? branch.stdout.trim() : undefined,
  };
}

function shortSwarmId(swarmId: string): string {
  return swarmId.replace(/[^A-Za-z0-9_-]/g, '').slice(-8);
}

const BRANCH_PREFIX = 'agy-codex-swarms/';
const LEGACY_BRANCH_PREFIX = 'oaiswarm/';
export const JUNCTION_WORKTREE_LOCK_PREFIX = 'agy-codex-swarms:';
export const JUNCTION_WORKTREE_LOCK_REASON = 'agy-codex-swarms: contains Windows NTFS junctions into main repo - NEVER run git worktree remove; use codex_swarm_worktree cleanup/prune or node dist/server/safe-worktree-rm.mjs';

function isSwarmBranch(branch: string | null, shortSwarm?: string): branch is string {
  const scope = shortSwarm === undefined ? '' : shortSwarm + '/';
  return !!branch && (branch.startsWith(BRANCH_PREFIX + scope) || branch.startsWith(LEGACY_BRANCH_PREFIX + scope));
}

function isQuarantine(path: string): boolean {
  return /^\.(?:agy-codex-swarms|oaiswarm)-rm-/.test(basename(path));
}

function verifyCommitArgs(ref: string): string[] {
  return ['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`];
}

function hasBranch(workspaceDir: string, branchName: string): boolean {
  return runGit(workspaceDir, ['show-ref', '--verify', '--quiet', `refs/heads/${branchName}`]).ok;
}

export function ensureTeamIntegrationBranch(
  workspaceDir: string,
  swarmId: string,
  teamId: string,
  baseRef?: string,
  existingBranch?: string | null,
): string {
  const safeTeam = teamId.replace(/[^A-Za-z0-9_-]/g, '-');
  const suffix = shortSwarmId(swarmId) + '/team-' + safeTeam;
  // A replacement lead must keep the team's recorded integration branch while it still exists.
  if (existingBranch === LEGACY_BRANCH_PREFIX + suffix && hasBranch(workspaceDir, existingBranch)) return existingBranch;
  const branchName = BRANCH_PREFIX + suffix;
  if (hasBranch(workspaceDir, branchName)) return branchName;
  const result = runGit(workspaceDir, ['branch', '--', branchName, baseRef || 'HEAD']);
  if (!result.ok && !hasBranch(workspaceDir, branchName)) {
    throw new Error(`Cannot create team branch ${branchName}: ${result.stderr || result.stdout}`);
  }
  return branchName;
}

export function removeTeamIntegrationBranch(
  workspaceDir: string,
  branchName: string,
  force = false,
): { removed: boolean; note: string } {
  if (!isSwarmBranch(branchName)) {
    return { removed: false, note: 'Refused to delete non-swarm branch ' + branchName };
  }
  const result = runGit(workspaceDir, ['branch', force ? '-D' : '-d', '--', branchName]);
  return {
    removed: result.ok,
    note: result.ok
      ? `Deleted branch ${branchName}`
      : `Kept branch ${branchName} (${result.stderr || 'not fully merged'})`,
  };
}

const MONOREPO_PARENTS = ['packages', 'apps', 'libs', 'services'];
const repoWriteQueues = new Map<string, Promise<void>>();

export function withRepoWriteLock<T>(workspaceDir: string, fn: () => Promise<T>): Promise<T> {
  const key = pathKey(workspaceDir);
  const prev = repoWriteQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const next = new Promise<void>((res) => {
    release = res;
  });
  const chained = prev.then(() => next);
  repoWriteQueues.set(key, chained);
  return prev.then(fn).finally(() => {
    release();
    if (repoWriteQueues.get(key) === chained) repoWriteQueues.delete(key);
  });
}

function junctionManifestPath(worktreePath: string): string {
  return join(dirname(worktreePath), `.${basename(worktreePath)}.junctions.json`);
}

function writeJunctionManifest(worktreePath: string, relPaths: string[], containers: string[]): void {
  const file = junctionManifestPath(worktreePath);
  try {
    // An existing sidecar could be a hardlink or a symlink to someone else's file.
    const owner = directoryIdentity(worktreePath);
    if (owner) writeFileSync(file, JSON.stringify({ owner, paths: [...new Set(relPaths)], containers }), { flag: 'wx' });
  } catch {
    // Staging also inspects links directly when the manifest is absent.
  }
}

interface JunctionManifest {
  owner?: string;
  paths: string[];
  containers: string[];
}

function readJunctionManifest(worktreePath: string, identity = directoryIdentity(worktreePath)): JunctionManifest {
  const file = junctionManifestPath(worktreePath);
  const empty = { paths: [], containers: [] };
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st?.isFile() || st.nlink !== 1 || st.size > 1024 * 1024) return empty;
  try {
    const valid = (list: unknown): list is string[] =>
      Array.isArray(list) && list.every(rel => typeof rel === 'string' && sanitizeShareRelPath(rel) === rel);
    const data = JSON.parse(readFileSync(file, 'utf8'));
    // Legacy arrays remain staging exclusions, never evidence of ownership.
    if (valid(data)) return { paths: data, containers: [] };
    if (identity && data?.owner === identity && valid(data.paths) && valid(data.containers) &&
        data.containers.every((rel: string) => data.paths.some((path: string) =>
          basename(path) === 'node_modules' && (rel === path || rel.startsWith(path + '/'))))) {
      return data;
    }
  } catch {
    // Malformed or unreadable sidecars are never removed.
  }
  return empty;
}

function sanitizeShareRelPath(raw: string): string | null {
  if (isAbsolute(raw) || /^[\\/]/.test(raw)) return null;
  const norm = normalizeRepoPath(raw.trim()).replace(/\/+$/, '');
  if (!norm || norm.includes(':') || norm.split('/').some(s => !s || s === '.' || s === '..' ||
      s.toLowerCase() === '.git' || (process.platform === 'win32' && /[. ]$/.test(s)))) {
    return null;
  }
  return norm;
}

function discoverMonorepoNodeModules(workspaceDir: string, worktreePath: string): string[] {
  const found: string[] = [];
  for (const parent of MONOREPO_PARENTS) {
    const parentAbs = join(workspaceDir, parent);
    const parentStat = lstatSync(parentAbs, { throwIfNoEntry: false });
    if (!parentStat || parentStat.isSymbolicLink() || !parentStat.isDirectory()) continue;
    let entries;
    try {
      entries = readdirSync(parentAbs, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const pkgRel = `${parent}/${entry.name}`;
      const nmRel = `${pkgRel}/node_modules`;
      const nmStat = lstatSync(join(workspaceDir, nmRel), { throwIfNoEntry: false });
      if (
        nmStat &&
        !nmStat.isSymbolicLink() &&
        nmStat.isDirectory() &&
        existsSync(join(worktreePath, pkgRel)) &&
        !pathExistsNoFollow(join(worktreePath, nmRel))
      ) {
        found.push(nmRel);
      }
    }
  }
  return found;
}

function pathExistsNoFollow(targetPath: string): boolean {
  try {
    return Boolean(lstatSync(targetPath, { throwIfNoEntry: false }));
  } catch {
    // If lstat fails with EPERM/EACCES/EBUSY, assume path still exists so cleanup fails closed.
    return true;
  }
}

function normalizeWinLinkTarget(rawTarget: string): string {
  if (process.platform !== 'win32') return rawTarget;
  if (rawTarget.startsWith('\\\\?\\UNC\\')) return '\\\\' + rawTarget.slice(8);
  if (rawTarget.startsWith('\\\\?\\')) return rawTarget.slice(4);
  return rawTarget;
}

function resolveRealPath(current: string): string {
  try {
    return normalizeWinLinkTarget(realpathSync.native(current));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') {
      // Restricted Windows sandboxes deny GetFinalPathNameByHandleW in realpathSync.native;
      // fall back to Node's segment-walking realpathSync which still resolves symlinks/junctions.
      return normalizeWinLinkTarget(realpathSync(current));
    }
    throw error;
  }
}

function canonicalPath(p: string): string {
  // Resolve the nearest existing ancestor too, for missing workers and protected descendants.
  let current = resolve(p);
  while (true) {
    try {
      return resolve(resolveRealPath(current), relative(current, resolve(p)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || dirname(current) === current) throw error;
      current = dirname(current);
    }
  }
}

function atOrBelow(root: string, path: string): boolean {
  const rel = relative(pathKey(root), pathKey(path));
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

// A Windows volume mount may be reported as a link by readdir but as a normal
// directory by lstat. Never discard the Dirent evidence or try to remove it.
function checkReparsePoint(path: string, linkEntry: boolean, linkStat: boolean): void {
  if (linkEntry && !linkStat) {
    throw new ReparsePointCleanupError(path, new Error('Possible mounted volume or changed reparse point'));
  }
}

function assertPlainDirectory(path: string): void {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new ReparsePointCleanupError(path, new Error('Expected a plain directory'));
  }
  if (process.platform === 'win32') {
    const entry = readdirSync(dirname(path), { withFileTypes: true })
      .find(item => item.name.toLowerCase() === basename(path).toLowerCase());
    if (!entry) throw new ReparsePointCleanupError(path, new Error('Cannot verify directory entry'));
    checkReparsePoint(path, entry.isSymbolicLink(), st.isSymbolicLink());
  }
}

function assertPlainAncestors(root: string, target: string): void {
  if (!atOrBelow(root, target) || pathKey(root) === pathKey(target)) {
    throw new Error(`Expected a path strictly inside ${root}: ${target}`);
  }
  let current = root;
  assertPlainDirectory(current);
  for (const segment of relative(root, target).split(sep).slice(0, -1)) {
    current = join(current, segment);
    assertPlainDirectory(current);
  }
}

interface WorktreeSafetyOptions {
  migratedCheckout?: boolean;
  dataDir?: string;
  worktreeRoot?: string | null;
  workspaceDirs?: Iterable<string>;
  protectedPaths?: Iterable<string>;
}

function checkRootDirectory(input: string, dataDir?: string): string {
  if (!input.trim() || !isAbsolute(input) || /[\0\r\n]/.test(input)) {
    throw new Error('Worktree root must be a non-empty absolute path.');
  }
  const root = resolve(input);
  const parts = relative(parse(root).root, root).split(sep);
  if (dirname(root) === root || parts.some(part => part.toLowerCase() === '.git' ||
      (process.platform === 'win32' && (/[. ]$/.test(part) || part.includes(':'))))) {
    throw new Error('Unsafe worktree root (filesystem root, .git or invalid path): ' + root);
  }
  assertPlainDirectory(root);
  if (pathKey(canonicalPath(root)) !== pathKey(root)) {
    throw new Error('Worktree root redirects through a symlink or junction: ' + root);
  }
  if (dataDir !== undefined) {
    const bucket = resolve(dataDir, 'worktrees');
    if (!dataDir.trim() || atOrBelow(bucket, root) || atOrBelow(canonicalPath(bucket), root)) {
      throw new Error('Custom worktree root cannot be the default worktrees directory or inside it.');
    }
  }
  return root;
}

function checkRootWorkspace(root: string, workspaceDir: string, ensureIgnored: boolean): void {
  const workspace = canonicalPath(workspaceDir);
  if (pathKey(parse(root).root) !== pathKey(parse(workspace).root)) {
    throw new Error('Worktree root must be on the same drive as the workspace.');
  }
  if (atOrBelow(root, workspace) || atOrBelow(root, workspaceDir)) {
    throw new Error('Worktree root cannot be the workspace or its ancestor.');
  }
  const gitDir = runGit(workspaceDir, ['rev-parse', '--git-common-dir']);
  if (!gitDir.ok || !gitDir.stdout) throw new Error('Cannot verify Git common directory: ' + gitDir.stderr);
  const common = resolve(workspaceDir, gitDir.stdout);
  if (atOrBelow(canonicalPath(common), root)) throw new Error('Worktree root cannot be inside the Git common directory.');
  if (!atOrBelow(workspace, root)) return;
  assertPlainAncestors(workspace, root);
  const rel = relative(workspace, root).split(sep).join('/');
  // Git's literal pathspec is case sensitive even on case-insensitive NTFS.
  const literal = process.platform === 'win32' ? ':(icase,literal)' : ':(literal)';
  const tracked = runGit(workspaceDir, ['ls-files', '-z', '--', literal + rel]);
  if (!tracked.ok || tracked.stdout) throw new Error('Cannot confirm worktree root is free of tracked files: ' + rel);
  const isIgnored = () => runGit(workspaceDir, ['check-ignore', '-q', '--', rel + '/']).ok;
  if (isIgnored()) return;
  if (!ensureIgnored) throw new Error('Worktree root is not ignored: ' + rel);

  const info = join(common, 'info');
  const exclude = join(info, 'exclude');
  assertPlainDirectory(common);
  assertPlainDirectory(info);
  mkdirSync(info, { recursive: true });
  const st = lstatSync(exclude, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.nlink !== 1)) throw new Error('Unsafe Git info/exclude file.');
  const prefix = runGit(workspaceDir, ['rev-parse', '--show-prefix']);
  if (!prefix.ok) throw new Error('Cannot resolve workspace path in repository.');
  // Anchor to this repository and escape literal Git ignore metacharacters.
  const pattern = '/' + (prefix.stdout + rel).replace(/[\\*?[\]]/g, '\\$&') + '/\n';
  const newline = st?.size && !readFileSync(exclude, 'utf8').endsWith('\n') ? '\n' : '';
  appendFileSync(exclude, newline + pattern, { flag: st ? 'a' : 'ax' });
  if (!isIgnored()) throw new Error('Git cannot ignore the worktree root: ' + rel);
}

export function validateWorktreeRoot(
  worktreeRoot: string, workspaceDir: string, dataDir?: string, ensureIgnored = true,
): string {
  const root = checkRootDirectory(worktreeRoot, dataDir);
  checkRootWorkspace(root, workspaceDir, ensureIgnored);
  return root;
}

export function assertSafeWorktreeTarget(targetPath: string, opts: WorktreeSafetyOptions = {}): void {
  if (!targetPath.trim() || targetPath.trim() === '.' || /(^|[\\/])\.\.([\\/]|$)/.test(targetPath)) {
    throw new Error(`Unsafe worktree path: "${targetPath}"`);
  }
  const target = resolve(targetPath);
  if (target === dirname(target)) throw new Error('Refusing filesystem root as worktree');
  let canonicalRoot: string | undefined;
  const workspaces = [...(opts.workspaceDirs ?? [])];
  if (opts.worktreeRoot != null) {
    canonicalRoot = checkRootDirectory(opts.worktreeRoot, opts.dataDir);
    assertPlainAncestors(canonicalRoot, target);
    for (const workspace of workspaces) checkRootWorkspace(canonicalRoot, workspace, false);
  } else if (opts.dataDir !== undefined) {
    if (!opts.dataDir.trim()) throw new Error('Missing worktree data directory');
    if (opts.migratedCheckout) checkRootDirectory(opts.dataDir);
    const root = resolve(opts.dataDir, 'worktrees');
    canonicalRoot = join(canonicalPath(opts.dataDir), 'worktrees');
    assertPlainAncestors(atOrBelow(root, target) ? root : canonicalRoot, target);
  } else {
    // Legacy callers may omit dataDir. Still reject a redirected worktrees bucket.
    let root = dirname(target);
    while (dirname(root) !== root && basename(root).toLowerCase() !== 'worktrees') root = dirname(root);
    if (dirname(root) !== root) assertPlainAncestors(root, target);
  }
  assertPlainDirectory(target);
  const physical = canonicalPath(target);
  if (canonicalRoot && (!atOrBelow(canonicalRoot, physical) || pathKey(physical) === pathKey(canonicalRoot))) {
    throw new Error(`Worktree escapes ${canonicalRoot}: ${target}`);
  }
  if (physical === dirname(physical)) throw new Error('Refusing filesystem root as worktree');
  for (const paths of [workspaces, opts.protectedPaths]) {
    for (const path of paths ?? []) {
      if (path && (atOrBelow(target, path) || atOrBelow(physical, canonicalPath(path)))) {
        throw new Error(`Refusing worktree ${target} containing protected path ${path}`);
      }
    }
  }
}

function workspaceSourceRelativePath(wsRoot: string, physical: string): string | null {
  if (!atOrBelow(wsRoot, physical)) return null;
  const rel = relative(wsRoot, physical);
  return rel.split(sep).some(part => (process.platform === 'win32' ? part.toLowerCase() : part) === 'node_modules') ? null : rel;
}

// A pnpm dependency can reach another package through several aliases, and
// aliases can be cyclic. Scan each physical dependency directory once and
// propagate unsafe links back to every container that can reach them.
function workspaceLinkContainers(nodeModulesDir: string, workspaceDir: string): Set<string> {
  const root = pathKey(nodeModulesDir);
  const wsRoot = canonicalPath(workspaceDir);
  const parents = new Map<string, string[]>([[root, []]]);
  const pending = [resolve(nodeModulesDir)];
  const unsafe = new Set<string>();
  while (pending.length) {
    const dir = pending.pop()!;
    const key = pathKey(dir);
    try {
      const st = lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) {
        unsafe.add(key);
        continue;
      }
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (!entry.isDirectory() && !entry.isSymbolicLink()) continue;
        const child = join(dir, entry.name);
        try {
          const childStat = lstatSync(child);
          checkReparsePoint(child, entry.isSymbolicLink(), childStat.isSymbolicLink());
          let dep = child;
          if (childStat.isSymbolicLink()) {
            dep = resolveRealPath(child);
            if (workspaceSourceRelativePath(wsRoot, dep) !== null ||
                (!atOrBelow(wsRoot, dep) && lstatSync(dep).isDirectory())) {
              // Don't descend into arbitrary external trees to certify a link.
              unsafe.add(key);
              continue;
            }
            if (!lstatSync(dep).isDirectory()) continue;
          }
          const depKey = pathKey(dep);
          if (!parents.has(depKey)) {
            parents.set(depKey, []);
            pending.push(dep);
          }
          parents.get(depKey)!.push(key);
        } catch {
          unsafe.add(key);
        }
      }
    } catch {
      unsafe.add(key);
    }
  }
  // Iterating a Set also visits parents appended during traversal.
  for (const child of unsafe) for (const parent of parents.get(child) ?? []) unsafe.add(parent);
  return unsafe;
}

/** Check links at the root, in scopes, and in pnpm's workspace dependency directories. */
export function containsWorkspaceSourceLinks(nodeModulesDir: string, workspaceDir: string): boolean {
  try {
    if (basename(nodeModulesDir) === 'node_modules') return workspaceLinkContainers(nodeModulesDir, workspaceDir).size > 0;
    const wsRoot = canonicalPath(workspaceDir);
    const pointsToWorkspaceSource = (linkPath: string): boolean => {
      const target = resolve(dirname(linkPath), normalizeWinLinkTarget(readlinkSync(linkPath)));
      return workspaceSourceRelativePath(wsRoot, canonicalPath(target)) !== null;
    };
    if (lstatSync(nodeModulesDir).isSymbolicLink() && pointsToWorkspaceSource(nodeModulesDir)) return true;
    const pnpm = existsSync(join(workspaceDir, 'pnpm-workspace.yaml'));
    const inspect = (dir: string, depth: number): boolean => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const child = join(dir, entry.name);
        const st = lstatSync(child);
        if (entry.isSymbolicLink() || st.isSymbolicLink()) {
          if (pointsToWorkspaceSource(child)) return true;
        } else if (st.isDirectory() && depth < 3 && (entry.name.startsWith('@') ||
          (pnpm && (entry.name === '.pnpm' || entry.name === 'node_modules')))) {
          if (inspect(child, depth + 1)) return true;
        }
      }
      return false;
    };
    return inspect(nodeModulesDir, 0);
  } catch {
    return true; // An unreadable source cannot be certified safe to share.
  }
}

// Never share a whole node_modules containing workspace package links. Only the
// containers are real directories. Each package gets its own independently
// removable link, with workspace packages resolved in the worker checkout.
function bridgeWorkspaceNodeModules(
  workspaceDir: string, worktreePath: string, relNm: string, bridged: string[], unsafe: Set<string>, containers: string[],
): boolean {
  const src = resolve(workspaceDir, relNm);
  const dst = resolve(worktreePath, relNm);
  const wsRoot = canonicalPath(workspaceDir);
  assertPlainAncestors(worktreePath, dst);
  if (pathExistsNoFollow(dst)) return false;
  assertPlainDirectory(src);
  mkdirSync(dst, { recursive: true });
  assertPlainDirectory(dst);
  bridged.push(relNm); // Exclude even a partially populated bridge from staging.
  containers.push(relNm);

  function populate(from: string, to: string): void {
    assertPlainAncestors(worktreePath, to);
    assertPlainDirectory(to);
    assertPlainDirectory(from);
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const dep = join(from, entry.name);
      const link = join(to, entry.name);
      try {
        const st = lstatSync(dep);
        checkReparsePoint(dep, entry.isSymbolicLink(), st.isSymbolicLink());
        if (st.isDirectory() && !st.isSymbolicLink() && (entry.name.startsWith('@') || unsafe.has(pathKey(dep)))) {
          mkdirSync(link);
          containers.push(relative(worktreePath, link).split(sep).join('/'));
          populate(dep, link);
          continue;
        }
        let target = dep;
        if (st.isSymbolicLink()) {
          const physical = resolveRealPath(dep);
          if (!lstatSync(physical).isDirectory()) continue;
          if (!atOrBelow(wsRoot, physical) || unsafe.has(pathKey(physical))) continue;
          const rel = workspaceSourceRelativePath(wsRoot, physical);
          if (rel !== null) {
            if (!sanitizeShareRelPath(rel)) continue;
            target = resolve(worktreePath, rel);
            assertPlainAncestors(worktreePath, target);
            assertPlainDirectory(target);
            if (!lstatSync(target).isDirectory() || !atOrBelow(canonicalPath(worktreePath), canonicalPath(target))) continue;
          }
        } else if (!st.isDirectory()) continue;
        symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
      } catch {
        // Missing packages, dangling links and unsafe targets stay unavailable.
        // Never fall back to linking the parent workspace package.
      }
    }
  }
  populate(src, dst);
  return true;
}

function bridgeDeps(
  workspaceDir: string,
  worktreePath: string,
  mode: ShareDepsMode = 'junction',
  sharePaths?: string[],
): Pick<WorktreeInfo, 'depsBridged' | 'nodePath' | 'bridgedPaths'> {
  const rootNm = join(workspaceDir, 'node_modules');
  if (mode === 'none') return {};
  const rootLinks = existsSync(rootNm) ? workspaceLinkContainers(rootNm, workspaceDir) : new Set<string>();
  const bridged: string[] = [];
  const containers: string[] = [];
  let depsBridged: ShareDepsMode | undefined;
  const nodePathParts: string[] = [];
  if (existsSync(rootNm) && !rootLinks.size) nodePathParts.push(rootNm);

  const tryJunction = (relPath: string, requireIgnored: boolean, unsafe?: Set<string>): boolean => {
    const cleanRel = sanitizeShareRelPath(relPath);
    if (!cleanRel) return false;
    const src = resolve(workspaceDir, cleanRel);
    const dst = resolve(worktreePath, cleanRel);
    if (relative(resolve(workspaceDir), src).startsWith('..') || relative(resolve(worktreePath), dst).startsWith('..')) {
      return false;
    }
    try {
      assertPlainAncestors(resolve(worktreePath), dst);
      assertPlainAncestors(resolve(workspaceDir), src);
      const srcStat = lstatSync(src, { throwIfNoEntry: false });
      if (!srcStat?.isDirectory() || srcStat.isSymbolicLink() || pathExistsNoFollow(dst)) return false;
      if (requireIgnored) {
        if (!runGit(workspaceDir, ['check-ignore', '-q', '--', cleanRel]).ok) return false;
        if (unsafe?.size) return bridgeWorkspaceNodeModules(workspaceDir, worktreePath, cleanRel, bridged, unsafe, containers);
      } else {
        if (containsWorkspaceSourceLinks(src, workspaceDir)) return false;
        for (const repo of [workspaceDir, worktreePath]) {
          const tracked = runGit(repo, ['--literal-pathspecs', 'ls-files', '-z', '--', cleanRel]);
          if (!tracked.ok || tracked.stdout) return false;
        }
      }
      mkdirSync(dirname(dst), { recursive: true });
      assertPlainAncestors(resolve(worktreePath), dst);
      symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
      bridged.push(cleanRel);
      return true;
    } catch {
      return false;
    }
  };

  if (mode === 'junction') {
    if (existsSync(rootNm) && tryJunction('node_modules', true, rootLinks)) {
      depsBridged = 'junction';
    }
    for (const relNm of discoverMonorepoNodeModules(workspaceDir, worktreePath)) {
      const absNm = resolve(workspaceDir, relNm);
      const unsafe = workspaceLinkContainers(absNm, workspaceDir);
      if (tryJunction(relNm, true, unsafe)) {
        depsBridged = 'junction';
      } else if (!unsafe.size) {
        nodePathParts.push(absNm);
      }
    }
    // Bridge ignored root .venv for Python workspaces if present
    if (existsSync(join(workspaceDir, '.venv')) && !containsWorkspaceSourceLinks(join(workspaceDir, '.venv'), workspaceDir)) {
      tryJunction('.venv', true);
    }
  }

  // Explicit user/coordinator sharePaths (e.g. read-only asset folders, dist caches, .venv)
  if (sharePaths?.length) {
    for (const raw of sharePaths) {
      tryJunction(raw, false);
    }
  }

  if (bridged.length > 0) {
    if (process.platform === 'win32') {
      try {
        const entry = listLinkedWorktrees(workspaceDir).find(w => pathKey(w.path) === pathKey(worktreePath));
        if (!entry || entry.isMain) throw new Error('Cannot identify linked worktree ' + worktreePath);
        if (!entry.locked) {
          const lock = runGit(workspaceDir, ['worktree', 'lock', '--reason', JUNCTION_WORKTREE_LOCK_REASON, worktreePath]);
          if (!lock.ok) throw new Error('Cannot lock junctioned worktree: ' + lock.stderr);
        }
      } catch (error) {
        // Do not hand out an unguarded checkout if Git cannot install the lock.
        stripWorktreeReparsePoints(worktreePath);
        throw error;
      }
    }
    writeJunctionManifest(worktreePath, bridged, containers);
  }

  const nodePath = nodePathParts.length > 0 ? nodePathParts.join(process.platform === 'win32' ? ';' : ':') : undefined;
  return {
    ...(nodePath ? { nodePath } : {}),
    ...(depsBridged ? { depsBridged } : nodePath ? { depsBridged: 'node_path' } : {}),
    ...(bridged.length > 0 ? { bridgedPaths: bridged } : {}),
  };
}

export class ReparsePointCleanupError extends Error {
  readonly code = 'REPARSE_POINT_CLEANUP_FAILED';
  readonly targetPath: string;
  constructor(targetPath: string, cause: unknown) {
    const msg = cause instanceof Error ? cause.message : String(cause);
    super(`Refusing recursive cleanup: failed to strip symlink/junction at "${targetPath}": ${msg}`);
    this.name = 'ReparsePointCleanupError';
    this.targetPath = targetPath;
  }
}

let testReparseUnlinkHook: ((linkPath: string) => void) | null = null;

/** @internal Test-only hook to simulate a symlink/junction unlink failure and verify fail-closed cleanup. */
export function _setReparsePointUnlinkHookForTests(hook: ((linkPath: string) => void) | null): void {
  testReparseUnlinkHook = hook;
}

function removeReparsePoint(linkPath: string, verifyParent?: () => void): void {
  let st;
  try {
    st = lstatSync(linkPath, { throwIfNoEntry: false });
  } catch (err) {
    throw new ReparsePointCleanupError(linkPath, err);
  }
  if (!st) return;
  if (!st.isSymbolicLink()) {
    throw new ReparsePointCleanupError(linkPath, new Error('Path is no longer a symlink/junction'));
  }

  if (testReparseUnlinkHook) {
    try {
      testReparseUnlinkHook(linkPath);
    } catch (err) {
      throw new ReparsePointCleanupError(linkPath, err);
    }
  }

  try {
    verifyParent?.();
    unlinkSync(linkPath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return;
    if (code === 'EPERM' || code === 'EISDIR' || code === 'EACCES') {
      // Re-verify it is STILL a symlink/junction before falling back to rmdirSync
      // (on Windows, RemoveDirectoryW removes a directory junction without touching its target).
      let recheck;
      try {
        recheck = lstatSync(linkPath, { throwIfNoEntry: false });
      } catch (recheckErr) {
        throw new ReparsePointCleanupError(linkPath, recheckErr);
      }
      if (!recheck) return;
      if (!recheck.isSymbolicLink()) {
        throw new ReparsePointCleanupError(linkPath, err);
      }
      try {
        verifyParent?.();
        rmdirSync(linkPath);
      } catch (rmdirErr) {
        if ((rmdirErr as NodeJS.ErrnoException)?.code === 'ENOENT') return;
        throw new ReparsePointCleanupError(linkPath, rmdirErr);
      }
    } else {
      throw new ReparsePointCleanupError(linkPath, err);
    }
  }

  // Confirm the link is genuinely gone before continuing.
  let after;
  try {
    after = lstatSync(linkPath, { throwIfNoEntry: false });
  } catch (err) {
    throw new ReparsePointCleanupError(linkPath, err);
  }
  if (after) {
    throw new ReparsePointCleanupError(linkPath, new Error('Symlink/junction still exists after unlink'));
  }
}

// A leaf lstat does not reveal a redirected ancestor. Keep the original
// directory identities for the entire two-pass walk and recheck the chain
// immediately before descent, unlink, chmod and rmdir (including retries).
function verifyCleanupDirectory(path: string, directories: Map<string, string>): void {
  let current = path;
  do {
    const st = lstatSync(current, { bigint: true, throwIfNoEntry: false });
    if (!st?.isDirectory() || st.isSymbolicLink() || directoryId(st) !== directories.get(current)) {
      throw new ReparsePointCleanupError(current, new Error('Directory changed during cleanup'));
    }
    current = dirname(current);
  } while (directories.has(current));
}

/**
 * Recursively walks `rootPath` using `readdirSync(..., { withFileTypes: true })` + `lstatSync`
 * (never `statSync`), removing every symlink and Windows NTFS directory junction without ever
 * recursing into one.
 *
 * Strictly fails closed: if any directory cannot be inspected or any symlink/junction fails
 * to unlink, throws `ReparsePointCleanupError` so callers abort before any deletion or `git clean`.
 */
export function stripWorktreeReparsePoints(rootPath: string): { removed: number } {
  if (!rootPath.trim() || dirname(resolve(rootPath)) === resolve(rootPath)) {
    throw new Error('Refusing cleanup of an empty path or filesystem root');
  }
  let rootStat;
  try {
    rootStat = lstatSync(rootPath, { throwIfNoEntry: false });
  } catch (err) {
    throw new ReparsePointCleanupError(rootPath, err);
  }
  if (!rootStat) return { removed: 0 };
  if (rootStat.isSymbolicLink()) {
    removeReparsePoint(rootPath);
    return { removed: 1 };
  }
  if (!rootStat.isDirectory()) {
    return { removed: 0 };
  }

  const root = resolve(rootPath);
  return stripTreeLinks(root, root, new Map([[root, directoryIdentity(root)!]]));
}

function stripTreeLinks(rootPath: string, original: string, directories: Map<string, string>): { removed: number } {
  assertPlainDirectory(rootPath);
  let removed = 0;
  const stack: string[] = [rootPath];

  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      verifyCleanupDirectory(dir, directories);
      entries = readdirSync(dir, { withFileTypes: true });
      verifyCleanupDirectory(dir, directories);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw new ReparsePointCleanupError(dir, err);
    }

    for (const entry of entries) {
      const child = join(dir, entry.name);
      let st;
      try {
        st = lstatSync(child, { bigint: true, throwIfNoEntry: false });
      } catch (err) {
        throw new ReparsePointCleanupError(child, err);
      }
      if (!st) continue;

      checkReparsePoint(child, entry.isSymbolicLink(), st.isSymbolicLink());
      if (st.isSymbolicLink()) {
        removeReparsePoint(child, () => verifyCleanupDirectory(dir, directories));
        removed++;
        continue;
      }

      if (st.isDirectory()) {
        directories.set(child, directoryId(st));
        stack.push(child);
      }
    }
  }

  verifyCleanupDirectory(rootPath, directories);
  if (readJunctionManifest(original, directories.get(rootPath)).owner) unlinkSync(junctionManifestPath(original));
  return { removed };
}

function unlinkRegularFile(filePath: string, verifyParent: () => void): void {
  verifyParent();
  try {
    unlinkSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return;
    if (code === 'EPERM' || code === 'EACCES') {
      const st = lstatSync(filePath, { throwIfNoEntry: false });
      if (!st) return;
      if (st.isSymbolicLink()) {
        removeReparsePoint(filePath, verifyParent);
        return;
      }
      if (st.isFile() && st.nlink === 1) {
        verifyParent();
        try {
          chmodSync(filePath, 0o666);
        } catch {
          // Ignore chmod errors and re-attempt unlink below.
        }
      }
      try {
        verifyParent();
        unlinkSync(filePath);
        return;
      } catch (retryErr) {
        if ((retryErr as NodeJS.ErrnoException)?.code === 'ENOENT') return;
        throw retryErr;
      }
    }
    throw err;
  }
}

/**
 * Safely deletes a worktree directory tree without ever invoking `git worktree remove --force`
 * or `rmSync(..., { recursive: true })` and without ever following any symlink or NTFS junction.
 *
 * Pass 1 strips all reparse points fail-closed (aborting before deleting any regular files if
 * any link cannot be unlinked). Pass 2 deletes the remaining files/directories in iterative
 * post-order while still re-checking `lstatSync` on every entry against TOCTOU races.
 */
export function safeRemoveDirectoryTree(rootPath: string): void {
  const original = resolve(rootPath);
  if (!rootPath.trim() || rootPath.trim() === '.' || dirname(original) === original) {
    throw new Error('Refusing cleanup of an empty path or filesystem root');
  }
  const rootStat = lstatSync(original, { bigint: true, throwIfNoEntry: false });
  if (!rootStat) return;
  if (rootStat.isSymbolicLink()) {
    removeReparsePoint(original);
    return;
  }
  if (!rootStat.isDirectory()) throw new Error('Expected a worktree directory');
  assertPlainDirectory(original);
  const identity = directoryId(rootStat);
  const quarantine = join(dirname(original), '.agy-codex-swarms-rm-' + randomUUID());
  let active = original;
  try {
    // Keep writers using the old worktree name away from both removal passes.
    renameSync(original, quarantine);
    active = quarantine;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'EACCES') throw err;
  }
  try {
    const directories = new Map([[active, identity]]);
    stripTreeLinks(active, original, directories);
    removeStrippedTree(active, directories);
  } catch (err) {
    // Keep the original checkout and its Git registration usable on failure.
    // Never replace a new directory created at the old name.
    if (active === quarantine && pathExistsNoFollow(active)) {
      try {
        if (pathExistsNoFollow(original) || directoryIdentity(active) !== identity) throw new Error('Checkout changed');
        renameSync(active, original);
      } catch {
        throw new ReparsePointCleanupError(active, new Error('Retained quarantine after cleanup failed: ' + (err as Error).message));
      }
    }
    throw err;
  }
  if (pathExistsNoFollow(original)) throw new ReparsePointCleanupError(original, new Error('Replacement checkout retained'));
}

function removeStrippedTree(rootPath: string, directories: Map<string, string>): void {
  const stack: Array<{ path: string; visited: boolean }> = [{ path: rootPath, visited: false }];
  while (stack.length > 0) {
    const frame = stack.pop()!;
    const verifyParent = () => verifyCleanupDirectory(dirname(frame.path), directories);
    if (frame.path !== rootPath) verifyParent();
    const st = lstatSync(frame.path, { throwIfNoEntry: false });
    if (!st) continue;
    if (directories.has(frame.path)) verifyCleanupDirectory(frame.path, directories);
    if (st.isSymbolicLink()) {
      removeReparsePoint(frame.path, verifyParent);
      continue;
    }
    if (!st.isDirectory()) {
      unlinkRegularFile(frame.path, verifyParent);
      continue;
    }
    if (frame.visited) {
      try {
        verifyCleanupDirectory(frame.path, directories);
        rmdirSync(frame.path);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
      }
      continue;
    }

    let entries;
    try {
      verifyCleanupDirectory(frame.path, directories);
      entries = readdirSync(frame.path, { withFileTypes: true });
      verifyCleanupDirectory(frame.path, directories);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') continue;
      throw err;
    }

    stack.push({ path: frame.path, visited: true });
    // The stack is LIFO. Process .git only after all siblings and their descendants.
    entries.sort((a, b) => Number(b.name.toLowerCase() === '.git') - Number(a.name.toLowerCase() === '.git'));
    for (const entry of entries) {
      const child = join(frame.path, entry.name);
      const st = lstatSync(child, { throwIfNoEntry: false });
      if (!st) continue;
      checkReparsePoint(child, entry.isSymbolicLink(), st.isSymbolicLink());
      stack.push({ path: child, visited: false });
    }
  }
}

interface CreateWorktreeParams {
  workspaceDir: string;
  dataDir: string;
  worktreeRoot?: string | null;
  swarmId: string;
  workerName: string;
  baseRef?: string;
  branchName?: string;
  shareDeps?: ShareDepsMode;
  sharePaths?: string[];
  allowPreclean?: boolean;
  onCreated?: (info: WorktreeInfo) => void;
}

function prepareWorktree(params: CreateWorktreeParams, refs: ReturnType<typeof runGit>) {
  const { workspaceDir, dataDir, allowPreclean } = params;
  const shortSwarm = shortSwarmId(params.swarmId);
  const safeWorker = params.workerName.replace(/[^A-Za-z0-9_-]/g, '-');
  if (!shortSwarm || !safeWorker || /^-+$/.test(safeWorker)) throw new Error('Invalid swarm or worker name');
  if (!refs.ok) throw new Error(`Cannot inspect existing branches: ${refs.stderr}`);
  const branchKey = (ref: string) => process.platform === 'win32' ? ref.toLowerCase() : ref;
  const existing = new Set(refs.stdout.split(/\r?\n/).map(branchKey));
  const generated = params.branchName === undefined;
  const scope = BRANCH_PREFIX + shortSwarm + '/';
  if (params.branchName !== undefined && !params.branchName.startsWith(scope)) {
    throw new Error('New worktree branches must start with ' + scope);
  }
  const prefix = scope + (safeWorker.startsWith('team-') ? 'worker-' : '');
  const worktreeRoot = params.worktreeRoot == null ? null : validateWorktreeRoot(params.worktreeRoot, workspaceDir, dataDir);
  const base = worktreeRoot ?? resolve(dataDir, 'worktrees');
  const root = join(base, shortSwarm);
  assertPlainAncestors(base, join(root, safeWorker));
  for (let generation = 1; ; generation++) {
    const name = generation === 1 ? safeWorker : `${safeWorker}-g${generation}`;
    const branchName = params.branchName ?? prefix + name;
    const exists = existing.has(branchKey('refs/heads/' + branchName));
    if (exists && !generated) throw new Error(`Branch ${branchName} already exists.`);
    const worktreePath = join(root, name);
    if (allowPreclean !== true && (exists || lstatSync(worktreePath, { throwIfNoEntry: false }) ||
        pathExistsNoFollow(junctionManifestPath(worktreePath)))) continue;
    if (allowPreclean && pathExistsNoFollow(junctionManifestPath(worktreePath)) && !readJunctionManifest(worktreePath).owner) {
      throw new Error('Refusing to replace an unrelated junction manifest.');
    }
    const safety = { dataDir, worktreeRoot, workspaceDirs: [workspaceDir] };
    assertSafeWorktreeTarget(worktreePath, safety);
    mkdirSync(root, { recursive: true });
    cancelDeferredCleanup(worktreePath);
    const preclean = allowPreclean === true && pathExistsNoFollow(worktreePath);
    if (preclean) {
      assertRemovalUnlocked(workspaceDir, worktreePath);
      if (worktreeRoot && !workerCheckoutMatches(workspaceDir, worktreePath, branchName)) {
        throw new Error('Refusing to pre-clean an unidentified directory in a custom worktree root.');
      }
      safeRemoveDirectoryTree(worktreePath);
    }
    return { worktreePath, branchName, preclean, dropBranch: allowPreclean === true && generated && exists };
  }
}

const listBranches = ['for-each-ref', '--format=%(refname)', 'refs/heads/'];

function validateCreate(params: CreateWorktreeParams, top: boolean, head: boolean, base: ReturnType<typeof runGit>) {
  if (!top) throw new Error(`Workspace "${params.workspaceDir}" is not a git repository; cannot create worktree.`);
  if (!head) {
    throw new Error(
      `Workspace "${params.workspaceDir}" has no commits yet (no HEAD). Make an initial commit or use workspace="inherit".`,
    );
  }
  if (!base.ok) throw new Error(`Invalid worktree base ref "${params.baseRef || 'HEAD'}": ${base.stderr}`);
  return base.stdout.trim();
}

export function createWorkerWorktree(params: CreateWorktreeParams): WorktreeInfo {
  const { workspaceDir } = params;
  const repo = isGitRepoWithHead(workspaceDir);
  const baseRef = validateCreate(params, repo.isRepo, repo.hasHead, runGit(workspaceDir, verifyCommitArgs(params.baseRef || 'HEAD')));
  if (params.branchName !== undefined && !runGit(workspaceDir, ['check-ref-format', '--branch', params.branchName]).ok) {
    throw new Error(`Invalid worktree branch "${params.branchName}".`);
  }
  const { branchName, worktreePath, preclean, dropBranch } = prepareWorktree(params, runGit(workspaceDir, listBranches));
  if (preclean) pruneRemovedWorktrees(workspaceDir, [worktreePath]);
  if (dropBranch) removeTeamIntegrationBranch(workspaceDir, branchName, true);
  assertSafeWorktreeTarget(worktreePath, { dataDir: params.dataDir, worktreeRoot: params.worktreeRoot, workspaceDirs: [workspaceDir] });
  const res = runGit(workspaceDir, ['worktree', 'add', '-b', branchName, worktreePath, baseRef]);
  if (!res.ok) throw new Error(`git worktree add failed: ${res.stderr || res.stdout}`);
  cancelDeferredCleanup(worktreePath);
  return { worktreePath, branchName, baseRef, ...bridgeDeps(workspaceDir, worktreePath, params.shareDeps, params.sharePaths) };
}

export async function createWorkerWorktreeAsync(params: CreateWorktreeParams): Promise<WorktreeInfo> {
  const { workspaceDir } = params;
  const [top, head, base] = await Promise.all([
    runGitAsync(workspaceDir, ['rev-parse', '--show-toplevel']),
    runGitAsync(workspaceDir, ['rev-parse', '--verify', 'HEAD']),
    runGitAsync(workspaceDir, verifyCommitArgs(params.baseRef || 'HEAD')),
  ]);
  const baseRef = validateCreate(params, top.ok, head.ok, base);
  if (params.branchName !== undefined &&
      !(await runGitAsync(workspaceDir, ['check-ref-format', '--branch', params.branchName])).ok) {
    throw new Error(`Invalid worktree branch "${params.branchName}".`);
  }
  // Choose a free generation inside the same lock as the Git mutation.
  return withRepoWriteLock(workspaceDir, async () => {
    const { branchName, worktreePath, preclean, dropBranch } = prepareWorktree(params, await runGitAsync(workspaceDir, listBranches));
    if (preclean) await pruneRemovedWorktreeAsync(workspaceDir, worktreePath);
    if (dropBranch) await runGitAsync(workspaceDir, ['branch', '-D', '--', branchName]);
    assertSafeWorktreeTarget(worktreePath, { dataDir: params.dataDir, worktreeRoot: params.worktreeRoot, workspaceDirs: [workspaceDir] });
    const res = await runGitAsync(workspaceDir, ['worktree', 'add', '-b', branchName, worktreePath, baseRef]);
    if (!res.ok) throw new Error(`git worktree add failed: ${res.stderr || res.stdout}`);
    cancelDeferredCleanup(worktreePath);
    const info: WorktreeInfo = { worktreePath, branchName, baseRef, ...bridgeDeps(workspaceDir, worktreePath, params.shareDeps, params.sharePaths) };
    // Persist references synchronously before releasing the repo write lock so a waiting async prune cannot see an untracked checkout.
    params.onCreated?.(info);
    return info;
  });
}

interface DiffOptions {
  statOnly?: boolean;
  ownedFiles?: string[];
  maxDiffChars?: number;
}

const statusArgs = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'];
const namesArgs = ['diff', '--name-only', '-z', '--no-renames'];

function changedPaths(names: string, status: string): string[] {
  const paths = new Set(names.split('\0').filter(Boolean));
  for (const line of status.split('\0')) {
    if (line) paths.add(line.slice(3));
  }
  return [...paths];
}

function truncateDiff(diff: string, limit = 120_000): string {
  if (diff.length <= limit) return diff;
  const label = limit === 120_000 ? '120 KB' : limit + ' characters';
  return diff.slice(0, Math.max(0, limit)) + '\n\n... [diff truncated at ' + label + '] ...';
}

export function getWorktreeDiff(
  workspaceDir: string,
  worktreePath: string,
  branchName: string | null,
  baseBranch?: string | null,
  opts?: DiffOptions,
): WorktreeDiffResult {
  const statusRes = runGit(worktreePath, statusArgs);
  const statusShort = statusRes.ok ? statusRes.stdout.split('\0').filter(Boolean).join('\n') : '';

  let base = runGit(workspaceDir, verifyCommitArgs(baseBranch || 'HEAD'));
  if (!base.ok && baseBranch) base = runGit(workspaceDir, verifyCommitArgs('HEAD'));
  const baseTarget = base.ok ? base.stdout.trim() : 'HEAD';
  const mergeBaseRes = runGit(worktreePath, ['merge-base', baseTarget, 'HEAD']);
  const baseCommit = mergeBaseRes.ok ? mergeBaseRes.stdout.trim() : 'HEAD';

  const countRes = runGit(worktreePath, ['rev-list', '--count', `${baseCommit}..HEAD`]);
  const commitCountAhead = countRes.ok ? Number(countRes.stdout.trim()) || 0 : 0;

  // Show combined diff of both committed changes on the worker branch AND unstaged/staged edits
  const statRes = runGit(worktreePath, ['diff', '--stat', baseCommit]);
  const diffRes = opts?.statOnly ? null : runGit(worktreePath, ['diff', baseCommit]);
  const namesRes = runGit(worktreePath, [...namesArgs, baseCommit]);

  const changedFiles = changedPaths(namesRes.stdout, statusRes.stdout);
  const combinedDiff = truncateDiff(diffRes?.ok ? diffRes.stdout : '', opts?.maxDiffChars);

  return {
    branchName,
    worktreePath,
    statusShort,
    stat: statRes.ok ? statRes.stdout : '',
    diff: combinedDiff,
    changedFiles,
    outOfScopeFiles: findOutOfScopeFiles(changedFiles, opts?.ownedFiles),
    commitCountAhead,
  };
}

export async function getWorktreeDiffAsync(
  workspaceDir: string,
  worktreePath: string,
  branchName: string | null,
  bypassCache = false,
  baseBranch?: string | null,
  opts?: DiffOptions,
): Promise<WorktreeDiffResult> {
  const cacheKey = worktreePath + '\0' + JSON.stringify([
    workspaceDir, branchName, baseBranch, opts?.statOnly, opts?.maxDiffChars, opts?.ownedFiles,
  ]);
  const now = Date.now();
  if (!bypassCache) {
    const hit = diffCache.get(cacheKey);
    if (hit && now - hit.at < DIFF_CACHE_TTL_MS) {
      return hit.result;
    }
  }

  const [statusRes, base] = await Promise.all([
    runGitAsync(worktreePath, statusArgs),
    runGitAsync(workspaceDir, verifyCommitArgs(baseBranch || 'HEAD')),
  ]);
  const statusShort = statusRes.ok ? statusRes.stdout.split('\0').filter(Boolean).join('\n') : '';
  const resolved = !base.ok && baseBranch ? await runGitAsync(workspaceDir, verifyCommitArgs('HEAD')) : base;
  const baseTarget = resolved.ok ? resolved.stdout.trim() : 'HEAD';
  const mergeBaseRes = await runGitAsync(worktreePath, ['merge-base', baseTarget, 'HEAD']);
  const baseCommit = mergeBaseRes.ok ? mergeBaseRes.stdout.trim() : 'HEAD';

  const [countRes, statRes, diffRes, namesRes] = await Promise.all([
    runGitAsync(worktreePath, ['rev-list', '--count', `${baseCommit}..HEAD`]),
    runGitAsync(worktreePath, ['diff', '--stat', baseCommit]),
    opts?.statOnly ? null : runGitAsync(worktreePath, ['diff', baseCommit]),
    runGitAsync(worktreePath, [...namesArgs, baseCommit]),
  ]);

  const commitCountAhead = countRes.ok ? Number(countRes.stdout.trim()) || 0 : 0;
  const changedFiles = changedPaths(namesRes.stdout, statusRes.stdout);
  const combinedDiff = truncateDiff(diffRes?.ok ? diffRes.stdout : '', opts?.maxDiffChars);

  const result: WorktreeDiffResult = {
    branchName,
    worktreePath,
    statusShort,
    stat: statRes.ok ? statRes.stdout : '',
    diff: combinedDiff,
    changedFiles,
    outOfScopeFiles: findOutOfScopeFiles(changedFiles, opts?.ownedFiles),
    commitCountAhead,
  };
  diffCache.set(cacheKey, { at: Date.now(), result });
  if (diffCache.size > 64) {
    const oldest = diffCache.keys().next().value;
    if (oldest) diffCache.delete(oldest);
  }
  return result;
}

function inspectWorker(workspaceDir: string, worktreePath: string, branchName: string):
  { error: string } | { status: string; rawStatus: string } {
  if (!workerCheckoutMatches(workspaceDir, worktreePath, branchName)) {
    return { error: 'Expected a linked worker checkout on ' + branchName };
  }
  const operation = hasGitOperationInProgress(worktreePath);
  if (operation) return { error: 'Worker Git operation in progress: ' + operation };
  try {
    const bridges = readJunctionManifest(worktreePath).paths.map(rel => resolve(worktreePath, rel));
    const status = runGit(worktreePath, ['--no-optional-locks', ...statusArgs]);
    if (!status.ok) return { error: 'Cannot inspect worker changes: ' + status.stderr };
    const safe: string[] = [];
    for (const record of status.stdout.split('\0')) {
      if (!record) continue;
      const xy = record.slice(0, 2);
      if (xy.includes('U') || xy === 'AA' || xy === 'DD') return { error: 'Unresolved worker conflicts.' };
      const file = record.slice(3);
      const path = resolve(worktreePath, file);
      if (!atOrBelow(worktreePath, path)) return { error: 'Invalid worker path: ' + file };
      let excluded = bridges.some(bridge => atOrBelow(bridge, path));
      let parent = worktreePath;
      for (const part of file.split('/')) {
        if (excluded) break;
        parent = join(parent, part);
        if (lstatSync(parent, { throwIfNoEntry: false })?.isSymbolicLink()) excluded = true;
      }
      if (!excluded) safe.push(record);
      else if (xy[0] !== '?' && xy[0] !== ' ') return { error: 'Refusing staged link or bridge: ' + file };
    }
    return { status: safe.join('\0'), rawStatus: status.stdout };
  } catch (error) {
    return { error: 'Cannot inspect worker paths: ' + (error as Error).message };
  }
}

function checkpointWorker(
  workspaceDir: string, worktreePath: string, branchName: string, message: string, expectedStatus?: string,
): { autoCommitted: boolean; error?: string } {
  const fail = (error: string) => ({ autoCommitted: false, error });
  const inspected = inspectWorker(workspaceDir, worktreePath, branchName);
  if ('error' in inspected) return fail(inspected.error);
  if (expectedStatus !== undefined && inspected.status !== expectedStatus) return fail('Worker paths changed after preflight.');
  if (!inspected.status) return { autoCommitted: false };
  invalidateWorktreeDiffCache(worktreePath);
  // Literal, NUL-separated paths prevent Git from staging a bridge, expanding a
  // filename as a glob, or picking up unrelated files created after inspection.
  const unstaged = inspected.status.split('\0').filter(line => line[1] !== ' ').map(line => line.slice(3));
  if (unstaged.length) {
    const add = runGit(worktreePath, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
      unstaged.join('\0') + '\0');
    if (!add.ok) return fail('Failed to stage worker changes: ' + add.stderr);
  }
  const index = runGit(worktreePath, ['diff', '--cached', '--raw', '--no-renames', '-z']);
  if (!index.ok) return fail('Cannot verify staged changes: ' + index.stderr);
  if (!index.stdout) return { autoCommitted: false };
  const inspectedPaths = new Set(changedPaths('', inspected.status));
  const staged = index.stdout.split('\0');
  for (let i = 0; i + 1 < staged.length; i += 2) {
    if (staged[i].split(' ')[1] === '120000' || !inspectedPaths.has(staged[i + 1])) {
      return fail('Refusing staged link or unexpected path: ' + staged[i + 1]);
    }
  }
  const commit = runGit(worktreePath, ['-c', 'commit.gpgsign=false', 'commit', '-m', message, '--no-verify']);
  if (!commit.ok) return fail('Failed to commit worker changes: ' + (commit.stderr || commit.stdout));
  return { autoCommitted: true };
}

function unresolvedFiles(repo: string): string[] | null {
  const result = runGit(repo, ['diff', '--name-only', '-z', '--diff-filter=U']);
  return result.ok ? result.stdout.split('\0').filter(Boolean) : null;
}

// Include file/directory collisions and case aliases on Windows.
function overlappingFiles(incoming: string[], dirty: string[]): string[] {
  const key = (file: string) => process.platform === 'win32' ? file.toLowerCase() : file;
  const dirtyFiles = new Set(dirty.map(key));
  const dirtyParents = new Set<string>();
  for (const file of dirtyFiles) {
    for (let i = file.indexOf('/'); i !== -1; i = file.indexOf('/', i + 1)) dirtyParents.add(file.slice(0, i));
  }
  return incoming.filter(file => {
    const path = key(file);
    if (dirtyFiles.has(path) || dirtyParents.has(path)) return true;
    for (let i = path.indexOf('/'); i !== -1; i = path.indexOf('/', i + 1)) {
      if (dirtyFiles.has(path.slice(0, i))) return true;
    }
    return false;
  });
}

export function syncWorkerWorktree(params: {
  workspaceDir: string;
  worktreePath: string;
  branchName: string;
  workerName: string;
  mode?: 'merge' | 'rebase';
  baseBranch?: string | null;
  preserveUncommitted?: boolean;
}): WorktreeSyncResult {
  const { workspaceDir, worktreePath, branchName, workerName, mode = 'merge' } = params;
  const baseBranch = params.baseBranch || runGit(workspaceDir, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout || 'HEAD';
  const base = runGit(workspaceDir, verifyCommitArgs(params.baseBranch || 'HEAD'));
  const result = { branchName, baseBranch, mode, autoCommitted: false };
  if (!base.ok) return { ...result, ok: false, summary: `Cannot resolve sync target ${baseBranch}: ${base.stderr}` };
  const targetRef = base.stdout.trim();
  const preserve = mode === 'merge' && params.preserveUncommitted;
  if (preserve) {
    const inspected = inspectWorker(workspaceDir, worktreePath, branchName);
    if ('error' in inspected) return { ...result, ok: false, summary: inspected.error };
    const incoming = runGit(worktreePath, [...namesArgs, 'HEAD..' + targetRef]);
    if (!incoming.ok) return { ...result, ok: false, summary: 'Cannot inspect sync target: ' + incoming.stderr };
    const dirty = changedPaths('', inspected.rawStatus);
    const conflicts = overlappingFiles(changedPaths(incoming.stdout, ''), dirty);
    if (conflicts.length) {
      return { ...result, ok: false, conflicts, summary: 'Sync overlaps uncommitted changes: ' + conflicts.join(', ') };
    }
    const staged = inspected.rawStatus.split('\0').filter(line => line && ![' ', '?'].includes(line[0]));
    if (staged.length) {
      return { ...result, ok: false, conflicts: staged.map(line => line.slice(3)), summary: 'Cannot preserve staged changes during merge.' };
    }
  } else {
    const checkpoint = checkpointWorker(workspaceDir, worktreePath, branchName, `agy-codex-swarms(${workerName}): checkpoint before sync`);
    if (checkpoint.error) return { ...result, ok: false, summary: checkpoint.error };
    result.autoCommitted = checkpoint.autoCommitted;
  }
  const operation = hasGitOperationInProgress(worktreePath);
  if (operation) return { ...result, ok: false, summary: 'Cannot sync during ' + operation };
  invalidateWorktreeDiffCache(worktreePath);
  let sync = mode === 'rebase'
    ? runGit(worktreePath, ['rebase', '--no-update-refs', targetRef])
    : runGit(worktreePath, ['merge', ...(preserve ? ['--no-autostash', '--no-overwrite-ignore'] : []),
        '--no-edit', '-m', `Sync ${baseBranch} into ${branchName}`, targetRef]);
  if (!sync.ok && mode === 'rebase' && /unknown (?:option|switch).*update-refs/i.test(sync.stderr) &&
      !hasGitOperationInProgress(worktreePath)) {
    sync = runGit(worktreePath, ['rebase', targetRef]);
  }
  if (!sync.ok) {
    const conflicts = unresolvedFiles(worktreePath) ?? [];
    const marker = hasGitOperationInProgress(worktreePath);
    const started = mode === 'merge' ? marker === 'MERGE_HEAD' &&
      runGit(worktreePath, verifyCommitArgs('MERGE_HEAD')).stdout === targetRef
      : marker && ['REBASE_HEAD', 'rebase-merge', 'rebase-apply'].includes(marker);
    const aborted = started && runGit(worktreePath, [mode, '--abort']).ok;
    return {
      ...result, ok: false, conflicts,
      summary: `Worktree ${mode} with ${baseBranch} failed${aborted ? ' and was aborted' : ''}: ${sync.stderr || sync.stdout}`,
    };
  }
  return { ...result, ok: true, summary: sync.stdout || `Synced ${branchName} with latest ${baseBranch} (${mode}).` };
}

function transferFile(repo: string, rel: string, bridges: string[]): string | null {
  if (sanitizeShareRelPath(rel) !== rel || rel.includes('\0')) return null;
  const path = resolve(repo, rel);
  if (bridges.some(bridge => atOrBelow(resolve(repo, bridge), path))) return null;
  assertPlainAncestors(repo, path);
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.isSymbolicLink() || st.nlink !== 1)) return null;
  return path;
}

export function syncWorktreeFromWorker(params: {
  workspaceDir: string;
  targetWorktreePath: string;
  targetBranchName: string;
  targetWorkerName: string;
  sourceWorktreePath: string;
  sourceBranchName: string;
  sourceWorkerName: string;
  files?: string[];
  force?: boolean;
}): WorktreeSyncFromWorkerResult {
  const { workspaceDir, targetWorktreePath: target, sourceWorktreePath: source } = params;
  const result = {
    targetWorker: params.targetWorkerName, sourceWorker: params.sourceWorkerName, appliedFiles: [] as string[],
  };
  const fail = (summary: string, conflicts?: string[]): WorktreeSyncFromWorkerResult =>
    ({ ...result, ok: false, summary, ...(conflicts ? { conflicts } : {}) });
  try {
    const src = inspectWorker(workspaceDir, source, params.sourceBranchName);
    if ('error' in src) return fail('Source: ' + src.error);
    const dst = inspectWorker(workspaceDir, target, params.targetBranchName);
    if ('error' in dst) return fail('Target: ' + dst.error);
    if (params.targetBranchName === 'main' || params.targetBranchName === params.sourceBranchName) {
      return fail('Expected a distinct worker branch as the sync target.');
    }
    const from = canonicalPath(source), to = canonicalPath(target);
    if (atOrBelow(from, to) || atOrBelow(to, from) || atOrBelow(to, canonicalPath(workspaceDir))) {
      return fail('Expected separate source and target checkouts.');
    }
    const selection: string[] = [];
    for (const raw of params.files ?? []) {
      const rel = sanitizeShareRelPath(raw);
      if (!rel || raw.includes('\0')) return fail('Invalid file selection: ' + raw);
      selection.push(rel);
    }
    const sourceBridges = readJunctionManifest(source).paths;
    const targetBridges = readJunctionManifest(target).paths;
    const targetHead = runGit(target, verifyCommitArgs('HEAD'));
    if (!targetHead.ok) return fail('Cannot resolve target HEAD: ' + targetHead.stderr);
    const base = runGit(source, ['merge-base', 'HEAD', targetHead.stdout]);
    if (!base.ok || !base.stdout) return fail('Cannot identify a shared commit: ' + base.stderr);

    // Disable rename detection so both sides of moves are checked independently.
    // The old mode also matters for deleted links and submodules absent on disk.
    const diff = ['--no-optional-locks', '--literal-pathspecs', 'diff', '--raw', '-z', '--no-color',
      '--no-renames', '--no-ext-diff', '--no-textconv'];
    const raw = runGit(source, [...diff, base.stdout, '--', ...selection]);
    if (!raw.ok) return fail('Cannot inspect source diff: ' + raw.stderr);
    const records = raw.stdout.split('\0');
    const tracked: string[] = [];
    const preimages = new Set<string>();
    const approved: string[] = [];
    for (let i = 0; i + 1 < records.length; i += 2) {
      const file = records[i + 1];
      if (!/^:(?:100644|100755|000000) (?:100644|100755|000000) /.test(records[i])) continue;
      if (!transferFile(source, file, sourceBridges)) continue;
      if (!records[i].startsWith(':000000 ')) preimages.add(file);
      approved.push(records[i], file);
      tracked.push(file);
    }
    if (preimages.size) {
      // Plain git apply can modify or delete an ignored, untracked replacement
      // even if the target branch removed the original tracked file.
      const index = runGit(target, ['--literal-pathspecs', 'ls-files', '--stage', '-z', '--', ...preimages]);
      if (!index.ok) return fail('Cannot inspect target index: ' + index.stderr);
      const regular = new Set<string>();
      for (const record of index.stdout.split('\0')) {
        if (/^100(?:644|755) [0-9a-f]+ 0\t/.test(record)) regular.add(record.slice(record.indexOf('\t') + 1));
      }
      const absent = [...preimages].filter(file => !regular.has(file));
      if (absent.length) return fail('Patch requires a tracked target file.', absent);
    }
    const untracked: string[] = [];
    for (const record of src.status.split('\0')) {
      if (!record.startsWith('?? ')) continue;
      const file = record.slice(3);
      if (selection.length && !selection.some(sel => file === sel || file.startsWith(sel + '/'))) continue;
      const path = transferFile(source, file, sourceBridges);
      if (path && lstatSync(path).isFile()) untracked.push(file);
    }

    const affected = [...tracked, ...untracked];
    const conflicts = new Set(overlappingFiles(affected, changedPaths('', dst.rawStatus)));
    for (const file of affected) {
      const path = transferFile(target, file, targetBridges);
      if (!path) return fail('Unsafe target file or bridge: ' + file, [file]);
      // A source-only file can collide with a tracked or ignored target file
      // that does not appear in porcelain status.
      if (!preimages.has(file) && pathExistsNoFollow(path)) conflicts.add(file);
    }
    if (!params.force && conflicts.size) return fail('Target files would be overwritten.', [...conflicts]);

    // Complete every source read before the first write to the target. A
    // locked, removed or redirected source must not leave a partial sync.
    const copies = untracked.map(file => {
      const path = transferFile(source, file, sourceBridges);
      if (!path) throw new Error('Unsafe copy source: ' + file);
      const st = lstatSync(path);
      if (!st.isFile() || st.nlink !== 1) throw new Error('Source changed during sync: ' + file);
      return { file, bytes: readFileSync(path), mode: st.mode & 0o777 };
    });

    const apply = ['apply', '--whitespace=nowarn'];
    let patch: Buffer | undefined;
    if (tracked.length) {
      // Preserve arbitrary bytes, trailing spaces and the final patch newline.
      // The normal runGit helper decodes text and trims it.
      const output = execFileSync('git', [...diff, '--patch', '--binary', '--full-index', '--src-prefix=a/', '--dst-prefix=b/',
        base.stdout, '--', ...tracked], {
        cwd: source, env: gitEnv(), windowsHide: true, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
      });
      // --raw -z --patch prefixes the patch with its exact paths and modes.
      // Refuse any extra path or link substitution since the first inspection.
      const header = Buffer.from(approved.join('\0') + '\0\0');
      if (!output.subarray(0, header.length).equals(header)) return fail('Source paths changed during sync.');
      patch = output.subarray(header.length);
      const check = runGit(target, [...apply, '--check', '-'], patch);
      if (!check.ok) return fail('Patch check failed: ' + check.stderr, tracked);
    }
    for (const file of affected) {
      if (!transferFile(target, file, targetBridges)) return fail('Unsafe sync destination: ' + file, [file]);
    }
    if (affected.length) invalidateWorktreeDiffCache(target);
    if (patch) {
      const applied = runGit(target, [...apply, '-'], patch);
      if (!applied.ok) return fail('Patch failed: ' + applied.stderr, tracked);
      result.appliedFiles.push(...tracked);
    }
    for (const { file, bytes, mode } of copies) {
      const output = transferFile(target, file, targetBridges);
      if (!output) return fail('Unsafe file during copy: ' + file);
      mkdirSync(dirname(output), { recursive: true });
      if (!transferFile(target, file, targetBridges)) return fail('Unsafe copy destination: ' + file);
      if (params.force && pathExistsNoFollow(output)) {
        // Replace the entry, never open a pre-existing destination for writing.
        const temp = join(dirname(output), '.agy-codex-swarms-copy-' + randomUUID());
        writeFileSync(temp, bytes, { flag: 'wx', mode });
        try {
          renameSync(temp, output);
        } catch (error) {
          unlinkSync(temp);
          throw error;
        }
      } else {
        writeFileSync(output, bytes, { flag: 'wx', mode });
      }
      result.appliedFiles.push(file);
    }
    return { ...result, ok: true, summary: 'Applied ' + result.appliedFiles.length + ' files from ' + result.sourceWorker + '.' };
  } catch (error) {
    return fail('Worker sync failed: ' + (error as Error).message);
  }
}

function mergeBlocker(workspaceDir: string): string | null {
  const operation = hasGitOperationInProgress(workspaceDir);
  if (operation) return 'Workspace Git operation in progress: ' + operation;
  const conflicts = unresolvedFiles(workspaceDir);
  if (!conflicts || conflicts.length) return 'Cannot verify a conflict-free workspace index.';
  return null;
}

export function mergeWorkerWorktree(params: {
  workspaceDir: string;
  worktreePath: string;
  branchName: string;
  workerName: string;
  squash?: boolean;
}): WorktreeMergeResult {
  const { workspaceDir, worktreePath, branchName, workerName, squash = false } = params;
  const baseBranch = runGit(workspaceDir, ['rev-parse', '--abbrev-ref', 'HEAD']).stdout || 'HEAD';
  const result = { mergedBranch: branchName, baseBranch, autoCommitted: false };
  const blocker = mergeBlocker(workspaceDir);
  if (blocker) return { ...result, ok: false, summary: blocker };
  if (worktreePath) {
    const checkpoint = checkpointWorker(workspaceDir, worktreePath, branchName, `agy-codex-swarms(${workerName}): apply worker changes`);
    if (checkpoint.error) return { ...result, ok: false, summary: checkpoint.error };
    result.autoCommitted = checkpoint.autoCommitted;
    const changed = mergeBlocker(workspaceDir);
    if (changed) return { ...result, ok: false, summary: changed };
  }
  // Resolve the exact local branch, even when a tag shares its short name.
  const source = runGit(workspaceDir, ['show-ref', '--verify', '--hash', 'refs/heads/' + branchName]);
  if (!source.ok) return { ...result, ok: false, summary: 'Unknown source branch: ' + branchName };
  const mergeArgs = squash
    ? ['merge', '--squash', '--', source.stdout]
    : ['merge', '--no-ff', '-m', `Merge agy-codex-swarms worker ${workerName} (${branchName})`, '--', source.stdout];
  const merge = runGit(workspaceDir, mergeArgs);
  if (!merge.ok) {
    const conflicts = unresolvedFiles(workspaceDir) ?? [];
    const marker = hasGitOperationInProgress(workspaceDir);
    let recovery;
    if (marker === 'MERGE_HEAD') recovery = runGit(workspaceDir, ['merge', '--abort']);
    else if (!marker && squash && conflicts.length) recovery = runGit(workspaceDir, ['reset', '--merge']);
    const outcome = recovery?.ok ? ' and was aborted' : recovery ? ' and cleanup failed: ' + recovery.stderr : '';
    return { ...result, ok: false, conflicts, summary: `Merge failed${outcome}: ${merge.stderr || merge.stdout}` };
  }
  return {
    ...result, ok: true,
    summary: squash
      ? `Squash-merged ${branchName} into ${baseBranch} (changes are staged in working tree).`
      : merge.stdout || `Merged ${branchName} into ${baseBranch}.`,
  };
}

export function mergeBranchIntoTarget(params: {
  workspaceDir: string;
  dataDir: string;
  sourceWorktreePath?: string | null;
  sourceBranch: string;
  targetBranch: string;
  workerName: string;
  squash?: boolean;
}): WorktreeMergeResult {
  const { workspaceDir, dataDir, sourceBranch, targetBranch, workerName, squash } = params;
  const fail = (summary: string): WorktreeMergeResult => ({
    ok: false, mergedBranch: sourceBranch, baseBranch: targetBranch, autoCommitted: false, summary,
  });
  if (sourceBranch === targetBranch) return fail('Source and target branches must be different.');
  for (const branch of [sourceBranch, targetBranch]) {
    if (!hasBranch(workspaceDir, branch)) return fail(`Unknown branch: ${branch}`);
  }
  // A team integration branch may have no source checkout to checkpoint.
  const worktreePath = params.sourceWorktreePath ?? '';
  if (worktreePath && existsSync(worktreePath)) {
    const source = runGit(worktreePath, ['symbolic-ref', '--quiet', 'HEAD']);
    if (!source.ok || source.stdout !== `refs/heads/${sourceBranch}`) {
      return fail(`Source worktree is not on ${sourceBranch}.`);
    }
  }

  const mergeInto = (dir: string) => mergeWorkerWorktree({
    workspaceDir: dir, worktreePath, branchName: sourceBranch, workerName, squash,
  });
  const current = runGit(workspaceDir, ['symbolic-ref', '--quiet', 'HEAD']);
  if (current.ok && current.stdout === `refs/heads/${targetBranch}`) {
    if (worktreePath) return fail('Refusing to merge a worker into a target checked out in the workspace.');
    return mergeInto(workspaceDir);
  }

  // Reserve a unique directory so cleanup can only remove our own temporary checkout.
  const root = join(dataDir, 'worktrees');
  const tmp = join(root, `_merge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`);
  try {
    assertSafeWorktreeTarget(tmp, { dataDir, workspaceDirs: [workspaceDir] });
    mkdirSync(root, { recursive: true });
    mkdirSync(tmp);
  } catch (err) {
    return fail(`Cannot create temporary merge directory: ${(err as Error).message}`);
  }
  try {
    const add = runGit(workspaceDir, ['worktree', 'add', '--', tmp, targetBranch]);
    if (!add.ok) return fail(`Cannot check out ${targetBranch}: ${add.stderr || add.stdout}`);
    const result = mergeInto(tmp);
    if (!result.ok || !squash) return result;

    // The regular squash path leaves edits staged for the user. A temporary
    // checkout must persist them on the target branch before it is removed.
    const staged = runGit(tmp, ['diff', '--cached', '--name-only']);
    if (!staged.ok) return { ...result, ok: false, summary: staged.stderr };
    if (!staged.stdout) return { ...result, summary: `${targetBranch} is already up to date.` };
    const commit = runGit(tmp, ['commit', '-m', `Squash agy-codex-swarms worker ${workerName} (${sourceBranch})`]);
    if (!commit.ok) {
      return { ...result, ok: false, summary: `Failed to commit squash: ${commit.stderr || commit.stdout}` };
    }
    return { ...result, summary: `Squash-merged ${sourceBranch} into ${targetBranch}.` };
  } finally {
    // Other workers may also use the updated branch as their diff base.
    invalidateWorktreeDiffCache();
    removeWorkerWorktree(workspaceDir, tmp, null, false, { dataDir });
  }
}

const TRANSIENT_LOCK_RE =
  /permission denied|ebusy|eperm|access is denied|unable to unlink|failed to delete|resource busy|directory not empty|enotempty/i;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pruneEmptyParentDir(worktreePath: string, safety: WorktreeSafetyOptions): void {
  try {
    const parent = dirname(resolve(worktreePath));
    const root = dirname(parent);
    const expected = safety.worktreeRoot ?? join(safety.dataDir ?? dirname(root), 'worktrees');
    if (pathKey(root) !== pathKey(expected)) return;
    assertSafeWorktreeTarget(parent, safety);
    rmdirSync(parent); // Non-recursive. A nonempty or missing bucket is left alone.
  } catch {
    // Best-effort parent cleanup
  }
}

const deferredCleanups = new Map<string, Set<NodeJS.Timeout>>();

export function cancelDeferredCleanup(worktreePath: string): void {
  const key = pathKey(worktreePath);
  const timers = deferredCleanups.get(key);
  if (!timers) return;
  deferredCleanups.delete(key);
  for (const timer of timers) clearTimeout(timer);
}

export function cancelMissingDeferredCleanups(): void {
  for (const [key, timers] of [...deferredCleanups.entries()]) {
    if (!pathExistsNoFollow(key)) {
      deferredCleanups.delete(key);
      for (const timer of timers) clearTimeout(timer);
    }
  }
}

function directoryId(st: import('node:fs').BigIntStats): string {
  return [st.dev, st.ino, st.birthtimeNs].join(':');
}

function directoryIdentity(path: string): string | undefined {
  const st = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  return st && directoryId(st);
}

function scheduleDeferredCleanup(
  workspaceDir: string, worktreePath: string, safety: WorktreeSafetyOptions, identity: string,
): void {
  const key = pathKey(worktreePath);
  cancelDeferredCleanup(worktreePath);
  const timers = new Set<NodeJS.Timeout>();
  deferredCleanups.set(key, timers);
  for (const ms of [4000, 15000]) {
    const timer = setTimeout(() => {
      if (deferredCleanups.get(key) !== timers) return;
      timers.delete(timer);
      try {
        assertSafeWorktreeTarget(worktreePath, safety);
        assertRemovalUnlocked(workspaceDir, worktreePath);
        if (directoryIdentity(worktreePath) !== identity) {
          cancelDeferredCleanup(worktreePath);
          return;
        }
        safeRemoveDirectoryTree(worktreePath);
        if (!pathExistsNoFollow(worktreePath)) {
          cancelDeferredCleanup(worktreePath);
          pruneEmptyParentDir(worktreePath, safety);
          // Finish the metadata check in this callback, before the path can be reused.
          pruneRemovedWorktrees(workspaceDir, [worktreePath]);
        }
      } catch (error) {
        if (error instanceof ReparsePointCleanupError) cancelDeferredCleanup(worktreePath);
      } finally {
        if (!timers.size) deferredCleanups.delete(key);
      }
    }, ms);
    timers.add(timer);
    timer.unref?.();
  }
}

type RemovalOptions = Pick<WorktreeSafetyOptions, 'dataDir' | 'worktreeRoot' | 'protectedPaths'>;
type RemovalResult = { removed: boolean; deferred?: boolean; note: string };

function checkoutSafety(
  workspaceDir: string, path: string | null, branch: string | null, opts?: RemovalOptions,
): WorktreeSafetyOptions {
  // A caller may supply a generator. Keep the full snapshot across retries.
  const safety = {
    dataDir: opts?.dataDir, worktreeRoot: opts?.worktreeRoot,
    workspaceDirs: [workspaceDir], protectedPaths: [...(opts?.protectedPaths ?? [])],
  };
  // Migration copies metadata but leaves linked checkouts in place. Only accept
  // the exact old sibling layout for registered workers, never for bulk prune.
  if (path && branch?.startsWith(LEGACY_BRANCH_PREFIX) && !safety.worktreeRoot && safety.dataDir &&
      basename(safety.dataDir) === 'agy-codex-swarms' && basename(dirname(safety.dataDir)) === 'plugin_data') {
    const legacy = join(dirname(safety.dataDir), 'oaiswarm');
    const bucket = dirname(path);
    if (pathKey(dirname(bucket)) === pathKey(join(legacy, 'worktrees')) && isSwarmBranch(branch, basename(bucket))) {
      return { ...safety, dataDir: legacy, migratedCheckout: true };
    }
  }
  return safety;
}

function removeDirectory(
  path: string, safety: WorktreeSafetyOptions, workspaceDir: string, branchName: string | null, expectedIdentity?: string,
): RemovalResult & { retryIdentity?: string } {
  let identity: string | undefined;
  try {
    assertSafeWorktreeTarget(path, safety);
    assertRemovalUnlocked(workspaceDir, path);
    const current = directoryIdentity(path);
    if (current && expectedIdentity && current !== expectedIdentity) {
      return { removed: false, note: 'Refusing to remove a replacement worktree.' };
    }
    if (current && !expectedIdentity && (safety.worktreeRoot || safety.migratedCheckout) &&
        !workerCheckoutMatches(workspaceDir, path, branchName ?? linkedWorktrees(workspaceDir).get(pathKey(path)) ?? '')) {
      return { removed: false, note: 'Refusing to remove an unidentified worktree directory.' };
    }
    identity = current; // Only verified directories qualify for retry or deferred removal.
    safeRemoveDirectoryTree(path);
    if (pathExistsNoFollow(path)) return { removed: false, note: 'Worktree cleanup incomplete for ' + path };
  } catch (error) {
    const note = (error as Error).message;
    if (identity && !(error instanceof ReparsePointCleanupError) && TRANSIENT_LOCK_RE.test(note)) {
      return { removed: false, note, retryIdentity: identity };
    }
    return { removed: false, note };
  }
  cancelDeferredCleanup(path);
  invalidateWorktreeDiffCache(path);
  if (identity || (!safety.worktreeRoot && !safety.migratedCheckout)) pruneEmptyParentDir(path, safety);
  return { removed: true, note: identity ? 'Removed worktree ' + path : '' };
}

function deferRemoval(workspaceDir: string, path: string, safety: WorktreeSafetyOptions, identity: string, note: string): RemovalResult {
  scheduleDeferredCleanup(workspaceDir, path, safety, identity);
  return { removed: false, deferred: true, note: `Worktree folder locked (${note}); scheduled background cleanup` };
}

function removalResult(path: string | null, branch: string | null, note: string, result?: ReturnType<typeof runGit>): RemovalResult {
  const notes = note ? [note] : [];
  if (branch && !isSwarmBranch(branch)) notes.push('Refused to delete non-swarm branch ' + branch);
  if (result) notes.push(result.ok ? `Deleted branch ${branch}` : `Kept branch ${branch} (${result.stderr || 'not fully merged'})`);
  return { removed: !!path || !branch || !!result?.ok, note: notes.join('; ') || 'Nothing to clean up' };
}

export async function removeWorkerWorktreeAsync(
  workspaceDir: string,
  worktreePath: string | null,
  branchName: string | null,
  forceDeleteBranch = false,
  opts?: RemovalOptions,
  alreadyLocked = false,
): Promise<RemovalResult> {
  const safety = checkoutSafety(workspaceDir, worktreePath, branchName, opts);
  const execute = async () => {
    let note = '';
    if (worktreePath !== null) {
      let result = removeDirectory(worktreePath, safety, workspaceDir, branchName);
      for (const delay of [250, 450, 800, 1200, 1600]) {
        if (!result.retryIdentity) break;
        await sleep(delay);
        result = removeDirectory(worktreePath, safety, workspaceDir, branchName, result.retryIdentity);
      }
      if (result.retryIdentity) return deferRemoval(workspaceDir, worktreePath, safety, result.retryIdentity, result.note);
      if (!result.removed) return result;
      note = result.note;
      if (!(await pruneRemovedWorktreeAsync(workspaceDir, worktreePath))) note += ' (Git metadata prune deferred)';
    }
    const branch = isSwarmBranch(branchName)
      ? await runGitAsync(workspaceDir, ['branch', forceDeleteBranch ? '-D' : '-d', '--', branchName])
      : undefined;
    return removalResult(worktreePath, branchName, note, branch);
  };
  return alreadyLocked ? execute() : withRepoWriteLock(workspaceDir, execute);
}

export function removeWorkerWorktree(
  workspaceDir: string,
  worktreePath: string | null,
  branchName: string | null,
  forceDeleteBranch = false,
  opts?: RemovalOptions,
): RemovalResult {
  const safety = checkoutSafety(workspaceDir, worktreePath, branchName, opts);
  let note = '';
  if (worktreePath !== null) {
    const result = removeDirectory(worktreePath, safety, workspaceDir, branchName);
    if (result.retryIdentity) return deferRemoval(workspaceDir, worktreePath, safety, result.retryIdentity, result.note);
    if (!result.removed) return result;
    note = result.note;
    if (!pruneRemovedWorktrees(workspaceDir, [worktreePath])) note += ' (Git metadata prune deferred)';
  }
  const branch = isSwarmBranch(branchName)
    ? runGit(workspaceDir, ['branch', forceDeleteBranch ? '-D' : '-d', '--', branchName])
    : undefined;
  return removalResult(worktreePath, branchName, note, branch);
}

function pathKey(path: string): string {
  return process.platform === 'win32' ? resolve(path).toLowerCase() : resolve(path);
}

function workerCheckoutMatches(workspaceDir: string, worktreePath: string, branch: string): boolean {
  try {
    if (!worktreePath || !branch || pathKey(canonicalPath(workspaceDir)) === pathKey(canonicalPath(worktreePath))) return false;
    assertPlainDirectory(worktreePath);
    if (!lstatSync(join(worktreePath, '.git')).isFile()) return false;
    const top = runGit(worktreePath, ['rev-parse', '--show-toplevel']);
    if (!top.ok || !top.stdout || pathKey(canonicalPath(top.stdout)) !== pathKey(canonicalPath(worktreePath))) return false;
    const common = (repo: string) => {
      const res = runGit(repo, ['rev-parse', '--git-common-dir']);
      return res.ok && res.stdout ? pathKey(canonicalPath(resolve(repo, res.stdout))) : null;
    };
    const mainCommon = common(workspaceDir);
    if (!mainCommon || common(worktreePath) !== mainCommon) return false;
    const ref = runGit(worktreePath, ['symbolic-ref', '--quiet', 'HEAD']);
    if (!ref.ok || ref.stdout !== 'refs/heads/' + branch) return false;
    return linkedWorktrees(workspaceDir).get(pathKey(worktreePath)) === branch;
  } catch {
    return false;
  }
}

const listWorktrees = ['worktree', 'list', '--porcelain', '-z'];

export interface LinkedWorktree {
  path: string;
  branch: string | null;
  isMain: boolean;
  locked: boolean;
  lockReason: string | null;
  isManagedLock: boolean;
  prunable: boolean;
}

function parseWorktrees(repo: string, list: ReturnType<typeof runGit>): LinkedWorktree[] {
  if (!list.ok || !list.stdout.startsWith('worktree ')) throw new Error(`Cannot inspect worktrees in ${repo}: ${list.stderr}`);
  return list.stdout.split('\0\0').filter(Boolean).map((record, index) => {
    const [path, ...attrs] = record.split('\0');
    if (!path.startsWith('worktree ') || !isAbsolute(path.slice(9))) throw new Error('Invalid Git worktree record');
    const ref = attrs.find(attr => attr.startsWith('branch refs/heads/'));
    const lock = attrs.find(attr => attr === 'locked' || attr.startsWith('locked '));
    const lockReason = lock?.startsWith('locked ') ? lock.slice('locked '.length) : null;
    return {
      path: resolve(path.slice(9)), branch: ref?.slice('branch refs/heads/'.length) ?? null,
      isMain: index === 0, locked: lock !== undefined, lockReason,
      isManagedLock: lockReason?.startsWith(JUNCTION_WORKTREE_LOCK_PREFIX) === true,
      prunable: attrs.some(attr => attr === 'prunable' || attr.startsWith('prunable ')),
    };
  });
}

export function listLinkedWorktrees(repo: string): LinkedWorktree[] {
  return parseWorktrees(repo, runGit(repo, listWorktrees));
}

function assertRemovalUnlocked(repo: string, target: string, expectedBranch?: string): void {
  const physical = canonicalPath(target);
  const entries = listLinkedWorktrees(repo);
  if (expectedBranch && !entries.some(e => pathKey(e.path) === pathKey(target) && e.branch === expectedBranch)) {
    throw new Error('Git worktree registration changed during cleanup');
  }
  for (const entry of entries) {
    if (!entry.isMain && (!entry.locked || entry.isManagedLock)) continue;
    if (atOrBelow(target, entry.path) || atOrBelow(physical, canonicalPath(entry.path))) {
      throw new Error('Refusing to remove the main or a user-locked worktree: ' + entry.path);
    }
  }
}

// These are called only after successful, no-follow directory removal. Read the
// lock again here, never authorize an unlock from the initial cleanup snapshot.
function unlockArgs(entry: LinkedWorktree): string[] {
  // Git for Windows may no longer canonicalize backslashes after the bucket
  // has disappeared. Match the spelling from worktree list, including case.
  return ['worktree', 'unlock', entry.path.split(sep).join('/')];
}

export function unlockManagedWorktreeLock(workspaceDir: string, worktreePath: string): boolean {
  const entry = listLinkedWorktrees(workspaceDir).find(w => pathKey(w.path) === pathKey(worktreePath));
  if (pathExistsNoFollow(worktreePath) || entry?.isMain) return false;
  return !entry?.locked || (entry.isManagedLock && runGit(workspaceDir, unlockArgs(entry)).ok);
}

export async function unlockManagedWorktreeLockAsync(workspaceDir: string, worktreePath: string): Promise<boolean> {
  const entries = parseWorktrees(workspaceDir, await runGitAsync(workspaceDir, listWorktrees));
  const entry = entries.find(w => pathKey(w.path) === pathKey(worktreePath));
  if (pathExistsNoFollow(worktreePath) || entry?.isMain) return false;
  return !entry?.locked || (entry.isManagedLock && (await runGitAsync(workspaceDir, unlockArgs(entry))).ok);
}

// Even without --expire, plain Git prune can discard an offline checkout.
// Git has no path filter for prune, so require all prunable records to be ours.
function pruneIsScoped(list: ReturnType<typeof runGit>, removed: string[]): boolean {
  if (!list.ok || !list.stdout.startsWith('worktree ')) return false;
  const allowed = new Set(removed.map(pathKey));
  for (const record of list.stdout.split('\0\0')) {
    const [path, ...attrs] = record.split('\0');
    if (attrs.some(attr => attr === 'prunable' || attr.startsWith('prunable ')) &&
        (!path.startsWith('worktree ') || !allowed.has(pathKey(path.slice(9))))) return false;
  }
  return true;
}

function pruneRemovedWorktrees(repo: string, paths: string[]): boolean {
  try {
    const unlocked = paths.filter(path => unlockManagedWorktreeLock(repo, path));
    return unlocked.length > 0 && pruneIsScoped(runGit(repo, listWorktrees), unlocked) &&
      runGit(repo, ['worktree', 'prune']).ok && unlocked.length === paths.length;
  } catch {
    return false;
  }
}

async function pruneRemovedWorktreeAsync(repo: string, path: string): Promise<boolean> {
  try {
    return await unlockManagedWorktreeLockAsync(repo, path) &&
      pruneIsScoped(await runGitAsync(repo, listWorktrees), [path]) &&
      (await runGitAsync(repo, ['worktree', 'prune'])).ok;
  } catch {
    return false;
  }
}

function linkedWorktrees(repo: string, locked?: Set<string>): Map<string, string> {
  const branches = new Map<string, string>();
  for (const entry of listLinkedWorktrees(repo)) {
    const key = pathKey(entry.path);
    if (entry.isMain || !isSwarmBranch(entry.branch) || (entry.locked && !entry.isManagedLock)) locked?.add(key);
    if (!entry.isMain && entry.branch) branches.set(key, entry.branch);
  }
  return branches;
}

const operationMarkers = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'];

function hasGitOperationInProgress(repoDir: string): string | null {
  const result = runGit(repoDir, ['rev-parse', ...operationMarkers.flatMap(marker => ['--git-path', marker])]);
  const paths = result.stdout.split(/\r?\n/);
  if (!result.ok || paths.length !== operationMarkers.length) return 'unknown Git state';
  try {
    return operationMarkers.find((_, i) => lstatSync(resolve(repoDir, paths[i]), { throwIfNoEntry: false })) ?? null;
  } catch {
    return 'unknown Git state';
  }
}

export interface WorktreeResetResult {
  ok: boolean;
  branchName: string;
  baseBranch: string;
  resetTo: string;
  summary: string;
  dirtyFiles?: string[];
}

// git clean leaves ignored directories in place. After every link has been
// stripped, discard only empty bridge containers so reset can rebuild them.
function removeEmptyBridgeContainers(worktreePath: string, containers: string[]): void {
  for (const rel of containers.reverse()) {
    const dir = resolve(worktreePath, rel);
    assertPlainAncestors(worktreePath, dir);
    if (!pathExistsNoFollow(dir)) continue;
    assertPlainDirectory(dir);
    if (!readdirSync(dir).length) rmdirSync(dir);
  }
}

export function resetWorktreeToHead(params: {
  workspaceDir: string;
  worktreePath: string;
  branchName: string;
  baseBranch?: string | null;
  force?: boolean;
  shareDeps?: ShareDepsMode;
  sharePaths?: string[];
  dataDir?: string;
  worktreeRoot?: string | null;
}): WorktreeResetResult {
  const { workspaceDir, worktreePath, branchName } = params;
  const safety = checkoutSafety(workspaceDir, worktreePath, branchName, params);
  const baseBranch = params.baseBranch || runGit(workspaceDir, ['branch', '--show-current']).stdout || 'HEAD';
  const target = runGit(workspaceDir, verifyCommitArgs(params.baseBranch || 'HEAD'));
  const resetTo = target.stdout;
  const fail = (summary: string): WorktreeResetResult => ({ ok: false, branchName, baseBranch, resetTo, summary });
  if (!target.ok) return fail('Cannot resolve ' + baseBranch + ': ' + target.stderr);
  try {
    assertSafeWorktreeTarget(worktreePath, safety);
  } catch (err) {
    return fail((err as Error).message);
  }
  if (!workerCheckoutMatches(workspaceDir, worktreePath, branchName)) {
    return fail('Expected a linked worker checkout on ' + branchName);
  }
  const operation = hasGitOperationInProgress(worktreePath);
  if (operation) return fail('Cannot reset during ' + operation);
  if (!params.force) {
    const status = runGit(worktreePath, statusArgs);
    if (!status.ok) return fail(status.stderr);
    if (status.stdout) return { ...fail('Worktree has dirty files.'), dirtyFiles: changedPaths('', status.stdout) };
    const ahead = runGit(worktreePath, ['rev-list', '--count', resetTo + '..HEAD']);
    if (!ahead.ok) return fail(ahead.stderr);
    if (ahead.stdout !== '0') return fail('Worktree contains unmerged commits.');
  }
  invalidateWorktreeDiffCache(worktreePath);
  // Fail closed: recursively strip ALL symlinks/junctions before git clean or reset
  // so Git for Windows can never traverse a nested junction into parent repo files.
  try {
    assertSafeWorktreeTarget(worktreePath, safety);
    const { containers } = readJunctionManifest(worktreePath);
    stripWorktreeReparsePoints(worktreePath);
    removeEmptyBridgeContainers(worktreePath, containers);
  } catch (err) {
    return fail(`Aborted reset before cleanup: ${(err as Error).message}`);
  }
  // Never allow Git discovery to fall through to an enclosing repository if
  // cleanup changed the worker's own Git metadata.
  if (!workerCheckoutMatches(workspaceDir, worktreePath, branchName)) {
    return fail('Worker checkout changed during cleanup.');
  }
  const clean = runGit(worktreePath, ['clean', '-fd', '-e', 'node_modules']);
  if (!clean.ok) {
    bridgeDeps(workspaceDir, worktreePath, params.shareDeps, params.sharePaths);
    return fail('Reset aborted because cleanup failed: ' + clean.stderr);
  }
  const reset = runGit(worktreePath, ['reset', '--hard', resetTo]);
  bridgeDeps(workspaceDir, worktreePath, params.shareDeps, params.sharePaths);
  if (!reset.ok) return fail(reset.stderr);
  return { ok: true, branchName, baseBranch, resetTo, summary: `Reset ${branchName} to ${resetTo}.` };
}

interface DirtyWorktree {
  path: string;
  branch: string | null;
  worker?: string;
  dirtyFiles: number;
  unmergedCommits: number;
  reason: string;
}

interface CleanupDetail extends Partial<DirtyWorktree> {
  path: string;
  branch: string | null;
  locked?: boolean;
  lockReason?: string | null;
  action: 'candidate' | 'removed' | 'protected' | 'skipped' | 'failed' | 'missing';
  branchNote?: string;
}

export interface WorktreePruneResult {
  removedCount: number;
  freedBytes: number;
  stillLocked: string[];
  prunedGitWorktrees: boolean;
  dryRun?: boolean;
  candidates?: string[];
  skippedDirty?: DirtyWorktree[];
  cleanedWorkers?: string[];
  cleanedWorktrees?: KilledWorktree[];
  details?: CleanupDetail[];
  summary: string;
}

export function directoryBytes(rootPath: string): number {
  const rootStat = lstatSync(rootPath, { throwIfNoEntry: false });
  if (!rootStat || rootStat.isSymbolicLink()) return 0;
  if (rootStat.isFile()) return rootStat.size;
  if (!rootStat.isDirectory()) return 0;

  let bytes = 0;
  const stack: string[] = [rootPath];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const child = join(dir, entry.name);
      const st = lstatSync(child, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) stack.push(child);
      else if (st.isFile()) bytes += st.size;
    }
  }
  return bytes;
}

export interface WorktreePruneOptions {
  dataDir: string;
  worktreeRoots?: Iterable<string>;
  workspaceDirs: string[];
  activeWorktreePaths: Iterable<string>;
  protectedPaths?: Iterable<string>;
  swarmId?: string;
  dryRun?: boolean;
  forceDeleteBranches?: boolean;
  workspaceDir?: string;
  includeKilled?: boolean;
  swarmWorkspaceDir?: string;
  killedWorktrees?: KilledWorktree[];
  force?: boolean;
  paths?: string[];
  deleteBranches?: boolean;
}

export function pruneWorktrees(params: WorktreePruneOptions): WorktreePruneResult {
  if (params.includeKilled) return cleanupDeadRepoWorktrees(params);
  return pruneDirectories(params, true);
}

function repoRoot(dir: string): string {
  const top = runGit(dir, ['rev-parse', '--show-toplevel']);
  if (!dir.trim() || !top.ok || !top.stdout) throw new Error('Cannot resolve Git workspace ' + dir);
  return canonicalPath(top.stdout);
}

function inspectDeadWorktree(repo: string, path: string, branch: string, missing: boolean, worker?: string): DirtyWorktree {
  // A killed checkout may already be gone. Its branch can still contain work.
  const status = missing ? { ok: true, stdout: '', stderr: '' } : runGit(path, ['--no-optional-locks', ...statusArgs]);
  const operation = missing ? null : hasGitOperationInProgress(path);
  const ahead = runGit(repo, ['rev-list', '--count', 'HEAD..refs/heads/' + branch]);
  if (!status.ok || operation === 'unknown Git state' || !ahead.ok || !/^\d+$/.test(ahead.stdout)) {
    throw new Error('Cannot verify Git state: ' + (status.stderr || ahead.stderr || operation));
  }
  const dirtyFiles = status.stdout.split('\0').filter(Boolean).length;
  const unmergedCommits = Number(ahead.stdout);
  const reason = [
    dirtyFiles && 'uncommitted changes', unmergedCommits && 'unmerged commits',
    operation && 'Git operation in progress: ' + operation,
  ].filter(Boolean).join(', ');
  return { path, branch, ...(worker ? { worker } : {}), dirtyFiles, unmergedCommits, reason };
}

// Opt-in cleanup uses Git's actual linked checkout list. No directory layout,
// including a legacy plugin bucket, is sufficient evidence of ownership.
export function cleanupDeadRepoWorktrees(params: WorktreePruneOptions): WorktreePruneResult {
  const { dryRun, swarmId, workspaceDir, killedWorktrees = [] } = params;
  const scope = swarmId === undefined ? undefined : shortSwarmId(swarmId);
  if (scope === '' || !params.dataDir.trim()) throw new Error('Invalid data directory or swarm ID');
  const requested = params.paths && new Map(params.paths.map(path => [pathKey(path), resolve(path)]));
  const candidates: string[] = [], stillLocked: string[] = [];
  const skippedDirty: DirtyWorktree[] = [], details: CleanupDetail[] = [];
  const cleanedWorktrees: KilledWorktree[] = [];
  let removedCount = 0, freedBytes = 0, prunedGitWorktrees = false;

  const roots = new Map<string, string>();
  const workspaceRoots = new Map<string, string>();
  const target = workspaceDir === undefined ? undefined : pathKey(repoRoot(workspaceDir));
  const swarmTarget = params.swarmWorkspaceDir === undefined ? undefined : pathKey(repoRoot(params.swarmWorkspaceDir));
  const protect = new Set<string>();
  for (const paths of [params.activeWorktreePaths, params.protectedPaths ?? [], params.worktreeRoots ?? [],
    params.workspaceDirs, [params.dataDir, join(params.dataDir, 'worktrees')]]) {
    for (const path of paths) {
      if (!path) continue;
      protect.add(pathKey(path));
      protect.add(pathKey(canonicalPath(path)));
    }
  }
  for (const dir of new Set([...params.workspaceDirs, ...(workspaceDir ? [workspaceDir] : [])])) {
    let root: string;
    try { root = repoRoot(dir); } catch { continue; } // Swarms can use non-Git workspaces.
    const key = pathKey(root);
    workspaceRoots.set(pathKey(dir), key);
    protect.add(key);
    if ((!target || key === target) && (!swarmTarget || key === swarmTarget)) roots.set(key, root);
  }
  if (target && !roots.has(target)) throw new Error('Workspace does not match swarm or changed during cleanup');
  const refs = new Map<string, KilledWorktree[]>();
  for (const ref of killedWorktrees) {
    const key = pathKey(ref.worktreePath);
    const root = workspaceRoots.get(pathKey(ref.workspaceDir));
    if (!root || !roots.has(root) || (swarmId !== undefined && swarmId !== ref.swarmId)) {
      protect.add(key);
      protect.add(pathKey(canonicalPath(ref.worktreePath)));
      continue;
    }
    const group = refs.get(key) ?? [];
    group.push(ref);
    refs.set(key, group);
  }
  const containsProtected = (path: string) => [...protect].some(keep => atOrBelow(path, keep));
  const repos = [...roots].map(([key, repo]) => {
    const common = runGit(repo, ['rev-parse', '--git-common-dir']);
    if (!common.ok || !common.stdout) throw new Error('Cannot verify Git common directory for ' + repo);
    const gitDir = canonicalPath(resolve(repo, common.stdout));
    const entries = listLinkedWorktrees(repo);
    protect.add(gitDir);
    for (const e of entries) {
      if (e.isMain || !isSwarmBranch(e.branch, scope) || (e.locked && !e.isManagedLock)) {
        protect.add(e.path);
        protect.add(canonicalPath(e.path));
      }
    }
    return { key, repo, gitDir, entries };
  });

  for (const { key: repoKey, repo, gitDir, entries } of repos) {
    const removed: CleanupDetail[] = [];
    for (const entry of entries) {
      const { path, branch, locked, lockReason } = entry;
      const key = pathKey(path);
      if (requested ? !requested.delete(key) : entry.isMain || !isSwarmBranch(branch, scope)) continue;
      const owners = refs.get(key) ?? [];
      const detail: CleanupDetail = { path, branch, locked, lockReason, action: 'protected' };
      details.push(detail);
      try {
        if (entry.isMain) { detail.reason = 'Main checkout'; continue; }
        if (!isSwarmBranch(branch, scope)) { detail.reason = 'Not a swarm branch in scope'; continue; }
        if (locked && !entry.isManagedLock) { detail.reason = 'User-locked worktree'; continue; }
        if (containsProtected(path) || entries.some(other => other !== entry && atOrBelow(path, other.path))) {
          detail.reason = 'Live worker, protected path or nested worktree';
          continue;
        }
        if (owners.some(ref => workspaceRoots.get(pathKey(ref.workspaceDir)) !== repoKey ||
            (ref.branchName !== null && ref.branchName !== branch))) throw new Error('Worker registration mismatch');
        checkRootDirectory(path); // Reject .git, alternate streams and redirected ancestors.
        if (isQuarantine(path) || atOrBelow(gitDir, path)) throw new Error('Unsafe worktree path');
        const identity = directoryIdentity(path);
        if (!identity) {
          // Never prune a merely offline registration discovered during a sweep.
          if (!owners.length || requested) { detail.reason = 'Missing checkout'; continue; }
          detail.action = 'missing';
        } else if (!workerCheckoutMatches(repo, path, branch)) {
          throw new Error('Unverified linked checkout');
        }
        const bytes = directoryBytes(path);
        const status = inspectDeadWorktree(repo, path, branch, !identity, owners[0]?.worker);
        Object.assign(detail, status);
        if (status.reason && params.force !== true) {
          skippedDirty.push(status);
          detail.action = 'skipped';
          continue;
        }
        if (dryRun) {
          if (identity) {
            candidates.push(path);
            detail.action = 'candidate';
          }
        } else {
          assertRemovalUnlocked(repo, path, branch);
          checkRootDirectory(path);
          if (directoryIdentity(path) !== identity) throw new Error('Checkout changed during cleanup');
          safeRemoveDirectoryTree(path);
          if (pathExistsNoFollow(path)) throw new Error('Worktree cleanup incomplete');
          cancelDeferredCleanup(path);
          invalidateWorktreeDiffCache(path);
          if (identity) {
            detail.action = 'removed';
            removedCount++;
            cleanedWorktrees.push(...owners);
          }
          removed.push(detail);
        }
        freedBytes += bytes;
      } catch (err) {
        detail.action = 'failed';
        detail.reason = (err as Error).message;
        stillLocked.push(path);
      }
    }
    if (!dryRun && removed.length) {
      const pruned = pruneRemovedWorktrees(repo, removed.map(d => d.path));
      if (pruned) prunedGitWorktrees = true;
      for (const d of removed) {
        if (!pruned) {
          d.branchNote = 'Git metadata prune deferred';
          continue;
        }
        if (d.action === 'missing') cleanedWorktrees.push(...(refs.get(pathKey(d.path)) ?? []));
        if (params.deleteBranches !== false && d.branch) {
          // Git -d can use an upstream instead of the workspace HEAD.
          d.branchNote = d.unmergedCommits && !params.forceDeleteBranches
            ? 'Kept unmerged branch ' + d.branch
            : removeTeamIntegrationBranch(repo, d.branch, params.forceDeleteBranches === true).note;
        }
      }
    }
    // A previous cleanup may have already removed the registration.
    if (!dryRun && !requested) for (const [key, owners] of refs) {
      if (!entries.some(e => pathKey(e.path) === key) && !containsProtected(key) && !pathExistsNoFollow(key)) {
        cleanedWorktrees.push(...owners.filter(ref => workspaceRoots.get(pathKey(ref.workspaceDir)) === repoKey &&
          isSwarmBranch(ref.branchName, scope)));
      }
    }
  }
  for (const path of requested?.values() ?? []) {
    details.push({ path, branch: null, action: 'failed', reason: 'Not a verified linked worktree of the repository' });
    stillLocked.push(path);
  }
  const summary = dryRun ? `Would remove ${candidates.length} dead worktrees, freeing ${freedBytes} bytes.`
    : `Removed ${removedCount} dead worktrees, freed ${freedBytes} bytes.`;
  return {
    removedCount, freedBytes, stillLocked, prunedGitWorktrees, skippedDirty, details,
    cleanedWorktrees, cleanedWorkers: cleanedWorktrees.map(ref => ref.worker),
    ...(dryRun ? { dryRun: true, candidates } : {}),
    summary: summary + (skippedDirty.length ? ` Skipped ${skippedDirty.length} dirty/unmerged or in-progress worktrees.` : '') +
      (stillLocked.length ? ` ${stillLocked.length} failed verification or cleanup.` : ''),
  };
}

function pruneDirectories(params: Parameters<typeof pruneWorktrees>[0], measure: boolean): WorktreePruneResult {
  const { dataDir, dryRun = false, forceDeleteBranches } = params;
  const defaultRoot = resolve(dataDir, 'worktrees');
  const roots = new Map<string, string>();
  for (const root of params.worktreeRoots ?? [defaultRoot]) {
    if (!root.trim() || !isAbsolute(root)) throw new Error('Invalid worktree root: ' + root);
    roots.set(pathKey(root), resolve(root));
  }
  // Protect even invalid persisted roots. A custom root must never be scanned
  // as a default bucket where Git registration is optional for orphans.
  const customPaths = [...roots.values()].filter(root => pathKey(root) !== pathKey(defaultRoot))
    .flatMap(root => [root, canonicalPath(root)]);
  function overlapsCustom(path: string): boolean {
    if (!customPaths.length) return false;
    return [path, canonicalPath(path)].some(dir =>
      customPaths.some(root => atOrBelow(root, dir) || atOrBelow(dir, root)));
  }
  const scope = params.swarmId === undefined ? undefined : shortSwarmId(params.swarmId);
  if (!dataDir.trim() || scope === '') throw new Error('Invalid data directory or swarm ID');
  const repos = new Set(params.workspaceDirs.filter(Boolean).map(pathKey));
  const scopedRepo = params.workspaceDir === undefined ? undefined : repoRoot(params.workspaceDir);
  if (scopedRepo) repos.add(pathKey(scopedRepo));
  const protectedSet = new Set<string>();
  const protect = (path: string) => {
    if (!path) return;
    protectedSet.add(pathKey(path));
    protectedSet.add(pathKey(canonicalPath(path)));
  };
  for (const paths of [params.activeWorktreePaths, params.protectedPaths ?? [], repos]) {
    for (const path of paths) protect(path);
  }
  const locked = new Set<string>();
  const branches = new Map<string, { repo: string; branch: string }>();
  for (const repo of repos) {
    try {
      for (const [key, branch] of linkedWorktrees(repo, locked)) branches.set(key, { repo, branch });
    } catch {
      // A workspace need not be a Git repo. Unidentified Git checkouts are retained below.
    }
  }
  for (const path of locked) protect(path);
  const candidates: string[] = [];
  const stillLocked: string[] = [];
  const removedBranches: Array<{ path: string; repo: string; branch: string }> = [];
  let removedCount = 0, freedBytes = 0;
  function remove(path: string, safety: WorktreeSafetyOptions): void {
    try {
      // Another process may still be cleaning or restoring a quarantine.
      if (isQuarantine(path)) return;
      if (!safety.worktreeRoot && overlapsCustom(path)) return;
      const key = pathKey(path);
      const physical = pathKey(canonicalPath(path));
      for (const keep of protectedSet) {
        if (atOrBelow(key, keep) || atOrBelow(physical, keep)) return;
      }
      for (const root of roots.values()) {
        if (atOrBelow(key, root) || atOrBelow(physical, canonicalPath(root))) return;
      }
      assertSafeWorktreeTarget(path, safety);
      const branch = branches.get(key) ?? branches.get(physical);
      if (scopedRepo && (!branch || pathKey(repoRoot(branch.repo)) !== pathKey(scopedRepo))) return;
      if (branch && !isSwarmBranch(branch.branch, scope)) return;
      if (safety.worktreeRoot) {
        // A custom root can contain unrelated projects. Directory depth alone
        // is never proof of ownership outside the private data directory.
        if (!branch || !isSwarmBranch(branch.branch, basename(dirname(path)))) return;
        checkRootWorkspace(safety.worktreeRoot, branch.repo, false);
        if (!workerCheckoutMatches(branch.repo, path, branch.branch)) throw new Error('Unverified checkout');
      }
      if (!branch && pathExistsNoFollow(join(path, '.git'))) {
        stillLocked.push(path);
        return;
      }
      const bytes = measure ? directoryBytes(path) : 0;
      if (dryRun) {
        candidates.push(path);
      } else {
        assertSafeWorktreeTarget(path, safety);
        if (branch) assertRemovalUnlocked(branch.repo, path, branch.branch);
        safeRemoveDirectoryTree(path);
        if (pathExistsNoFollow(path)) throw new Error('Worktree cleanup incomplete');
        cancelDeferredCleanup(path);
        invalidateWorktreeDiffCache(path);
        removedCount++;
        if (branch) removedBranches.push({ ...branch, path });
      }
      freedBytes += bytes;
    } catch {
      stillLocked.push(path);
    }
  }
  function inspectBucket(path: string, safety: WorktreeSafetyOptions): void {
    try {
      if (isQuarantine(path)) return;
      if (!safety.worktreeRoot && overlapsCustom(path)) return;
      assertPlainDirectory(path);
      if (protectedSet.has(pathKey(path)) || protectedSet.has(pathKey(canonicalPath(path)))) return;
      if (!safety.worktreeRoot && basename(path).startsWith('_merge-')) {
        if (scope === undefined) remove(path, safety);
        return;
      }
      const before = removedCount;
      for (const child of readdirSync(path, { withFileTypes: true })) {
        const childPath = join(path, child.name);
        const st = lstatSync(childPath, { throwIfNoEntry: false });
        if (!st) continue;
        checkReparsePoint(childPath, child.isSymbolicLink(), st.isSymbolicLink());
        if (st.isDirectory() && !st.isSymbolicLink()) remove(childPath, safety);
      }
      if (!dryRun && ((!safety.worktreeRoot && !scopedRepo) || removedCount > before) && !roots.has(pathKey(path)) && !readdirSync(path).length) {
        assertSafeWorktreeTarget(path, safety);
        rmdirSync(path);
      }
    } catch (error) {
      stillLocked.push(error instanceof ReparsePointCleanupError ? error.targetPath : path);
    }
  }
  for (const [key, root] of roots) {
    try {
      const worktreeRoot = key === pathKey(defaultRoot) ? undefined : checkRootDirectory(root, dataDir);
      if (!worktreeRoot && customPaths.some(custom => atOrBelow(custom, root) || atOrBelow(custom, canonicalPath(root)))) continue;
      const safety = { dataDir, worktreeRoot, protectedPaths: protectedSet };
      assertPlainDirectory(root);
      if (!pathExistsNoFollow(root) || protectedSet.has(key) || protectedSet.has(pathKey(canonicalPath(root)))) continue;
      if (scope !== undefined) {
        const bucket = join(root, scope);
        if (pathExistsNoFollow(bucket)) inspectBucket(bucket, safety);
      } else {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          const path = join(root, entry.name);
          const st = lstatSync(path, { throwIfNoEntry: false });
          if (!st) continue;
          checkReparsePoint(path, entry.isSymbolicLink(), st.isSymbolicLink());
          if (st.isDirectory() && !st.isSymbolicLink()) inspectBucket(path, safety);
        }
      }
    } catch (error) {
      stillLocked.push(error instanceof ReparsePointCleanupError ? error.targetPath : root);
    }
  }
  let prunedGitWorktrees = false;
  if (!dryRun && removedCount) {
    for (const repo of new Set(removedBranches.map(item => item.repo))) {
      const paths = removedBranches.filter(item => item.repo === repo).map(item => item.path);
      if (pruneRemovedWorktrees(repo, paths)) prunedGitWorktrees = true;
    }
    if (forceDeleteBranches) {
      for (const { repo, branch } of removedBranches) removeTeamIntegrationBranch(repo, branch, true);
    }
  }
  return {
    removedCount, freedBytes, stillLocked, prunedGitWorktrees,
    ...(dryRun ? { dryRun: true, candidates } : {}),
    summary: dryRun
      ? `Would remove ${candidates.length} worktrees, freeing ${freedBytes} bytes, ${stillLocked.length} still locked.`
      : `Removed ${removedCount} worktrees, freed ${freedBytes} bytes, ${stillLocked.length} still locked.`,
  };
}

export function sweepOrphanedWorktrees(
  dataDir: string,
  referencedPaths: Iterable<string>,
  workspaceDirs: Iterable<string> = [],
): number {
  return pruneDirectories({
    dataDir, activeWorktreePaths: referencedPaths, workspaceDirs: [...workspaceDirs],
  }, false).removedCount;
}

export interface MergeWaveItem {
  workerName: string;
  worktreePath: string | null;
  branchName: string;
  ownedFiles?: string[];
  ownershipMode?: OwnershipMode;
}

export interface WorktreeMergeManyResult {
  ok: boolean;
  dryRun: boolean;
  baseBranch: string;
  merged: string[];
  skipped: string[];
  conflicts: Array<{ worker: string; files: string[]; reason: string }>;
  ownershipViolations: Array<{ worker: string; files: string[] }>;
  summary: string;
}

export function dryRunMergeBranches(workspaceDir: string, baseRef: string, branchName: string):
  { ok: boolean; conflicts: string[]; supported: boolean } {
  const result = runGit(workspaceDir, ['merge-tree', '--write-tree', '--name-only', '-z', '--', baseRef, branchName]);
  if (!result.ok && /unknown (?:option|switch)|usage: git merge-tree/i.test(result.stderr)) {
    return { ok: true, conflicts: [], supported: false };
  }
  // The tree ID precedes NUL-delimited paths. An empty record starts the messages.
  const conflicts = result.ok ? [] : result.stdout.split('\0\0')[0].split('\0').slice(1).filter(Boolean);
  return { ok: result.ok, conflicts, supported: true };
}

export function mergeManyWorktrees(params: {
  workspaceDir: string;
  items: MergeWaveItem[];
  squash?: boolean;
  dryRun?: boolean;
  force?: boolean;
}): WorktreeMergeManyResult {
  const { workspaceDir, items, dryRun = false, squash, force } = params;
  const baseBranch = runGit(workspaceDir, ['branch', '--show-current']).stdout || 'HEAD';
  const result: WorktreeMergeManyResult = {
    ok: false, dryRun, baseBranch, merged: [], skipped: [], conflicts: [], ownershipViolations: [], summary: '',
  };
  const ready: Array<MergeWaveItem & { dirty: string }> = [];
  const owners = new Map<string, string>();
  const notes = new Set<string>();
  for (const item of items) {
    const { workerName: worker, branchName, worktreePath } = item;
    const reject = (reason: string, files: string[] = []) => result.conflicts.push({ worker, files, reason });
    if (branchName === baseBranch || !hasBranch(workspaceDir, branchName)) {
      reject('Invalid source branch: ' + branchName);
      continue;
    }
    const ref = 'refs/heads/' + branchName;
    let dirty = '';
    if (worktreePath) {
      const inspected = inspectWorker(workspaceDir, worktreePath, branchName);
      if ('error' in inspected) {
        reject(inspected.error);
        continue;
      }
      dirty = inspected.status;
      if (dirty && dryRun) notes.add('Merge-tree checks committed changes only for dirty workers.');
    }
    const names = runGit(workspaceDir, [...namesArgs, 'HEAD...' + ref]);
    if (!names.ok) {
      reject('Cannot inspect branch: ' + names.stderr);
      continue;
    }
    const files = changedPaths(names.stdout, dirty);
    if (!files.length) {
      result.skipped.push(worker);
      continue;
    }
    const outside = findOutOfScopeFiles(files, item.ownedFiles);
    if (outside.length) {
      result.ownershipViolations.push({ worker, files: outside });
      if (item.ownershipMode === 'block' && !force) reject('Changes outside owned files', outside);
    }
    const overlaps = files.filter(file => owners.has(file));
    if (overlaps.length && !force) {
      const others = new Set(overlaps.map(file => owners.get(file)));
      reject('File overlap with ' + [...others].join(', '), overlaps);
    }
    for (const file of files) owners.set(file, worker);
    ready.push({ ...item, dirty });
  }
  // Finish ownership and overlap checks for the whole wave before changing any index.
  if (!dryRun && !result.conflicts.length && ready.length) {
    const blocker = mergeBlocker(workspaceDir);
    if (blocker) result.conflicts.push({ worker: ready[0].workerName, files: [], reason: blocker });
  }
  for (const { workerName: worker, branchName, worktreePath, dirty } of ready) {
    if (!dryRun && result.conflicts.length) break;
    if (worktreePath && dirty && !dryRun) {
      const checkpoint = checkpointWorker(workspaceDir, worktreePath, branchName,
        `agy-codex-swarms(${worker}): checkpoint before merge`, dirty);
      if (checkpoint.error) {
        result.conflicts.push({ worker, files: [], reason: checkpoint.error });
        break;
      }
    }
    const preview = dryRunMergeBranches(workspaceDir, 'HEAD', 'refs/heads/' + branchName);
    if (!preview.supported) notes.add('Git merge-tree preview unavailable.');
    if (!preview.ok) {
      result.conflicts.push({ worker, files: preview.conflicts, reason: 'Merge-tree conflict or failure against HEAD' });
    }
  }
  if (!dryRun && !result.conflicts.length) {
    for (const { workerName, branchName } of ready) {
      // Checkpoints are complete. Never stage fresh edits that missed preflight.
      const merge = mergeWorkerWorktree({ workspaceDir, worktreePath: '', branchName, workerName, squash });
      invalidateWorktreeDiffCache();
      if (!merge.ok) {
        result.conflicts.push({ worker: workerName, files: merge.conflicts ?? [], reason: merge.summary });
        break;
      }
      result.merged.push(workerName);
    }
  }
  result.ok = result.conflicts.length === 0;
  const action = dryRun ? `Previewed ${ready.length}` : `Merged ${result.merged.length}`;
  if (squash && result.merged.length) notes.add('Squashed changes are staged.');
  result.summary = [`${action} workers, skipped ${result.skipped.length}, ${result.conflicts.length} conflicts.`, ...notes].join(' ');
  return result;
}
