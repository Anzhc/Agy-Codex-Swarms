import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const pluginRoot = process.env.AGY_CODEX_SWARMS_PLUGIN_DIR || process.env.OAISWARM_PLUGIN_DIR ||
  join(homedir(), '.gemini', 'config', 'plugins', 'agy-codex-swarms');
const installedServer = join(pluginRoot, 'dist', 'server', 'index.mjs');
const tempData = mkdtempSync(join(tmpdir(), 'agy-codex-swarms-e2e-'));
const centerUri = 'ui://agy-codex-swarms/center.html';

async function main() {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [installedServer, `--data-dir=${tempData}`],
  });
  const client = new Client({ name: 'agy-codex-swarms-e2e', version: '0.2.0' }, { capabilities: {} });

  try {
    await client.connect(transport);
    console.log('1. Connected to installed Agy-Codex-Swarms MCP server');

    // Verify tools & Global Command Center MCP App entrypoint
    const toolsRes = await client.listTools();
    const names = toolsRes.tools.map((t) => t.name);
    console.log(`2. Tools discovered (${names.length}):`, names.join(', '));
    assert.ok(names.includes('codex_swarm_center'));
    assert.ok(names.includes('codex_swarm_open'));
    assert.ok(names.includes('codex_swarm_init'));
    assert.ok(names.includes('codex_swarm_artifacts'));
    assert.ok(names.includes('ui_snapshot'));

    const centerTool = toolsRes.tools.find((t) => t.name === 'codex_swarm_center');
    const meta = centerTool?._meta ?? {};
    assert.equal(meta.ui?.resourceUri, centerUri);
    const agyUi = meta['com.google.antigravity/ui'];
    assert.deepEqual(
      agyUi?.entrypoints?.map((e) => e.type),
      ['global'],
      'codex_swarm_center should own ONLY the global sidebar entrypoint',
    );
    console.log('3. Verified Global Command Center entrypoint (left sidebar only)');

    // Verify Global Center single-file HTML integrity
    const resRead = await client.readResource({ uri: centerUri });
    const htmlItem = resRead.contents[0];
    assert.equal(htmlItem.mimeType, 'text/html;profile=mcp-app');
    assert.equal((htmlItem.text.match(/<script\b/gi) ?? []).length, 1);
    assert.equal((htmlItem.text.match(/<\/script>/gi) ?? []).length, 1);
    console.log(`4. Verified ${centerUri} (${(htmlItem.text.length / 1024).toFixed(1)} KB, clean single script)`);

    // Verify Sidecar plugin files + worker-bridge-mcp bundle installed
    for (const f of ['sidecar.json', 'main.mjs', 'index.html', 'styles.css', 'app.js']) {
      assert.ok(existsSync(join(pluginRoot, 'sidecars', 'board', f)), `Missing sidecar file: ${f}`);
    }
    assert.ok(existsSync(join(pluginRoot, 'dist', 'server', 'worker-bridge-mcp.mjs')), 'Missing worker-bridge-mcp.mjs');
    assert.ok(existsSync(join(pluginRoot, 'dist', 'server', 'wait-watcher.mjs')), 'Missing wait-watcher.mjs');
    assert.ok(existsSync(join(pluginRoot, 'dist', 'server', 'worktree-worker.mjs')), 'Missing worktree-worker.mjs');
    assert.ok(existsSync(join(pluginRoot, 'dist', 'server', 'safe-worktree-rm.mjs')), 'Missing safe-worktree-rm.mjs');
    console.log('5. Verified per-chat Sidecar files, worker-bridge-mcp.mjs, wait-watcher.mjs, worktree-worker.mjs and safe-worktree-rm.mjs installed');

    // Verify loopback Control IPC server started and scopes strictly by conversationId
    const ctrlPath = join(tempData, 'control.json');
    assert.ok(existsSync(ctrlPath), 'control.json should be written by ControlIpcServer');
    const ctrl = JSON.parse(readFileSync(ctrlPath, 'utf8'));
    const getControlJson = async (path) => {
      const res = await fetch(`${ctrl.url}${path}`, { headers: { Authorization: `Bearer ${ctrl.token}` } });
      assert.equal(res.status, 200, `GET ${path} should succeed`);
      return res.json();
    };

    await client.callTool({
      name: 'codex_swarm_init',
      arguments: {
        title: 'Conv-A Swarm',
        workspace_dir: tempData, // The artifact fixture below is local to this workspace.
        conversation_id: 'conv-aaa-1111',
        conversation_title: 'Chat A',
        groups: [
          { id: 'backend', label: 'Backend', description: 'API & data layer' },
          { id: 'qa', label: 'QA', description: 'Verification' },
        ],
      },
    });

    await client.callTool({
      name: 'codex_swarm_control',
      arguments: {
        action: 'set_group',
        group: 'frontend',
        group_label: 'Frontend UI',
        group_description: 'Client components',
      },
    });

    await client.callTool({
      name: 'codex_swarm_post',
      arguments: {
        text: 'Kickoff for @#backend and @#frontend',
      },
    });

    await client.callTool({
      name: 'codex_swarm_post',
      arguments: {
        text: 'Scoped DB schema note for @#backend',
        channel: 'backend',
      },
    });

    const snapAPath = '/snapshot?conversationId=conv-aaa-1111&tail=10';
    const snapA = await getControlJson(snapAPath);
    assert.equal(snapA.swarm?.title, 'Conv-A Swarm');
    assert.equal(snapA.swarm?.conversationId, 'conv-aaa-1111');
    assert.equal(snapA.swarm?.groups?.length, 3, 'Expected 3 workstream groups (backend, qa, frontend)');
    assert.equal(snapA.storageStats, undefined, 'Scoped snapshots should omit fleet storage statistics');
    assert.ok(snapA.quota && typeof snapA.quota.available === 'boolean', 'quota snapshot should be returned');
    assert.ok(snapA.runtimes?.codex && snapA.runtimes?.gemini, 'runtimes status for codex & gemini should be returned');
    assert.ok(Array.isArray(snapA.swarm?.channels), 'channels summaries should be returned');
    assert.ok(Array.isArray(snapA.swarm?.systemAttention), 'systemAttention should be returned');
    const kickoffMsg = snapA.swarm?.messages?.find((m) => m.text.includes('@#backend and @#frontend'));
    assert.ok(kickoffMsg, 'Kickoff message should be recorded');
    assert.deepEqual(kickoffMsg.groupMentions?.sort(), ['backend', 'frontend']);
    assert.equal(kickoffMsg.memberStates, undefined, 'Normal polls must omit replay states');
    assert.equal(kickoffMsg.memberStatesIsDelta, undefined);
    assert.equal(snapA.swarm.hasReplayStates, true);
    assert.ok(snapA.swarms.every((s) => s.id === snapA.swarm.id));
    const scopedMsg = snapA.swarm?.messages?.find((m) => m.text.includes('Scoped DB schema'));
    assert.equal(scopedMsg?.channel, 'backend', 'Channel-scoped post should preserve channel="backend"');

    const withStates = await getControlJson(`${snapAPath}&includeMemberStates=1`);
    const kickoffWithStates = withStates.swarm.messages.find((m) => m.seq === kickoffMsg.seq);
    assert.deepEqual(kickoffWithStates?.memberStates, {}, 'An empty roster should have a full, empty replay map');
    const replayPath = `/replay-states?swarmId=${encodeURIComponent(snapA.swarm.id)}`;
    const replay = await getControlJson(replayPath);
    assert.equal(replay.swarmId, snapA.swarm.id);
    assert.equal(replay.head, snapA.swarm.head);
    assert.deepEqual(replay.states[kickoffMsg.seq], kickoffWithStates.memberStates);
    for (const msg of withStates.swarm.messages) {
      assert.deepEqual(replay.states[msg.seq], msg.memberStates, `Replay should match snapshot at #${msg.seq}`);
    }
    const single = await getControlJson(`${replayPath}&sinceSeq=${kickoffMsg.seq}&upToSeq=${kickoffMsg.seq}`);
    assert.deepEqual(single.states, { [kickoffMsg.seq]: kickoffWithStates.memberStates });

    // Verify O(delta) snapshot polling after posting one more message
    const lastSeq = snapA.swarm.messages[snapA.swarm.messages.length - 1].seq;
    const knownCount = snapA.swarm.totalMessages ?? snapA.swarm.messages.length;
    await client.callTool({
      name: 'codex_swarm_post',
      arguments: { text: 'Delta ping after kickoff' },
    });
    const deltaSnap = await getControlJson(`/snapshot?conversationId=conv-aaa-1111&sinceSeq=${lastSeq}&knownCount=${knownCount}`);
    assert.equal(deltaSnap.swarm?.delta, true, 'Expected delta: true snapshot when sinceSeq + knownCount match');
    assert.equal(deltaSnap.swarm?.messages?.length, 1, 'Delta snapshot should include only the 1 new post');
    assert.ok(deltaSnap.swarm.messages[0].text.includes('Delta ping'));

    // Verify /messages earlier-pagination endpoint
    const earlierRes = await getControlJson(`/messages?swarmId=${encodeURIComponent(snapA.swarm.id)}&before=${knownCount}&limit=2`);
    assert.equal(earlierRes.messages?.length, 2, '/messages should return requested limit of earlier posts');
    assert.equal(typeof earlierRes.offset, 'number', '/messages should report remaining offset');

    const snapBPath = '/snapshot?conversationId=conv-bbb-2222';
    const snapB = await getControlJson(snapBPath);
    assert.equal(snapB.swarm, null, 'Unbound conversation must see null swarm, not another chat’s swarm');
    assert.deepEqual(snapB.swarms, []);
    const switcher = await getControlJson(`${snapBPath}&includeOtherSwarms=1`);
    assert.equal(switcher.swarm, null);
    assert.equal(typeof switcher.storageStats?.diskBytes, 'number', 'Fleet snapshots should include storage statistics');
    assert.equal(switcher.swarms.length, 1);
    assert.equal(switcher.swarms[0].id, snapA.swarm.id);

    // Also check a bound chat while another swarm is active.
    const other = await client.callTool({
      name: 'codex_swarm_init',
      arguments: { title: 'Unrelated swarm', workspace_dir: snapA.swarm.workspaceDir, conversation_id: 'conv-ccc-3333' },
    });
    assert.ok(!other.isError);
    const isolated = await getControlJson(snapAPath);
    assert.equal(isolated.swarm?.id, snapA.swarm.id);
    assert.ok(isolated.swarms.every((s) => s.id === snapA.swarm.id), 'Per-chat polls should omit unrelated swarms');
    console.log('6. Verified scoped IPC snapshots, Graph replay, delta polling, pagination, groups & storageStats');

    // Verify v1.0.0: strict schema rejection, pinned contracts, artifacts + /artifact-file binary serving, all-channel read
    let strictRejected = false;
    try {
      const badRes = await client.callTool({
        name: 'codex_swarm_add',
        arguments: { name: 'bad', brief: 'test', reasoning_effort: 'xhigh' },
      });
      if (badRes.isError) strictRejected = true;
    } catch {
      strictRejected = true;
    }
    assert.equal(strictRejected, true, 'Unknown key reasoning_effort should be rejected strictly');

    await client.callTool({
      name: 'codex_swarm_control',
      arguments: {
        action: 'pin_contract',
        swarm_id: snapA.swarm.id,
        title: 'Coord Origin',
        content: 'Right-handed Y-up meters',
      },
    });

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8jQAAAAASUVORK5CYII=',
      'base64',
    );
    const pngPath = join(tempData, 'sample.png');
    writeFileSync(pngPath, pngBytes);
    const subArt = await client.callTool({
      name: 'codex_swarm_artifacts',
      arguments: {
        action: 'submit',
        swarm_id: snapA.swarm.id,
        title: 'Hero Render v1',
        tag: 'hero-front',
        path: pngPath,
        metrics: { frameMs: 4.2 },
        post_to_board: true,
      },
    });
    assert.ok(!subArt.isError, 'codex_swarm_artifacts submit should succeed');
    const artId = subArt.structuredContent?.artifact?.id;
    assert.ok(typeof artId === 'string' && artId.length > 0, 'Expected submitted artifact id');

    const imgRes = await fetch(
      `${ctrl.url}/artifact-file?swarmId=${encodeURIComponent(snapA.swarm.id)}&id=${encodeURIComponent(artId)}`,
      { headers: { Authorization: `Bearer ${ctrl.token}` } },
    );
    assert.equal(imgRes.status, 200);
    assert.equal(imgRes.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await imgRes.arrayBuffer()).equals(pngBytes), true);

    const inspectArt = await client.callTool({
      name: 'codex_swarm_artifacts',
      arguments: { action: 'inspect', swarm_id: snapA.swarm.id, artifact_id: artId, include_image: true },
    });
    assert.ok(inspectArt.content?.some((c) => c.type === 'image'), 'inspect(include_image=true) should return MCP image block');

    const readAll = await client.callTool({
      name: 'codex_swarm_read',
      arguments: { swarm_id: snapA.swarm.id, since_seq: 0 },
    });
    const readText = readAll.content?.map((c) => (c.type === 'text' ? c.text : '')).join('\n') ?? '';
    assert.ok(readText.includes('Scoped DB schema'), 'codex_swarm_read should include group channels by default');
    console.log('7. Verified v1.0.0 strict validation, pinned contracts, artifact binary serving, multimodal inspect, and all-channel read');

    console.log('8. E2E PASS: Two-surface Agy-Codex-Swarms v1.0.0 architecture verified!');
  } finally {
    await client.close();
    rmSync(tempData, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('E2E FAILED:', err);
  rmSync(tempData, { recursive: true, force: true });
  process.exit(1);
});
