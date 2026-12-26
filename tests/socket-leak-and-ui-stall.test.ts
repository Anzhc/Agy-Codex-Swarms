import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildArtifactCacheHeaders, ensureImageThumbnailAsync, MAX_UNRANGED_VIDEO_BYTES, MAX_VIDEO_RANGE_CHUNK_BYTES, parseByteRange, VIDEO_OPEN_RANGE_MAX_BYTES } from '../src/server/artifact-media.js';
import { ControlIpcServer } from '../src/server/control-ipc.js';
import { createAgyCodexSwarmsMcpServer, MAX_MCP_UI_RESPONSE_BYTES } from '../src/server/mcp-server.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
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

  // Command Center resilient boot + timeouts
  assert.ok(centerSrc.includes('withTimeout('));
  assert.ok(centerSrc.includes('POLL_STUCK_MS'));
  assert.ok(centerSrc.includes('ensureConnected()'));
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
