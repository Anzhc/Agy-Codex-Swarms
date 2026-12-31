import type {
  CustomizationDocument,
  CustomizationMeta,
  CustomizationSettings,
  CustomizationStatus,
  DebugDiagnosticsSnapshot,
  RuntimeProbeCandidate,
} from '../server/types.js';
import { renderChatMarkdown } from '../sidecar-ui/inspector-timeline.js';
import { CODEX_ICON_SVG, GEMINI_ICON_SVG } from './usage-charts.js';

export type CustomizationStatusFilter = 'all' | CustomizationStatus;
export type CustomizationEditorMode = 'edit' | 'preview';

export interface CustomizationDraft {
  isNew: boolean;
  previousId: string | null;
  id: string;
  idTouched: boolean;
  title: string;
  category: string;
  status: CustomizationStatus;
  when: string;
  tagsText: string;
  allowModelExpand: boolean;
  content: string;
}

export interface CustomizationUiState {
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  error: string | null;
  dir: string;
  settings: CustomizationSettings;
  items: CustomizationMeta[];
  selectedId: string | null;
  search: string;
  statusFilter: CustomizationStatusFilter;
  editorMode: CustomizationEditorMode;
  draft: CustomizationDraft | null;
  dirty: boolean;
}

export interface DebugUiState {
  loaded: boolean;
  loading: boolean;
  rechecking: 'all' | 'codex' | 'gemini' | null;
  error: string | null;
  data: DebugDiagnosticsSnapshot | null;
}

export const CUSTOMIZATION_TEMPLATES: Record<'role' | 'strategy' | 'blank', Omit<CustomizationDraft, 'isNew' | 'previousId' | 'idTouched'>> = {
  role: {
    id: '',
    title: '',
    category: 'role',
    status: 'optional',
    when: 'Add this role when a team needs specialized review or ownership for...',
    tagsText: 'role',
    allowModelExpand: true,
    content: `## Role Purpose
Describe what this specialist owns and when an orchestrator or sub-orchestrator should spawn it.

## Recommended Configuration
- **Model / Effort:** gpt-6.3-astra (xhigh) or gemini-4-neon (xhigh)
- **Workspace / Sandbox:** worktree + workspace-write (or inherit + read-only)

## Responsibilities & Checklist
- Define clear deliverables and verification steps.
- Specify how this role reports back on the board.
`,
  },
  strategy: {
    id: '',
    title: '',
    category: 'strategy',
    status: 'optional',
    when: 'Apply this strategy when coordinating multi-team work involving...',
    tagsText: 'strategy',
    allowModelExpand: true,
    content: `## Strategy Overview
Outline how orchestrators and sub-orchestrators should decompose work, sequence waves, and verify results.

## Rules
1. Define team boundaries and ownership rules.
2. Specify merge order, lock usage, or verification gates.
`,
  },
  blank: {
    id: '',
    title: '',
    category: 'custom',
    status: 'optional',
    when: '',
    tagsText: '',
    allowModelExpand: true,
    content: '',
  },
};

export function createInitialCustomizationState(): CustomizationUiState {
  return {
    loaded: false,
    loading: false,
    saving: false,
    error: null,
    dir: '',
    settings: { allowModelCreate: false },
    items: [],
    selectedId: null,
    search: '',
    statusFilter: 'all',
    editorMode: 'edit',
    draft: null,
    dirty: false,
  };
}

export function createInitialDebugState(): DebugUiState {
  return {
    loaded: false,
    loading: false,
    rechecking: null,
    error: null,
    data: null,
  };
}

export function slugifyUi(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
  if (!cleaned) return '';
  return /^[a-z0-9]/.test(cleaned) ? cleaned : `c-${cleaned}`.slice(0, 64);
}

export function draftFromDocument(doc: CustomizationDocument): CustomizationDraft {
  return {
    isNew: false,
    previousId: doc.id,
    id: doc.id,
    idTouched: true,
    title: doc.title,
    category: doc.category,
    status: doc.status,
    when: doc.when,
    tagsText: doc.tags.join(', '),
    allowModelExpand: doc.allowModelExpand,
    content: doc.content,
  };
}

function esc(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtBytesShort(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function fmtUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  if (mins < 60) return `${mins}m ${sec % 60}s`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  const days = Math.floor(hrs / 24);
  return `${days}d ${hrs % 24}h`;
}

function fmtTimeShort(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function statusPillHtml(status: CustomizationStatus): string {
  if (status === 'mandatory') return '<span class="pill pill-lead">Mandatory</span>';
  if (status === 'optional') return '<span class="pill pill-accent">Optional</span>';
  return '<span class="pill">Disabled</span>';
}

export function renderCustomizationTabHtml(st: CustomizationUiState): string {
  const mandatoryCnt = st.items.filter((i) => i.status === 'mandatory').length;
  const optionalCnt = st.items.filter((i) => i.status === 'optional').length;
  const disabledCnt = st.items.filter((i) => i.status === 'disabled').length;

  const q = st.search.trim().toLowerCase();
  const filtered = st.items.filter((item) => {
    if (st.statusFilter !== 'all' && item.status !== st.statusFilter) return false;
    if (!q) return true;
    const hay = `${item.id} ${item.title} ${item.category} ${item.when} ${item.tags.join(' ')}`.toLowerCase();
    return hay.includes(q);
  });

  const listHtml =
    st.loading && !st.loaded
      ? '<div class="cz-empty muted text-xs">Loading custom instruction sets…</div>'
      : filtered.length === 0
        ? `<div class="cz-empty muted text-xs">${
            st.items.length === 0
              ? 'No custom instruction sets yet. Create a role, strategy, or workflow Markdown file.'
              : 'No instruction sets match the current filter.'
          }</div>`
        : filtered
            .map((item) => {
              const active = !st.draft?.isNew && st.selectedId === item.id;
              return `
                <button type="button" class="cz-list-item${active ? ' is-selected' : ''}${item.status === 'disabled' ? ' is-disabled' : ''}" data-cz-select="${esc(item.id)}" aria-current="${active ? 'true' : 'false'}">
                  <div class="cz-item-top">
                    <strong class="cz-item-title">${esc(item.title)}</strong>
                    ${statusPillHtml(item.status)}
                  </div>
                  <div class="cz-item-sub">
                    <span class="mono text-xs muted">${esc(item.filename)}</span>
                    <span class="pill">${esc(item.category)}</span>
                    ${item.allowModelExpand ? '<span class="pill pill-ok" title="Orchestrators may expand this file">expandable</span>' : ''}
                  </div>
                  ${item.when ? `<div class="cz-item-when text-xs muted">${esc(item.when)}</div>` : ''}
                  ${
                    item.tags.length > 0
                      ? `<div class="cz-item-tags">${item.tags.slice(0, 4).map((t) => `<span class="cz-tag">#${esc(t)}</span>`).join('')}</div>`
                      : ''
                  }
                </button>
              `;
            })
            .join('');

  const editorHtml = st.draft ? renderCustomizationEditorHtml(st) : renderCustomizationEmptyEditorHtml();

  return `
    <div class="cz-shell">
      <div class="cz-topbar">
        <div class="cz-topbar-left">
          <div class="title-row">
            <h2>Custom Instruction Sets</h2>
            <span class="pill pill-lead">${mandatoryCnt} mandatory</span>
            <span class="pill pill-accent">${optionalCnt} optional</span>
            ${disabledCnt > 0 ? `<span class="pill">${disabledCnt} disabled</span>` : ''}
          </div>
          <div class="cz-path-row text-xs muted">
            <span>Orchestrator &amp; sub-orchestrator only · Stored locally as user-specific <code class="mono">.md</code> files:</span>
            ${
              st.dir
                ? `<code class="cz-path-code mono" title="${esc(st.dir)}">${esc(st.dir)}</code>
                   <button type="button" class="btn btn-ghost btn-sm" data-copy-path="${esc(st.dir)}">Copy path</button>`
                : ''
            }
          </div>
        </div>
        <div class="cz-topbar-right">
          <label class="sw-switch" title="Let orchestrators and sub-orchestrators create new optional .md files">
            <input id="cz-allow-create" type="checkbox" ${st.settings.allowModelCreate ? 'checked' : ''} />
            <span class="sw-track" aria-hidden="true"></span>
            <span>Allow models to create files</span>
          </label>
          <button type="button" class="btn btn-sm" data-cz-new="role">+ Role</button>
          <button type="button" class="btn btn-sm" data-cz-new="strategy">+ Strategy</button>
          <button type="button" class="btn btn-primary btn-sm" data-cz-new="blank">+ New .md</button>
        </div>
      </div>

      ${st.error ? `<div class="cz-banner is-err" role="alert">${esc(st.error)}</div>` : ''}

      <div class="cz-grid">
        <aside class="cz-sidebar" aria-label="Custom instruction files">
          <search class="cz-search-box">
            <label for="cz-search" class="visually-hidden">Filter custom instruction sets</label>
            <input id="cz-search" class="input cz-search-input" type="search" value="${esc(st.search)}" placeholder="Filter by title, trigger, tag…" autocomplete="off" />
          </search>
          <div class="cz-status-filters" role="group" aria-label="Filter by status">
            ${(['all', 'mandatory', 'optional', 'disabled'] as const)
              .map(
                (f) => `<button type="button" class="cz-sfilter${st.statusFilter === f ? ' active' : ''}" data-cz-status-filter="${f}" aria-pressed="${st.statusFilter === f}">${
                  f === 'all' ? `All (${st.items.length})` : f[0].toUpperCase() + f.slice(1)
                }</button>`,
              )
              .join('')}
          </div>
          <div class="cz-list">${listHtml}</div>
        </aside>

        <div class="cz-editor-pane">${editorHtml}</div>
      </div>
    </div>
  `;
}

function renderCustomizationEmptyEditorHtml(): string {
  return `
    <div class="cz-empty-editor">
      <h3>Select or create a custom instruction set</h3>
      <p class="muted">
        Define reusable team roles, coordination strategies, review checklists, or policies as local Markdown files.
        <strong>Mandatory</strong> files are always injected for orchestrators and sub-orchestrators;
        <strong>Optional</strong> files are discovered by trigger and loaded only when a task needs them.
      </p>
      <div class="cz-empty-actions">
        <button type="button" class="btn btn-primary" data-cz-new="role">+ New Team Role</button>
        <button type="button" class="btn" data-cz-new="strategy">+ New Strategy</button>
        <button type="button" class="btn btn-ghost" data-cz-new="blank">+ Blank Markdown</button>
      </div>
    </div>
  `;
}

function renderCustomizationEditorHtml(st: CustomizationUiState): string {
  const d = st.draft!;
  const effectiveSlug = d.id.trim() || slugifyUi(d.title) || 'untitled';
  const bodyBytes = new TextEncoder().encode(d.content).length;
  const previewHtml =
    st.editorMode === 'preview'
      ? `<div class="cz-preview cc-md">${
          d.content.trim()
            ? renderChatMarkdown(d.content)
            : '<p class="muted">Nothing to preview yet.</p>'
        }</div>`
      : '';

  return `
    <form id="cz-form" class="cz-form" aria-labelledby="cz-editor-heading" novalidate>
      <div class="cz-editor-head">
        <div class="cz-editor-head-left">
          <h3 id="cz-editor-heading">${d.isNew ? 'New Instruction Set' : esc(d.title || d.id)}</h3>
          <span class="mono text-xs muted">${esc(effectiveSlug)}.md</span>
          ${st.dirty ? '<span class="pill pill-warn">Unsaved</span>' : ''}
        </div>
        <div class="cz-editor-head-actions">
          <div class="segmented" role="group" aria-label="Editor view mode">
            <button type="button" class="seg-btn${st.editorMode === 'edit' ? ' active' : ''}" data-cz-mode="edit" aria-pressed="${st.editorMode === 'edit'}">Edit</button>
            <button type="button" class="seg-btn${st.editorMode === 'preview' ? ' active' : ''}" data-cz-mode="preview" aria-pressed="${st.editorMode === 'preview'}">Preview</button>
          </div>
          ${!d.isNew ? `<button type="button" class="btn btn-ghost btn-sm" data-cz-duplicate>Duplicate</button>` : ''}
          ${!d.isNew ? `<button type="button" class="btn btn-danger btn-sm" data-cz-delete="${esc(d.previousId || d.id)}">Delete</button>` : ''}
          <button type="submit" class="btn btn-primary btn-sm" ${st.saving ? 'disabled' : ''}>${st.saving ? 'Saving…' : 'Save .md'}</button>
        </div>
      </div>

      <div class="cz-meta-grid">
        <div class="cz-field">
          <label for="cz-title">Title <span aria-hidden="true">*</span></label>
          <input
            id="cz-title"
            name="title"
            class="input"
            type="text"
            required
            maxlength="160"
            value="${esc(d.title)}"
            placeholder="e.g. Visual QA Specialist"
            aria-invalid="false"
            data-error="cz-title-err"
          />
          <div id="cz-title-err" class="cz-field-err"><span role="img" aria-label="Error">✕</span> Enter a title for this instruction set.</div>
        </div>

        <div class="cz-field">
          <label for="cz-id">File slug (<span class="mono">.md</span>)</label>
          <span id="cz-id-hint" class="cz-hint">Lowercase letters, digits, - or _</span>
          <input
            id="cz-id"
            name="id"
            class="input mono"
            type="text"
            required
            pattern="[a-z0-9][a-z0-9_-]{0,63}"
            maxlength="64"
            value="${esc(d.id)}"
            placeholder="${esc(effectiveSlug)}"
            autocomplete="off"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
            aria-describedby="cz-id-hint"
            aria-invalid="false"
            data-error="cz-id-err"
          />
          <div id="cz-id-err" class="cz-field-err"><span role="img" aria-label="Error">✕</span> Start with a lowercase letter or digit; use only a-z, 0-9, - or _.</div>
        </div>

        <div class="cz-field">
          <label for="cz-category">Category</label>
          <input
            id="cz-category"
            name="category"
            class="input"
            type="text"
            list="cz-category-list"
            maxlength="32"
            value="${esc(d.category)}"
            placeholder="role, strategy, workflow…"
            autocorrect="off"
            autocapitalize="none"
          />
          <datalist id="cz-category-list">
            <option value="role"></option>
            <option value="strategy"></option>
            <option value="workflow"></option>
            <option value="policy"></option>
            <option value="checklist"></option>
            <option value="custom"></option>
          </datalist>
        </div>

        <div class="cz-field">
          <label for="cz-tags">Tags</label>
          <input
            id="cz-tags"
            name="tags"
            class="input"
            type="text"
            value="${esc(d.tagsText)}"
            placeholder="qa, 3d, gpu, rust"
            autocorrect="off"
            autocapitalize="none"
            spellcheck="false"
          />
        </div>
      </div>

      <fieldset class="cz-status-fieldset">
        <legend>Delivery Status (Orchestrator &amp; Sub-Orchestrator Only)</legend>
        <div class="cz-radio-row">
          <label class="cz-radio-card${d.status === 'mandatory' ? ' is-checked is-mandatory' : ''}">
            <input type="radio" name="status" value="mandatory" ${d.status === 'mandatory' ? 'checked' : ''} />
            <span class="cz-radio-body">
              <strong>Mandatory</strong>
              <span class="text-xs muted">Forced into orchestrator &amp; sub-orchestrator context</span>
            </span>
          </label>
          <label class="cz-radio-card${d.status === 'optional' ? ' is-checked is-optional' : ''}">
            <input type="radio" name="status" value="optional" ${d.status === 'optional' ? 'checked' : ''} />
            <span class="cz-radio-body">
              <strong>Optional</strong>
              <span class="text-xs muted">Discovered by trigger; read only when task needs it</span>
            </span>
          </label>
          <label class="cz-radio-card${d.status === 'disabled' ? ' is-checked' : ''}">
            <input type="radio" name="status" value="disabled" ${d.status === 'disabled' ? 'checked' : ''} />
            <span class="cz-radio-body">
              <strong>Disabled</strong>
              <span class="text-xs muted">Saved on disk, hidden from models</span>
            </span>
          </label>
        </div>
      </fieldset>

      <div class="cz-meta-row-wide">
        <div class="cz-field" style="flex:1;">
          <label for="cz-when">When to use (circumstance / trigger)</label>
          <span id="cz-when-hint" class="cz-hint">Shown during discovery so optional files are loaded only when relevant.</span>
          <input
            id="cz-when"
            name="when"
            class="input"
            type="text"
            maxlength="320"
            value="${esc(d.when)}"
            placeholder="e.g. Spawn when auditing 3D renders or shaders before merge"
            aria-describedby="cz-when-hint"
          />
        </div>
      </div>

      <div class="cz-expand-row">
        <label class="sw-switch">
          <input id="cz-allow-expand" name="allowModelExpand" type="checkbox" ${d.allowModelExpand ? 'checked' : ''} />
          <span class="sw-track" aria-hidden="true"></span>
          <span>Allow orchestrators to expand this file</span>
        </label>
        <span class="text-xs muted mono">${fmtBytesShort(bodyBytes)} / 128 KB</span>
      </div>

      ${
        st.editorMode === 'edit'
          ? `<div class="cz-field cz-body-field">
              <label for="cz-content">Markdown Instructions</label>
              <textarea
                id="cz-content"
                name="content"
                class="input cz-textarea mono"
                rows="15"
                placeholder="# Role / Strategy Instructions&#10;&#10;Write clear Markdown instructions for orchestrators and sub-orchestrators..."
              >${esc(d.content)}</textarea>
            </div>`
          : previewHtml
      }
    </form>
  `;
}

function renderCandidatesTable(candidates?: RuntimeProbeCandidate[]): string {
  if (!candidates || candidates.length === 0) {
    return '<div class="text-xs muted">No candidate binaries probed yet. Click Re-check to scan.</div>';
  }
  return `
    <div class="dbg-table-wrap">
      <table class="dbg-table">
        <thead>
          <tr>
            <th>Status</th>
            <th>Source</th>
            <th>Path</th>
            <th>Result</th>
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          ${candidates
            .map(
              (c) => `
              <tr>
                <td><span class="pill ${c.ok ? 'pill-ok' : 'pill-err'}">${c.ok ? 'OK' : 'Fail'}</span></td>
                <td class="mono text-xs">${esc(c.source)}</td>
                <td class="mono text-xs dbg-path">${esc(c.path)}</td>
                <td class="text-xs">${c.ok ? esc(c.version || 'ok') : `<span class="dbg-err-text">${esc(c.error || 'failed')}</span>`}</td>
                <td class="mono text-xs muted">${c.elapsedMs != null ? `${c.elapsedMs}ms` : '—'}</td>
              </tr>
            `,
            )
            .join('')}
        </tbody>
      </table>
    </div>
  `;
}

export function renderDebugTabHtml(st: DebugUiState): string {
  if (st.loading && !st.loaded) {
    return '<div class="empty-box">Loading diagnostics…</div>';
  }
  const d = st.data;
  if (!d) {
    return `
      <div class="empty-box">
        <div style="margin-bottom:10px;">${esc(st.error || 'Diagnostics unavailable.')}</div>
        <button type="button" class="btn btn-primary btn-sm" data-dbg-refresh>Retry</button>
      </div>
    `;
  }

  const agy = d.runtimes.gemini;
  const cdx = d.runtimes.codex;
  const busy = st.rechecking !== null;

  return `
    <div class="dbg-shell">
      <div class="dbg-topbar">
        <div>
          <div class="title-row">
            <h2>Runtime &amp; Server Diagnostics</h2>
            <span class="pill mono">PID ${d.server.pid}</span>
            <span class="pill">up ${fmtUptime(d.server.uptimeSec)}</span>
          </div>
          <div class="text-xs muted">Last snapshot: ${fmtTimeShort(d.checkedAt)} · Re-check rescans local CLI binaries without restarting active swarms.</div>
        </div>
        <div class="dbg-actions">
          <button type="button" class="btn btn-primary btn-sm" data-dbg-recheck="all" ${busy ? 'disabled' : ''}>
            ${st.rechecking === 'all' ? 'Checking…' : 'Re-check Runtimes (agy & codex)'}
          </button>
          <button type="button" class="btn btn-sm" data-dbg-recheck="gemini" ${busy ? 'disabled' : ''}>
            ${st.rechecking === 'gemini' ? 'Checking agy…' : 'Re-check agy'}
          </button>
          <button type="button" class="btn btn-ghost btn-sm" data-refresh-quota ${busy ? 'disabled' : ''}>Refresh Quota</button>
          <button type="button" class="btn btn-ghost btn-sm" data-dbg-refresh ${busy ? 'disabled' : ''}>Reload</button>
        </div>
      </div>

      ${st.error ? `<div class="cz-banner is-err" role="alert">${esc(st.error)}</div>` : ''}

      <div class="dbg-grid">
        <section class="dbg-card" aria-label="Antigravity CLI diagnostics">
          <div class="dbg-card-head">
            <div class="title-row">
              <span class="rt-badge is-gemini">${GEMINI_ICON_SVG} Antigravity CLI (agy)</span>
              <span class="pill ${agy.available ? (agy.connected ? 'pill-ok' : 'pill-accent') : 'pill-err'}">
                ${agy.available ? (agy.connected ? 'Ready' : 'Available') : 'Not found'}
              </span>
            </div>
            <span class="text-xs muted">Checked ${fmtTimeShort(agy.checkedAt)}</span>
          </div>
          <dl class="dbg-kv">
            <dt>Version</dt><dd class="mono">${esc(agy.version || '—')}</dd>
            <dt>Source</dt><dd class="mono">${esc(agy.source || '—')}</dd>
            <dt>Path</dt>
            <dd class="mono dbg-path">
              ${agy.path ? `${esc(agy.path)} <button type="button" class="btn btn-ghost btn-sm" data-copy-path="${esc(agy.path)}">Copy</button>` : '—'}
            </dd>
            <dt>AGY_BIN env</dt><dd class="mono">${esc(d.server.envOverrides.AGY_BIN || '(unset)')}</dd>
          </dl>
          ${agy.error ? `<div class="dbg-callout is-err text-xs">${esc(agy.error)}</div>` : ''}
          <div class="dbg-subhead">Probed Candidates</div>
          ${renderCandidatesTable(agy.candidates)}
        </section>

        <section class="dbg-card" aria-label="Codex CLI diagnostics">
          <div class="dbg-card-head">
            <div class="title-row">
              <span class="rt-badge is-codex">${CODEX_ICON_SVG} Codex CLI (codex)</span>
              <span class="pill ${cdx.available ? (cdx.connected ? 'pill-ok' : 'pill-accent') : 'pill-err'}">
                ${cdx.available ? (cdx.connected ? 'Connected' : 'Available') : 'Not found'}
              </span>
            </div>
            <span class="text-xs muted">Checked ${fmtTimeShort(cdx.checkedAt)}</span>
          </div>
          <dl class="dbg-kv">
            <dt>Version</dt><dd class="mono">${esc(cdx.version || '—')}</dd>
            <dt>Source</dt><dd class="mono">${esc(cdx.source || '—')}</dd>
            <dt>Path</dt>
            <dd class="mono dbg-path">
              ${cdx.path ? `${esc(cdx.path)} <button type="button" class="btn btn-ghost btn-sm" data-copy-path="${esc(cdx.path)}">Copy</button>` : '—'}
            </dd>
            <dt>CODEX_BIN env</dt><dd class="mono">${esc(d.server.envOverrides.CODEX_BIN || '(unset)')}</dd>
            <dt>App-server pool</dt>
            <dd class="mono">
              ${
                cdx.pool
                  ? `control=${cdx.pool.controlConnected ? 'up' : 'idle'} · ${cdx.pool.totalShards} shard(s) · max ${cdx.pool.maxWorkersPerProcess}/shard`
                  : '—'
              }
            </dd>
          </dl>
          ${cdx.error ? `<div class="dbg-callout is-err text-xs">${esc(cdx.error)}</div>` : ''}
          <div class="dbg-subhead">Probed Candidates</div>
          ${renderCandidatesTable(cdx.candidates)}
        </section>
      </div>

      <section class="dbg-card" aria-label="Runtime behavior settings">
        <div class="dbg-card-head">
          <div class="title-row">
            <h3>Runtime Behavior</h3>
            <span class="pill ${d.server.allowNativeSubagents ? 'pill-warn' : 'pill-ok'}">
              ${d.server.allowNativeSubagents ? 'Native multi_agent ON' : 'Deep-workers (default)'}
            </span>
          </div>
          <span class="text-xs muted">Saved locally · applies to new, forked &amp; resumed Codex threads</span>
        </div>
        <div class="dbg-toggle-row">
          <div class="dbg-toggle-copy">
            <strong>Allow Codex native multi-agent subagents</strong>
            <div class="text-xs muted">
              Off by default: Codex threads receive <code class="mono">agents.enabled = false</code> + <code class="mono">features.multi_agent(_v2) = false</code> so <code class="mono">max</code>/<code class="mono">ultra</code>/<code class="mono">persistent</code> workers delegate via tracked internal <code class="mono">deep-worker</code>s instead of hidden native subagents.
            </div>
          </div>
          <label class="sw-switch">
            <input
              id="dbg-allow-native-subagents"
              type="checkbox"
              role="switch"
              switch
              ${d.server.allowNativeSubagents ? 'checked' : ''}
            />
            <span class="sw-track" aria-hidden="true"></span>
            <span class="text-xs">${d.server.allowNativeSubagents ? 'Enabled' : 'Disabled'}</span>
          </label>
        </div>
      </section>

      <section class="dbg-card" aria-label="Server and storage diagnostics">
        <div class="dbg-card-head">
          <h3>Server, Storage &amp; Quota</h3>
          <span class="mono text-xs muted">${esc(d.server.nodeVersion)} · ${esc(d.server.platform)}/${esc(d.server.arch)}</span>
        </div>
        <dl class="dbg-kv dbg-kv-wide">
          <dt>Data directory</dt>
          <dd class="mono dbg-path">${esc(d.server.dataDir)} <button type="button" class="btn btn-ghost btn-sm" data-copy-path="${esc(d.server.dataDir)}">Copy</button></dd>
          <dt>Customizations dir</dt>
          <dd class="mono dbg-path">${esc(d.server.customizationsDir)} (${d.server.customizationsCount} file${d.server.customizationsCount === 1 ? '' : 's'}) <button type="button" class="btn btn-ghost btn-sm" data-copy-path="${esc(d.server.customizationsDir)}">Copy</button></dd>
          <dt>Control IPC</dt><dd class="mono">${esc(d.server.ipcUrl || '(inactive)')}</dd>
          <dt>Storage</dt><dd class="mono">${fmtBytesShort(d.storageStats.diskBytes)} · ${d.storageStats.loadedBoards}/${d.storageStats.swarms} boards in RAM · ${d.storageStats.worktreeCount} worktree(s)</dd>
          <dt>Codex quota</dt>
          <dd>${d.quota.available ? `<span class="pill pill-ok">OK</span> <span class="text-xs muted">updated ${fmtTimeShort(d.quota.updatedAt)}</span>` : `<span class="pill">Unavailable</span>`} ${d.quota.lastError ? `<span class="dbg-err-text text-xs">${esc(d.quota.lastError)}</span>` : ''}</dd>
          <dt>Gemini quota</dt>
          <dd>${d.quota.geminiAvailable ? `<span class="pill pill-ok">OK</span> <span class="text-xs muted">updated ${fmtTimeShort(d.quota.geminiUpdatedAt)}</span>` : `<span class="pill">Unavailable</span>`} ${d.quota.geminiLastError ? `<span class="dbg-err-text text-xs">${esc(d.quota.geminiLastError)}</span>` : ''}</dd>
        </dl>
      </section>
    </div>
  `;
}
