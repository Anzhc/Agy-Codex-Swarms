import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { workerEnv } from './runtime-adapter.js';
import {
  cancelDeferredCleanup,
  cancelMissingDeferredCleanups,
  invalidateWorktreeDiffCache,
  isGitRepoWithHead,
  mergeBranchIntoTarget,
  mergeManyWorktrees,
  mergeWorkerWorktree,
  pruneWorktrees,
  removeTeamIntegrationBranch,
  removeWorkerWorktreeAsync,
  resetWorktreeToHead,
  syncWorkerWorktree,
  syncWorktreeFromWorker,
  validateWorktreeRoot,
  withRepoWriteLock,
  type WorktreeMergeManyResult,
  type WorktreeMergeResult,
  type WorktreePruneResult,
  type WorktreeSyncFromWorkerResult,
  type WorktreeSyncResult,
} from './worktree-manager.js';

type WorktreeOp =
  | 'isGitRepoWithHead'
  | 'validateWorktreeRoot'
  | 'mergeWorkerWorktree'
  | 'mergeBranchIntoTarget'
  | 'mergeManyWorktrees'
  | 'removeTeamIntegrationBranch'
  | 'removeWorkerWorktreeAsync'
  | 'syncWorkerWorktree'
  | 'syncWorktreeFromWorker'
  | 'resetWorktreeToHead'
  | 'pruneWorktrees';

interface WorkerResponse {
  id: number;
  ok: boolean;
  result?: unknown;
  error?: string;
  name?: string;
}

const IDLE_SHUTDOWN_MS = 60_000;

let worker: Worker | null = null;
let idleTimer: NodeJS.Timeout | null = null;
let nextId = 1;
let queue: Promise<void> = Promise.resolve();
let activePending: { id: number; resolve: (v: unknown) => void; reject: (err: Error) => void } | null = null;

function resolveWorkerScriptPath(): string | null {
  const dir = dirname(fileURLToPath(import.meta.url));
  const mjs = join(dir, 'worktree-worker.mjs');
  if (existsSync(mjs)) return mjs;
  const ts = join(dir, 'worktree-worker.ts');
  if (existsSync(ts)) return ts;
  return null;
}

function clearIdleTimer(): void {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function scheduleIdleShutdown(): void {
  clearIdleTimer();
  if (!worker) return;
  worker.unref();
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (!activePending && worker) {
      const w = worker;
      worker = null;
      void w.terminate().catch(() => {});
    }
  }, IDLE_SHUTDOWN_MS);
  idleTimer.unref();
}

function failActive(err: Error): void {
  const pending = activePending;
  activePending = null;
  if (pending) pending.reject(err);
}

function ensureWorker(): Worker | null {
  if (worker) return worker;
  const scriptPath = resolveWorkerScriptPath();
  if (!scriptPath) return null;
  try {
    const w = scriptPath.endsWith('.ts')
      ? new Worker(
          "const { workerData } = require('node:worker_threads'); import('tsx/esm/api').then((m) => { m.register(); return import(workerData.url); }).catch((err) => { setImmediate(() => { throw err; }); });",
          { env: workerEnv(), eval: true, workerData: { url: pathToFileURL(scriptPath).href } },
        )
      : new Worker(scriptPath, { env: workerEnv() });
    w.on('message', (msg: WorkerResponse) => {
      const pending = activePending;
      if (!pending || pending.id !== msg.id) return;
      activePending = null;
      if (msg.ok) {
        pending.resolve(msg.result);
      } else {
        const err = new Error(msg.error || 'Worktree worker failed');
        if (msg.name) err.name = msg.name;
        pending.reject(err);
      }
      scheduleIdleShutdown();
    });
    w.on('error', (err) => {
      if (worker === w) worker = null;
      clearIdleTimer();
      failActive(err instanceof Error ? err : new Error(String(err)));
    });
    w.on('exit', (code) => {
      if (worker === w) worker = null;
      clearIdleTimer();
      if (activePending) {
        failActive(new Error(`Worktree worker exited unexpectedly (code ${code})`));
      }
    });
    worker = w;
    return w;
  } catch {
    return null;
  }
}

const syncFallback: Record<WorktreeOp, (...args: any[]) => unknown> = {
  isGitRepoWithHead,
  validateWorktreeRoot,
  mergeWorkerWorktree,
  mergeBranchIntoTarget,
  mergeManyWorktrees,
  removeTeamIntegrationBranch,
  removeWorkerWorktreeAsync,
  syncWorkerWorktree,
  syncWorktreeFromWorker,
  resetWorktreeToHead,
  pruneWorktrees,
};

function dispatchToWorker<T>(op: WorktreeOp, args: unknown[]): Promise<T> {
  const run = async (): Promise<T> => {
    const w = ensureWorker();
    if (!w) {
      return syncFallback[op](...args) as T;
    }
    clearIdleTimer();
    w.ref();
    const id = nextId++;
    return new Promise<T>((resolve, reject) => {
      activePending = {
        id,
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      try {
        w.postMessage({ id, op, args });
      } catch (err) {
        activePending = null;
        scheduleIdleShutdown();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  };
  const task = queue.then(run, run);
  queue = task.then(() => undefined, () => undefined);
  return task;
}

function normalizedRepoKey(dir: string): string {
  const abs = resolve(dir);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

export async function withRepoWriteLocks<T>(workspaceDirs: Iterable<string>, fn: () => Promise<T>): Promise<T> {
  // Deduplicate case-insensitively on Windows so e.g. G:\Repo and g:\repo never deadlock nested locks.
  const byKey = new Map<string, string>();
  for (const dir of workspaceDirs) {
    if (!dir) continue;
    const key = normalizedRepoKey(dir);
    if (!byKey.has(key)) byKey.set(key, resolve(dir));
  }
  const ordered = [...byKey.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, dir]) => dir);
  let wrapped: () => Promise<T> = fn;
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const repo = ordered[i];
    const inner = wrapped;
    wrapped = () => withRepoWriteLock(repo, inner);
  }
  return wrapped();
}

export async function shutdownWorktreeRunner(graceMs = 10_000): Promise<void> {
  clearIdleTimer();
  // Wait for any in-flight git/quarantine operation to finish cleanly before terminating the worker thread
  // so shutdown never aborts mid-quarantine or mid-merge.
  if (activePending) {
    let timer: NodeJS.Timeout | null = null;
    await Promise.race([
      queue,
      new Promise<void>((res) => {
        timer = setTimeout(res, graceMs);
        timer.unref();
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  }
  const w = worker;
  worker = null;
  if (w) {
    failActive(new Error('Worktree runner shut down'));
    await w.terminate().catch(() => {});
  }
}

export function isGitRepoWithHeadAsync(
  workspaceDir: string,
): Promise<{ isRepo: boolean; hasHead: boolean; root?: string; branch?: string }> {
  return dispatchToWorker('isGitRepoWithHead', [workspaceDir]);
}

export function validateWorktreeRootAsync(
  worktreeRoot: string,
  workspaceDir: string,
  dataDir?: string,
  ensureIgnored = true,
): Promise<string> {
  return dispatchToWorker('validateWorktreeRoot', [worktreeRoot, workspaceDir, dataDir, ensureIgnored]);
}

export function mergeWorkerWorktreeAsync(
  params: Parameters<typeof mergeWorkerWorktree>[0],
): Promise<WorktreeMergeResult> {
  return withRepoWriteLock(params.workspaceDir, async () => {
    try {
      return await dispatchToWorker<WorktreeMergeResult>('mergeWorkerWorktree', [params]);
    } finally {
      invalidateWorktreeDiffCache();
    }
  });
}

export function mergeBranchIntoTargetAsync(
  params: Parameters<typeof mergeBranchIntoTarget>[0],
): Promise<WorktreeMergeResult> {
  return withRepoWriteLock(params.workspaceDir, async () => {
    try {
      return await dispatchToWorker<WorktreeMergeResult>('mergeBranchIntoTarget', [params]);
    } finally {
      invalidateWorktreeDiffCache();
    }
  });
}

export function mergeManyWorktreesAsync(
  params: Parameters<typeof mergeManyWorktrees>[0],
): Promise<WorktreeMergeManyResult> {
  return withRepoWriteLock(params.workspaceDir, async () => {
    try {
      return await dispatchToWorker<WorktreeMergeManyResult>('mergeManyWorktrees', [params]);
    } finally {
      invalidateWorktreeDiffCache();
    }
  });
}

export function removeTeamIntegrationBranchAsync(
  workspaceDir: string,
  branchName: string,
  force = false,
): Promise<{ removed: boolean; note: string }> {
  return withRepoWriteLock(workspaceDir, () =>
    dispatchToWorker('removeTeamIntegrationBranch', [workspaceDir, branchName, force]),
  );
}

export function syncWorkerWorktreeAsync(
  params: Parameters<typeof syncWorkerWorktree>[0],
): Promise<WorktreeSyncResult> {
  return withRepoWriteLock(params.workspaceDir, async () => {
    try {
      return await dispatchToWorker<WorktreeSyncResult>('syncWorkerWorktree', [params]);
    } finally {
      invalidateWorktreeDiffCache(params.worktreePath);
    }
  });
}

export function syncWorktreeFromWorkerAsync(
  params: Parameters<typeof syncWorktreeFromWorker>[0],
): Promise<WorktreeSyncFromWorkerResult> {
  return withRepoWriteLock(params.workspaceDir, async () => {
    try {
      return await dispatchToWorker<WorktreeSyncFromWorkerResult>('syncWorktreeFromWorker', [params]);
    } finally {
      invalidateWorktreeDiffCache(params.targetWorktreePath);
    }
  });
}

export function resetWorktreeToHeadAsync(
  params: Parameters<typeof resetWorktreeToHead>[0],
): Promise<{ ok: boolean; summary: string; dirtyFiles?: string[]; unmergedCommits?: number }> {
  return withRepoWriteLock(params.workspaceDir, async () => {
    try {
      return await dispatchToWorker('resetWorktreeToHead', [params]);
    } finally {
      invalidateWorktreeDiffCache(params.worktreePath);
    }
  });
}

export async function removeWorkerCheckoutAsync(
  ...args: Parameters<typeof removeWorkerWorktreeAsync>
): ReturnType<typeof removeWorkerWorktreeAsync> {
  const [repo, path, branch, force, options] = args;
  // Serialize with spawns and prune here, including in the in-process fallback.
  return withRepoWriteLock(repo, async () => {
    const result = await dispatchToWorker<Awaited<ReturnType<typeof removeWorkerWorktreeAsync>>>(
      'removeWorkerWorktreeAsync', [repo, path, branch, force, options, true],
    );
    if (result.removed && path) {
      cancelDeferredCleanup(path);
      invalidateWorktreeDiffCache(path);
    }
    return result;
  });
}

export async function pruneWorktreesAsync(
  params: Parameters<typeof pruneWorktrees>[0],
  opts?: { alreadyLocked?: boolean },
): Promise<WorktreePruneResult> {
  // Convert iterables to plain arrays for structured cloning across worker boundary.
  const serializable = {
    ...params,
    worktreeRoots: params.worktreeRoots ? Array.from(params.worktreeRoots) : undefined,
    activeWorktreePaths: Array.from(params.activeWorktreePaths),
    protectedPaths: params.protectedPaths ? Array.from(params.protectedPaths) : undefined,
  };
  const execute = async (): Promise<WorktreePruneResult> => {
    const res = await dispatchToWorker<WorktreePruneResult>('pruneWorktrees', [serializable]);
    if (!params.dryRun && res.removedCount > 0) {
      cancelMissingDeferredCleanups();
      invalidateWorktreeDiffCache();
    }
    return res;
  };
  if (opts?.alreadyLocked) return execute();
  return withRepoWriteLocks(params.workspaceDir ? [...params.workspaceDirs, params.workspaceDir] : params.workspaceDirs, execute);
}
