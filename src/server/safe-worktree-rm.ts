import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { BoardStore } from './board-store.js';
import { configuredDataDir, defaultDataDir } from './data-paths.js';
import { cleanupDeadRepoWorktrees, type WorktreePruneResult } from './worktree-manager.js';

const usage = `Usage: node dist/server/safe-worktree-rm.mjs [--repo DIR] (--all-dead | --path DIR ...) [options]

  --dry-run          Preview without changing files or Git (defaults to --all-dead)
  --all-dead         Inspect linked agy-codex-swarms/* and oaiswarm/* checkouts
  --path DIR         Select a verified linked swarm checkout (repeatable)
  --force            Allow dirty, unmerged or in-progress dead worktrees
  --delete-branches  Delete merged branches, or unmerged branches with --force
  --repo DIR         Git workspace (default: current directory)
  --data-dir DIR     Override plugin data directory for live worker protection
  --json             Print structured results
  --help             Show this help

Live workers, user locks and the main checkout are always protected.`;

export function runSafeWorktreeRm(argv: string[]): WorktreePruneResult & { ok: boolean } {
  const { values } = parseArgs({
    args: argv,
    options: {
      repo: { type: 'string' }, path: { type: 'string', multiple: true }, 'data-dir': { type: 'string' },
      'all-dead': { type: 'boolean' }, 'dry-run': { type: 'boolean' }, force: { type: 'boolean' },
      'delete-branches': { type: 'boolean' }, json: { type: 'boolean' }, help: { type: 'boolean' },
    },
  });
  if (values.help) return {
    ok: true, summary: usage, removedCount: 0, freedBytes: 0, prunedGitWorktrees: false, stillLocked: [],
  };
  if (values.path && values['all-dead']) throw new Error('Choose either --all-dead or --path.');
  if (!values.path && !values['all-dead'] && !values['dry-run']) throw new Error('Specify --all-dead, --path or --dry-run.');
  if ([values.repo, values['data-dir'], ...(values.path ?? [])].some(p => p !== undefined && !p.trim())) {
    throw new Error('Expected a non-empty path.');
  }
  const workspaceDir = resolve(values.repo ?? process.cwd());
  const dataDir = resolve(values['data-dir'] ?? configuredDataDir() ?? defaultDataDir());
  const disk = BoardStore.readWorktreeReferences(dataDir, true);
  if (!disk.ok) throw new Error('Cannot safely read worker state. ' + disk.errors.join(' '));
  const result = cleanupDeadRepoWorktrees({
    dataDir, workspaceDir, workspaceDirs: [...disk.workspaceDirs], worktreeRoots: disk.worktreeRoots,
    activeWorktreePaths: disk.protectedPaths, killedWorktrees: disk.killedWorktrees,
    dryRun: values['dry-run'], paths: values.path, force: values.force,
    deleteBranches: values['delete-branches'] === true, forceDeleteBranches: values.force,
  });
  for (const ref of result.cleanedWorktrees ?? []) BoardStore.clearKilledWorktree(dataDir, ref);
  const refused = result.details?.some(d => d.action === 'failed' ||
    (values.path && d.action !== 'removed' && d.action !== 'candidate'));
  return { ...result, ok: !refused };
}

function main(argv: string[]) {
  const json = argv.includes('--json');
  try {
    const result = runSafeWorktreeRm(argv);
    if (json) console.log(JSON.stringify(result));
    else {
      for (const item of result.details ?? []) {
        console.log([
          item.action, item.path, item.branch,
          item.locked ? 'locked (' + (item.lockReason ?? 'user') + ')' : 'unlocked',
          item.dirtyFiles === undefined ? '' : `${item.dirtyFiles} dirty files, ${item.unmergedCommits} unmerged commits`,
          item.reason, item.branchNote,
        ].filter(Boolean).join(' | '));
      }
      console.log(result.summary);
    }
    if (!result.ok) process.exitCode = 1;
  } catch (err) {
    const error = (err as Error).message;
    if (json) console.log(JSON.stringify({ ok: false, error }));
    else console.error(error + '\n' + usage);
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) main(process.argv.slice(2));
