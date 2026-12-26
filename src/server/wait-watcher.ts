import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { configuredDataDir, controlPath } from './data-paths.js';

async function main(signal: AbortSignal): Promise<void> {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string' },
      'swarm-id': { type: 'string' },
      'since-seq': { type: 'string' },
      workers: { type: 'string' },
      channel: { type: 'string' },
      'wait-for-all-idle': { type: 'boolean' },
      'leads-only': { type: 'boolean' },
      timeout: { type: 'string', default: '300' },
      json: { type: 'boolean' },
    },
  });
  const timeout = Math.min(Number(values.timeout), 1800);
  if (!Number.isInteger(timeout) || timeout < 1) throw new Error('--timeout requires positive seconds');
  const since = values['since-seq'];
  if (since !== undefined && (!/^\d+$/.test(since) || !Number.isSafeInteger(Number(since)))) {
    throw new Error('--since-seq requires a nonnegative integer');
  }

  const path = controlPath(values['data-dir'] || configuredDataDir());
  const raw = readFileSync(path, 'utf8');
  let control;
  try {
    control = JSON.parse(raw);
  } catch {
    throw new Error(`Invalid JSON in ${path}`);
  }
  const token = control?.waitToken || control?.token;
  if (typeof control?.url !== 'string' || typeof token !== 'string' || !token) {
    throw new Error(`Missing control URL or token in ${path}`);
  }
  const endpoint = new URL(`${control.url.replace(/\/+$/, '')}/wait`);
  const params = endpoint.searchParams;
  params.set('timeout', String(timeout));
  if (values['swarm-id']) params.set('swarm_id', values['swarm-id']);
  if (since !== undefined) params.set('since_seq', since);
  if (values.workers) params.set('workers', values.workers);
  if (values.channel) params.set('channel', values.channel);
  if (values['wait-for-all-idle']) params.set('wait_for_all_idle', 'true');
  if (values['leads-only']) params.set('leads_only', 'true');

  const response = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.any([signal, AbortSignal.timeout((timeout + 15) * 1000)]),
  });
  if (!response.ok) throw new Error(`GET /wait failed (HTTP ${response.status} ${response.statusText})`);
  const payload = await response.json();
  const wake = payload?.result ?? payload;
  if (!wake?.reason || typeof wake.reason !== 'string' || !Number.isSafeInteger(wake.head) || wake.head < 0) {
    throw new Error('Invalid wake result from /wait');
  }
  if (values.json) {
    console.log(JSON.stringify(payload));
    return;
  }
  console.log([
    `reason=${wake.reason}`, `head=${wake.head}`, `messages=${wake.newMessages?.length ?? 0}`,
    `approvals=${wake.pendingApprovals?.length ?? 0}`, `alerts=${wake.systemAttention?.length ?? 0}`,
  ].join(' '));
}

const stop = new AbortController();
process.once('SIGINT', () => stop.abort());
process.once('SIGTERM', () => stop.abort());
try {
  await main(stop.signal);
} catch (error) {
  if (!stop.signal.aborted) {
    const message = error instanceof Error ? error.message : String(error);
    const cause = error instanceof Error && error.cause instanceof Error ? ` (${error.cause.message})` : '';
    console.error(`wait-watcher: ${message}${cause}`);
    process.exitCode = 1;
  }
}
