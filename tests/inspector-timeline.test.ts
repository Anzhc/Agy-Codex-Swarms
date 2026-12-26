import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildInspectorTimeline,
  formatActivityGroupLabel,
  formatOutputMeta,
  isFocusModeEntry,
  parseCommandEvent,
  parseSteerEvent,
  parseSwarmPostEvent,
  renderChatMarkdown,
  structureReasoningTrace,
} from '../src/sidecar-ui/inspector-timeline.js';
import type { WorkerEvent } from '../src/server/types.js';

function ev(partial: Partial<WorkerEvent> & Pick<WorkerEvent, 'id' | 'kind' | 'summary'>): WorkerEvent {
  return {
    time: '2026-12-20T00:00:00.000Z',
    ...partial,
  };
}

test('parseCommandEvent unwraps PowerShell, bash, and cmd prefixes and parses exit codes', () => {
  const ps = parseCommandEvent(
    '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'git status --short\' (exit 0)',
    'completed',
  );
  assert.equal(ps.displayCommand, 'git status --short');
  assert.equal(ps.exitCode, 0);
  assert.equal(ps.failed, false);
  assert.equal(ps.strippedWrapper, true);
  assert.equal(ps.category, 'git');

  const psTrunc = parseCommandEvent(
    '"C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-Content packages/geometry-core/src/neutra (exit 0)',
  );
  assert.equal(psTrunc.displayCommand, 'Get-Content packages/geometry-core/src/neutra');
  assert.equal(psTrunc.category, 'read');

  const bashFail = parseCommandEvent('/bin/bash -lc "npm test" (exit 1)', 'completed');
  assert.equal(bashFail.displayCommand, 'npm test');
  assert.equal(bashFail.exitCode, 1);
  assert.equal(bashFail.failed, true);
  assert.equal(bashFail.category, 'test');

  const cmdBuild = parseCommandEvent('cmd.exe /c "npm run build" (exit 0)');
  assert.equal(cmdBuild.displayCommand, 'npm run build');
  assert.equal(cmdBuild.category, 'build');
});

test('parseSwarmPostEvent and parseSteerEvent detect board posts and incoming steers', () => {
  const post = parseSwarmPostEvent(
    ev({
      id: 'p1',
      kind: 'tool_call',
      summary: 'swarm_post (#737 in #layer0-geom)',
      detail: '@coordinator finished isolation probe',
    }),
  );
  assert.deepEqual(post, {
    seq: 737,
    channel: 'layer0-geom',
    body: '@coordinator finished isolation probe',
  });

  const mainPost = parseSwarmPostEvent(
    ev({ id: 'p2', kind: 'tool_call', summary: 'swarm_post (#12)', detail: 'hello main' }),
  );
  assert.deepEqual(mainPost, { seq: 12, channel: null, body: 'hello main' });

  assert.equal(
    parseSwarmPostEvent(ev({ id: 't1', kind: 'tool_call', summary: 'read_file src/app.ts' })),
    null,
  );

  const steer = parseSteerEvent(
    ev({
      id: 's1',
      kind: 'system',
      summary: 'Steered active turn with board post #42',
      detail: 'Please check edge case #40',
    }),
  );
  assert.deepEqual(steer, { seq: 42, body: 'Please check edge case #40' });
});

test('buildInspectorTimeline compresses consecutive commands between reasoning/posts and preserves single steps', () => {
  const events: WorkerEvent[] = [
    ev({ id: '1', time: '2026-12-20T00:00:00.000Z', kind: 'turn_start', summary: 'Turn started (t1)', detail: 'Investigate rim' }),
    ev({ id: '2', time: '2026-12-20T00:00:02.000Z', kind: 'reasoning', summary: 'Inspecting rim', detail: '**Inspecting rim**\n\nNeed to check collider distances.' }),
    ev({ id: '3', time: '2026-12-20T00:00:04.000Z', kind: 'command', summary: 'powershell.exe -Command \'Get-Content a.ts\' (exit 0)', detail: 'line1\nline2' }),
    ev({ id: '4', time: '2026-12-20T00:00:10.000Z', kind: 'command', summary: 'powershell.exe -Command \'npm test\' (exit 1)', detail: 'FAIL' }),
    ev({ id: '5', time: '2026-12-20T00:00:14.000Z', kind: 'file_change', summary: 'Edited 2 files: a.ts, b.ts', files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }] }),
    ev({ id: '6', time: '2026-12-20T00:00:18.000Z', kind: 'tool_call', summary: 'swarm_post (#734 in #layer0-geom)', detail: '@coordinator posted probe data' }),
    ev({ id: '7', time: '2026-12-20T00:00:22.000Z', kind: 'command', summary: 'powershell.exe -Command \'git status --short\' (exit 0)', detail: '' }),
    ev({ id: '8', time: '2026-12-20T00:00:25.000Z', kind: 'message', summary: 'All set', detail: 'All set — posted findings in #734.' }),
    ev({ id: '9', time: '2026-12-20T00:00:26.000Z', kind: 'turn_end', summary: 'Turn completed' }),
  ];

  const entries = buildInspectorTimeline(events);
  assert.deepEqual(
    entries.map((e) => e.type),
    ['turn_start', 'reasoning', 'activity_group', 'board_post', 'step', 'message', 'turn_end'],
  );

  const grp = entries[2];
  assert.equal(grp.type, 'activity_group');
  assert.equal(grp.events.length, 3);
  assert.deepEqual(grp.counts, { commands: 2, files: 2, tools: 0, failed: 1 });
  assert.equal(grp.durationSec, 10);
  assert.equal(formatActivityGroupLabel(grp.counts), 'Ran 2 commands · Edited 2 files');

  const singleStep = entries[4];
  assert.equal(singleStep.type, 'step');
  assert.equal(singleStep.event.id, '7');

  const end = entries[6];
  assert.equal(end.type, 'turn_end');
  assert.equal(end.durationSec, 26);
  assert.equal(end.failed, false);

  const focusTypes = entries.filter(isFocusModeEntry).map((e) => e.type);
  assert.deepEqual(focusTypes, ['turn_start', 'reasoning', 'board_post', 'message', 'turn_end']);
});

test('renderChatMarkdown safely escapes HTML and formats prose without corrupting code blocks', () => {
  const md = [
    '### Summary',
    'Checked `@coordinator` and @astra-geom in #734 with **bold** & <script>alert(1)</script>.',
    '',
    '- Item with `const x = **raw**`',
    '- Ping @#layer0-geom',
    '',
    '```ts',
    'const s = "<img onerror=1> @coordinator #999";',
    '```',
  ].join('\n');

  const html = renderChatMarkdown(md);
  assert.ok(!html.includes('<script>'));
  assert.ok(!html.includes('<img onerror=1>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(html.includes('<div class="ic-md-h ic-md-h3">Summary</div>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<code class="ic-inline-code">@coordinator</code>'));
  assert.ok(html.includes('<span class="mention-pill">@astra-geom</span>'));
  assert.ok(html.includes('<span class="mention-pill is-group">@#layer0-geom</span>'));
  assert.ok(html.includes('data-open-board-seq="734"'));
  assert.ok(html.includes('<code class="ic-inline-code">const x = **raw**</code>'));
  // Inside fenced code block, @coordinator and #999 must stay raw escaped text
  assert.ok(html.includes('const s = &quot;&lt;img onerror=1&gt; @coordinator #999&quot;;'));
  assert.ok(!html.includes('data-open-board-seq="999"'));

  // Inline italic/bold wrapping inline code spans, plus GFM tables & blockquotes
  const rich = renderChatMarkdown(
    [
      '*(Verified on `v3` renders vs `#886`)*',
      '**PASS (`0 FAILs`):** clean.',
      '> Note on `ax-550cc`',
      '',
      '| Metric | Value |',
      '| --- | --- |',
      '| p50 | `4.13 ms` |',
    ].join('\n'),
    { seqAttr: 'data-jump-seq' },
  );
  assert.ok(rich.includes('<em>(Verified on <code class="ic-inline-code">v3</code> renders vs <code class="ic-inline-code">#886</code>)</em>'));
  assert.ok(rich.includes('<strong>PASS (<code class="ic-inline-code">0 FAILs</code>):</strong>'));
  assert.ok(rich.includes('<blockquote class="ic-md-quote">Note on <code class="ic-inline-code">ax-550cc</code></blockquote>'));
  assert.ok(rich.includes('<table class="ic-md-table"><thead><tr><th>Metric</th><th>Value</th></tr></thead><tbody><tr><td>p50</td><td><code class="ic-inline-code">4.13 ms</code></td></tr></tbody></table>'));

  assert.equal(formatOutputMeta('a\nb\nc'), '3 lines');
  assert.equal(formatOutputMeta(''), '');
});

test('structureReasoningTrace handles empty inputs, Codex bold headers, Markdown headings, and long headlines', () => {
  assert.deepEqual(structureReasoningTrace([]), {
    text: '',
    headline: '',
    paragraphs: [],
    wordCount: 0,
  });
  assert.deepEqual(structureReasoningTrace(['   ', '\r\n\n  ']), {
    text: '',
    headline: '',
    paragraphs: [],
    wordCount: 0,
  });

  const codex = structureReasoningTrace(['**Inspecting rim**\r\n\r\n\r\nNeed to check collider distances.']);
  assert.equal(codex.headline, 'Inspecting rim');
  assert.deepEqual(codex.paragraphs, ['**Inspecting rim**', 'Need to check collider distances.']);
  assert.equal(codex.text, '**Inspecting rim**\n\nNeed to check collider distances.');
  assert.equal(codex.wordCount, 7);

  const mdHeading = structureReasoningTrace(['### Flexbox Collapse Root Cause\nThe flex child shrinks when overflow is hidden.']);
  assert.equal(mdHeading.headline, 'Flexbox Collapse Root Cause');
  assert.deepEqual(mdHeading.paragraphs, [
    '### Flexbox Collapse Root Cause',
    'The flex child shrinks when overflow is hidden.',
  ]);

  const veryLongFirst =
    'This is an intentionally very long opening thought sentence that clearly exceeds ninety six characters in total length to verify headline truncation behavior cleanly.';
  const clamped = structureReasoningTrace([veryLongFirst]);
  assert.ok(clamped.headline.length <= 96, `headline length ${clamped.headline.length} exceeded 96`);
  assert.ok(clamped.headline.endsWith('…'));
});

test('structureReasoningTrace structures Gemini single-newline thoughts and long unbroken walls without corrupting Markdown', () => {
  // Single-newline Gemini thoughts
  const singleNewline = structureReasoningTrace([
    [
      'First I should inspect `src/sidecar-ui/styles.css` to locate `.inspector-scroll`.',
      'The direct children `.ic-reasoning` and `.ic-group` have `overflow: hidden` without `flex-shrink: 0`.',
      'Adding `flex: 0 0 auto` will stop Flexbox from squashing tall Gemini traces.',
    ].join('\n'),
  ]);
  assert.equal(singleNewline.paragraphs.length, 3);
  assert.equal(
    singleNewline.headline,
    'First I should inspect src/sidecar-ui/styles.css to locate .inspector-scroll.',
  );
  assert.ok(singleNewline.wordCount > 25);

  // Unbroken wall of prose (>420 chars, >=4 sentences, with abbreviations & filenames & inline code)
  const wall = [
    'Checking why Gemini traces collapse inside `src/sidecar-ui/styles.css` when a thread grows long.',
    'In CSS Flexbox, items with `overflow: hidden` (e.g. `.ic-reasoning` vs. `.ic-message`) get an automatic minimum height of zero.',
    'When total content height exceeds the viewport height, the browser distributes negative free space proportionally across shrinkable items.',
    'Because Gemini often produces traces of 1,500 to 7,000 characters, those cards take the largest share of vertical shrinkage.',
    'Setting `flex-shrink: 0` on `.inspector-scroll > *` prevents collapse completely while preserving smooth scrolling in `app.ts`.',
    'Next we will verify both `npm run typecheck` and `npm run build` pass cleanly.',
  ].join(' ');
  const splitWall = structureReasoningTrace([wall]);
  assert.ok(splitWall.paragraphs.length >= 2, `expected wall to split into >= 2 paragraphs, got ${splitWall.paragraphs.length}`);
  assert.ok(splitWall.headline.length <= 96);
  // Abbreviations & inline code stayed intact
  assert.ok(splitWall.text.includes('(e.g. `.ic-reasoning` vs. `.ic-message`)'));
  assert.ok(splitWall.text.includes('`src/sidecar-ui/styles.css`'));

  // Markdown fences (with internal blank lines), lists, blockquotes, and GFM tables stay intact
  const richReasoning = [
    'Checking candidate CSS fix:',
    '',
    '```css',
    '.inspector-scroll > * {',
    '  flex: 0 0 auto;',
    '',
    '  min-width: 0;',
    '}',
    '```',
    '',
    '- Verify `.ic-reasoning` height',
    '- Verify `.ng-detail-chat` scrolling',
    '',
    '> Keep canvas untouched at 100% width.',
    '',
    '| Selector | Rule |',
    '| --- | --- |',
    '| `.ic-reasoning` | `flex-shrink: 0` |',
  ].join('\n');
  const structuredRich = structureReasoningTrace([richReasoning]);
  assert.equal(structuredRich.paragraphs.length, 5);
  assert.ok(structuredRich.paragraphs[1].startsWith('```css\n'));
  assert.ok(structuredRich.paragraphs[1].includes('\n\n  min-width: 0;'));
  assert.ok(structuredRich.paragraphs[2].includes('- Verify `.ic-reasoning` height\n- Verify `.ng-detail-chat` scrolling'));
  assert.ok(structuredRich.paragraphs[3].startsWith('> Keep canvas'));
  assert.ok(structuredRich.paragraphs[4].includes('| `.ic-reasoning` | `flex-shrink: 0` |'));
  assert.ok(renderChatMarkdown(structuredRich.text).includes('<table class="ic-md-table">'));
});

test('buildInspectorTimeline consolidates adjacent reasoning events and separates runs across intervening events', () => {
  const events: WorkerEvent[] = [
    ev({ id: 't1', time: '2026-12-20T00:00:00.000Z', kind: 'turn_start', summary: 'Turn started' }),
    ev({
      id: 'r1',
      time: '2026-12-20T00:00:01.000Z',
      kind: 'reasoning',
      summary: 'Analyzing styles',
      detail: '**Analyzing styles**\n\nChecking flexbox rules in styles.css.',
    }),
    ev({ id: 'r_empty', time: '2026-12-20T00:00:02.000Z', kind: 'reasoning', summary: '   ', detail: '  ' }),
    ev({
      id: 'r2',
      time: '2026-12-20T00:00:03.000Z',
      kind: 'reasoning',
      summary: 'Confirmed collapse',
      detail: 'Confirmed `.ic-reasoning` lacks `flex-shrink: 0`.',
    }),
    ev({
      id: 'r3',
      time: '2026-12-20T00:00:04.000Z',
      kind: 'reasoning',
      summary: 'Planning fix',
      detail: 'Will add `flex: 0 0 auto` to direct children.',
    }),
    ev({ id: 'c1', time: '2026-12-20T00:00:05.000Z', kind: 'command', summary: 'npm run typecheck (exit 0)' }),
    ev({
      id: 'r4',
      time: '2026-12-20T00:00:07.000Z',
      kind: 'reasoning',
      summary: 'Post-check thought',
      detail: 'Typecheck passed cleanly.',
    }),
    ev({ id: 'm1', time: '2026-12-20T00:00:08.000Z', kind: 'message', summary: 'Done', detail: 'Fixed!' }),
  ];

  const entries = buildInspectorTimeline(events);
  assert.deepEqual(
    entries.map((e) => e.type),
    ['turn_start', 'reasoning', 'step', 'reasoning', 'message'],
  );

  const merged = entries[1];
  assert.equal(merged.type, 'reasoning');
  assert.equal(merged.id, 'reason:r1');
  assert.equal(merged.event.id, 'r1');
  assert.equal(merged.eventCount, 3);
  assert.equal(merged.headline, 'Analyzing styles');
  assert.equal(merged.paragraphs?.length, 4);
  assert.ok((merged.wordCount ?? 0) >= 20);
  assert.ok(merged.text.includes('Confirmed `.ic-reasoning` lacks `flex-shrink: 0`.'));
  assert.ok(merged.text.includes('Will add `flex: 0 0 auto` to direct children.'));
  assert.equal(isFocusModeEntry(merged), true);

  const second = entries[3];
  assert.equal(second.type, 'reasoning');
  assert.equal(second.id, 'reason:r4');
  assert.equal(second.eventCount, 1);
  assert.equal(second.headline, 'Typecheck passed cleanly.');
});

test('renderChatMarkdown handles valid and malformed file:// URLs safely without throwing', () => {
  const validHtml = renderChatMarkdown('See [my notes](file:///C:/Users/demo/my%20notes.md#L10-L20).');
  assert.ok(validHtml.includes('class="ic-md-link is-file"'));
  assert.ok(validHtml.includes('data-open-file="C:/Users/demo/my notes.md"'));
  assert.ok(validHtml.includes('>my notes</button>'));

  const malformedInput =
    'Broken [bad <link>](file:///C:/repo/100%ZZ/<script>.ts#12) and [trailing](file:///C:/repo/file%).';
  const malformedHtml = renderChatMarkdown(malformedInput);
  assert.ok(!malformedHtml.includes('data-open-file'));
  assert.ok(!malformedHtml.includes('<script>'));
  assert.ok(malformedHtml.includes('[bad &lt;link&gt;](file:///C:/repo/100%ZZ/&lt;script&gt;.ts#12)'));
  assert.ok(malformedHtml.includes('[trailing](file:///C:/repo/file%)'));
});
