import { execFile, execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { compareVersions, parseCodexVersion } from './codex-locator.js';
import type { RuntimeBinaryInfo, RuntimeProbeCandidate } from './types.js';

const windows = process.platform === 'win32';
const PROBE_TIMEOUT_MS = 12_000;
const NEGATIVE_CACHE_TTL_MS = 30_000;

let cached: RuntimeBinaryInfo | undefined;
let cachedAtMs = 0;
let lastCandidates: RuntimeProbeCandidate[] = [];

function formatProbeError(err: unknown): string {
  if (!err || typeof err !== 'object') return String(err ?? 'probe failed');
  const e = err as { code?: string; killed?: boolean; signal?: string; stderr?: string; message?: string };
  if (e.killed || e.signal === 'SIGTERM' || e.code === 'ETIMEDOUT') {
    return `timed out after ${Math.round(PROBE_TIMEOUT_MS / 1000)}s`;
  }
  const stderr = typeof e.stderr === 'string' ? e.stderr.trim().slice(0, 160) : '';
  if (stderr) return stderr;
  return (e.code ? `${e.code}: ` : '') + (e.message ? e.message.slice(0, 160) : 'probe failed');
}

function probe(path: string, source: string) {
  const isCmdShim = windows && /\.(cmd|bat|ps1)$/i.test(path);
  const t0 = Date.now();
  try {
    const output = execFileSync(isCmdShim ? `"${path}"` : path, ['--version'], {
      encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, windowsHide: true, shell: isCmdShim,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const elapsedMs = Date.now() - t0;
    const version = parseCodexVersion(output);
    if (!version) {
      return {
        found: null,
        candidate: {
          path, source, ok: false, version: null,
          error: `Unrecognized --version output: ${output.trim().slice(0, 80) || '(empty)'}`,
          elapsedMs,
        } satisfies RuntimeProbeCandidate,
      };
    }
    const info: RuntimeBinaryInfo = {
      runtime: 'gemini', available: true, path, source, version: version.raw, isCmdShim,
      checkedAt: new Date().toISOString(),
    };
    return {
      found: { version, info },
      candidate: { path, source, ok: true, version: version.raw, error: null, elapsedMs } satisfies RuntimeProbeCandidate,
    };
  } catch (err) {
    return {
      found: null,
      candidate: {
        path, source, ok: false, version: null, error: formatProbeError(err), elapsedMs: Date.now() - t0,
      } satisfies RuntimeProbeCandidate,
    };
  }
}

function probeAsync(path: string, source: string): Promise<ReturnType<typeof probe>> {
  const isCmdShim = windows && /\.(cmd|bat|ps1)$/i.test(path);
  const t0 = Date.now();
  return new Promise((resolveProbe) => {
    execFile(
      isCmdShim ? `"${path}"` : path,
      ['--version'],
      { encoding: 'utf8', timeout: PROBE_TIMEOUT_MS, windowsHide: true, shell: isCmdShim },
      (err, stdout, stderr) => {
        const elapsedMs = Date.now() - t0;
        if (err) {
          resolveProbe({
            found: null,
            candidate: {
              path, source, ok: false, version: null,
              error: formatProbeError({ ...err, stderr }),
              elapsedMs,
            },
          });
          return;
        }
        const version = parseCodexVersion(String(stdout ?? ''));
        if (!version) {
          resolveProbe({
            found: null,
            candidate: {
              path, source, ok: false, version: null,
              error: `Unrecognized --version output: ${String(stdout ?? '').trim().slice(0, 80) || '(empty)'}`,
              elapsedMs,
            },
          });
          return;
        }
        const info: RuntimeBinaryInfo = {
          runtime: 'gemini', available: true, path, source, version: version.raw, isCmdShim,
          checkedAt: new Date().toISOString(),
        };
        resolveProbe({
          found: { version, info },
          candidate: { path, source, ok: true, version: version.raw, error: null, elapsedMs },
        });
      },
    );
  });
}

function candidates(includePathLookup = true) {
  const paths = new Map<string, { path: string; source: string }>();
  function add(path: string, source: string) {
    const key = windows ? path.toLowerCase() : path;
    if (!paths.has(key) && existsSync(path)) paths.set(key, { path, source });
  }

  const home = homedir();
  if (windows) {
    const userHome = process.env.USERPROFILE || home;
    const local = process.env.LOCALAPPDATA || join(home, 'AppData', 'Local');
    const npm = join(process.env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm');
    add(join(userHome, '.gemini', 'bin', 'agy.exe'), 'gemini:bin');
    add(join(userHome, '.gemini', 'bin', 'agy.cmd'), 'gemini:bin-shim');
    add(join(local, 'Programs', 'Antigravity', 'bin', 'agy.exe'), 'antigravity:bin');
    add(join(local, 'Programs', 'Antigravity', 'bin', 'agy.cmd'), 'antigravity:bin-shim');
    add(join(local, 'Programs', 'antigravity', 'agy.exe'), 'antigravity');
    add(join(userHome, '.local', 'bin', 'agy.exe'), 'user:local');
    add(join(npm, 'agy.cmd'), 'npm:shim');
    add(join(npm, 'agy.exe'), 'npm');
  } else {
    for (const dir of [join(home, '.gemini', 'bin'), join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin']) {
      add(join(dir, 'agy'), dir.endsWith('.gemini/bin') ? 'gemini:bin' : `dir:${dir}`);
    }
  }

  if (includePathLookup) {
    try {
      const output = execFileSync(windows ? 'where.exe' : 'which', windows ? ['agy'] : ['-a', 'agy'], {
        encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of output.split(/\r?\n/)) {
        if (line.trim()) add(line.trim(), 'PATH');
      }
    } catch {
      // PATH lookup is best effort, including when the CLI isn't installed.
    }
  }
  const all = [...paths.values()];
  return windows && all.some(({ path }) => /\.(cmd|exe)$/i.test(path))
    ? all.filter(({ path }) => !/\.ps1$/i.test(path))
    : all;
}

async function candidatesAsync() {
  const base = candidates(false);
  const paths = new Map<string, { path: string; source: string }>();
  const add = (path: string, source: string) => {
    const key = windows ? path.toLowerCase() : path;
    if (!paths.has(key) && existsSync(path)) paths.set(key, { path, source });
  };
  for (const item of base) add(item.path, item.source);

  await new Promise<void>((done) => {
    execFile(
      windows ? 'where.exe' : 'which',
      windows ? ['agy'] : ['-a', 'agy'],
      { encoding: 'utf8', timeout: 3000, windowsHide: true },
      (err, stdout) => {
        if (!err && stdout) {
          for (const line of stdout.split(/\r?\n/)) {
            if (line.trim()) add(line.trim(), 'PATH');
          }
        }
        done();
      },
    );
  });

  const all = [...paths.values()];
  return windows && all.some(({ path }) => /\.(cmd|exe)$/i.test(path))
    ? all.filter(({ path }) => !/\.ps1$/i.test(path))
    : all;
}

function cacheIsFresh(nowMs: number): boolean {
  if (!cached) return false;
  if (cached.available) return true;
  return nowMs - cachedAtMs < NEGATIVE_CACHE_TTL_MS;
}

function notFoundInfo(checkedCandidates: RuntimeProbeCandidate[]): RuntimeBinaryInfo {
  const firstErr = checkedCandidates.find((c) => c.error)?.error;
  const detail = checkedCandidates.length > 0 && firstErr
    ? ` Found ${checkedCandidates.length} candidate(s) but probe failed (${firstErr}).`
    : '';
  return {
    runtime: 'gemini',
    available: false,
    path: null,
    version: null,
    source: 'not-found',
    checkedAt: new Date().toISOString(),
    error: `Antigravity CLI (\`agy\`) not found.${detail} Install \`agy\` (e.g. ~/.gemini/bin/agy) and sign in with Google, or set AGY_BIN.`,
  };
}

export function resetAgyBinaryCache(): void {
  cached = undefined;
  cachedAtMs = 0;
  lastCandidates = [];
}

export function getAgyProbeDiagnostics(): RuntimeProbeCandidate[] {
  return [...lastCandidates];
}

export function locateAgyBinary(forceRefresh = false): RuntimeBinaryInfo {
  const nowMs = Date.now();
  if (!forceRefresh && cacheIsFresh(nowMs)) return cached!;

  const checked: RuntimeProbeCandidate[] = [];
  const override = process.env.AGY_BIN;
  if (override) {
    const resolved = resolve(override);
    if (existsSync(resolved)) {
      const res = probe(resolved, 'env:AGY_BIN');
      checked.push(res.candidate);
      if (res.found) {
        lastCandidates = checked;
        cachedAtMs = Date.now();
        return (cached = res.found.info);
      }
    } else {
      checked.push({ path: resolved, source: 'env:AGY_BIN', ok: false, version: null, error: 'File does not exist' });
    }
  }

  let best: NonNullable<ReturnType<typeof probe>['found']> | null = null;
  for (const { path, source } of candidates()) {
    const res = probe(path, source);
    checked.push(res.candidate);
    if (!res.found) continue;
    const cmp = best ? compareVersions(res.found.version, best.version) : 1;
    if (cmp > 0 || (cmp === 0 && best?.info.isCmdShim && !res.found.info.isCmdShim)) best = res.found;
  }

  lastCandidates = checked;
  cachedAtMs = Date.now();
  cached = best?.info ?? notFoundInfo(checked);
  return cached;
}

export async function locateAgyBinaryAsync(forceRefresh = false): Promise<RuntimeBinaryInfo> {
  const nowMs = Date.now();
  if (!forceRefresh && cacheIsFresh(nowMs)) return cached!;

  const checked: RuntimeProbeCandidate[] = [];
  const override = process.env.AGY_BIN;
  if (override) {
    const resolved = resolve(override);
    if (existsSync(resolved)) {
      const res = await probeAsync(resolved, 'env:AGY_BIN');
      checked.push(res.candidate);
      if (res.found) {
        lastCandidates = checked;
        cachedAtMs = Date.now();
        return (cached = res.found.info);
      }
    } else {
      checked.push({ path: resolved, source: 'env:AGY_BIN', ok: false, version: null, error: 'File does not exist' });
    }
  }

  let best: NonNullable<ReturnType<typeof probe>['found']> | null = null;
  for (const { path, source } of await candidatesAsync()) {
    const res = await probeAsync(path, source);
    checked.push(res.candidate);
    if (!res.found) continue;
    const cmp = best ? compareVersions(res.found.version, best.version) : 1;
    if (cmp > 0 || (cmp === 0 && best?.info.isCmdShim && !res.found.info.isCmdShim)) best = res.found;
  }

  lastCandidates = checked;
  cachedAtMs = Date.now();
  cached = best?.info ?? notFoundInfo(checked);
  return cached;
}
