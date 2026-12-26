import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ARTIFACT_OPEN_RANGE_MAX_BYTES, buildArtifactCacheHeaders, DEFAULT_TEXT_PREVIEW_MAX_BYTES, ensureImageThumbnailAsync,
  MAX_ARTIFACT_RANGE_CHUNK_BYTES, MAX_TEXT_PREVIEW_BYTES, MAX_UNRANGED_ARTIFACT_BYTES, MAX_UNRANGED_VIDEO_BYTES,
  MAX_VIDEO_RANGE_CHUNK_BYTES, parseByteRange, VIDEO_OPEN_RANGE_MAX_BYTES,
} from '../src/server/artifact-media.js';
import { ControlIpcServer } from '../src/server/control-ipc.js';
import { createAgyCodexSwarmsMcpServer, MAX_MCP_UI_RESPONSE_BYTES } from '../src/server/mcp-server.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import type { SwarmArtifact, SwarmSnapshot } from '../src/server/types.js';
import { createWorkerWorktreeAsync } from '../src/server/worktree-manager.js';
import { withRepoWriteLocks } from '../src/server/worktree-runner.js';

function git(cwd: string, ...args: string[]): string {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^GIT_/i.test(key)) delete env[key];
  return execFileSync('git', args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
}

function makeTempDir(t: { after: (fn: () => void) => void }, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function makeNoisyPng(width: number, height: number): Buffer {
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  let seed = 0x12345678;
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter None
    for (let x = 0; x < width * 3; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      raw[y * stride + 1 + x] = (seed >>> 24) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const idat = deflateSync(raw, { level: 1 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

async function connectMcp(t: { after: (fn: () => Promise<void> | void) => void }, orch: SwarmOrchestrator) {
  const server = createAgyCodexSwarmsMcpServer({ orchestrator: orch });
  const client = new Client({ name: 'test-client', version: '1.0.0' }, { capabilities: {} });
  const [cT, sT] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sT), client.connect(cT)]);
  t.after(async () => {
    await client.close();
    await server.close();
  });
  return (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
}

test('parseByteRange handles explicit, open-ended video-capped, suffix, invalid, and unsatisfiable ranges', () => {
  assert.deepEqual(parseByteRange(undefined, 1000), { kind: 'none' });
  assert.deepEqual(parseByteRange('bytes=0-99', 1000), { kind: 'partial', start: 0, end: 99 });
  assert.deepEqual(parseByteRange('bytes=500-5000', 1000), { kind: 'partial', start: 500, end: 999 });
  assert.deepEqual(parseByteRange('bytes=0-', 5_000_000, VIDEO_OPEN_RANGE_MAX_BYTES), {
    kind: 'partial',
    start: 0,
    end: VIDEO_OPEN_RANGE_MAX_BYTES - 1,
  });
  assert.deepEqual(parseByteRange('bytes=0-80000000', 80_000_000, VIDEO_OPEN_RANGE_MAX_BYTES, MAX_VIDEO_RANGE_CHUNK_BYTES), {
    kind: 'partial',
    start: 0,
    end: MAX_VIDEO_RANGE_CHUNK_BYTES - 1,
  });
  assert.deepEqual(parseByteRange('bytes=-128', 1000), { kind: 'partial', start: 872, end: 999 });
  assert.deepEqual(parseByteRange('bytes=1000-', 1000), { kind: 'unsatisfiable' });
  assert.deepEqual(parseByteRange('bytes=200-100', 1000), { kind: 'unsatisfiable' });
  assert.deepEqual(parseByteRange('bytes=0-10, 20-30', 1000), { kind: 'none' });
});

test('ControlIpcServer /artifact-file serves Range/206, 416, HEAD, immutable Cache-Control, 304 ETag, and ?thumb=1', async (t) => {
  const dir = makeTempDir(t, 'agy-codex-swarms-media-');
  const workspace = join(dir, 'ws');
  mkdirSync(workspace, { recursive: true });
  const orch = new SwarmOrchestrator({ dataDir: join(dir, 'data') });
  t.after(() => orch.shutdown());
  const swarm = orch.initSwarm({ title: 'Media Test', workspaceDir: workspace, worktreeRoot: null });

  // 1.5 MiB fake MP4 payload to verify open-ended video Range capping + exact byte slices
  const mp4Bytes = Buffer.alloc(1_500_000);
  for (let i = 0; i < mp4Bytes.length; i += 4096) mp4Bytes.writeUInt32BE(i, i);
  const mp4Path = join(workspace, 'capture.mp4');
  writeFileSync(mp4Path, mp4Bytes);
  const videoArt = orch.store.submitArtifact(swarm.id, {
    worker: 'astra',
    group: null,
    title: 'Capture MP4',
    kind: 'video',
    path: mp4Path,
  });

  // Verify reference-only cache header helper returns short non-immutable cache
  const refCache = buildArtifactCacheHeaders({
    artifactId: 'ref-1234',
    referenceOnly: true,
    size: 512,
    mtimeMs: 1700000000000,
  });
  assert.equal(refCache.cacheControl, 'private, max-age=300');
  assert.ok(refCache.etag.includes('1700000000000'));

  // Large (>160 KiB) valid PNG to verify ?thumb=1 generation + caching + cleanup on delete
  const bigPng = makeNoisyPng(640, 240);
  assert.ok(bigPng.length > 160 * 1024, `expected noisy PNG > 160 KiB, got ${bigPng.length}`);
  const pngPath = join(workspace, 'big.png');
  writeFileSync(pngPath, bigPng);
  const imgArt = orch.store.submitArtifact(swarm.id, {
    worker: 'astra',
    group: null,
    title: 'Big Render',
    kind: 'image',
    path: pngPath,
  });

  const ipc = new ControlIpcServer(orch);
  const info = await ipc.start();
  t.after(() => ipc.stop());
  const auth = { Authorization: `Bearer ${info.token}` };
  const urlFor = (id: string, extra = '') => `${info.url}/artifact-file?swarmId=${swarm.id}&id=${id}${extra}`;

  // HEAD request
  const headRes = await fetch(urlFor(videoArt.id), { method: 'HEAD', headers: auth });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('accept-ranges'), 'bytes');
  assert.equal(headRes.headers.get('content-length'), String(mp4Bytes.length));
  assert.equal(headRes.headers.get('cache-control'), 'private, max-age=86400, immutable');
  const videoEtag = headRes.headers.get('etag');
  assert.ok(videoEtag);
  assert.equal((await headRes.arrayBuffer()).byteLength, 0);

  // 304 Not Modified when If-None-Match matches
  const notMod = await fetch(urlFor(videoArt.id), { headers: { ...auth, 'If-None-Match': videoEtag! } });
  assert.equal(notMod.status, 304);

  // Explicit byte range -> 206 Partial Content
  const sliceRes = await fetch(urlFor(videoArt.id), { headers: { ...auth, Range: 'bytes=4096-8191' } });
  assert.equal(sliceRes.status, 206);
  assert.equal(sliceRes.headers.get('content-range'), `bytes 4096-8191/${mp4Bytes.length}`);
  assert.equal(sliceRes.headers.get('content-length'), '4096');
  assert.equal(Buffer.from(await sliceRes.arrayBuffer()).equals(mp4Bytes.subarray(4096, 8192)), true);

  // Open-ended video Range: bytes=0- -> capped to VIDEO_OPEN_RANGE_MAX_BYTES so sockets never stall
  const openRes = await fetch(urlFor(videoArt.id), { headers: { ...auth, Range: 'bytes=0-' } });
  assert.equal(openRes.status, 206);
  assert.equal(
    openRes.headers.get('content-range'),
    `bytes 0-${VIDEO_OPEN_RANGE_MAX_BYTES - 1}/${mp4Bytes.length}`,
  );
  assert.equal((await openRes.arrayBuffer()).byteLength, VIDEO_OPEN_RANGE_MAX_BYTES);

  // Unsatisfiable range -> 416
  const badRange = await fetch(urlFor(videoArt.id), { headers: { ...auth, Range: 'bytes=9999999-' } });
  assert.equal(badRange.status, 416);
  assert.equal(badRange.headers.get('content-range'), `bytes */${mp4Bytes.length}`);

  // Query-param range fallback (?range=bytes=...) works identically to Range header
  const queryRangeRes = await fetch(urlFor(videoArt.id, '&range=bytes=0-1023'), { headers: auth });
  assert.equal(queryRangeRes.status, 206);
  assert.equal(queryRangeRes.headers.get('content-range'), `bytes 0-1023/${mp4Bytes.length}`);
  assert.equal((await queryRangeRes.arrayBuffer()).byteLength, 1024);

  // Oversized video (> MAX_UNRANGED_VIDEO_BYTES): reject un-ranged GET with 413, cap explicit range chunks, allow HEAD
  const hugeMp4Bytes = Buffer.alloc(MAX_UNRANGED_VIDEO_BYTES + 256 * 1024);
  hugeMp4Bytes.write('HUGE_START', 0);
  const hugeMp4Path = join(workspace, 'huge.mp4');
  writeFileSync(hugeMp4Path, hugeMp4Bytes);
  const hugeArt = orch.store.submitArtifact(swarm.id, {
    worker: 'astra',
    group: null,
    title: 'Huge Master MP4',
    kind: 'video',
    path: hugeMp4Path,
  });
  const hugeUnranged = await fetch(urlFor(hugeArt.id), { headers: auth });
  assert.equal(hugeUnranged.status, 413);
  assert.equal(hugeUnranged.headers.get('x-artifact-size'), String(hugeMp4Bytes.length));
  const hugeHead = await fetch(urlFor(hugeArt.id), { method: 'HEAD', headers: auth });
  assert.equal(hugeHead.status, 200);
  assert.equal(hugeHead.headers.get('content-length'), String(hugeMp4Bytes.length));
  const hugeWideRange = await fetch(urlFor(hugeArt.id), { headers: { ...auth, Range: `bytes=0-${hugeMp4Bytes.length - 1}` } });
  assert.equal(hugeWideRange.status, 206);
  assert.equal((await hugeWideRange.arrayBuffer()).byteLength, MAX_VIDEO_RANGE_CHUNK_BYTES);

  // Thumbnail endpoint (?thumb=1) resizes >160 KiB PNGs on Windows/macOS/ffmpeg and cleans up on delete
  const thumbRes = await fetch(urlFor(imgArt.id, '&thumb=1'), { headers: auth });
  assert.equal(thumbRes.status, 200);
  const thumbBody = Buffer.from(await thumbRes.arrayBuffer());
  assert.equal(thumbRes.headers.get('cache-control'), 'private, max-age=86400, immutable');
  const thumbFile = join(dir, 'data', 'swarms', swarm.id, 'artifacts', '.thumbs', `${imgArt.id}-w480.jpg`);
  if (thumbRes.headers.get('content-type') === 'image/jpeg') {
    assert.ok(thumbBody.length < bigPng.length, 'thumbnail should be smaller than source PNG');
    assert.ok(existsSync(thumbFile), 'thumbnail should be cached on disk');
  }
  orch.store.deleteArtifact(swarm.id, imgArt.id);
  assert.equal(existsSync(thumbFile), false, 'deleteArtifact should remove cached thumbnail too');
});

async function mediaFixture(t: TestContext) {
  const workspace = makeTempDir(t, 'agy-artifact-limits-');
  const dataDir = join(workspace, 'data');
  const orch = new SwarmOrchestrator({ dataDir });
  orch.ensureCodexReady = async () => {};
  t.after(() => orch.shutdown());
  const swarm = orch.initSwarm({ title: 'Preview limits', workspaceDir: workspace, worktreeRoot: null });
  const submit = (kind: SwarmArtifact['kind'], title: string, summary?: string, body?: string | Buffer) => {
    const path = body === undefined ? undefined : join(workspace, title);
    if (path) writeFileSync(path, body!);
    return orch.store.submitArtifact(swarm.id, { kind, title, worker: 'astra', group: null, summary, path });
  };
  const ipc = new ControlIpcServer(orch);
  const info = await ipc.start();
  t.after(() => ipc.stop());
  const request = (path: string, method = 'GET', headers = {}) => fetch(info.url + path, {
    method, headers: { Authorization: `Bearer ${info.token}`, ...headers },
  });
  return { workspace, dataDir, orch, swarmId: swarm.id, submit, ipc, request };
}

// Run the standalone sidecar handlers with just the host's registration/response API stubbed.
async function boardRoutes(workspace: string, dataDir: string) {
  const source = readFileSync(join(process.cwd(), 'plugin', 'sidecars', 'board', 'main.mjs'), 'utf8');
  const fixture = join(workspace, 'board.mjs');
  writeFileSync(fixture, source
    .replace('process.env.AGY_CODEX_SWARMS_DATA_DIR', () => JSON.stringify(dataDir))
    .replace("import { Response, SidecarApp } from 'sidecar_sdk';", `
      export const routes = {};
      class SidecarApp {
        api(path, handler) { routes[path] = handler; }
        page() {}
        run() {}
      }
      class Response extends globalThis.Response {
        constructor(body, { contentType, headers, status }) {
          super(body, { status, headers: { ...headers, 'Content-Type': contentType } });
        }
      }
    `));
  const { routes } = await import(pathToFileURL(fixture).href);
  return {
    file: (data: object, req: object): Promise<Response> => routes['/api/artifact-file'](data, req),
    text: (data: object): Promise<unknown> => routes['/api/artifact-text'](data),
    snapshot: (data: object): Promise<SwarmSnapshot> => routes['/api/swarm'](data),
  };
}

test('PNG, JSON and ZIP obey universal caps across IPC, sidecar proxy and offline fallback', async (t) => {
  const { workspace, dataDir, submit, request, swarmId, ipc } = await mediaFixture(t);
  const routes = await boardRoutes(workspace, dataDir);
  const size = 5 * 1024 * 1024 + 11;
  const artifacts = [
    submit('image', 'render.png', '', Buffer.alloc(size, 0x89)),
    submit('file', 'result.json', '', '"' + 'x'.repeat(size - 2) + '"'),
    submit('file', 'binary.zip', '', Buffer.alloc(size, 0xff)),
  ];
  const check = async (get: (id: string, method: string, headers?: Record<string, string>) => Promise<Response>) => {
    for (const { id } of artifacts) {
      const head = await get(id, 'HEAD', { range: 'bytes=0-' });
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('content-length'), String(size));
      assert.equal((await head.arrayBuffer()).byteLength, 0);
      const rejected = await get(id, 'GET');
      assert.equal(rejected.status, 413);
      assert.equal(rejected.headers.get('x-artifact-size'), String(size));
      assert.equal(rejected.headers.get('content-type'), 'application/json; charset=utf-8');
      const body = await rejected.text();
      assert.equal(rejected.headers.get('content-length'), String(Buffer.byteLength(body)));
      assert.deepEqual(JSON.parse(body), {
        error: 'Artifact exceeds unranged transfer limit; request byte ranges',
        sizeBytes: size, maxUnrangedBytes: 4 * 1024 * 1024, chunkBytes: 1024 * 1024,
      });
      for (const [range, start, bytes] of [
        ['bytes=5-', 5, ARTIFACT_OPEN_RANGE_MAX_BYTES],
        [`bytes=123-${size}`, 123, MAX_ARTIFACT_RANGE_CHUNK_BYTES],
        [`bytes=-${size}`, size - MAX_ARTIFACT_RANGE_CHUNK_BYTES, MAX_ARTIFACT_RANGE_CHUNK_BYTES],
      ] as const) {
        const partial = await get(id, 'GET', { range });
        assert.equal(partial.status, 206);
        assert.equal(partial.headers.get('content-range'), `bytes ${start}-${start + bytes - 1}/${size}`);
        assert.equal((await partial.arrayBuffer()).byteLength, bytes);
      }
    }
  };
  await check((id, method, headers) => request(`/artifact-file?swarmId=${swarmId}&id=${id}`, method, headers));
  const sidecar = (id: string, method: string, headers?: Record<string, string>) =>
    routes.file({ swarmId, id }, { method, headers });
  await check(sidecar);
  await ipc.stop();
  await check(sidecar);
  const exact = submit('file', 'exact.bin', '', Buffer.alloc(MAX_UNRANGED_ARTIFACT_BYTES));
  const allowed = await sidecar(exact.id, 'GET');
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.arrayBuffer()).byteLength, MAX_UNRANGED_ARTIFACT_BYTES);
});

test('artifact-text bounds UTF-8 previews, falls back to full stored summaries and skips binary files', async (t) => {
  const { workspace, dataDir, submit, request, swarmId, ipc } = await mediaFixture(t);
  const routes = await boardRoutes(workspace, dataDir);
  // Nine ASCII bytes then three-byte code points. Both default and maximum limits bisect a character.
  const json = submit('file', 'report.json', 'JSON', '{"data":"' + '文'.repeat(1_800_000) + '"}');
  const summary = 's'.repeat(1023) + '🚀' + 'z'.repeat(92 * 1024 - 1027);
  const report = submit('report', 'Summary', summary);
  const binary = submit('file', 'archive.zip', 'ZIP', Buffer.alloc(5000, 0xff));
  const missing = submit('report', 'removed.md', 'Still present', 'File');
  rmSync(join(dataDir, 'swarms', swarmId, 'artifacts', missing.storedFilename!));
  const preview = async (id: string, maxBytes?: number) => {
    const qs = new URLSearchParams({ swarm_id: swarmId, id });
    if (maxBytes !== undefined) qs.set('maxBytes', String(maxBytes));
    const result = await request('/artifact-text?' + qs);
    assert.equal(result.status, 200);
    return result.json();
  };
  const expected = (a: SwarmArtifact) => ({
    id: a.id, title: a.title, kind: a.kind, mimeType: a.mimeType,
    summary: a.summary, sourcePath: a.sourcePath ?? null,
  });
  for (const [limit, bounded] of [[undefined, DEFAULT_TEXT_PREVIEW_MAX_BYTES], [9e6, MAX_TEXT_PREVIEW_BYTES], [1, 1024]] as const) {
    const text = '{"data":"' + '文'.repeat(Math.floor((bounded - 9) / 3));
    assert.deepEqual(await preview(json.id, limit), {
      ...expected(json), source: 'file', sizeBytes: json.sizeBytes, binary: false, text,
      returnedBytes: Buffer.byteLength(text), truncated: true,
    });
  }
  assert.deepEqual(await preview(report.id), {
    ...expected(report), source: 'summary', sizeBytes: 92 * 1024, binary: false, text: summary,
    returnedBytes: 92 * 1024, truncated: false,
  });
  const shortReport = await preview(report.id, 1024);
  assert.equal(shortReport.text, summary.slice(0, 1023));
  assert.equal(shortReport.returnedBytes, 1023);
  assert.equal(shortReport.truncated, true);
  assert.equal((await preview(missing.id)).text, 'Still present');
  assert.deepEqual(await preview(binary.id), {
    ...expected(binary), source: 'none', sizeBytes: 5000, binary: true, text: null, returnedBytes: 0, truncated: false,
  });
  for (const query of [`swarmId=${swarmId}&id=unknown`, `swarmId=unknown&id=${report.id}`]) {
    const result = await request('/artifact-text?' + query);
    assert.equal(result.status, 404);
    await result.text();
  }
  const cases = await Promise.all([json, report, binary, missing].map(async a =>
    ({ params: { swarm_id: swarmId, id: a.id, maxBytes: 1024 }, expected: await preview(a.id, 1024) })));
  for (const c of cases) assert.deepEqual(await routes.text(c.params), c.expected);
  await ipc.stop();
  for (const c of cases) assert.deepEqual(await routes.text(c.params), c.expected);
});

test('ui_artifact_content respects both the byte and character limits and handles reports without files', async (t) => {
  const { orch, submit, swarmId, dataDir } = await mediaFixture(t);
  const call = await connectMcp(t, orch);
  const content = async (artifact: SwarmArtifact) => {
    const result = await call('ui_artifact_content', { swarm_id: swarmId, artifact_id: artifact.id });
    assert.ok(!result.isError);
    return result.structuredContent as { text: string; sizeBytes: number; truncated: boolean };
  };
  const json = submit('file', 'results.json', '', '{"data":"' + '文'.repeat(1_800_000) + '"}');
  const result = await content(json);
  assert.equal(result.sizeBytes, json.sizeBytes);
  assert.equal(result.truncated, true);
  assert.equal(result.text, '{"data":"' + '文'.repeat(Math.floor((DEFAULT_TEXT_PREVIEW_MAX_BYTES - 9) / 3)));
  const report = submit('report', 'Summary only', 'y'.repeat(92 * 1024));
  const summary = await content(report);
  assert.equal(summary.text, report.summary);
  assert.equal(summary.truncated, false);
  const missing = submit('report', 'deleted.txt', 'z'.repeat(200_000), 'File');
  rmSync(join(dataDir, 'swarms', swarmId, 'artifacts', missing.storedFilename!));
  const fallback = await content(missing);
  assert.equal(fallback.text, 'z'.repeat(120_000));
  assert.equal(fallback.truncated, true);
});

test('live and offline snapshots omit internal worker fields and trim summaries without changing worker detail or disk', async (t) => {
  const { workspace, dataDir, orch, submit, request, swarmId, ipc } = await mediaFixture(t);
  const routes = await boardRoutes(workspace, dataDir);
  const summary = 'á'.repeat(399) + ' ' + 'rest'.repeat(23_000);
  const report = submit('report', 'Long', summary);
  const short = submit('report', 'Short', 's'.repeat(400));
  const internal = {
    lastAssistantMessage: 'details'.repeat(10_000), injectedContractVersions: { policy: 1 },
    sharePaths: ['shared'], bridgedPaths: ['node_modules'],
  };
  const now = new Date().toISOString();
  orch.store.upsertMember(swarmId, {
    name: 'astra', role: 'worker', group: null, focus: 'preview', model: 'gpt-6.3-astra', effort: 'xhigh',
    threadId: 'thread', activeTurnId: null, status: 'waiting', wakeMode: 'mentions', sandbox: 'workspace-write',
    approvalMode: 'auto_review', workspaceMode: 'inherit', cwd: workspace, worktreePath: null, branchName: null,
    lastReadSeq: 0, steps: 0, posts: 0, lastPostSeq: 0, lastPostTime: null, activity: null, activityKind: null,
    tokenUsage: null, error: null, createdAt: now, updatedAt: now, killed: false, queuedMessages: [], ...internal,
  }, { immediate: true });
  const check = ({ swarm }: SwarmSnapshot) => {
    assert.ok(swarm);
    assert.equal(swarm.members[0].name, 'astra');
    for (const key of Object.keys(internal)) assert.equal(Object.hasOwn(swarm.members[0], key), false, key);
    const long = swarm.artifacts?.find(a => a.id === report.id);
    assert.equal(long?.summary, 'á'.repeat(399) + '…');
    assert.equal(long?.summaryTruncated, true);
    assert.equal(long?.summaryBytes, Buffer.byteLength(summary, 'utf8'));
    const exact = swarm.artifacts?.find(a => a.id === short.id);
    assert.equal(exact?.summary, short.summary);
    assert.equal(exact?.summaryTruncated, undefined);
  };
  const res = await request('/snapshot?swarmId=' + swarmId);
  assert.equal(res.status, 200);
  check(await res.json());
  await ipc.stop();
  check(await routes.snapshot({ swarmId }));
  const detail = orch.getWorkerDetail({ swarmId, worker: 'astra' });
  const disk = (file: string) => JSON.parse(readFileSync(join(dataDir, 'swarms', swarmId, file), 'utf8'));
  const diskMember = disk('members.json').members.astra;
  for (const [key, value] of Object.entries(internal)) {
    assert.deepEqual(Reflect.get(detail.member, key), value);
    assert.deepEqual(diskMember[key], value);
  }
  assert.equal(orch.store.getArtifact(swarmId, report.id)?.summary, summary);
  assert.equal(disk('artifacts.json').find((a: SwarmArtifact) => a.id === report.id).summary, summary);
});

test('offline text preview refuses a redirected artifacts directory', async (t) => {
  const { workspace, dataDir, submit, swarmId, ipc } = await mediaFixture(t);
  const routes = await boardRoutes(workspace, dataDir);
  const report = submit('file', 'safe.txt', '', 'Original');
  await ipc.stop();
  const artifacts = join(dataDir, 'swarms', swarmId, 'artifacts');
  const elsewhere = join(workspace, 'elsewhere');
  renameSync(artifacts, elsewhere);
  writeFileSync(join(elsewhere, report.storedFilename!), 'Private content');
  try {
    symlinkSync(elsewhere, artifacts, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') throw error;
    return t.skip('Directory links unavailable');
  }
  const response = await routes.text({ swarmId, id: report.id });
  assert.ok(response instanceof Response);
  assert.equal(response.status, 404);
});

test('Command Center omits activeSwarmId when drawer is closed, ignores appendWorkerEvent for etag, and preserves fleet previews on 110-member drawer', async (t) => {
  const dir = makeTempDir(t, 'agy-codex-swarms-center-');
  const orch = new SwarmOrchestrator({ dataDir: dir });
  orch.ensureCodexReady = async () => {};
  orch.refreshQuota = async () => orch.quota.getSnapshot();
  t.after(() => orch.shutdown());
  const call = await connectMcp(t, orch);

  // Create 26 swarms + 1 huge swarm with 110 members (100 killed) and 91 artifacts
  const chatSwarms: string[] = [];
  for (let i = 0; i < 25; i++) {
    const sw = orch.initSwarm({ title: `Fleet ${i}`, conversationId: `conv-${i}`, worktreeRoot: null });
    chatSwarms.push(sw.id);
    orch.store.upsertMember(sw.id, {
      name: `w-${i}`,
      role: 'worker',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      group: 'core',
      focus: 'Active implementation task',
      status: i < 3 ? 'working' : 'waiting',
      activity: i < 3 ? 'Running build' : null,
      cwd: dir,
      workspaceMode: 'inherit',
      worktreePath: null,
      branchName: null,
      sandbox: 'workspace-write',
      approvalMode: 'auto_review',
      threadId: `thr-${i}`,
      activeTurnId: null,
      lastReadSeq: 0,
      steps: 12,
      posts: 2,
      lastPostSeq: 0,
      lastPostTime: null,
      activityKind: null,
      lastAssistantMessage: null,
      tokenUsage: null,
      error: null,
      lastActivityAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      killed: false,
      queuedMessages: [],
      wakeMode: 'mentions',
    });
  }

  const huge = orch.initSwarm({ title: 'Huge Marathon', conversationId: 'conv-huge', worktreeRoot: null });
  for (let i = 0; i < 110; i++) {
    const killed = i < 100;
    orch.store.upsertMember(huge.id, {
      name: `worker-${i}`,
      role: 'worker',
      model: 'gpt-6.3-astra',
      effort: 'xhigh',
      group: `grp-${i % 6}`,
      focus: `Focus description for worker ${i} `.repeat(4),
      status: killed ? 'killed' : 'working',
      activity: killed ? null : 'Rendering pass',
      cwd: dir,
      workspaceMode: 'inherit',
      worktreePath: null,
      branchName: null,
      sandbox: 'workspace-write',
      approvalMode: 'auto_review',
      threadId: `huge-thr-${i}`,
      activeTurnId: null,
      lastReadSeq: 0,
      steps: 45,
      posts: 5,
      lastPostSeq: 0,
      lastPostTime: null,
      activityKind: null,
      tokenUsage: null,
      error: null,
      lastAssistantMessage: 'Detailed summary '.repeat(40),
      lastActivityAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      killed,
      queuedMessages: ['queued '.repeat(20)],
      wakeMode: 'mentions',
    });
  }
  for (let i = 0; i < 91; i++) {
    orch.store.submitArtifact(huge.id, {
      worker: 'worker-100',
      group: 'grp-0',
      title: `Visual Check #${i}`,
      kind: 'report',
      summary: 'Report body '.repeat(45),
    });
  }

  // 1. Fleet-only codex_swarm_center and ui_snapshot (no swarm_id) must NOT serialize activeSwarmId
  const centerRes = await call('codex_swarm_center', {});
  assert.ok(!centerRes.isError, `codex_swarm_center failed: ${JSON.stringify(centerRes)}`);
  const centerSnap = centerRes.structuredContent as { swarm: unknown; swarms: unknown[]; etag: string };
  assert.equal(centerSnap.swarm, null, 'codex_swarm_center without swarm_id should omit swarm detail');
  assert.equal(centerSnap.swarms.length, 26);

  const fleetPoll1 = await call('ui_snapshot', {});
  const fleet1 = fleetPoll1.structuredContent as { swarm: unknown; etag: string; swarms: Array<{ id: string; workerPreviews: unknown[] }> };
  assert.equal(fleet1.swarm, null, 'ui_snapshot without swarm_id should omit swarm detail');

  // 2. Appending worker events must NOT bust snapshot etag for Command Center or per-chat sidecar
  const scopedBefore = orch.getSnapshot({ conversationId: 'conv-0', includeOtherSwarms: false });
  for (let i = 0; i < 20; i++) {
    orch.store.appendWorkerEvent(huge.id, 'worker-100', {
      id: `ev-${i}`,
      time: new Date().toISOString(),
      kind: 'command',
      summary: `step ${i}`,
    });
  }
  const fleetPoll2 = await call('ui_snapshot', { etag: fleet1.etag });
  assert.deepEqual(fleetPoll2.structuredContent, { unchanged: true, etag: fleet1.etag });

  // Mutating huge swarm must NOT bust unrelated chat conv-0's scoped etag
  orch.store.appendMessage(huge.id, 'coordinator', 'Huge swarm post', 'post');
  const scopedAfter = orch.getSnapshot({ conversationId: 'conv-0', includeOtherSwarms: false });
  assert.equal(scopedAfter.etag, scopedBefore.etag, 'unrelated swarm posts must not invalidate conv-0 etag');

  // 3. Opening the 110-member, 91-artifact drawer fits 360 KiB WITHOUT wiping fleet workerPreviews!
  const drawerRes = await call('ui_snapshot', { swarm_id: huge.id });
  const drawerBytes = Buffer.byteLength(JSON.stringify(drawerRes), 'utf8');
  assert.ok(drawerBytes <= MAX_MCP_UI_RESPONSE_BYTES, `drawer snapshot exceeded cap: ${drawerBytes}`);
  const drawerSnap = drawerRes.structuredContent as {
    swarm: { id: string; members: unknown[] };
    swarms: Array<{ id: string; activeCount: number; workerPreviews: unknown[] }>;
    _truncated?: boolean;
  };
  assert.equal(drawerSnap.swarm.id, huge.id);
  const activeFleetSwarms = drawerSnap.swarms.filter((s) => s.activeCount > 0);
  assert.ok(activeFleetSwarms.length >= 3);
  assert.ok(
    activeFleetSwarms.every((s) => s.workerPreviews.length > 0),
    'opening a 110-member drawer must not wipe workerPreviews across active fleet swarms',
  );
});

test('Async worktree worker-thread operations keep ControlIpcServer responsive during git sync/merge/prune', async (t) => {
  const dir = makeTempDir(t, 'agy-codex-swarms-wt-async-');
  const repo = join(dir, 'repo');
  const dataDir = join(dir, 'data');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'base.txt'), 'v1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');

  const orch = new SwarmOrchestrator({ dataDir });
  t.after(() => orch.shutdown());
  const swarm = orch.initSwarm({ title: 'Async Git Test', workspaceDir: repo, worktreeRoot: null });
  const wt = await createWorkerWorktreeAsync({
    workspaceDir: repo,
    dataDir,
    swarmId: swarm.id,
    workerName: 'dev1',
    shareDeps: 'none',
  });
  orch.store.upsertMember(swarm.id, {
    name: 'dev1',
    role: 'worker',
    model: 'gpt-6.3-astra',
    effort: 'xhigh',
    group: null,
    focus: 'async worktree test',
    status: 'waiting',
    activity: null,
    cwd: wt.worktreePath,
    workspaceMode: 'worktree',
    worktreePath: wt.worktreePath,
    branchName: wt.branchName,
    baseBranch: 'main',
    sandbox: 'workspace-write',
    approvalMode: 'auto_review',
    threadId: 'thr-dev1',
    activeTurnId: null,
    lastReadSeq: 0,
    steps: 1,
    posts: 0,
    lastPostSeq: 0,
    lastPostTime: null,
    activityKind: null,
    lastAssistantMessage: null,
    tokenUsage: null,
    error: null,
    lastActivityAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    killed: false,
    queuedMessages: [],
    wakeMode: 'mentions',
  });

  // Advance main and worker on disjoint files
  writeFileSync(join(repo, 'main-change.txt'), 'from main\n');
  git(repo, 'add', 'main-change.txt');
  git(repo, 'commit', '-m', 'main change');
  writeFileSync(join(wt.worktreePath, 'worker-change.txt'), 'from worker\n');

  const ipc = new ControlIpcServer(orch);
  const info = await ipc.start();
  t.after(() => ipc.stop());

  // Fire async sync + concurrent /health check against IPC
  const [syncRes, healthRes] = await Promise.all([
    orch.syncWorktreeAsync({ swarmId: swarm.id, worker: 'dev1', preserveUncommitted: true }),
    fetch(`${info.url}/health`, { headers: { Authorization: `Bearer ${info.token}` } }),
  ]);
  assert.equal(healthRes.status, 200);
  assert.equal(syncRes.ok, true, syncRes.summary);
  assert.equal(existsSync(join(wt.worktreePath, 'main-change.txt')), true);

  // Merge worker off the main thread
  const mergeRes = await orch.mergeWorktreeAsync({ swarmId: swarm.id, worker: 'dev1' });
  assert.equal(mergeRes.ok, true, mergeRes.summary);
  assert.equal(readFileSync(join(repo, 'worker-change.txt'), 'utf8').trim(), 'from worker');

  // Dry-run prune off the main thread
  const pruneRes = await orch.pruneWorktreesAsync({ swarmId: swarm.id, dryRun: true });
  assert.equal(pruneRes.dryRun, true);
  assert.equal(pruneRes.removedCount, 0);
});

test('Sidecar & Command Center UI guardrails prevent video socket leaks, poll wedges, and Live-mode replay dumps', () => {
  const appSrc = readFileSync(join(process.cwd(), 'src', 'sidecar-ui', 'app.ts'), 'utf8');
  const centerSrc = readFileSync(join(process.cwd(), 'src', 'ui', 'center.ts'), 'utf8');

  // No auto-mounted preload="metadata" <video> in Reports cards, no direct /api/artifact-file video.src fallback,
  // and bounded sequential 1 MiB Range chunks + hard inline video preview cap!
  assert.equal(appSrc.includes('<video controls preload="metadata"'), false);
  assert.equal(appSrc.includes('video.src = url;'), false);
  assert.ok(appSrc.includes('VIDEO_CHUNK_BYTES'));
  assert.ok(appSrc.includes('MAX_INLINE_VIDEO_PREVIEW_BYTES'));
  assert.ok(appSrc.includes('video-too-large'));
  assert.ok(appSrc.includes('video-card-placeholder'));
  assert.ok(appSrc.includes('releaseVideos('));
  assert.ok(appSrc.includes("video.removeAttribute('src')"));
  // Bounded artifact fetches & ?thumb=1 preview URLs
  assert.ok(appSrc.includes('MAX_CONCURRENT_ARTIFACT_IMAGES = 2'));
  assert.ok(appSrc.includes("qs.set('thumb', '1')"));
  // Fetch timeout + poll watchdog
  assert.ok(appSrc.includes('POLL_TIMEOUT_MS'));
  assert.ok(appSrc.includes('POLL_STUCK_MS'));
  // Replay states deferred while in Live mode and scoped with sinceSeq + upToSeq
  assert.ok(appSrc.includes("state.tab !== 'graph' || state.replayLive"));
  assert.ok(appSrc.includes("sinceSeq: String(range.sinceSeq)"));
  assert.ok(appSrc.includes("upToSeq: String(range.upToSeq)"));

  // Command Center resilient boot + timeouts + bounded artifact text preview
  assert.ok(centerSrc.includes('withTimeout('));
  assert.ok(centerSrc.includes('POLL_STUCK_MS'));
  assert.ok(centerSrc.includes('ensureConnected()'));
  assert.ok(centerSrc.includes('MAX_ARTIFACT_PREVIEW_CHARS'));
  assert.ok(centerSrc.includes('summaryTruncated'));

  // No auto-fetching report files on Reports grid cards; bounded text previews & chunked full-res images
  assert.equal(appSrc.includes('loadReportBody('), false);
  assert.ok(appSrc.includes('/api/artifact-text?'));
  assert.ok(appSrc.includes('MAX_INLINE_RENDER_CHARS'));
  assert.ok(appSrc.includes('IMAGE_CHUNK_BYTES'));
  assert.ok(appSrc.includes('MAX_INLINE_IMAGE_PREVIEW_BYTES'));
  assert.ok(appSrc.includes('res.status !== 413'));

  // Standalone sidecar exposes /api/artifact-text and universal unranged transfer ceiling
  const mainSrc = readFileSync(join(process.cwd(), 'plugin', 'sidecars', 'board', 'main.mjs'), 'utf8');
  assert.ok(mainSrc.includes("'/api/artifact-text'"));
  assert.ok(mainSrc.includes('MAX_UNRANGED_ARTIFACT_BYTES'));
});

test('withRepoWriteLocks deduplicates Windows case-variant repo paths without deadlocking and concurrent spawn+prune preserves fresh checkouts', async (t) => {
  const dir = makeTempDir(t, 'agy-codex-swarms-lock-race-');
  const repo = join(dir, 'RepoMixedCase');
  const dataDir = join(dir, 'data');
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'test@example.com');
  git(repo, 'config', 'user.name', 'Test');
  writeFileSync(join(repo, 'a.txt'), 'v1\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-m', 'init');

  // 1. Passing both upper and lower case variants of the same Windows path must not deadlock.
  let entered = false;
  await withRepoWriteLocks([repo.toUpperCase(), repo.toLowerCase(), repo], async () => {
    entered = true;
  });
  assert.equal(entered, true);

  // 2. Concurrent createWorkerWorktreeAsync(onCreated) + pruneWorktreesAsync must never delete the fresh checkout.
  const orch = new SwarmOrchestrator({ dataDir });
  t.after(() => orch.shutdown());
  const swarm = orch.initSwarm({ title: 'Race Safety', workspaceDir: repo, worktreeRoot: null });
  const freshMember = {
    name: 'fresh',
    role: 'worker',
    model: 'gpt-6.3-astra',
    effort: 'xhigh',
    group: null,
    focus: 'fresh worker',
    status: 'starting' as const,
    activity: null,
    activityKind: null,
    cwd: repo,
    workspaceMode: 'worktree' as const,
    worktreePath: null as string | null,
    branchName: null as string | null,
    baseBranch: 'main',
    sandbox: 'workspace-write' as const,
    approvalMode: 'auto_review' as const,
    threadId: 'thr-fresh',
    activeTurnId: null,
    lastReadSeq: 0,
    lastPostSeq: 0,
    lastPostTime: null,
    lastAssistantMessage: null,
    steps: 0,
    posts: 0,
    tokenUsage: null,
    error: null,
    lastActivityAt: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    killed: false,
    queuedMessages: [],
    wakeMode: 'mentions' as const,
  };
  orch.store.upsertMember(swarm.id, freshMember, { immediate: true });

  const [wt, pruneRes] = await Promise.all([
    createWorkerWorktreeAsync({
      workspaceDir: repo,
      dataDir,
      swarmId: swarm.id,
      workerName: 'fresh',
      shareDeps: 'none',
      onCreated: (created) => {
        freshMember.worktreePath = created.worktreePath;
        freshMember.branchName = created.branchName;
        freshMember.cwd = created.worktreePath;
        orch.store.upsertMember(swarm.id, freshMember, { immediate: true });
      },
    }),
    orch.pruneWorktreesAsync({ swarmId: swarm.id }),
  ]);

  assert.equal(pruneRes.removedCount, 0, `prune must not delete freshly created checkout: ${pruneRes.summary}`);
  assert.equal(existsSync(join(wt.worktreePath, 'a.txt')), true, 'fresh worktree files must survive concurrent prune');
});

test('Symlinked/junctioned .thumbs directory refuses thumbnail writes and never deletes files inside target on deleteArtifact', async (t) => {
  const dir = makeTempDir(t, 'agy-codex-swarms-thumb-junc-');
  const workspace = join(dir, 'ws');
  const victim = join(dir, 'victim');
  mkdirSync(workspace, { recursive: true });
  mkdirSync(victim, { recursive: true });

  const orch = new SwarmOrchestrator({ dataDir: join(dir, 'data') });
  t.after(() => orch.shutdown());
  const swarm = orch.initSwarm({ title: 'Thumb Safety', workspaceDir: workspace, worktreeRoot: null });

  const bigPng = makeNoisyPng(640, 240);
  const pngPath = join(workspace, 'big.png');
  writeFileSync(pngPath, bigPng);
  const art = orch.store.submitArtifact(swarm.id, {
    worker: 'astra',
    group: null,
    title: 'Protected',
    kind: 'image',
    path: pngPath,
  });

  // Plant a victim file matching the exact thumbnail filename inside an external directory,
  // then point artifacts/.thumbs to that victim directory via a junction/symlink.
  const victimFile = join(victim, `${art.id}-w480.jpg`);
  writeFileSync(victimFile, 'DO-NOT-OVERWRITE-OR-DELETE');
  const artifactsDir = join(dir, 'data', 'swarms', swarm.id, 'artifacts');
  const thumbsLink = join(artifactsDir, '.thumbs');
  try {
    symlinkSync(victim, thumbsLink, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (err) {
    if (process.env.AGY_CODEX_SWARMS_REQUIRE_JUNCTIONS === '1') throw err;
    return t.skip(`Junctions unavailable: ${(err as Error).message}`);
  }

  // Thumbnail generator MUST fail closed (return null) and NOT overwrite victimFile.
  const res = await ensureImageThumbnailAsync({
    filePath: join(artifactsDir, art.storedFilename!),
    mimeType: 'image/png',
    artifactsDir,
    artifactId: art.id,
    sourceSize: bigPng.length,
    sourceMtimeMs: Date.now(),
  });
  assert.equal(res, null, 'ensureImageThumbnailAsync must refuse a junctioned .thumbs directory');
  assert.equal(readFileSync(victimFile, 'utf8'), 'DO-NOT-OVERWRITE-OR-DELETE');

  // deleteArtifact MUST NOT follow the .thumbs junction to delete victimFile.
  assert.equal(orch.store.deleteArtifact(swarm.id, art.id), true);
  assert.equal(existsSync(victimFile), true, 'victim file outside swarm must survive deleteArtifact');
  assert.equal(readFileSync(victimFile, 'utf8'), 'DO-NOT-OVERWRITE-OR-DELETE');
});
