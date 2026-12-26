import { parentPort } from 'node:worker_threads';
import {
  isGitRepoWithHead,
  mergeBranchIntoTarget,
  mergeManyWorktrees,
  mergeWorkerWorktree,
  pruneWorktrees,
  removeTeamIntegrationBranch,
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
  syncWorkerWorktree,
  syncWorktreeFromWorker,
  resetWorktreeToHead,
  pruneWorktrees,
};

if (!parentPort) {
  throw new Error('worktree-worker must be launched as a Worker thread');
}

parentPort.on('message', (msg: WorkerRequest) => {
  const { id, op, args } = msg;
  const fn = handlers[op];
  if (!fn) {
    parentPort!.postMessage({ id, ok: false, error: `Unknown worktree worker op: ${String(op)}` });
    return;
  }
  try {
    const result = fn(...args);
    parentPort!.postMessage({ id, ok: true, result });
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    parentPort!.postMessage({ id, ok: false, error: e.message, name: e.name });
  }
});
