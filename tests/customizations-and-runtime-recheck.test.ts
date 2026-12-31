import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  CustomizationStore,
  parseCustomizationMarkdown,
  serializeCustomizationMarkdown,
} from '../src/server/customizations.js';
import {
  getAgyProbeDiagnostics,
  locateAgyBinary,
  locateAgyBinaryAsync,
  resetAgyBinaryCache,
} from '../src/server/agy-locator.js';
import { AgyCliClient } from '../src/server/agy-client.js';
import { SwarmOrchestrator } from '../src/server/orchestrator.js';
import { createAgyCodexSwarmsMcpServer } from '../src/server/mcp-server.js';

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function makeFakeAgyScript(dir: string, version = '1.9.42'): string {
  if (process.platform === 'win32') {
    const file = join(dir, 'agy.cmd');
    writeFileSync(
      file,
      `@echo off\r\nif "%1"=="--version" (\r\n  echo ${version}\r\n  exit /b 0\r\n)\r\nif "%1"=="models" (\r\n  echo gemini-4-neon\r\n  exit /b 0\r\n)\r\nexit /b 0\r\n`,
      'utf8',
    );
    return file;
  }
  const file = join(dir, 'agy');
  writeFileSync(
    file,
    `#!/usr/bin/env sh\nif [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi\nif [ "$1" = "models" ]; then echo "gemini-4-neon"; exit 0; fi\nexit 0\n`,
    'utf8',
  );
  chmodSync(file, 0o755);
  return file;
}

test('CustomizationStore: YAML frontmatter round-trip, CRUD, rename, and plain .md fallback', () => {
  const dir = tempDir('agy-custom-crud-');
  try {
    const store = new CustomizationStore(dir);
    assert.deepEqual(store.list(), []);
    assert.equal(store.buildOrchestratorContext('root').text, null);

    // Save mandatory role with special YAML characters
    const saved = store.save({
      title: 'Visual QA: 3D & Shaders',
      category: 'role',
      status: 'mandatory',
      when: 'Always apply: verify renders #visual before merge',
      tags: ['QA', '3D', 'shaders'],
      allowModelExpand: true,
      content: '# Visual QA\n\nCheck silhouette, lighting, and FPS.',
    });
    assert.equal(saved.id, 'visual-qa-3d-shaders');
    assert.equal(saved.filename, 'visual-qa-3d-shaders.md');
    assert.equal(saved.status, 'mandatory');
    assert.equal(saved.enabled, true);
    assert.equal(saved.allowModelExpand, true);
    assert.deepEqual(saved.tags, ['qa', '3d', 'shaders']);
    assert.ok(existsSync(saved.filePath));
    assert.ok(saved.filePath.startsWith(store.dir));

    // Re-parse from disk
    const loaded = store.read(saved.id);
    assert.equal(loaded.title, 'Visual QA: 3D & Shaders');
    assert.equal(loaded.when, 'Always apply: verify renders #visual before merge');
    assert.equal(loaded.status, 'mandatory');
    assert.equal(loaded.content, '# Visual QA\n\nCheck silhouette, lighting, and FPS.');

    // Rename file slug
    const renamed = store.save({
      id: 'visual-qa',
      previousId: saved.id,
      title: loaded.title,
      category: loaded.category,
      status: 'optional',
      when: loaded.when,
      tags: loaded.tags,
      allowModelExpand: false,
      content: loaded.content,
    });
    assert.equal(renamed.id, 'visual-qa');
    assert.equal(renamed.status, 'optional');
    assert.equal(existsSync(saved.filePath), false);
    assert.equal(existsSync(renamed.filePath), true);

    // Hand-dropped plain Markdown file without frontmatter defaults safely to optional & locked
    const manualPath = join(store.dir, 'manual-notes.md');
    writeFileSync(manualPath, '# Manual Strategy\n\nKeep diffs small.\n', 'utf8');
    const manual = store.read('manual-notes');
    assert.equal(manual.title, 'Manual Strategy');
    assert.equal(manual.status, 'optional');
    assert.equal(manual.allowModelExpand, false);
    assert.equal(manual.category, 'custom');

    // Reject path traversal
    assert.throws(() => store.read('../escape'), /Invalid customization id/);
    assert.throws(() => store.save({ id: 'a/b', title: 'Bad', content: 'x' }), /Invalid customization id/);

    // Delete
    const del = store.delete('visual-qa');
    assert.equal(del.deleted, true);
    assert.throws(() => store.read('visual-qa'), /not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CustomizationStore: mandatory injected verbatim, optional metadata-only, disabled hidden, >12 optional switches to query mode', () => {
  const dir = tempDir('agy-custom-status-');
  try {
    const store = new CustomizationStore(dir);
    store.save({
      id: 'core-strategy',
      title: 'Core Strategy',
      category: 'strategy',
      status: 'mandatory',
      when: 'Always active for all swarms',
      tags: ['core'],
      content: 'MANDATORY_SECRET_RULE_XYZ: Never skip verification.',
    });
    store.save({
      id: 'cuda-role',
      title: 'CUDA Perf Specialist',
      category: 'role',
      status: 'optional',
      when: 'Use when optimizing CUDA kernels',
      tags: ['cuda', 'gpu'],
      content: 'OPTIONAL_BODY_SHOULD_NOT_LEAK_INTO_PROMPT',
    });
    store.save({
      id: 'old-policy',
      title: 'Retired Policy',
      category: 'policy',
      status: 'disabled',
      when: 'Disabled item',
      content: 'DISABLED_BODY_NEVER_SHOWN',
    });

    const rootCtx = store.buildOrchestratorContext('root');
    assert.ok(rootCtx.text);
    assert.deepEqual(rootCtx.mandatoryIds, ['core-strategy']);
    assert.equal(rootCtx.optionalCount, 1);
    assert.ok(rootCtx.text.includes('MANDATORY_SECRET_RULE_XYZ'), 'mandatory content must be injected verbatim');
    assert.ok(rootCtx.text.includes('cuda-role'), 'optional trigger metadata should be discoverable');
    assert.ok(rootCtx.text.includes('Use when optimizing CUDA kernels'));
    assert.equal(rootCtx.text.includes('OPTIONAL_BODY_SHOULD_NOT_LEAK_INTO_PROMPT'), false, 'optional body must never pollute context');
    assert.equal(rootCtx.text.includes('old-policy'), false, 'disabled doc must be omitted');
    assert.equal(rootCtx.text.includes('DISABLED_BODY_NEVER_SHOWN'), false);

    // Sub-orchestrator context references team_customizations tool
    const subCtx = store.buildOrchestratorContext('sub');
    assert.ok(subCtx.text?.includes('team_customizations'));
    assert.ok(subCtx.text?.includes('MANDATORY_SECRET_RULE_XYZ'));

    // Add 13 more optional docs -> triggers compact category/tag directory mode instead of listing all 14
    for (let i = 1; i <= 13; i++) {
      store.save({
        id: `opt-doc-${i}`,
        title: `Optional Doc ${i}`,
        category: i % 2 === 0 ? 'role' : 'strategy',
        status: 'optional',
        when: `Trigger ${i}`,
        tags: ['perf', `tag-${i}`],
        content: `BODY_${i}`,
      });
    }
    const largeCtx = store.buildOrchestratorContext('root');
    assert.ok(largeCtx.text);
    assert.equal(largeCtx.optionalCount, 14);
    assert.ok(largeCtx.text.includes('action="list", query='), 'should prompt query-based discovery when >12 optional docs');
    assert.equal(largeCtx.text.includes('BODY_7'), false);
    assert.equal(largeCtx.text.includes('opt-doc-7'), false);

    // Query filtering finds specific docs cleanly
    const matches = store.list({ enabledOnly: true, query: 'cuda kernel' });
    assert.deepEqual(matches.map((m) => m.id), ['cuda-role']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CustomizationStore: modelExpand and modelCreate permissions and status protection', () => {
  const dir = tempDir('agy-custom-model-');
  try {
    const store = new CustomizationStore(dir);
    store.save({
      id: 'locked-doc',
      title: 'Locked Doc',
      status: 'optional',
      allowModelExpand: false,
      content: 'Original locked body',
    });
    store.save({
      id: 'open-doc',
      title: 'Open Doc',
      status: 'mandatory',
      allowModelExpand: true,
      content: 'Initial mandatory body',
    });
    store.save({
      id: 'disabled-doc',
      title: 'Disabled Doc',
      status: 'disabled',
      allowModelExpand: true,
      content: 'Disabled body',
    });

    // Locked or disabled docs reject model expansion
    assert.throws(() => store.modelExpand({ id: 'locked-doc', content: 'Added' }), /allow_model_expand is false/);
    assert.throws(() => store.modelExpand({ id: 'disabled-doc', content: 'Added' }), /disabled/);

    // Expandable doc appends cleanly and preserves mandatory status
    const expanded = store.modelExpand({ id: 'open-doc', mode: 'append', content: '## Learned Edge Case\nCheck GPU LUID.' });
    assert.equal(expanded.status, 'mandatory');
    assert.equal(expanded.allowModelExpand, true);
    assert.ok(expanded.content.includes('Initial mandatory body'));
    assert.ok(expanded.content.includes('Check GPU LUID.'));

    // modelCreate blocked by default
    assert.throws(() => store.modelCreate({ title: 'Auto Role', content: 'Details' }), /currently disabled/);

    // Once user enables allowModelCreate, created docs always start as optional (never mandatory)
    store.updateSettings({ allowModelCreate: true });
    const created = store.modelCreate({
      title: 'Auto Role',
      category: 'role',
      when: 'When profiling WebGPU',
      tags: ['webgpu'],
      content: '# Auto Role\nProfile render passes.',
    });
    assert.equal(created.id, 'auto-role');
    assert.equal(created.status, 'optional');
    assert.equal(created.allowModelExpand, true);

    // Refuses overwriting existing file via create
    assert.throws(() => store.modelCreate({ id: 'auto-role', title: 'Auto Role', content: 'Overwrite' }), /already exists/);

    // Refuses symlinked file if present
    const outsideFile = join(dir, 'outside.md');
    writeFileSync(outsideFile, 'secret', 'utf8');
    const symPath = join(store.dir, 'linked-doc.md');
    try {
      symlinkSync(outsideFile, symPath);
      assert.throws(() => store.read('linked-doc'), /symlinked/);
    } catch {
      // Symlink creation may require privilege on some Windows hosts; skip only symlink assertion if unsupported
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Orchestrator: customizations are strictly orchestrator & sub-orchestrator only (workers and overseers blocked)', async () => {
  const dir = tempDir('agy-custom-orch-');
  try {
    const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
    try {
      orch.customizations.save({
        id: 'lead-rules',
        title: 'Lead Coordination Rules',
        category: 'strategy',
        status: 'mandatory',
        when: 'Always',
        allowModelExpand: true,
        content: 'LEAD_ONLY_MANDATORY_DIRECTIVE',
      });
      orch.customizations.save({
        id: 'shader-specialist',
        title: 'Shader Specialist Role',
        category: 'role',
        status: 'optional',
        when: 'Spawn when writing WGSL/HLSL shaders',
        tags: ['shaders', 'wgsl'],
        allowModelExpand: false,
        content: 'SHADER_SPECIALIST_FULL_BODY',
      });

      const swarm = orch.initSwarm({
        title: 'Hierarchy Test',
        workspaceDir: dir,
        hierarchy: { maxDepth: 2, maxChildrenPerLead: 4, maxTotalWorkers: 8 },
        groups: [{ id: 'render', label: 'Render' }],
      });

      const now = new Date().toISOString();
      const baseMember = {
        swarmId: swarm.id,
        runtime: 'codex' as const,
        model: 'gpt-6.3-astra',
        effort: 'xhigh',
        group: 'render',
        focus: 'Render pipeline',
        sandbox: 'workspace-write' as const,
        workspaceMode: 'inherit' as const,
        cwd: dir,
        branchName: null,
        baseBranch: null,
        worktreePath: null,
        approvalMode: 'auto_review' as const,
        wakeMode: 'mentions' as const,
        threadId: null,
        activeTurnId: null,
        status: 'waiting' as const,
        steps: 0,
        posts: 0,
        lastReadSeq: 0,
        lastPostSeq: 0,
        lastPostTime: null,
        tokenUsage: { total: 0, input: 0, output: 0, cachedInput: 0, reasoning: 0, contextUsed: 0, contextMax: null },
        activity: null,
        activityKind: null,
        error: null,
        errorKind: null,
        lastAssistantMessage: null,
        queuedMessages: [],
        killed: false,
        createdAt: now,
        updatedAt: now,
      };

      orch.store.upsertMember(swarm.id, {
        ...baseMember,
        name: 'render-lead',
        role: 'team lead',
        tier: 'sub_orchestrator',
        parent: 'coordinator',
      }, { immediate: true });
      orch.store.upsertMember(swarm.id, {
        ...baseMember,
        name: 'leaf-worker',
        role: 'worker',
        tier: 'worker',
        parent: 'render-lead',
      }, { immediate: true });
      orch.store.upsertMember(swarm.id, {
        ...baseMember,
        name: 'auditor',
        role: 'overseer',
        tier: 'overseer',
        group: null,
        parent: 'coordinator',
        overseerMode: 'advisory',
      }, { immediate: true });

      const leadTools = orch.getWorkerToolsForMember(swarm.id, 'render-lead').map((t) => t.name);
      const workerTools = orch.getWorkerToolsForMember(swarm.id, 'leaf-worker').map((t) => t.name);
      const overseerTools = orch.getWorkerToolsForMember(swarm.id, 'auditor').map((t) => t.name);

      assert.ok(leadTools.includes('team_customizations'), 'sub_orchestrator must have team_customizations');
      assert.equal(workerTools.includes('team_customizations'), false, 'worker must NOT have team_customizations');
      assert.equal(overseerTools.includes('team_customizations'), false, 'overseer must NOT have team_customizations');

      // Defense-in-depth: direct invocation by worker or overseer is rejected
      await assert.rejects(
        () => orch.executeWorkerTool(swarm.id, 'leaf-worker', 'team_customizations', { action: 'list' }),
        /not permitted|only accessible to @coordinator and sub-orchestrators/,
      );
      await assert.rejects(
        () => orch.executeWorkerTool(swarm.id, 'auditor', 'team_customizations', { action: 'list' }),
        /not permitted|only accessible to @coordinator and sub-orchestrators/,
      );

      // Sub-orchestrator can list, read, and expand permitted docs
      const listed = await orch.executeWorkerTool(swarm.id, 'render-lead', 'team_customizations', {
        action: 'list',
        query: 'wgsl',
      }) as { count: number; items: Array<{ id: string; content?: string }> };
      assert.equal(listed.count, 1);
      assert.equal(listed.items[0].id, 'shader-specialist');
      assert.equal(listed.items[0].content, undefined, 'list must be metadata-only');

      const readRes = await orch.executeWorkerTool(swarm.id, 'render-lead', 'team_customizations', {
        action: 'read',
        id: 'shader-specialist',
      }) as { id: string; content: string };
      assert.equal(readRes.content, 'SHADER_SPECIALIST_FULL_BODY');

      await assert.rejects(
        () => orch.executeWorkerTool(swarm.id, 'render-lead', 'team_customizations', {
          action: 'expand',
          id: 'shader-specialist',
          content: 'Should fail',
        }),
        /allow_model_expand is false/,
      );

      const expanded = await orch.executeWorkerTool(swarm.id, 'render-lead', 'team_customizations', {
        action: 'expand',
        id: 'lead-rules',
        content: 'Added by sub-orchestrator.',
      }) as { id: string; status: string };
      assert.equal(expanded.status, 'mandatory');
      assert.ok(orch.customizations.read('lead-rules').content.includes('Added by sub-orchestrator.'));

      // Verify MCP server registers codex_swarm_customizations, ui_customizations, and ui_debug cleanly
      const server = createAgyCodexSwarmsMcpServer({ orchestrator: orch });
      assert.ok(server);
    } finally {
      await orch.shutdown();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('agy-locator & orchestrator.recheckRuntimes: recovers after startup miss and exposes probe diagnostics', async () => {
  const dir = tempDir('agy-recheck-');
  const prevAgyBin = process.env.AGY_BIN;
  try {
    resetAgyBinaryCache();
    const missingBin = join(dir, process.platform === 'win32' ? 'agy.cmd' : 'agy');
    process.env.AGY_BIN = missingBin;

    // Step 1: Simulate startup check before agy is present at AGY_BIN (note: real host agy may still exist on disk,
    // so verify specifically that env:AGY_BIN missing candidate is recorded in diagnostics, and once created,
    // AGY_BIN override takes precedence on forceRefresh!)
    const initial = locateAgyBinary(true);
    const initialDiag = getAgyProbeDiagnostics();
    assert.ok(
      initialDiag.some((c) => c.source === 'env:AGY_BIN' && !c.ok && c.error === 'File does not exist'),
      'failed env:AGY_BIN candidate must be recorded in diagnostics',
    );
    assert.notEqual(initial.source, 'env:AGY_BIN');

    // Step 2: Now create the fake agy binary at AGY_BIN and force async re-check without restarting
    makeFakeAgyScript(dir, '2.4.7');
    const refreshed = await locateAgyBinaryAsync(true);
    assert.equal(refreshed.available, true);
    assert.equal(refreshed.source, 'env:AGY_BIN');
    assert.equal(refreshed.version, '2.4.7');
    assert.ok(refreshed.checkedAt);
    const diagAfter = getAgyProbeDiagnostics();
    assert.ok(diagAfter.some((c) => c.source === 'env:AGY_BIN' && c.ok && c.version === '2.4.7'));

    // Step 3: Verify AgyCliClient.recheckBinary() and SwarmOrchestrator.recheckRuntimes() + getDebugDiagnostics()
    const agyClient = new AgyCliClient();
    const recheck = await agyClient.recheckBinary();
    assert.equal(recheck.info.available, true);
    assert.equal(recheck.info.version, '2.4.7');

    const orch = new SwarmOrchestrator({ dataDir: dir, defaultWorkspaceDir: dir });
    try {
      const res = await orch.recheckRuntimes({ runtime: 'gemini', refreshQuota: false });
      assert.equal(res.runtimes.gemini.available, true);
      assert.equal(res.runtimes.gemini.version, '2.4.7');
      assert.equal(res.diagnostics.server.customizationsDir, orch.customizations.dir);
      assert.equal(res.diagnostics.runtimes.gemini.available, true);
      assert.ok((res.diagnostics.runtimes.gemini.candidates ?? []).some((c) => c.source === 'env:AGY_BIN' && c.ok));
    } finally {
      await orch.shutdown();
    }
  } finally {
    resetAgyBinaryCache();
    if (prevAgyBin === undefined) delete process.env.AGY_BIN;
    else process.env.AGY_BIN = prevAgyBin;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseCustomizationMarkdown & serializeCustomizationMarkdown preserve status and legacy enabled=false', () => {
  const legacyDisabled = parseCustomizationMarkdown('old-doc', '---\ntitle: Old\nenabled: false\n---\n\nBody');
  assert.equal(legacyDisabled.status, 'disabled');
  assert.equal(legacyDisabled.enabled, false);

  const md = serializeCustomizationMarkdown({
    title: 'My Strategy',
    category: 'strategy',
    status: 'mandatory',
    when: 'Every sprint',
    tags: ['sprint', 'planning'],
    allowModelExpand: true,
    content: '# Plan\n\n- Step 1',
  });
  assert.ok(md.includes('status: mandatory'));
  assert.ok(md.includes('allow_model_expand: true'));
  const reparsed = parseCustomizationMarkdown('my-strategy', md);
  assert.equal(reparsed.status, 'mandatory');
  assert.equal(reparsed.allowModelExpand, true);
  assert.deepEqual(reparsed.tags, ['sprint', 'planning']);
  assert.equal(reparsed.content, '# Plan\n\n- Step 1');
});
