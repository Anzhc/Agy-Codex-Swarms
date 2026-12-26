import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ControlIpcServer } from '../src/server/control-ipc.js';
import {
  MAX_MCP_RESPONSE_BYTES,
  MAX_MCP_UI_RESPONSE_BYTES,
  boundMcpResult,
  createAgyCodexSwarmsMcpServer,
} from '../src/server/mcp-server.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import { renderChatMarkdown } from '../src/sidecar-ui/inspector-timeline.js';

test('boundMcpResult enforces hard byte ceiling on multi-megabyte payloads', () => {
  const hugeText = 'A'.repeat(2_000_000);
  const hugePayload = {
    swarmId: 'swarm-huge',
    head: 1500,
    messages: Array.from({ length: 1500 }, (_, i) => ({
      seq: i + 1,
      agent: 'astra',
      text: `msg-${i + 1}: ` + 'X'.repeat(3000),
    })),
  };
  const res = boundMcpResult(hugeText, hugePayload);
  const serializedBytes = Buffer.byteLength(JSON.stringify(res), 'utf8');
  assert.ok(serializedBytes <= MAX_MCP_RESPONSE_BYTES, `Expected <= ${MAX_MCP_RESPONSE_BYTES}, got ${serializedBytes}`);
  assert.ok(res.content[0].text.includes('truncated') || res.content[0].text.includes('paginate'));
});

test('MCP status, read, artifacts list, and ui_snapshot stay strictly within stdio frame caps on a 1,200-post marathon swarm', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-marathon-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  const mcpServer = createAgyCodexSwarmsMcpServer({ orchestrator: orch });
  const client = new Client({ name: 'marathon-test', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);

    assert.equal(client.getServerVersion()?.name, 'agy-codex-swarms');
    const { resources } = await client.listResources();
    assert.ok(resources.some(r => r.uri === 'ui://agy-codex-swarms/center.html'));
    const swarm = orch.initSwarm({ title: 'Marathon Swarm', workspaceDir: dir, conversationId: 'conv-marathon' });
    const now = new Date().toISOString();

    // 30 workers each with a 30 KB lastAssistantMessage
    for (let i = 0; i < 30; i++) {
      orch.store.upsertMember(swarm.id, {
        name: `astra-${i}`,
        role: 'worker',
        group: `team-${i % 4}`,
        focus: 'Deep verification ' + 'F'.repeat(500),
        model: 'gpt-6.3-astra',
        effort: 'xhigh',
        threadId: `thr-${i}`,
        activeTurnId: null,
        status: i < 10 ? 'waiting' : 'killed',
        wakeMode: 'mentions',
        sandbox: 'workspace-write',
        approvalMode: 'auto_review',
        workspaceMode: 'inherit',
        cwd: dir,
        worktreePath: null,
        branchName: null,
        lastReadSeq: 0,
        steps: 100 + i,
        posts: 40,
        lastPostSeq: 0,
        lastPostTime: null,
        activity: 'Working ' + 'A'.repeat(400),
        activityKind: 'command',
        lastAssistantMessage: 'L'.repeat(30_000),
        tokenUsage: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        killed: i >= 10,
        queuedMessages: ['Q'.repeat(2000)],
      });
    }

    // 1,200 board messages (including 25 KB mega-posts every 5th message)
    const bigBody = 'M'.repeat(25_000);
    for (let i = 1; i <= 1200; i++) {
      orch.store.appendMessage(
        swarm.id,
        i % 2 === 0 ? 'coordinator' : 'astra-1',
        i % 5 === 0 ? `Mega post #${i}\n${bigBody}` : `Post #${i} summary output`,
        'post',
      );
    }

    // 120 progress reports
    for (let i = 1; i <= 120; i++) {
      orch.submitArtifact({
        swarmId: swarm.id,
        worker: 'astra-1',
        title: `Benchmark Report #${i}`,
        kind: 'report',
        summary: `Report #${i} summary: ` + 'R'.repeat(1200),
      });
    }

    // 1. codex_swarm_status MUST stay tiny and well under MAX_MCP_RESPONSE_BYTES
    const statusRes = await client.callTool({
      name: 'codex_swarm_status',
      arguments: { swarm_id: swarm.id, include_killed: true },
    });
    const statusBytes = Buffer.byteLength(JSON.stringify(statusRes), 'utf8');
    assert.ok(statusBytes <= MAX_MCP_RESPONSE_BYTES, `status exceeded cap: ${statusBytes}`);
    const statusSc = statusRes.structuredContent as { swarm: { totalMessages: number; artifactCount: number; messages?: unknown } };
    assert.equal(statusSc.swarm.totalMessages, 1201);
    assert.equal(statusSc.swarm.artifactCount, 120);
    assert.equal(statusSc.swarm.messages, undefined, 'status must not dump full messages array');

    // 2. codex_swarm_read forward pagination with since_seq
    const page1 = await client.callTool({
      name: 'codex_swarm_read',
      arguments: { swarm_id: swarm.id, since_seq: 100, limit: 50 },
    });
    const page1Bytes = Buffer.byteLength(JSON.stringify(page1), 'utf8');
    assert.ok(page1Bytes <= MAX_MCP_RESPONSE_BYTES, `read page1 exceeded cap: ${page1Bytes}`);
    const page1Sc = page1.structuredContent as {
      returned: number;
      hasMore: boolean;
      nextSinceSeq: number;
      messages: Array<{ seq: number; truncated?: boolean; fullChars?: number }>;
    };
    assert.equal(page1Sc.returned, 50);
    assert.equal(page1Sc.hasMore, true);
    assert.equal(page1Sc.messages[0].seq, 101);
    assert.equal(page1Sc.nextSinceSeq, 150);
    assert.ok(page1Sc.messages.some((m) => m.truncated && (m.fullChars ?? 0) > 20_000));

    // 3. codex_swarm_read worst-case 200 mega-posts MUST stay under MAX_MCP_RESPONSE_BYTES
    const bigRead = await client.callTool({
      name: 'codex_swarm_read',
      arguments: { swarm_id: swarm.id, limit: 200, max_chars_per_message: 24000 },
    });
    const bigReadBytes = Buffer.byteLength(JSON.stringify(bigRead), 'utf8');
    assert.ok(bigReadBytes <= MAX_MCP_RESPONSE_BYTES, `worst-case read exceeded cap: ${bigReadBytes}`);

    // 4. codex_swarm_artifacts list paginates 50 per page by default
    const artPage1 = await client.callTool({
      name: 'codex_swarm_artifacts',
      arguments: { action: 'list', swarm_id: swarm.id },
    });
    const art1Sc = artPage1.structuredContent as {
      total: number;
      offset: number;
      limit: number;
      hasMore: boolean;
      nextOffset: number | null;
      artifacts: unknown[];
    };
    assert.equal(art1Sc.total, 120);
    assert.equal(art1Sc.limit, 50);
    assert.equal(art1Sc.artifacts.length, 50);
    assert.equal(art1Sc.hasMore, true);
    assert.equal(art1Sc.nextOffset, 50);

    const artPage3 = await client.callTool({
      name: 'codex_swarm_artifacts',
      arguments: { action: 'list', swarm_id: swarm.id, offset: 100 },
    });
    const art3Sc = artPage3.structuredContent as { artifacts: unknown[]; hasMore: boolean; nextOffset: number | null };
    assert.equal(art3Sc.artifacts.length, 20);
    assert.equal(art3Sc.hasMore, false);
    assert.equal(art3Sc.nextOffset, null);

    // 5. ui_snapshot defaults to 200-post tail and stays within MAX_MCP_UI_RESPONSE_BYTES
    const uiSnap = await client.callTool({
      name: 'ui_snapshot',
      arguments: { swarm_id: swarm.id },
    });
    const uiBytes = Buffer.byteLength(JSON.stringify(uiSnap), 'utf8');
    assert.ok(uiBytes <= MAX_MCP_UI_RESPONSE_BYTES, `ui_snapshot exceeded cap: ${uiBytes}`);
    const uiSc = uiSnap.structuredContent as {
      swarm?: { messages?: unknown[]; messagesOffset?: number; totalMessages?: number };
      truncated?: boolean;
    };
    if (uiSc.swarm?.messages) {
      assert.ok(uiSc.swarm.messages.length <= 200);
      assert.equal(uiSc.swarm.totalMessages, 1201);
    }
  } finally {
    await client.close();
    await mcpServer.close();
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ControlIpcServer defaults /snapshot to 80-post tail, caps mismatched sinceSeq, and paginates /messages in 200-post steps', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-ipcchunk-'));
  const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
  const ipc = new ControlIpcServer(orch);
  try {
    const info = await ipc.start();
    const swarm = orch.initSwarm({ title: 'Chunked Board', workspaceDir: dir, conversationId: 'conv-chunk' });
    for (let i = 1; i <= 650; i++) {
      orch.store.appendMessage(swarm.id, 'astra-1', `Chunked post #${i}`, 'post');
    }

    const snap = await fetch(`${info.url}/snapshot?conversationId=conv-chunk`, {
      headers: { Authorization: `Bearer ${info.token}` },
    }).then((r) => r.json()) as { swarm: { id: string; messages: Array<{ seq: number }>; messagesOffset: number; totalMessages: number } };

    assert.equal(snap.swarm.totalMessages, 651);
    assert.equal(snap.swarm.messages.length, 80);
    assert.equal(snap.swarm.messagesOffset, 571);
    assert.equal(snap.swarm.messages[0].seq, 572);
    assert.equal(snap.swarm.messages[79].seq, 651);

    // Mismatched sinceSeq/knownCount must still stay capped at default 80-post tail (never dump all 651)
    const mismatched = await fetch(
      `${info.url}/snapshot?conversationId=conv-chunk&sinceSeq=9999&knownCount=10`,
      { headers: { Authorization: `Bearer ${info.token}` } },
    ).then((r) => r.json()) as { swarm: { messages: Array<{ seq: number }>; messagesOffset: number } };
    assert.equal(mismatched.swarm.messages.length, 80);
    assert.equal(mismatched.swarm.messagesOffset, 571);

    const earlier = await fetch(
      `${info.url}/messages?swarmId=${encodeURIComponent(snap.swarm.id)}&before=571&limit=200`,
      { headers: { Authorization: `Bearer ${info.token}` } },
    ).then((r) => r.json()) as { offset: number; messages: Array<{ seq: number }> };

    assert.equal(earlier.offset, 371);
    assert.equal(earlier.messages.length, 200);
    assert.equal(earlier.messages[0].seq, 372);
    assert.equal(earlier.messages[199].seq, 571);
  } finally {
    await ipc.stop();
    await orch.shutdown();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('renderChatMarkdown renders rich document markdown safely (headings, tables, tasks, links, file buttons, XSS-safe)', () => {
  const md = [
    '# Report Title',
    '##### Deep Subheading',
    '',
    '- [x] Completed check',
    '- [ ] Pending check',
    '',
    'See [Spec](https://example.com/spec) and [Local](file:///G:/Agy-Codex-Swarms/README.md) and [Bad](javascript:alert(1)).',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    '| FPS | `488.1` |',
  ].join('\n');
  const html = renderChatMarkdown(md, { seqAttr: 'data-jump-seq', copyButtons: true });
  assert.ok(html.includes('ic-md-h1'));
  assert.ok(html.includes('Deep Subheading'));
  assert.ok(html.includes('ic-task-box is-done'));
  assert.ok(html.includes('href="https://example.com/spec"'));
  assert.ok(html.includes('data-open-file="G:/Agy-Codex-Swarms/README.md"'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(html.includes('ic-md-table'));
});
