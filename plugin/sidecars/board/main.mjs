import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { open as openFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Response, SidecarApp } from 'sidecar_sdk';

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = new SidecarApp();
const DEFAULT_TAIL = 80;
const SNAPSHOT_ARTIFACT_SUMMARY_MAX_CHARS = 400;

function dataDirs(slug, override) {
  const roots = [
    process.env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR,
    process.env.ANTIGRAVITY_EXECUTABLE_DATA_DIR,
    join(homedir(), '.gemini', 'antigravity'),
  ].filter(Boolean);
  return [
    override,
    ...roots.map((root) => join(root, 'plugin_data', slug)),
    join(homedir(), `.${slug}`),
  ].filter(Boolean);
}

function hasSwarmData(dir) {
  const index = join(dir, 'index.json');
  if (existsSync(index)) {
    try {
      const ids = JSON.parse(readFileSync(index, 'utf8'))?.swarmIds;
      if (Array.isArray(ids) && ids.some(validSwarmId)) return true;
    } catch {
      // A partial index may still have boards on disk.
    }
  }
  // The server creates swarms/ on startup, even before the first swarm exists.
  const swarms = join(dir, 'swarms');
  if (!existsSync(swarms)) return false;
  try {
    return readdirSync(swarms, { withFileTypes: true })
      .some((entry) => entry.isDirectory() && validSwarmId(entry.name));
  } catch {
    return false;
  }
}

function readControlEndpoint(dir) {
  const p = join(dir, 'control.json');
  if (!existsSync(p)) return null;
  try {
    const parsed = JSON.parse(readFileSync(p, 'utf8'));
    if (typeof parsed?.url !== 'string' || !parsed.url || typeof parsed.token !== 'string' || !parsed.token) return null;
    if (parsed.pid !== undefined) {
      if (!Number.isSafeInteger(parsed.pid) || parsed.pid <= 0) return null;
      try {
        process.kill(parsed.pid, 0); // Probe for a stale endpoint without sending a signal.
      } catch (err) {
        if (err.code !== 'EPERM') return null;
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

function resolveDataSource() {
  const primary = dataDirs('agy-codex-swarms', process.env.AGY_CODEX_SWARMS_DATA_DIR);
  // During an upgrade the previous server may still be running. Prefer even offline migrated boards.
  const legacy = dataDirs('oaiswarm', process.env.OAISWARM_DATA_DIR);
  for (const dir of [...primary, ...legacy]) {
    const control = readControlEndpoint(dir);
    if (control || hasSwarmData(dir)) return { dir, control };
  }
  return { dir: primary[0], control: null };
}

async function callControl(method, path, body) {
  const ctrl = resolveDataSource().control;
  if (!ctrl) return { ok: false, offline: true, error: 'Agy-Codex-Swarms MCP server is not running yet.' };
  try {
    const res = await fetch(`${ctrl.url}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${ctrl.token}`,
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, offline: false, status: res.status, error: json.error || `HTTP ${res.status}` };
    }
    return { ok: true, data: json };
  } catch (err) {
    return { ok: false, offline: true, error: err instanceof Error ? err.message : String(err) };
  }
}

function readJsonl(filePath) {
  if (!existsSync(filePath)) return [];
  const out = [];
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed);
      if (Number.isSafeInteger(msg?.seq)) out.push(msg);
    } catch {
      // Ignore partial line
    }
  }
  return out;
}

function readEntries(dir, file) {
  try {
    return Object.values(JSON.parse(readFileSync(join(dir, file), 'utf8')));
  } catch {
    return [];
  }
}

function readJsonlSummary(filePath) {
  if (!existsSync(filePath)) return { count: 0, last: null };
  let count = 0;
  let lastLine = '';
  for (const line of readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    count++;
    lastLine = trimmed;
  }
  let last = null;
  if (lastLine) {
    try {
      last = JSON.parse(lastLine);
    } catch {
      last = null;
    }
  }
  return { count, last };
}

function validSwarmId(id) {
  return typeof id === 'string' && /^[\w-][\w.-]*$/.test(id) && !id.endsWith('.');
}

function diskSwarmDir(root, id) {
  if (!validSwarmId(id)) return null;
  const dir = join(root, id);
  return realpathSync(dir) === dir ? dir : null;
}

function diskBoard(dir) {
  try {
    const path = join(dir, 'board.jsonl');
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat && !stat.isFile()) return null;
    return { path, size: stat?.size, mtime: stat?.mtimeMs };
  } catch {
    return null;
  }
}

function withoutReplayStates({ memberStates, memberStatesIsDelta, ...message }) {
  return message;
}

function snapshotArtifact(artifact) {
  const summary = artifact?.summary;
  if (!summary || summary.length <= SNAPSHOT_ARTIFACT_SUMMARY_MAX_CHARS) return artifact;
  return {
    ...artifact,
    summary: summary.slice(0, SNAPSHOT_ARTIFACT_SUMMARY_MAX_CHARS).trimEnd() + '…',
    summaryTruncated: true,
    summaryBytes: Buffer.byteLength(summary, 'utf8'),
  };
}

function readDiskFallbackSnapshot(conversationId, requestedSwarmId, etag, tailParam, sinceSeqParam, knownCountParam) {
  const { dir } = resolveDataSource();
  const indexPath = join(dir, 'index.json');
  const swarms = [];
  let targetMeta = null;
  let swarmDir = null;

  if (existsSync(indexPath)) {
    try {
      const idx = JSON.parse(readFileSync(indexPath, 'utf8'));
      const ids = Array.isArray(idx.swarmIds) ? idx.swarmIds : [];
      const root = realpathSync(join(dir, 'swarms'));
      for (const id of ids) {
        if (requestedSwarmId && id !== requestedSwarmId) continue;
        let candidate, meta;
        try {
          candidate = diskSwarmDir(root, id);
          if (!candidate) continue;
          meta = JSON.parse(readFileSync(join(candidate, 'members.json'), 'utf8'));
          if (meta?.id !== id) continue;
        } catch {
          // A stale index entry or partial rewrite shouldn't hide a different chat.
          continue;
        }
        if (requestedSwarmId || conversationId) {
          // Match BoardStore's preference for a non-archived, most recently updated binding.
          if (!requestedSwarmId && meta.conversationId !== conversationId) continue;
          if (!targetMeta || (targetMeta.archived && !meta.archived) ||
              (Boolean(targetMeta.archived) === Boolean(meta.archived) && meta.updatedAt > targetMeta.updatedAt)) {
            targetMeta = meta;
            swarmDir = candidate;
          }
          if (requestedSwarmId) break;
          continue;
        }
        // Only unscoped fleet requests need summaries of other boards.
        const alive = Object.values(meta.members || {}).filter((m) => !m.killed);
        const board = diskBoard(candidate);
        if (!board) continue;
        const { count: postCount, last } = readJsonlSummary(board.path);
        swarms.push({
          id: meta.id,
          title: meta.title,
          workspaceDir: meta.workspaceDir,
          conversationId: meta.conversationId ?? null,
          conversationTitle: meta.conversationTitle ?? null,
          archived: Boolean(meta.archived),
          createdAt: meta.createdAt,
          updatedAt: meta.updatedAt,
          workerCount: alive.length,
          activeCount: 0,
          waitingCount: alive.length,
          erroredCount: alive.filter((m) => m.status === 'errored').length,
          approvalCount: 0,
          postCount,
          groups: Object.values(meta.groups || {}),
          edges: [],
          workerPreviews: alive.map((m) => ({
            name: m.name,
            role: m.role,
            group: m.group ?? null,
            focus: m.focus ?? null,
            model: m.model,
            effort: m.effort,
            status: m.status,
            activity: null,
            branchName: m.branchName ?? null,
            steps: m.steps ?? 0,
            posts: m.posts ?? 0,
            tokenUsage: m.tokenUsage ?? null,
            error: m.error ?? null,
          })),
          lastPost: last
            ? { seq: last.seq, agent: last.agent, text: String(last.text || '').slice(0, 200), time: last.time }
            : null,
        });
      }
    } catch {
      // Ignore parse errors
    }
  }

  const board = swarmDir ? diskBoard(swarmDir) : null;
  const artifacts = swarmDir ? readEntries(swarmDir, 'artifacts.json') : [];
  const proposals = swarmDir ? readEntries(swarmDir, 'proposals.json') : [];
  const contracts = Object.values(targetMeta?.contracts || {});
  const parsedTail = Number(tailParam);
  const effectiveTail = Number.isSafeInteger(parsedTail) && parsedTail > 0 ? parsedTail : DEFAULT_TAIL;
  // Check the selected board's file version before parsing it on repeated offline polls.
  const digest = createHash('sha256')
    .update(JSON.stringify({ requestedSwarmId, effectiveTail, contracts, proposals, artifacts }))
    .update(JSON.stringify([targetMeta?.id, targetMeta?.updatedAt, board?.size, board?.mtime]))
    .update(JSON.stringify({ conversationId, swarms: swarms.map((s) => [s.id, s.updatedAt, s.postCount]) }))
    .digest('hex')
    .slice(0, 20);
  const diskEtag = `disk-${digest}`;
  if (etag && etag === diskEtag) {
    return { unchanged: true, etag: diskEtag, liveControl: false };
  }

  if (!targetMeta || !board) {
    return {
      etag: diskEtag,
      liveControl: false,
      conversationId: conversationId || null,
      activeSwarmId: null,
      swarms,
      allApprovals: [],
      codex: null,
      codexConnected: false,
      models: [],
      swarm: null,
    };
  }

  const meta = targetMeta;
  const msgs = readJsonl(board.path);
  const totalMessages = msgs.length;
  const head = totalMessages ? msgs[totalMessages - 1].seq : 0;
  const sinceSeq = Number(sinceSeqParam ?? NaN);
  const knownCount = Number(knownCountParam ?? NaN);
  const delta = sinceSeqParam !== '' && knownCountParam !== '' &&
    Number.isSafeInteger(sinceSeq) && sinceSeq >= 0 &&
    Number.isSafeInteger(knownCount) && knownCount >= 0 && knownCount <= totalMessages &&
    (knownCount === 0 ? sinceSeq === 0 : msgs[knownCount - 1]?.seq === sinceSeq);
  const start = delta ? knownCount : Math.max(0, totalMessages - effectiveTail);
  return {
    etag: diskEtag,
    liveControl: false,
    conversationId: conversationId || meta.conversationId || null,
    activeSwarmId: meta.id,
    swarms,
    allApprovals: [],
    codex: null,
    codexConnected: false,
    models: [],
    swarm: {
      id: meta.id,
      title: meta.title,
      workspaceDir: meta.workspaceDir,
      conversationId: meta.conversationId ?? null,
      conversationTitle: meta.conversationTitle ?? null,
      archived: Boolean(meta.archived),
      head,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      groups: Object.values(meta.groups || {}),
      members: Object.values(meta.members || {}).map(({ lastAssistantMessage, injectedContractVersions, bridgedPaths, sharePaths, ...m }) => ({
        ...m,
        unread: Math.max(0, head - (m.lastReadSeq || 0)),
      })),
      messages: msgs.slice(start).map(withoutReplayStates),
      ...(delta ? { delta: true } : start > 0 ? { messagesOffset: start } : {}),
      totalMessages,
      hasReplayStates: totalMessages > 0,
      contracts, proposals, artifacts: artifacts.map(snapshotArtifact), locks: [],
      edges: [],
      approvals: [],
    },
  };
}

function readDiskBoardMessages(swarmId) {
  try {
    const root = realpathSync(join(resolveDataSource().dir, 'swarms'));
    const dir = diskSwarmDir(root, swarmId);
    const board = dir && diskBoard(dir);
    return board ? readJsonl(board.path) : null;
  } catch {
    return null;
  }
}

function readDiskReplayStates(swarmId, sinceSeq, upToSeq) {
  const messages = readDiskBoardMessages(swarmId);
  if (!messages) return null;
  const states = {};
  let current = Object.create(null);
  // Build the baseline from the start even when returning just an incremental range.
  for (const msg of messages) {
    if (msg.seq > upToSeq) break;
    if (!msg.memberStatesIsDelta) current = Object.create(null);
    for (const [name, member] of Object.entries(msg.memberStates ?? {})) {
      if (member === null) delete current[name];
      else current[name] = member;
    }
    if (msg.seq >= sinceSeq) states[msg.seq] = { ...current };
  }
  return { swarmId, head: messages.at(-1)?.seq ?? 0, states };
}

function readDiskEarlierMessages(swarmId, beforeRaw, limitRaw, fromSeqRaw) {
  const all = readDiskBoardMessages(swarmId);
  if (!all) return null;
  const totalMessages = all.length;
  const before = Math.max(0, Math.min(Number(beforeRaw) || 0, totalMessages));
  const limit = Math.max(1, Math.min(Number(limitRaw) || 200, 500));
  const fromSeq = Number(fromSeqRaw) || 0;
  let start = Math.max(0, before - limit);
  if (fromSeq > 0) {
    const idx = all.findIndex((m) => m.seq >= fromSeq);
    if (idx >= 0 && idx < start) start = idx;
  }
  return {
    swarmId,
    offset: start,
    before,
    totalMessages,
    messages: all.slice(start, before).map(withoutReplayStates),
  };
}

// Pages & static files (always no-store so plugin updates reflect immediately in webview)
const NO_CACHE = { 'Cache-Control': 'no-store, must-revalidate' };
app.page('/', () => readFileSync(join(__dirname, 'index.html'), 'utf8'));
app.api(
  '/styles.css',
  () =>
    new Response(readFileSync(join(__dirname, 'styles.css'), 'utf8'), {
      contentType: 'text/css; charset=utf-8',
      headers: NO_CACHE,
    }),
  'GET',
);
app.api(
  '/app.js',
  () =>
    new Response(readFileSync(join(__dirname, 'app.js'), 'utf8'), {
      contentType: 'application/javascript; charset=utf-8',
      headers: NO_CACHE,
    }),
  'GET',
);

const artifactTypes = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.md': 'text/markdown', '.txt': 'text/plain',
};
// Keep the standalone fallback in sync with src/server/artifact-media.ts.
const ARTIFACT_OPEN_RANGE_MAX_BYTES = 1024 * 1024;
const MAX_ARTIFACT_RANGE_CHUNK_BYTES = 2 * 1024 * 1024;
const MAX_UNRANGED_ARTIFACT_BYTES = 4 * 1024 * 1024;
const DEFAULT_TEXT_PREVIEW_MAX_BYTES = 256 * 1024;
const MAX_TEXT_PREVIEW_BYTES = 512 * 1024;
const ARTIFACT_SECURITY_HEADERS = {
  'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
  'X-Content-Type-Options': 'nosniff',
};

function parseByteRange(rangeHeader, totalSize, maxOpenRangeBytes, maxChunkBytes) {
  if (!rangeHeader || typeof rangeHeader !== 'string') return { kind: 'none' };
  const trimmed = rangeHeader.trim();
  if (!/^bytes=/i.test(trimmed)) return { kind: 'none' };
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',')) return { kind: 'none' };
  const dash = spec.indexOf('-');
  if (dash < 0) return { kind: 'none' };
  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();
  if (totalSize <= 0) return { kind: 'unsatisfiable' };
  let start;
  let end;
  if (!startStr && endStr) {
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

async function readSlice(fp, start, end) {
  const length = Math.max(0, end - start + 1);
  if (length === 0) return Buffer.alloc(0);
  const fh = await openFile(fp, 'r');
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

function isTextPreviewableArtifact(artifact) {
  const { kind } = artifact;
  const mime = artifact.mimeType || '';
  const name = artifact.sourcePath || artifact.storedFilename || '';
  if (kind === 'image' || kind === 'video' || /^(?:image|video|audio)\//i.test(mime) ||
      /^application\/(?:zip|x-zip-compressed|pdf|gzip)\b/i.test(mime) || BINARY_EXT_RE.test(name)) return false;
  return kind === 'report' || kind === 'markdown' || /^text\//i.test(mime) ||
    /json|xml|yaml|javascript|typescript/i.test(mime) || TEXT_DOC_EXT_RE.test(name);
}

function textPreviewLimit(value) {
  const bytes = value ? Number(value) : NaN;
  return Number.isFinite(bytes) ? Math.max(1024, Math.min(Math.floor(bytes), MAX_TEXT_PREVIEW_BYTES))
    : DEFAULT_TEXT_PREVIEW_MAX_BYTES;
}

function summaryPreview(summary, maxBytes) {
  const sizeBytes = Buffer.byteLength(summary, 'utf8');
  if (sizeBytes <= maxBytes) return { sizeBytes, text: summary, returnedBytes: sizeBytes, truncated: false };
  // Buffer.write stops at a complete code point and never allocates the whole encoded summary.
  const bytes = Buffer.allocUnsafe(maxBytes);
  const returnedBytes = bytes.write(summary, 'utf8');
  return { sizeBytes, text: bytes.toString('utf8', 0, returnedBytes), returnedBytes, truncated: true };
}

async function readTextPreviewSliceAsync(filePath, totalSize, maxBytes) {
  const sliceLen = Math.min(totalSize, maxBytes);
  const bytes = await readSlice(filePath, 0, sliceLen - 1);
  // Streaming decode holds back an incomplete final UTF-8 character. Keep any BOM in the byte count.
  const truncated = totalSize > bytes.length;
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes, { stream: truncated });
  return { text, returnedBytes: Buffer.byteLength(text, 'utf8'), truncated };
}

function extractRequestHeader(req, name) {
  if (!req) return '';
  if (typeof req.get === 'function') {
    const v = req.get(name);
    if (typeof v === 'string') return v;
  }
  const h = req.headers;
  if (!h) return '';
  const lower = name.toLowerCase();
  const val = h[lower] ?? h[name];
  if (Array.isArray(val)) return String(val[0] || '');
  return typeof val === 'string' ? val : '';
}

// Stored artifacts must stay under their canonical swarm directory. Only an explicit
// reference-only record may select an absolute source path, and it must be a plain file.
function diskArtifact(dataDir, swarmId, id) {
  const root = join(realpathSync(dataDir), 'swarms');
  if (realpathSync(root) !== root) return null;
  const dir = diskSwarmDir(root, swarmId);
  if (!dir) return null;
  const index = join(dir, 'artifacts.json');
  if (!lstatSync(index).isFile() || realpathSync(index) !== index) return null;
  const artifact = readEntries(dir, 'artifacts.json').find(a => a?.id === id);
  if (!artifact || (artifact.swarmId && artifact.swarmId !== swarmId)) return null;
  let fp;
  if (artifact.referenceOnly) {
    if (!artifact.sourcePath || !isAbsolute(artifact.sourcePath)) return null;
    fp = artifact.sourcePath;
  } else {
    const name = artifact.storedFilename;
    if (!name) return { dir, artifact };
    if (/[\\/:\0]|[. ]$/.test(name)) return null;
    const artifactsDir = join(dir, 'artifacts');
    const stat = lstatSync(artifactsDir, { throwIfNoEntry: false });
    if (!stat) return { dir, artifact };
    if (!stat.isDirectory() || realpathSync(artifactsDir) !== artifactsDir) return null;
    fp = join(artifactsDir, name);
  }
  const sourceStat = lstatSync(fp, { throwIfNoEntry: false });
  if (!sourceStat) return { dir, artifact };
  if (!sourceStat.isFile() || realpathSync(fp) !== fp) return null;
  return { dir, artifact, fp, sourceStat };
}

function artifactTooLarge(sizeBytes, headers) {
  const body = JSON.stringify({
    error: 'Artifact exceeds unranged transfer limit; request byte ranges',
    sizeBytes,
    maxUnrangedBytes: MAX_UNRANGED_ARTIFACT_BYTES,
    chunkBytes: ARTIFACT_OPEN_RANGE_MAX_BYTES,
  });
  return new Response(body, {
    status: 413,
    contentType: 'application/json; charset=utf-8',
    headers: { ...headers, 'X-Artifact-Size': String(sizeBytes), 'Content-Length': String(Buffer.byteLength(body)) },
  });
}

app.api(
  '/api/artifact-text',
  async (data) => {
    const swarmId = String(data.swarmId || data.swarm_id || '');
    const id = String(data.id || '');
    const missing = () => new Response(JSON.stringify({ error: 'Artifact not found' }), {
      status: 404, contentType: 'application/json; charset=utf-8',
    });
    if (!validSwarmId(swarmId) || !id) return missing();
    const maxBytes = textPreviewLimit(String(data.maxBytes ?? ''));
    const qs = new URLSearchParams({ swarmId, id, maxBytes: String(maxBytes) });
    const result = await callControl('GET', '/artifact-text?' + qs.toString());
    if (result.ok) return result.data;
    if (!result.offline) return new Response(JSON.stringify({ error: result.error }), {
      status: result.status, contentType: 'application/json; charset=utf-8',
    });

    try {
      const entry = diskArtifact(resolveDataSource().dir, swarmId, id);
      if (!entry) return missing();
      const { artifact, fp, sourceStat } = entry;
      const { title, kind } = artifact;
      const summary = artifact.summary ?? '';
      const binary = !isTextPreviewableArtifact(artifact);
      const boundedSummary = summaryPreview(summary, MAX_TEXT_PREVIEW_BYTES).text;
      const metadata = {
        id, title, kind, mimeType: artifact.mimeType ?? null,
        sizeBytes: sourceStat?.size ?? artifact.sizeBytes ?? 0, binary, summary: boundedSummary, sourcePath: artifact.sourcePath ?? null,
      };
      if (!binary && fp) {
        const preview = await readTextPreviewSliceAsync(fp, sourceStat.size, maxBytes);
        return { ...metadata, source: 'file', ...preview };
      }
      if (!binary && (kind === 'report' || kind === 'markdown' || summary)) {
        return { ...metadata, source: 'summary', ...summaryPreview(summary, maxBytes) };
      }
      return { ...metadata, source: 'none', text: null, returnedBytes: 0, truncated: false };
    } catch {
      return missing();
    }
  },
  'GET',
);

// Older control servers only capped video. Bound the requested range before proxying
// even when the file size isn't known yet. Keep suffix ranges relative to EOF.
function boundedProxyRange(header) {
  const range = parseByteRange(header, Number.MAX_SAFE_INTEGER, ARTIFACT_OPEN_RANGE_MAX_BYTES, MAX_ARTIFACT_RANGE_CHUNK_BYTES);
  if (range.kind !== 'partial') return header;
  return /^bytes=\s*-/i.test(header.trim())
    ? `bytes=-${range.end - range.start + 1}`
    : `bytes=${range.start}-${range.end}`;
}

app.api(
  '/api/artifact-file',
  async (data, req) => {
    const swarmId = String(data.swarmId || data.swarm_id || '');
    const id = String(data.id || '');
    const wantThumb = data.thumb === '1' || data.thumb === 'true' || data.thumb === true;
    const missing = () => new Response('Artifact unavailable', { status: 404, contentType: 'text/plain' });
    if (!validSwarmId(swarmId) || !id) return missing();
    const head = req?.method === 'HEAD';
    const rangeHeader = head ? '' : extractRequestHeader(req, 'range') || (typeof data.range === 'string' ? data.range : '');
    const ifNoneMatch = head ? '' : extractRequestHeader(req, 'if-none-match');
    const { dir: dataDir, control: ctrl } = resolveDataSource();
    if (ctrl) {
      try {
        const qs = new URLSearchParams({ swarmId, id });
        if (wantThumb) qs.set('thumb', '1');
        const proxyRange = boundedProxyRange(rangeHeader);
        if (proxyRange) qs.set('range', proxyRange);
        const upHeaders = { Authorization: 'Bearer ' + ctrl.token };
        if (proxyRange) upHeaders.Range = proxyRange;
        if (ifNoneMatch) upHeaders['If-None-Match'] = ifNoneMatch;
        const res = await fetch(ctrl.url + '/artifact-file?' + qs.toString(), {
          method: head ? 'HEAD' : 'GET',
          headers: upHeaders,
          signal: AbortSignal.timeout(20000),
        });
        const respHeaders = {
          ...ARTIFACT_SECURITY_HEADERS,
          'Accept-Ranges': res.headers.get('accept-ranges') || 'bytes',
          'Cache-Control': res.headers.get('cache-control') || 'private, max-age=86400, immutable',
        };
        const etag = res.headers.get('etag');
        if (etag) respHeaders.ETag = etag;
        const contentRange = res.headers.get('content-range');
        if (contentRange) respHeaders['Content-Range'] = contentRange;
        const artifactSize = res.headers.get('x-artifact-size');
        if (artifactSize) respHeaders['X-Artifact-Size'] = artifactSize;
        if (res.status === 304 || res.status === 416) {
          await res.body?.cancel();
          return new Response('', { status: res.status, headers: respHeaders });
        }
        if (!res.ok) {
          await res.body?.cancel();
          return res.status === 413 && artifactSize ? artifactTooLarge(Number(artifactSize), respHeaders) : missing();
        }
        const length = Number(res.headers.get('content-length') ?? NaN);
        const limit = res.status === 206 ? MAX_ARTIFACT_RANGE_CHUNK_BYTES : MAX_UNRANGED_ARTIFACT_BYTES;
        if (!Number.isSafeInteger(length) || length < 0 || (!head && length > limit)) {
          await res.body?.cancel();
          if (res.status === 200 && length > limit) return artifactTooLarge(length, respHeaders);
          throw new Error('Unbounded control response');
        }
        if (head) {
          return new Response('', {
            status: 200,
            contentType: res.headers.get('content-type') || 'application/octet-stream',
            headers: { ...respHeaders, 'Content-Length': String(length) },
          });
        }
        const body = Buffer.from(await res.arrayBuffer());
        respHeaders['Content-Length'] = String(body.length);
        return new Response(body, {
          status: res.status,
          contentType: res.headers.get('content-type') || 'application/octet-stream',
          headers: respHeaders,
        });
      } catch {
        // Stale endpoint or interrupted connection. Use the local artifact index.
      }
    }
    try {
      const entry = diskArtifact(dataDir, swarmId, id);
      if (!entry?.fp) return missing();
      const { dir, artifact, fp, sourceStat } = entry;
      let servePath = fp;
      let contentType = artifactTypes[extname(fp).toLowerCase()] || 'application/octet-stream';
      let isThumb = false;
      let st = sourceStat;
      if (wantThumb && /^[a-f0-9-]+$/i.test(id)) {
        const artDir = join(dir, 'artifacts');
        const adStat = lstatSync(artDir, { throwIfNoEntry: false });
        if (adStat && !adStat.isSymbolicLink() && adStat.isDirectory() && realpathSync(artDir) === artDir) {
          const thumbsDir = join(artDir, '.thumbs');
          const tdStat = lstatSync(thumbsDir, { throwIfNoEntry: false });
          if (tdStat && !tdStat.isSymbolicLink() && tdStat.isDirectory() && realpathSync(thumbsDir) === thumbsDir) {
            const thumbCandidate = join(thumbsDir, `${id}-w480.jpg`);
            const tStat = lstatSync(thumbCandidate, { throwIfNoEntry: false });
            if (
              tStat &&
              !tStat.isSymbolicLink() &&
              tStat.isFile() &&
              tStat.size > 0 &&
              tStat.mtimeMs >= sourceStat.mtimeMs &&
              realpathSync(thumbCandidate) === thumbCandidate
            ) {
              servePath = thumbCandidate;
              contentType = 'image/jpeg';
              isThumb = true;
              st = tStat;
            }
          }
        }
      }
      const safeId = id.replace(/[^a-zA-Z0-9_-]/g, '');
      const variant = isThumb ? '-thumb' : '';
      const etag = artifact.referenceOnly
        ? `"art-${safeId}${variant}-${st.size}-${Math.floor(st.mtimeMs)}"`
        : `"art-${safeId}${variant}-${st.size}"`;
      const cacheControl = artifact.referenceOnly ? 'private, max-age=300' : 'private, max-age=86400, immutable';
      const baseHeaders = {
        ...ARTIFACT_SECURITY_HEADERS,
        'Accept-Ranges': 'bytes',
        'Cache-Control': cacheControl,
        ETag: etag,
      };
      if (head) {
        return new Response('', { status: 200, contentType, headers: { ...baseHeaders, 'Content-Length': String(st.size) } });
      }
      const parsed = parseByteRange(rangeHeader, st.size, ARTIFACT_OPEN_RANGE_MAX_BYTES, MAX_ARTIFACT_RANGE_CHUNK_BYTES);
      if (parsed.kind === 'unsatisfiable') {
        return new Response('', {
          status: 416,
          headers: { ...baseHeaders, 'Content-Range': `bytes */${st.size}` },
        });
      }
      if (parsed.kind === 'partial') {
        const slice = await readSlice(servePath, parsed.start, parsed.end);
        if (slice.length !== parsed.end - parsed.start + 1) return missing();
        return new Response(slice, {
          status: 206,
          contentType,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes ${parsed.start}-${parsed.end}/${st.size}`,
            'Content-Length': String(slice.length),
          },
        });
      }
      if (st.size > MAX_UNRANGED_ARTIFACT_BYTES) return artifactTooLarge(st.size, baseHeaders);
      if (!rangeHeader && ifNoneMatch && ifNoneMatch.split(',').map((p) => p.trim().replace(/^W\//, '')).includes(etag)) {
        return new Response('', { status: 304, headers: baseHeaders });
      }
      const full = await readSlice(servePath, 0, st.size - 1);
      return new Response(full, {
        status: 200,
        contentType,
        headers: { ...baseHeaders, 'Content-Length': String(full.length) },
      });
    } catch {
      return missing();
    }
  },
  'GET',
);

// Per-conversation swarm snapshot (supports delta/tail polling)
app.api(
  '/api/swarm',
  async (data) => {
    const conv = String(data.conversationId || app.config?.conversationId || '').trim();
    const swarmId = String(data.swarmId || '').trim();
    const etag = String(data.etag || '').trim();
    const sinceSeq = String(data.sinceSeq ?? '').trim();
    const knownCount = String(data.knownCount ?? '').trim();
    const tail = String(data.tail ?? '').trim() || (sinceSeq ? '' : String(DEFAULT_TAIL));

    const qs = new URLSearchParams();
    if (conv) qs.set('conversationId', conv);
    if (swarmId) qs.set('swarmId', swarmId);
    if (etag) qs.set('etag', etag);
    if (sinceSeq) qs.set('sinceSeq', sinceSeq);
    if (knownCount) qs.set('knownCount', knownCount);
    if (tail) qs.set('tail', tail);

    const res = await callControl('GET', `/snapshot?${qs.toString()}`);
    if (res.ok) {
      return { ...res.data, liveControl: true, conversationId: conv || res.data.conversationId || null };
    }
    return readDiskFallbackSnapshot(conv, swarmId, etag, tail, sinceSeq, knownCount);
  },
  'GET',
);

app.api(
  '/api/replay-states',
  async (data) => {
    const swarmId = String(data.swarmId || '').trim();
    const qs = new URLSearchParams({ swarmId });
    if (!validSwarmId(swarmId)) {
      return new Response(JSON.stringify({ error: 'Invalid swarmId' }), { status: 400, contentType: 'application/json' });
    }
    for (const key of ['sinceSeq', 'upToSeq']) {
      const raw = String(data[key] ?? '').trim();
      if (!raw) continue;
      if (!Number.isSafeInteger(Number(raw)) || Number(raw) < 0) {
        return new Response(JSON.stringify({ error: `Invalid ${key}` }), { status: 400, contentType: 'application/json' });
      }
      qs.set(key, raw);
    }
    const res = await callControl('GET', `/replay-states?${qs.toString()}`);
    if (res.ok) return res.data;
    if (res.offline) {
      const disk = readDiskReplayStates(swarmId, Number(qs.get('sinceSeq') ?? 0), Number(qs.get('upToSeq') ?? Infinity));
      if (disk) return disk;
    }
    return new Response(JSON.stringify({ error: res.error }), { status: res.status ?? 503, contentType: 'application/json' });
  },
  'GET',
);

// Lazy earlier board messages for tailed boards
app.api(
  '/api/messages',
  async (data) => {
    const swarmId = String(data.swarmId || '').trim();
    const before = String(data.before || '0').trim();
    const limit = String(data.limit || '200').trim();
    const fromSeq = String(data.fromSeq || '').trim();
    const qs = new URLSearchParams({ before, limit });
    if (swarmId) qs.set('swarmId', swarmId);
    if (fromSeq) qs.set('fromSeq', fromSeq);
    const res = await callControl('GET', `/messages?${qs.toString()}`);
    if (res.ok) return { ...res.data, messages: res.data.messages?.map(withoutReplayStates) };
    const diskSlice = swarmId ? readDiskEarlierMessages(swarmId, before, limit, fromSeq) : null;
    if (diskSlice) return diskSlice;
    return new Response(JSON.stringify({ error: res.error }), {
      status: 503,
      contentType: 'application/json',
    });
  },
  'GET',
);

// Worker detail (timeline + live draft + diff)
app.api(
  '/api/worker',
  async (data) => {
    const swarmId = String(data.swarmId || '').trim();
    const worker = String(data.worker || '').trim();
    const limit = String(data.eventLimit || '120');
    const qs = new URLSearchParams({ worker, eventLimit: limit });
    if (swarmId) qs.set('swarmId', swarmId);
    const res = await callControl('GET', `/worker?${qs.toString()}`);
    if (res.ok) return res.data;
    return { error: res.error || 'Worker detail unavailable while MCP server is offline' };
  },
  'GET',
);

// Create a swarm bound to THIS conversation
app.api(
  '/api/init',
  async (data) => {
    const conv = String(data.conversationId || app.config?.conversationId || '').trim() || undefined;
    const res = await callControl('POST', '/init', {
      title: data.title,
      workspaceDir: data.workspaceDir,
      conversationId: conv,
      conversationTitle: data.conversationTitle,
    });
    if (res.ok) return { ...res.data, liveControl: true };
    return new Response(JSON.stringify({ error: res.error }), {
      status: 503,
      contentType: 'application/json',
    });
  },
  'POST',
);

app.api(
  '/api/post',
  async (data) => {
    const res = await callControl('POST', '/post', data);
    if (res.ok) return res.data;
    return new Response(JSON.stringify({ error: res.error }), {
      status: 503,
      contentType: 'application/json',
    });
  },
  'POST',
);

app.api(
  '/api/spawn',
  async (data) => {
    const res = await callControl('POST', '/spawn', data);
    if (res.ok) return res.data;
    return new Response(JSON.stringify({ error: res.error }), {
      status: 503,
      contentType: 'application/json',
    });
  },
  'POST',
);

app.api(
  '/api/control',
  async (data) => {
    const res = await callControl('POST', '/control', data);
    if (res.ok) return res.data;
    return new Response(JSON.stringify({ error: res.error }), {
      status: 503,
      contentType: 'application/json',
    });
  },
  'POST',
);

app.run();
