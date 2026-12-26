import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { compareVersions, parseCodexVersion } from './codex-locator.js';
import type { RuntimeBinaryInfo } from './types.js';

const windows = process.platform === 'win32';
let cached: RuntimeBinaryInfo | undefined;

function probe(path: string, source: string) {
  const isCmdShim = windows && /\.(cmd|bat|ps1)$/i.test(path);
  try {
    const output = execFileSync(isCmdShim ? `"${path}"` : path, ['--version'], {
      encoding: 'utf8', timeout: 5000, windowsHide: true, shell: isCmdShim,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const version = parseCodexVersion(output);
    if (!version) return null;
    const info: RuntimeBinaryInfo = {
      runtime: 'gemini', available: true, path, source, version: version.raw, isCmdShim,
    };
    return { version, info };
  } catch {
    return null;
  }
}

function candidates() {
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
    add(join(local, 'Programs', 'antigravity', 'agy.exe'), 'antigravity');
    add(join(userHome, '.local', 'bin', 'agy.exe'), 'user:local');
    add(join(npm, 'agy.cmd'), 'npm:shim');
    add(join(npm, 'agy.exe'), 'npm');
  } else {
    for (const dir of [join(home, '.gemini', 'bin'), join(home, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin']) {
      add(join(dir, 'agy'), dir.endsWith('.gemini/bin') ? 'gemini:bin' : `dir:${dir}`);
    }
  }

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
  const all = [...paths.values()];
  return windows && all.some(({ path }) => /\.(cmd|exe)$/i.test(path))
    ? all.filter(({ path }) => !/\.ps1$/i.test(path))
    : all;
}

export function locateAgyBinary(forceRefresh = false): RuntimeBinaryInfo {
  if (cached && !forceRefresh) return cached;
  const override = process.env.AGY_BIN;
  if (override && existsSync(override)) {
    const found = probe(resolve(override), 'env:AGY_BIN');
    if (found) return (cached = found.info);
  }

  let best: ReturnType<typeof probe> = null;
  for (const { path, source } of candidates()) {
    const found = probe(path, source);
    if (!found) continue;
    const cmp = best ? compareVersions(found.version, best.version) : 1;
    if (cmp > 0 || (cmp === 0 && best?.info.isCmdShim && !found.info.isCmdShim)) best = found;
  }
  cached = best?.info ?? {
    runtime: 'gemini', available: false, path: null, version: null, source: 'not-found',
    error: 'Antigravity CLI (`agy`) not found. Install `agy` (e.g. ~/.gemini/bin/agy) and sign in with Google, or set AGY_BIN.',
  };
  return cached;
}
