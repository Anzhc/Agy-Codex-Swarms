import { z } from 'zod/v4';

export const COMMON_PARAM_HINTS: Record<string, string> = {
  reasoning_effort: 'effort', reasoningEffort: 'effort',
  message: 'text', content: 'text', body: 'text',
  worker_name: 'worker', workerName: 'worker', agent: 'worker',
  files: 'owned_files', paths: 'owned_files', ownedFiles: 'owned_files',
  stat: 'stat_only', statOnly: 'stat_only', dryRun: 'dry_run',
  proposalId: 'proposal_id', artifactId: 'artifact_id', swarmId: 'swarm_id',
  includeImage: 'include_image', sinceSeq: 'since_seq', groupOnly: 'group_only',
  ttlSeconds: 'ttl_seconds', waitSeconds: 'wait_seconds', releaseOnTurnEnd: 'release_on_turn_end',
  ownershipMode: 'ownership_mode', completionGate: 'completion_gate', autoCompact: 'auto_compact',
  shareDeps: 'share_deps', sharePaths: 'share_paths', continueSlice: 'continue_slice', forkFromSelf: 'fork_from_self',
  verifyCommand: 'verify_command', verifyTimeoutSeconds: 'verify_timeout_seconds',
  wakeOnUrgent: 'wake_on_urgent', includeDiff: 'include_diff', resetWorktree: 'reset_worktree',
  fast: 'service_tier', fast_mode: 'service_tier', fastMode: 'service_tier', serviceTier: 'service_tier',
};

export function assertNoUnknownKeys(raw: Record<string, unknown>, allowedKeys: Iterable<string>, toolName: string): void {
  const valid = new Set(allowedKeys);
  const unknown = Object.keys(raw).filter(key => !valid.has(key));
  if (!unknown.length) return;
  const details = unknown.map(key => {
    const hint = COMMON_PARAM_HINTS[key];
    return valid.has(hint) ? `${key} (did you mean "${hint}"?)` : key;
  });
  throw new Error(`${toolName}: Unknown parameter${unknown.length > 1 ? 's' : ''}: ${details.join(', ')}. Valid keys: ${[...valid].join(', ') || '(none)'}.`);
}

export function parseStrictObject<T extends z.ZodRawShape>(shape: T, raw: unknown, toolName: string) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    assertNoUnknownKeys(raw as Record<string, unknown>, Object.keys(shape), toolName);
  }
  return z.strictObject(shape).parse(raw);
}
