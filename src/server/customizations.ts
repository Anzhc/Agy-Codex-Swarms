import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { atomicTempPath } from './data-paths.js';
import type {
  CustomizationDocument,
  CustomizationMeta,
  CustomizationSettings,
  CustomizationStatus,
} from './types.js';

export const CUSTOMIZATION_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
export const MAX_CUSTOMIZATION_BYTES = 128 * 1024;
export const BUILTIN_CUSTOMIZATION_CATEGORIES = [
  'role',
  'strategy',
  'workflow',
  'policy',
  'checklist',
  'custom',
] as const;

const SETTINGS_FILE = '.settings.json';
const INLINE_OPTIONAL_CAP = 12;
const MAX_MANDATORY_INLINE_CHARS = 24_000;
const MAX_MANDATORY_DOC_INLINE_CHARS = 8_000;

export function slugifyCustomizationId(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
  if (!cleaned || !/^[a-z0-9]/.test(cleaned)) {
    return cleaned ? `c-${cleaned}`.slice(0, 64) : '';
  }
  return cleaned;
}

export function normalizeCustomizationId(raw: string): string {
  const id = raw.trim().toLowerCase().replace(/\.md$/i, '');
  if (!CUSTOMIZATION_SLUG_RE.test(id)) {
    throw new Error(
      `Invalid customization id "${raw}". Use 1-64 lowercase letters, digits, hyphens, or underscores starting with a letter or digit.`,
    );
  }
  return id;
}

export function normalizeCustomizationStatus(
  raw?: string | null,
  legacyEnabled?: boolean,
): CustomizationStatus {
  const lower = String(raw ?? '').trim().toLowerCase();
  if (lower === 'mandatory' || lower === 'required' || lower === 'always') return 'mandatory';
  if (lower === 'disabled' || lower === 'off' || lower === 'inactive') return 'disabled';
  if (lower === 'optional' || lower === 'on-demand' || lower === 'ondemand') return 'optional';
  if (legacyEnabled === false) return 'disabled';
  return 'optional';
}

function normalizeCategory(raw?: string | null): string {
  const cleaned = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return cleaned || 'custom';
}

function normalizeTags(raw?: string[] | string | null): string[] {
  const items = Array.isArray(raw)
    ? raw
    : typeof raw === 'string'
      ? raw.split(',')
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const cleaned = String(item ?? '')
      .trim()
      .toLowerCase()
      .replace(/^#/, '')
      .replace(/\s+/g, '-')
      .slice(0, 40);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
    if (out.length >= 20) break;
  }
  return out;
}

function formatYamlScalar(value: string): string {
  const singleLine = value.replace(/\r?\n/g, ' ').trim();
  if (!singleLine) return '""';
  if (/[:#[\]{}&*!|>'"%@`,?]|^\s|\s$|^(true|false|null|~|-|\d+(\.\d+)?)$/i.test(singleLine)) {
    return JSON.stringify(singleLine);
  }
  return singleLine;
}

function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) {
    try {
      return String(JSON.parse(trimmed));
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function parseYamlBool(raw: string, fallback: boolean): boolean {
  const lower = parseYamlScalar(raw).toLowerCase();
  if (lower === 'true' || lower === 'yes' || lower === '1') return true;
  if (lower === 'false' || lower === 'no' || lower === '0') return false;
  return fallback;
}

function parseYamlList(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const parts: string[] = [];
    let cur = '';
    let quote: '"' | "'" | null = null;
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i];
      if (quote) {
        if (ch === '\\' && quote === '"' && i + 1 < inner.length) {
          cur += ch + inner[++i];
        } else if (ch === quote) {
          cur += ch;
          quote = null;
        } else {
          cur += ch;
        }
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        cur += ch;
      } else if (ch === ',') {
        parts.push(parseYamlScalar(cur));
        cur = '';
      } else {
        cur += ch;
      }
    }
    if (cur.trim()) parts.push(parseYamlScalar(cur));
    return normalizeTags(parts);
  }
  return normalizeTags(trimmed.split(',').map(parseYamlScalar));
}

function humanizeSlug(id: string): string {
  return id
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function deriveTitleFromBody(id: string, body: string): string {
  const heading = /^\s*#\s+(.+?)\s*$/m.exec(body);
  if (heading?.[1]) return heading[1].trim().slice(0, 120);
  return humanizeSlug(id);
}

export interface ParsedCustomizationMarkdown {
  title: string;
  category: string;
  when: string;
  tags: string[];
  status: CustomizationStatus;
  enabled: boolean;
  allowModelExpand: boolean;
  content: string;
}

export function parseCustomizationMarkdown(id: string, rawText: string): ParsedCustomizationMarkdown {
  const normalized = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let title = '';
  let category = 'custom';
  let when = '';
  let tags: string[] = [];
  let rawStatus: string | undefined;
  let legacyEnabled: boolean | undefined;
  let allowModelExpand = false;
  let body = normalized;

  if (normalized.startsWith('---\n')) {
    const endMatch = /\n---(?:\n|$)/.exec(normalized.slice(4));
    if (endMatch) {
      const fmBlock = normalized.slice(4, 4 + endMatch.index);
      body = normalized.slice(4 + endMatch.index + endMatch[0].length);
      if (body.startsWith('\n')) body = body.slice(1);
      const lines = fmBlock.split('\n');
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
        if (!kv) continue;
        const key = kv[1].toLowerCase();
        const val = kv[2];
        if (key === 'title') {
          title = parseYamlScalar(val).slice(0, 160);
        } else if (key === 'category' || key === 'kind' || key === 'type') {
          category = normalizeCategory(parseYamlScalar(val));
        } else if (key === 'when' || key === 'trigger' || key === 'description') {
          when = parseYamlScalar(val).slice(0, 320);
        } else if (key === 'tags') {
          if (val.trim()) {
            tags = parseYamlList(val);
          } else {
            const blockItems: string[] = [];
            while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) {
              i++;
              blockItems.push(parseYamlScalar(lines[i].replace(/^\s*-\s+/, '')));
            }
            tags = normalizeTags(blockItems);
          }
        } else if (key === 'status' || key === 'priority' || key === 'mode') {
          rawStatus = parseYamlScalar(val);
        } else if (key === 'enabled') {
          legacyEnabled = parseYamlBool(val, true);
        } else if (key === 'allow_model_expand' || key === 'allowmodelexpand') {
          allowModelExpand = parseYamlBool(val, false);
        }
      }
    }
  }

  const status = normalizeCustomizationStatus(rawStatus, legacyEnabled);
  const trimmedBody = body.replace(/\n+$/, '');
  return {
    title: title || deriveTitleFromBody(id, trimmedBody),
    category,
    when,
    tags,
    status,
    enabled: status !== 'disabled',
    allowModelExpand,
    content: trimmedBody,
  };
}

export function serializeCustomizationMarkdown(doc: {
  title: string;
  category: string;
  when: string;
  tags: string[];
  status: CustomizationStatus;
  allowModelExpand: boolean;
  content: string;
}): string {
  const tagsYaml = doc.tags.length > 0
    ? `[${doc.tags.map((t) => formatYamlScalar(t)).join(', ')}]`
    : '[]';
  const status = normalizeCustomizationStatus(doc.status);
  const frontmatter = [
    '---',
    `title: ${formatYamlScalar(doc.title)}`,
    `category: ${formatYamlScalar(normalizeCategory(doc.category))}`,
    `status: ${status}`,
    `when: ${formatYamlScalar(doc.when)}`,
    `tags: ${tagsYaml}`,
    `allow_model_expand: ${doc.allowModelExpand ? 'true' : 'false'}`,
    '---',
  ].join('\n');
  const body = doc.content.replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, '');
  return body ? `${frontmatter}\n\n${body}\n` : `${frontmatter}\n`;
}

const STATUS_SORT_ORDER: Record<CustomizationStatus, number> = {
  mandatory: 0,
  optional: 1,
  disabled: 2,
};

export class CustomizationStore {
  readonly dir: string;
  private readonly settingsPath: string;

  constructor(dataDir: string) {
    this.dir = resolve(join(dataDir, 'customizations'));
    this.settingsPath = join(this.dir, SETTINGS_FILE);
  }

  private ensureDir(): void {
    mkdirSync(this.dir, { recursive: true });
    const st = lstatSync(this.dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error(`Customizations path "${this.dir}" is not a regular directory.`);
    }
  }

  private resolveSafeFile(id: string): { id: string; filename: string; filePath: string } {
    const normalized = normalizeCustomizationId(id);
    const filename = `${normalized}.md`;
    const filePath = join(this.dir, filename);
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (st?.isSymbolicLink()) {
      throw new Error(`Refusing to access symlinked customization file "${filename}".`);
    }
    return { id: normalized, filename, filePath };
  }

  getSettings(): CustomizationSettings {
    const st = lstatSync(this.settingsPath, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      return { allowModelCreate: false };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.settingsPath, 'utf8')) as Partial<CustomizationSettings>;
      return { allowModelCreate: parsed?.allowModelCreate === true };
    } catch {
      return { allowModelCreate: false };
    }
  }

  updateSettings(patch: Partial<CustomizationSettings>): CustomizationSettings {
    this.ensureDir();
    const next: CustomizationSettings = {
      ...this.getSettings(),
      ...(patch.allowModelCreate !== undefined ? { allowModelCreate: Boolean(patch.allowModelCreate) } : {}),
    };
    const tmp = atomicTempPath(this.settingsPath);
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, this.settingsPath);
    return next;
  }

  private readRawDocument(id: string): CustomizationDocument | null {
    const { id: normId, filename, filePath } = this.resolveSafeFile(id);
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return null;
    if (st.size > MAX_CUSTOMIZATION_BYTES * 2) {
      throw new Error(`Customization "${filename}" exceeds maximum readable size (${Math.round(MAX_CUSTOMIZATION_BYTES / 1024)} KB).`);
    }
    const raw = readFileSync(filePath, 'utf8');
    const parsed = parseCustomizationMarkdown(normId, raw);
    const lineCount = parsed.content ? parsed.content.split('\n').length : 0;
    return {
      id: normId,
      filename,
      filePath,
      title: parsed.title,
      category: parsed.category,
      when: parsed.when,
      tags: parsed.tags,
      status: parsed.status,
      enabled: parsed.enabled,
      allowModelExpand: parsed.allowModelExpand,
      updatedAt: new Date(st.mtimeMs).toISOString(),
      sizeBytes: st.size,
      lineCount,
      content: parsed.content,
      raw,
    };
  }

  list(opts?: {
    enabledOnly?: boolean;
    status?: CustomizationStatus | 'all';
    category?: string;
    query?: string;
    tags?: string[];
  }): CustomizationMeta[] {
    if (!existsSync(this.dir)) return [];
    const dirStat = lstatSync(this.dir, { throwIfNoEntry: false });
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return [];

    const categoryFilter = opts?.category?.trim().toLowerCase();
    const statusFilter = opts?.status && opts.status !== 'all' ? opts.status : null;
    const tagFilters = normalizeTags(opts?.tags);
    const queryTerms = (opts?.query ?? '')
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    const out: CustomizationMeta[] = [];
    for (const entry of readdirSync(this.dir)) {
      if (!entry.toLowerCase().endsWith('.md')) continue;
      const slug = entry.slice(0, -3).toLowerCase();
      if (!CUSTOMIZATION_SLUG_RE.test(slug)) continue;
      try {
        const doc = this.readRawDocument(slug);
        if (!doc) continue;
        if (opts?.enabledOnly && !doc.enabled) continue;
        if (statusFilter && doc.status !== statusFilter) continue;
        if (categoryFilter && categoryFilter !== 'all' && doc.category.toLowerCase() !== categoryFilter) continue;
        if (tagFilters.length > 0 && !tagFilters.every((t) => doc.tags.includes(t))) continue;
        if (queryTerms.length > 0) {
          const hay = `${doc.id} ${doc.title} ${doc.category} ${doc.status} ${doc.when} ${doc.tags.join(' ')}`.toLowerCase();
          if (!queryTerms.every((term) => hay.includes(term))) continue;
        }
        const { content: _content, raw: _raw, ...meta } = doc;
        out.push(meta);
      } catch {
        // Skip unreadable or symlinked entries safely
      }
    }

    out.sort((a, b) => {
      const sDiff = STATUS_SORT_ORDER[a.status] - STATUS_SORT_ORDER[b.status];
      if (sDiff !== 0) return sDiff;
      return a.title.localeCompare(b.title);
    });
    return out;
  }

  read(id: string): CustomizationDocument {
    const doc = this.readRawDocument(id);
    if (!doc) throw new Error(`Customization "${id}" not found.`);
    return doc;
  }

  save(input: {
    id?: string;
    previousId?: string;
    title: string;
    category?: string;
    when?: string;
    tags?: string[] | string;
    status?: CustomizationStatus;
    enabled?: boolean;
    allowModelExpand?: boolean;
    content: string;
  }): CustomizationDocument {
    this.ensureDir();
    const title = input.title.trim().slice(0, 160);
    if (!title) throw new Error('Title is required.');
    const rawId = input.id?.trim() || slugifyCustomizationId(title);
    const target = this.resolveSafeFile(rawId);
    const previous = input.previousId?.trim() ? this.resolveSafeFile(input.previousId) : null;

    if (previous && previous.id !== target.id && existsSync(target.filePath)) {
      throw new Error(`Cannot rename "${previous.id}" to "${target.id}": "${target.filename}" already exists.`);
    }

    const status = normalizeCustomizationStatus(input.status, input.enabled);
    const serialized = serializeCustomizationMarkdown({
      title,
      category: normalizeCategory(input.category),
      when: String(input.when ?? '').trim().slice(0, 320),
      tags: normalizeTags(input.tags),
      status,
      allowModelExpand: input.allowModelExpand === true,
      content: String(input.content ?? ''),
    });
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (bytes > MAX_CUSTOMIZATION_BYTES) {
      throw new Error(`Customization exceeds maximum size of ${Math.round(MAX_CUSTOMIZATION_BYTES / 1024)} KB.`);
    }

    const tmp = atomicTempPath(target.filePath);
    writeFileSync(tmp, serialized, { encoding: 'utf8', flag: 'wx' });
    renameSync(tmp, target.filePath);

    if (previous && previous.id !== target.id && existsSync(previous.filePath)) {
      rmSync(previous.filePath, { force: true });
    }
    return this.read(target.id);
  }

  delete(id: string): { id: string; deleted: boolean } {
    const { id: normId, filePath } = this.resolveSafeFile(id);
    const st = lstatSync(filePath, { throwIfNoEntry: false });
    if (!st || !st.isFile()) return { id: normId, deleted: false };
    rmSync(filePath, { force: true });
    return { id: normId, deleted: true };
  }

  modelExpand(input: {
    id: string;
    mode?: 'append' | 'replace';
    content: string;
    when?: string;
    tags?: string[];
  }): CustomizationDocument {
    const existing = this.read(input.id);
    if (existing.status === 'disabled') {
      throw new Error(`Customization "${existing.id}" is disabled.`);
    }
    if (!existing.allowModelExpand) {
      throw new Error(
        `Customization "${existing.id}" does not allow model expansion (allow_model_expand is false). Ask the user to enable it in Control Center → Customization.`,
      );
    }
    const addition = String(input.content ?? '').replace(/\r\n/g, '\n').trim();
    if (!addition) throw new Error('content is required to expand a customization.');
    const mode = input.mode === 'replace' ? 'replace' : 'append';
    const nextContent =
      mode === 'replace'
        ? addition
        : existing.content.trim()
          ? `${existing.content.replace(/\n+$/, '')}\n\n${addition}`
          : addition;

    return this.save({
      id: existing.id,
      title: existing.title,
      category: existing.category,
      when: input.when !== undefined ? input.when : existing.when,
      tags: input.tags !== undefined ? input.tags : existing.tags,
      status: existing.status,
      allowModelExpand: existing.allowModelExpand,
      content: nextContent,
    });
  }

  modelCreate(input: {
    id?: string;
    title: string;
    category?: string;
    when?: string;
    tags?: string[];
    content: string;
  }): CustomizationDocument {
    const settings = this.getSettings();
    if (!settings.allowModelCreate) {
      throw new Error(
        'Creating new custom instruction files from models is currently disabled. Ask the user to enable "Allow orchestrators to create new files" in Control Center → Customization, or create it there.',
      );
    }
    const title = input.title.trim().slice(0, 160);
    if (!title) throw new Error('title is required.');
    const rawId = input.id?.trim() || slugifyCustomizationId(title);
    const target = this.resolveSafeFile(rawId);
    if (existsSync(target.filePath)) {
      throw new Error(
        `Customization "${target.id}" already exists. Use action="expand" if it allows model expansion, or choose another id.`,
      );
    }
    // Model-created files always start as optional so they never inject mandatory bloat unapproved.
    return this.save({
      id: target.id,
      title,
      category: normalizeCategory(input.category),
      when: String(input.when ?? '').trim().slice(0, 320),
      tags: normalizeTags(input.tags),
      status: 'optional',
      allowModelExpand: true,
      content: String(input.content ?? ''),
    });
  }

  /**
   * Builds orchestrator/sub-orchestrator prompt guidance:
   * - `mandatory` docs are injected verbatim (bounded, with explicit read-now fallback if oversized)
   *   so orchestrators are guaranteed to follow them.
   * - `optional` docs are listed by metadata/trigger ONLY (never bodies) so models read ONLY
   *   task-specific files and avoid polluting context.
   * - `disabled` docs are omitted completely.
   */
  buildOrchestratorContext(scope: 'root' | 'sub'): {
    text: string | null;
    mandatoryIds: string[];
    optionalCount: number;
  } {
    const active = this.list({ enabledOnly: true });
    const settings = this.getSettings();
    if (active.length === 0 && !settings.allowModelCreate) {
      return { text: null, mandatoryIds: [], optionalCount: 0 };
    }

    const toolName = scope === 'root' ? 'codex_swarm_customizations' : 'team_customizations';
    const mandatory = active.filter((item) => item.status === 'mandatory');
    const optional = active.filter((item) => item.status === 'optional');
    const sections: string[] = [];

    if (mandatory.length > 0) {
      const blocks: string[] = [
        `MANDATORY User Customizations (${mandatory.length} — orchestrator/sub-orchestrator only; MUST follow):`,
      ];
      let usedChars = 0;
      for (const meta of mandatory) {
        const doc = this.readRawDocument(meta.id);
        if (!doc) continue;
        const body = doc.content.trim();
        const expandNote = doc.allowModelExpand ? ' [expandable]' : '';
        const whenNote = doc.when ? ` (${doc.when})` : '';
        const remaining = MAX_MANDATORY_INLINE_CHARS - usedChars;
        if (body && remaining > 400) {
          const sliceLimit = Math.min(MAX_MANDATORY_DOC_INLINE_CHARS, remaining);
          if (body.length <= sliceLimit) {
            usedChars += body.length;
            blocks.push(
              `### [${doc.category}] ${doc.title} (\`${doc.id}\`)${whenNote}${expandNote}\n${body}`,
            );
          } else {
            usedChars += sliceLimit;
            blocks.push(
              `### [${doc.category}] ${doc.title} (\`${doc.id}\`)${whenNote}${expandNote}\n` +
                `${body.slice(0, sliceLimit)}\n… [truncated; MUST call \`${toolName}(action="read", id="${doc.id}")\` for the rest]`,
            );
          }
        } else {
          blocks.push(
            `- MUST READ \`${doc.id}\` [${doc.category}] ${doc.title}${whenNote}${expandNote} via \`${toolName}(action="read", id="${doc.id}")\`.`,
          );
        }
      }
      sections.push(blocks.join('\n\n'));
    }

    if (optional.length > 0) {
      const header =
        `OPTIONAL User Customizations (${optional.length} — orchestrator/sub-orchestrator only; ` +
        `read ONLY files relevant to the current task via \`${toolName}(action="read", id="...")\` to avoid context bloat):`;
      if (optional.length <= INLINE_OPTIONAL_CAP) {
        const lines = optional.map((item) => {
          const when = item.when ? ` — ${item.when}` : '';
          const tags = item.tags.length > 0 ? ` {${item.tags.slice(0, 4).join(', ')}}` : '';
          const expand = item.allowModelExpand ? ' [expandable]' : '';
          return `- \`${item.id}\` [${item.category}] ${item.title}${when}${tags}${expand}`;
        });
        sections.push([header, ...lines].join('\n'));
      } else {
        const byCat = new Map<string, number>();
        const tagCounts = new Map<string, number>();
        for (const item of optional) {
          byCat.set(item.category, (byCat.get(item.category) ?? 0) + 1);
          for (const tag of item.tags) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
        }
        const catSummary = [...byCat.entries()].map(([k, v]) => `${k}(${v})`).join(', ');
        const topTags = [...tagCounts.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 12)
          .map(([t]) => t)
          .join(', ');
        sections.push(
          [
            header,
            `Categories: ${catSummary}${topTags ? ` | Common tags: ${topTags}` : ''}.`,
            `Call \`${toolName}(action="list", query="<task keywords>", category?)\` to discover only matching files, then \`action="read"\` on relevant IDs.`,
          ].join('\n'),
        );
      }
    } else if (mandatory.length === 0 && settings.allowModelCreate) {
      sections.push(
        `User Customizations: none yet (\`${toolName}(action="create")\` is enabled if a reusable role/strategy should be saved).`,
      );
    }

    return {
      text: sections.length > 0 ? sections.join('\n\n') : null,
      mandatoryIds: mandatory.map((m) => m.id),
      optionalCount: optional.length,
    };
  }
}
