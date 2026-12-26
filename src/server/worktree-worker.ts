import { parentPort } from 'node:worker_threads';
import {
  cancelDeferredCleanup,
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

interface WorkerRequest {
  id: number;
  op: WorktreeOp;
  args: unknown[];
}

const handlers: Record<WorktreeOp, (...args: any[]) => unknown> = {
  isGitRepoWithHead,
  validateWorktreeRoot,
  mergeWorkerWorktree,
  mergeBranchIntoTarget,
  mergeManyWorktrees,
  removeTeamIntegrationBranch,
  async removeWorkerWorktreeAsync(...args: Parameters<typeof removeWorkerWorktreeAsync>) {
    const result = await removeWorkerWorktreeAsync(...args);
    // The orchestrator owns retries so it can recheck worker identity and cwd.
    if (result.deferred && args[1]) cancelDeferredCleanup(args[1]);
    return result;
  },
  syncWorkerWorktree,
  syncWorktreeFromWorker,
  resetWorktreeToHead,
  pruneWorktrees,
};

if (!parentPort) {
  throw new Error('worktree-worker must be launched as a Worker thread');
}

parentPort.on('message', async (msg: WorkerRequest) => {
  const { id, op, args } = msg;
  const fn = handlers[op];
  if (!fn) {
    parentPort!.postMessage({ id, ok: false, error: `Unknown worktree worker op: ${String(op)}` });
    return;
  }
  try {
    const result = await fn(...args);
    parentPort!.postMessage({ id, ok: true, result });
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    parentPort!.postMessage({ id, ok: false, error: e.message, name: e.name });
  }
});
