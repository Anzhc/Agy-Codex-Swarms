import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { CodexBinaryInfo, RuntimeProbeCandidate } from './types.js';

interface ParsedVersion {
  major: number;
  minor: number;
  patch: number;
  isPrerelease: boolean;
  raw: string;
}

const VERSION_RE = /(\d+)\.(\d+)\.(\d+)(-[A-Za-z0-9._-]+)?/;

export function parseCodexVersion(rawOutput: string): ParsedVersion | null {
  const m = VERSION_RE.exec(rawOutput);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    isPrerelease: Boolean(m[4]),
    raw: `${m[1]}.${m[2]}.${m[3]}${m[4] ?? ''}`,
  };
}

export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  // Stable release beats prerelease on same major.minor.patch
  if (a.isPrerelease !== b.isPrerelease) return a.isPrerelease ? -1 : 1;
  return a.raw.localeCompare(b.raw);
}

function probeBinary(binPath: string, source: string): {
  probed: { version: ParsedVersion; isCmdShim: boolean } | null;
  candidate: RuntimeProbeCandidate;
} {
  const isCmdShim = process.platform === 'win32' && /\.(cmd|bat|ps1)$/i.test(binPath);
  const t0 = Date.now();
  try {
    const out = execFileSync(isCmdShim ? `"${binPath}"` : binPath, ['--version'], {
      encoding: 'utf8',
      timeout: 8000,
      windowsHide: true,
      shell: isCmdShim,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const elapsedMs = Date.now() - t0;
    const parsed = parseCodexVersion(out);
    if (!parsed) {
      return {
        probed: null,
        candidate: {
          path: binPath, source, ok: false, version: null,
          error: `Unrecognized --version output: ${out.trim().slice(0, 80) || '(empty)'}`,
          elapsedMs,
        },
      };
    }
    return {
      probed: { version: parsed, isCmdShim },
      candidate: { path: binPath, source, ok: true, version: parsed.raw, error: null, elapsedMs },
    };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    return {
      probed: null,
      candidate: {
        path: binPath, source, ok: false, version: null,
        error: (e.code ? `${e.code}: ` : '') + (e.message ? e.message.slice(0, 160) : 'probe failed'),
        elapsedMs: Date.now() - t0,
      },
    };
  }
}

function collectCandidatePaths(): Array<{ path: string; source: string; priority: number }> {
  const candidates: Array<{ path: string; source: string; priority: number }> = [];
  const seen = new Set<string>();
  const add = (p: string, source: string, priority: number) => {
    const norm = p.toLowerCase();
    if (seen.has(norm)) return;
    if (existsSync(p)) {
      seen.add(norm);
      candidates.push({ path: p, source, priority });
    }
  };

  if (process.env.CODEX_BIN) {
    add(process.env.CODEX_BIN, 'env:CODEX_BIN', 100);
  }

  const home = homedir();

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming');

    // Global npm native vendor exe (avoids cmd.exe wrapper, includes sibling helpers!)
    // Codex >= 0.177 uses vendor/<triple>/bin/codex.exe; older versions used vendor/<triple>/codex/codex.exe
    for (const [pkg, triple] of [
      ['codex-win32-x64', 'x86_64-pc-windows-msvc'],
      ['codex-win32-arm64', 'aarch64-pc-windows-msvc'],
    ]) {
      add(
        join(appData, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'),
        `npm:@openai/${pkg}`,
        50,
      );
      add(
        join(appData, 'npm', 'node_modules', '@openai', 'codex', 'node_modules', '@openai', pkg, 'vendor', triple, 'codex', 'codex.exe'),
        `npm:@openai/${pkg}-legacy`,
        45,
      );
    }

    // VS Code OpenAI ChatGPT/Codex extension bundled binaries (also include full sibling helpers)
    const vscodeExt = join(home, '.vscode', 'extensions');
    if (existsSync(vscodeExt)) {
      try {
        for (const entry of readdirSync(vscodeExt)) {
          if (!/^openai\.chatgpt-/i.test(entry)) continue;
          for (const archDir of ['windows-x86_64', 'windows-arm64']) {
            const exe = join(vscodeExt, entry, 'bin', archDir, 'codex.exe');
            add(exe, `vscode:${entry}`, 40);
          }
        }
      } catch {
        // Ignore unreadable extensions folder
      }
    }

    // Codex cached sandbox bin (lacks sibling code-mode-host.exe, so lowest native priority)
    add(join(home, '.codex', '.sandbox-bin', 'codex.exe'), 'codex:sandbox-bin', 15);

    // Fallback: npm shim and PATH entries (pnpm, nvm, fnm, volta, scoop, winget, custom prefixes)
    add(join(appData, 'npm', 'codex.cmd'), 'npm:shim', 10);
    try {
      const whereOut = execFileSync('where.exe', ['codex'], {
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of whereOut.split(/\r?\n/)) {
        const p = line.trim();
        if (!p || /\.ps1$/i.test(p)) continue;
        const isShim = /\.(cmd|bat)$/i.test(p);
        add(p, isShim ? 'PATH:shim' : 'PATH', isShim ? 10 : 25);
      }
    } catch {
      // PATH lookup is best effort
    }
  } else {
    // Unix/macOS candidates via PATH + common dirs
    const commonDirs = [
      join(home, '.local', 'bin'),
      '/usr/local/bin',
      '/opt/homebrew/bin',
      join(home, '.codex', '.sandbox-bin'),
    ];
    for (const d of commonDirs) {
      add(join(d, 'codex'), `dir:${d}`, 30);
    }
    try {
      const whichOut = execFileSync('which', ['-a', 'codex'], {
        encoding: 'utf8',
        timeout: 3000,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
      for (const line of whichOut.split(/\r?\n/)) {
        const p = line.trim();
        if (p) add(p, 'PATH', 25);
      }
    } catch {
      // Ignore
    }
  }

  return candidates;
}

let cachedBinary: CodexBinaryInfo | null = null;
let cachedAtIso: string | null = null;
let lastCodexCandidates: RuntimeProbeCandidate[] = [];

export function getCodexProbeDiagnostics(): { checkedAt: string | null; candidates: RuntimeProbeCandidate[] } {
  return { checkedAt: cachedAtIso, candidates: [...lastCodexCandidates] };
}

export function locateCodexBinary(forceRefresh = false): CodexBinaryInfo {
  if (cachedBinary && !forceRefresh) return cachedBinary;

  const checked: RuntimeProbeCandidate[] = [];
  // Explicit CODEX_BIN override takes precedence if valid
  if (process.env.CODEX_BIN) {
    if (existsSync(process.env.CODEX_BIN)) {
      const res = probeBinary(process.env.CODEX_BIN, 'env:CODEX_BIN');
      checked.push(res.candidate);
      if (res.probed) {
        cachedBinary = {
          path: process.env.CODEX_BIN,
          version: res.probed.version.raw,
          source: 'env:CODEX_BIN',
          isCmdShim: res.probed.isCmdShim,
        };
        cachedAtIso = new Date().toISOString();
        lastCodexCandidates = checked;
        return cachedBinary;
      }
    } else {
      checked.push({ path: process.env.CODEX_BIN, source: 'env:CODEX_BIN', ok: false, version: null, error: 'File does not exist' });
    }
  }

  const candidates = collectCandidatePaths();
  let best: {
    info: CodexBinaryInfo;
    version: ParsedVersion;
    priority: number;
    mtime: number;
  } | null = null;

  for (const cand of candidates) {
    const res = probeBinary(cand.path, cand.source);
    checked.push(res.candidate);
    if (!res.probed) continue;
    const probed = res.probed;
    let mtime = 0;
    try {
      mtime = statSync(cand.path).mtimeMs;
    } catch {
      // Ignore
    }
    const info: CodexBinaryInfo = {
      path: cand.path,
      version: probed.version.raw,
      source: cand.source,
      isCmdShim: probed.isCmdShim,
    };

    if (!best) {
      best = { info, version: probed.version, priority: cand.priority, mtime };
      continue;
    }

    const cmp = compareVersions(probed.version, best.version);
    if (
      cmp > 0 ||
      (cmp === 0 && !info.isCmdShim && best.info.isCmdShim) ||
      (cmp === 0 && info.isCmdShim === best.info.isCmdShim && cand.priority > best.priority) ||
      (cmp === 0 && cand.priority === best.priority && mtime > best.mtime)
    ) {
      best = { info, version: probed.version, priority: cand.priority, mtime };
    }
  }

  cachedAtIso = new Date().toISOString();
  lastCodexCandidates = checked;
  if (!best) {
    throw new Error(
      'Could not find a working `codex` CLI binary. Install with `npm i -g @openai/codex@latest` or set CODEX_BIN.',
    );
  }

  cachedBinary = best.info;
  return cachedBinary;
}
