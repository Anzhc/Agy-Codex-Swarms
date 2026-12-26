import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

export const THUMB_MIN_BYTES = 160 * 1024;
export const THUMB_MAX_WIDTH = 480;
export const ARTIFACT_OPEN_RANGE_MAX_BYTES = 1024 * 1024;
export const MAX_ARTIFACT_RANGE_CHUNK_BYTES = 2 * 1024 * 1024;
export const MAX_UNRANGED_ARTIFACT_BYTES = 4 * 1024 * 1024;
export const VIDEO_OPEN_RANGE_MAX_BYTES = ARTIFACT_OPEN_RANGE_MAX_BYTES;
export const MAX_VIDEO_RANGE_CHUNK_BYTES = MAX_ARTIFACT_RANGE_CHUNK_BYTES;
export const MAX_UNRANGED_VIDEO_BYTES = MAX_UNRANGED_ARTIFACT_BYTES;
export const DEFAULT_TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;

const THUMB_CONCURRENCY = 2;
let activeThumbJobs = 0;
const thumbQueue: Array<() => void> = [];
const inFlightThumbs = new Map<string, Promise<ThumbnailResult | null>>();
let ffmpegAvailable: boolean | null = null;

export type ByteRangeParseResult =
  | { kind: 'none' }
  | { kind: 'unsatisfiable' }
  | { kind: 'partial'; start: number; end: number };

export interface ThumbnailResult {
  filePath: string;
  mimeType: string;
  size: number;
  mtimeMs: number;
}

export function parseByteRange(
  rangeHeader: string | undefined,
  totalSize: number,
  maxOpenRangeBytes?: number,
  maxChunkBytes?: number,
): ByteRangeParseResult {
  if (!rangeHeader) return { kind: 'none' };
  const trimmed = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmed)) return { kind: 'none' };
  const spec = trimmed.slice(6).trim();
  // Multi-range requests are uncommon; fall back to full 200 rather than multipart/byteranges.
  if (!spec || spec.includes(',')) return { kind: 'none' };
  const dash = spec.indexOf('-');
  if (dash < 0) return { kind: 'none' };

  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();
  if (totalSize <= 0) return { kind: 'unsatisfiable' };

  let start: number;
  let end: number;

  if (!startStr && endStr) {
    // Suffix byte range: bytes=-500
    if (!/^\d+$/.test(endStr)) return { kind: 'none' };
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { kind: 'unsatisfiable' };
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
    if (maxChunkBytes && maxChunkBytes > 0 && end - start + 1 > maxChunkBytes) {
      start = Math.max(0, end - maxChunkBytes + 1);
    }
  } else if (startStr) {
    if (!/^\d+$/.test(startStr)) return { kind: 'none' };
    start = Number(startStr);
    if (!Number.isSafeInteger(start) || start < 0) return { kind: 'none' };
    if (start >= totalSize) return { kind: 'unsatisfiable' };
    if (endStr) {
      if (!/^\d+$/.test(endStr)) return { kind: 'none' };
      const parsedEnd = Number(endStr);
      if (!Number.isSafeInteger(parsedEnd) || parsedEnd < start) return { kind: 'unsatisfiable' };
      end = Math.min(parsedEnd, totalSize - 1);
      if (maxChunkBytes && maxChunkBytes > 0) {
        end = Math.min(end, start + maxChunkBytes - 1);
      }
    } else {
      end = totalSize - 1;
      const openCap = maxOpenRangeBytes && maxOpenRangeBytes > 0
        ? (maxChunkBytes && maxChunkBytes > 0 ? Math.min(maxOpenRangeBytes, maxChunkBytes) : maxOpenRangeBytes)
        : maxChunkBytes;
      if (openCap && openCap > 0) {
        end = Math.min(end, start + openCap - 1);
      }
    }
  } else {
    return { kind: 'none' };
  }

  if (start > end || start < 0 || end >= totalSize) return { kind: 'unsatisfiable' };
  return { kind: 'partial', start, end };
}

export async function readFileSliceAsync(filePath: string, start: number, end: number): Promise<Buffer> {
  const length = Math.max(0, end - start + 1);
  if (length === 0) return Buffer.alloc(0);
  const fh = await open(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await fh.read(buf, offset, length - offset, start + offset);
      if (bytesRead <= 0) break;
      offset += bytesRead;
    }
    return offset === length ? buf : buf.subarray(0, offset);
  } finally {
    await fh.close();
  }
}

const TEXT_DOC_EXT_RE = /\.(?:md|markdown|mdx|txt|json|jsonl|jsonc|yaml|yml|toml|csv|tsv|log|ts|tsx|js|jsx|mjs|cjs|py|rs|go|java|c|cpp|h|hpp|cs|wgsl|glsl|hlsl|html|css|scss|xml|sql|sh|bash|ps1|ini|cfg|env)$/i;
const BINARY_EXT_RE = /\.(?:zip|gz|tar|bz2|xz|7z|rar|bin|exe|dll|pdf|png|jpe?g|webp|gif|svg|mp4|webm|mov|mp3|wav)$/i;

export function isTextPreviewableArtifact(artifact: {
  kind?: string; mimeType?: string | null; sourcePath?: string | null; storedFilename?: string | null;
}): boolean {
  const { kind } = artifact;
  const mime = artifact.mimeType || '';
  const name = artifact.sourcePath || artifact.storedFilename || '';
  if (kind === 'image' || kind === 'video' || /^(?:image|video|audio)\//i.test(mime) ||
      /^application\/(?:zip|x-zip-compressed|pdf|gzip)\b/i.test(mime) || BINARY_EXT_RE.test(name)) return false;
  return kind === 'report' || kind === 'markdown' || /^text\//i.test(mime) ||
    /json|xml|yaml|javascript|typescript/i.test(mime) || TEXT_DOC_EXT_RE.test(name);
}

export function textPreviewLimit(value: string | null): number {
  const bytes = value ? Number(value) : NaN;
  return Number.isFinite(bytes) ? Math.max(1024, Math.min(Math.floor(bytes), MAX_TEXT_PREVIEW_BYTES))
    : DEFAULT_TEXT_PREVIEW_MAX_BYTES;
}

export function summaryPreview(summary: string, maxBytes: number) {
  const sizeBytes = Buffer.byteLength(summary, 'utf8');
  if (sizeBytes <= maxBytes) return { sizeBytes, text: summary, returnedBytes: sizeBytes, truncated: false };
  // Buffer.write stops at a complete code point and never allocates the whole encoded summary.
  const bytes = Buffer.allocUnsafe(maxBytes);
  const returnedBytes = bytes.write(summary, 'utf8');
  return { sizeBytes, text: bytes.toString('utf8', 0, returnedBytes), returnedBytes, truncated: true };
}

export async function readTextPreviewSliceAsync(
  filePath: string, totalSize: number, maxBytes: number,
): Promise<{ text: string; returnedBytes: number; truncated: boolean }> {
  const sliceLen = Math.min(totalSize, maxBytes);
  const bytes = await readFileSliceAsync(filePath, 0, sliceLen - 1);
  // Streaming decode holds back an incomplete final UTF-8 character. Keep any BOM in the byte count.
  const truncated = totalSize > bytes.length;
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: truncated });
  return { text, returnedBytes: Buffer.byteLength(text, 'utf8'), truncated };
}

export function buildArtifactCacheHeaders(params: {
  artifactId: string;
  referenceOnly?: boolean;
  isThumb?: boolean;
  size: number;
  mtimeMs: number;
}): { etag: string; cacheControl: string } {
  const safeId = params.artifactId.replace(/[^a-zA-Z0-9_-]/g, '');
  const variant = params.isThumb ? '-thumb' : '';
  if (params.referenceOnly) {
    return {
      etag: `"art-${safeId}${variant}-${params.size}-${Math.floor(params.mtimeMs)}"`,
      cacheControl: 'private, max-age=300',
    };
  }
  return {
    etag: `"art-${safeId}${variant}-${params.size}"`,
    cacheControl: 'private, max-age=86400, immutable',
  };
}

export function matchesIfNoneMatch(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  return trimmed
    .split(',')
    .map((part) => part.trim().replace(/^W\//, ''))
    .includes(etag);
}

function acquireThumbSlot(): Promise<void> {
  if (activeThumbJobs < THUMB_CONCURRENCY) {
    activeThumbJobs += 1;
    return Promise.resolve();
  }
  return new Promise((res) => {
    thumbQueue.push(() => {
      activeThumbJobs += 1;
      res();
    });
  });
}

function releaseThumbSlot(): void {
  activeThumbJobs = Math.max(0, activeThumbJobs - 1);
  const next = thumbQueue.shift();
  if (next) next();
}

function runCommandAsync(
  bin: string,
  args: string[],
  opts: { timeoutMs: number; env?: NodeJS.ProcessEnv },
): Promise<boolean> {
  return new Promise((res) => {
    execFile(
      bin,
      args,
      { windowsHide: true, timeout: opts.timeoutMs, env: opts.env, maxBuffer: 512 * 1024 },
      (err) => res(!err),
    );
  });
}

async function hasFfmpeg(): Promise<boolean> {
  if (ffmpegAvailable !== null) return ffmpegAvailable;
  ffmpegAvailable = await runCommandAsync('ffmpeg', ['-version'], { timeoutMs: 2500 });
  return ffmpegAvailable;
}

const WIN_POWERSHELL_RESIZE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName System.Drawing',
  '$src = $env:AGY_CODEX_SWARMS_THUMB_SRC',
  '$dst = $env:AGY_CODEX_SWARMS_THUMB_DST',
  '$maxW = [int]$env:AGY_CODEX_SWARMS_THUMB_MAXW',
  '$img = [System.Drawing.Image]::FromFile($src)',
  'try {',
  '  $w = $img.Width; $h = $img.Height',
  '  if ($w -gt $maxW -and $w -gt 0 -and $h -gt 0) {',
  '    $newW = $maxW',
  '    $newH = [Math]::Max(1, [int][Math]::Round($h * ($maxW / [double]$w)))',
  '  } else { $newW = $w; $newH = $h }',
  '  $bmp = New-Object System.Drawing.Bitmap($newW, $newH)',
  '  try {',
  '    $g = [System.Drawing.Graphics]::FromImage($bmp)',
  '    try {',
  '      $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
  '      $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
  '      $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality',
  '      $g.Clear([System.Drawing.Color]::FromArgb(255, 20, 20, 24))',
  '      $g.DrawImage($img, 0, 0, $newW, $newH)',
  '    } finally { $g.Dispose() }',
  '    $codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" } | Select-Object -First 1',
  '    $ep = New-Object System.Drawing.Imaging.EncoderParameters(1)',
  '    $ep.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]82)',
  '    $bmp.Save($dst, $codec, $ep)',
  '  } finally { $bmp.Dispose() }',
  '} finally { $img.Dispose() }',
].join('\n');

export function thumbCachePathFor(artifactsDir: string, artifactId: string): string | null {
  if (!/^[a-f0-9-]+$/i.test(artifactId)) return null;
  return join(artifactsDir, '.thumbs', `${artifactId}-w${THUMB_MAX_WIDTH}.jpg`);
}

function isSafePlainDir(dirPath: string): boolean {
  const st = lstatSync(dirPath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  try {
    const resolved = resolve(dirPath);
    const real = realpathSync(dirPath);
    return process.platform === 'win32' ? real.toLowerCase() === resolved.toLowerCase() : real === resolved;
  } catch {
    return false;
  }
}

export async function ensureImageThumbnailAsync(params: {
  filePath: string;
  mimeType: string;
  artifactsDir: string;
  artifactId: string;
  sourceSize: number;
  sourceMtimeMs: number;
}): Promise<ThumbnailResult | null> {
  const mime = params.mimeType.toLowerCase();
  if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') return null;
  if (params.sourceSize <= THUMB_MIN_BYTES) return null;
  if (!isAbsolute(params.filePath)) return null;
  const resolvedSource = resolve(params.filePath);
  const cachePath = thumbCachePathFor(params.artifactsDir, params.artifactId);
  if (!cachePath) return null;

  // Fail closed if the artifacts root or .thumbs directory is missing/symlinked/redirected.
  if (!isSafePlainDir(params.artifactsDir)) return null;
  const thumbsDir = join(params.artifactsDir, '.thumbs');
  const existingDir = lstatSync(thumbsDir, { throwIfNoEntry: false });
  if (existingDir && !isSafePlainDir(thumbsDir)) return null;

  const cachedStat = lstatSync(cachePath, { throwIfNoEntry: false });
  if (cachedStat && !cachedStat.isSymbolicLink() && cachedStat.isFile() && cachedStat.size > 0 && cachedStat.mtimeMs >= params.sourceMtimeMs) {
    return { filePath: cachePath, mimeType: 'image/jpeg', size: cachedStat.size, mtimeMs: cachedStat.mtimeMs };
  }

  const pending = inFlightThumbs.get(cachePath);
  if (pending) return pending;

  const job = (async (): Promise<ThumbnailResult | null> => {
    await acquireThumbSlot();
    const tmpPath = `${cachePath}.${randomBytes(4).toString('hex')}.tmp.jpg`;
    try {
      if (!isSafePlainDir(params.artifactsDir)) return null;
      const again = lstatSync(cachePath, { throwIfNoEntry: false });
      if (again && !again.isSymbolicLink() && again.isFile() && again.size > 0 && again.mtimeMs >= params.sourceMtimeMs) {
        return { filePath: cachePath, mimeType: 'image/jpeg', size: again.size, mtimeMs: again.mtimeMs };
      }
      if (!existsSync(thumbsDir)) {
        mkdirSync(thumbsDir, { recursive: false });
      }
      if (!isSafePlainDir(thumbsDir)) return null;

      let generated = false;
      if (await hasFfmpeg()) {
        generated = await runCommandAsync(
          'ffmpeg',
          [
            '-y',
            '-v',
            'error',
            '-i',
            resolvedSource,
            '-frames:v',
            '1',
            '-vf',
            `scale='min(${THUMB_MAX_WIDTH},iw)':-2`,
            '-q:v',
            '4',
            '-f',
            'image2',
            tmpPath,
          ],
          { timeoutMs: 5000 },
        );
      }
      if (!generated && process.platform === 'win32' && (mime === 'image/png' || mime === 'image/jpeg')) {
        const ps = resolve(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        generated = await runCommandAsync(
          ps,
          ['-NoProfile', '-NonInteractive', '-Command', WIN_POWERSHELL_RESIZE_SCRIPT],
          {
            timeoutMs: 6000,
            env: {
              ...process.env,
              AGY_CODEX_SWARMS_THUMB_SRC: resolvedSource,
              AGY_CODEX_SWARMS_THUMB_DST: tmpPath,
              AGY_CODEX_SWARMS_THUMB_MAXW: String(THUMB_MAX_WIDTH),
            },
          },
        );
      }
      if (!generated && process.platform === 'darwin' && (mime === 'image/png' || mime === 'image/jpeg')) {
        generated = await runCommandAsync(
          'sips',
          ['-Z', String(THUMB_MAX_WIDTH), '-s', 'format', 'jpeg', '-s', 'formatOptions', '82', resolvedSource, '--out', tmpPath],
          { timeoutMs: 5000 },
        );
      }
      if (!generated) return null;

      // Re-verify directories and target right before replacing cachePath.
      if (!isSafePlainDir(params.artifactsDir) || !isSafePlainDir(thumbsDir)) return null;
      const tmpLstat = lstatSync(tmpPath, { throwIfNoEntry: false });
      if (!tmpLstat || tmpLstat.isSymbolicLink() || !tmpLstat.isFile() || tmpLstat.size <= 0 || tmpLstat.size >= params.sourceSize) {
        return null;
      }
      const existingTarget = lstatSync(cachePath, { throwIfNoEntry: false });
      if (existingTarget && (existingTarget.isSymbolicLink() || !existingTarget.isFile())) return null;
      renameSync(tmpPath, cachePath);
      const finalStat = await stat(cachePath).catch(() => null);
      if (!finalStat || !finalStat.isFile() || finalStat.size <= 0) return null;
      return { filePath: cachePath, mimeType: 'image/jpeg', size: finalStat.size, mtimeMs: finalStat.mtimeMs };
    } catch {
      return null;
    } finally {
      try {
        const leftover = lstatSync(tmpPath, { throwIfNoEntry: false });
        if (leftover && !leftover.isSymbolicLink() && leftover.isFile()) {
          rmSync(tmpPath, { force: true });
        }
      } catch {
        // Ignore temp cleanup failures
      }
      releaseThumbSlot();
      inFlightThumbs.delete(cachePath);
    }
  })();

  inFlightThumbs.set(cachePath, job);
  return job;
}
