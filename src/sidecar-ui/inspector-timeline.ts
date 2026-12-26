import type { WorkerEvent } from '../server/types.js';

export type CommandCategory = 'git' | 'test' | 'read' | 'build' | 'shell';

export interface ParsedCommand {
  rawCommand: string;
  displayCommand: string;
  exitCode: number | null;
  failed: boolean;
  strippedWrapper: boolean;
  category: CommandCategory;
}

export interface ParsedSwarmPost {
  seq: number;
  channel: string | null;
  body: string;
}

export interface ParsedSteerPrompt {
  seq: number;
  body: string;
}

export interface ActivityCounts {
  commands: number;
  files: number;
  tools: number;
  failed: number;
}

export interface StructuredReasoningTrace {
  text: string;
  headline: string;
  paragraphs: string[];
  wordCount: number;
}

export type TimelineEntry =
  | {
      type: 'turn_start';
      id: string;
      turnNumber: number;
      event: WorkerEvent;
    }
  | {
      type: 'turn_end';
      id: string;
      event: WorkerEvent;
      durationSec: number | null;
      failed: boolean;
      interrupted: boolean;
    }
  | {
      type: 'reasoning';
      id: string;
      event: WorkerEvent;
      text: string;
      headline?: string;
      paragraphs?: string[];
      eventCount?: number;
      wordCount?: number;
    }
  | {
      type: 'message';
      id: string;
      event: WorkerEvent;
      text: string;
    }
  | {
      type: 'board_post';
      id: string;
      event: WorkerEvent;
      seq: number;
      channel: string | null;
      text: string;
    }
  | {
      type: 'prompt';
      id: string;
      event: WorkerEvent;
      seq: number;
      text: string;
    }
  | {
      type: 'callout';
      id: string;
      event: WorkerEvent;
      severity: 'warn' | 'err';
    }
  | {
      type: 'system';
      id: string;
      event: WorkerEvent;
    }
  | {
      type: 'step';
      id: string;
      event: WorkerEvent;
    }
  | {
      type: 'activity_group';
      id: string;
      events: WorkerEvent[];
      counts: ActivityCounts;
      startTime: string;
      endTime: string;
      durationSec: number | null;
      preview: string[];
    };

const EXIT_CODE_RE = /\s*\(exit\s+(-?\d+)\)\s*$/i;
const POWERSHELL_PREFIX_RE =
  /^"?(?:[A-Za-z]:\\[^"]*\\)?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:(?:-(?:NoProfile|NoLogo|NonInteractive|WindowStyle\s+\S+|ExecutionPolicy\s+\S+|OutputFormat\s+\S+))\s+)*-(?:Command|c)\s+/i;
const POSIX_SHELL_PREFIX_RE = /^(?:\/usr\/bin\/|\/bin\/)?(?:bash|sh|zsh|dash)\s+-(?:[a-zA-Z]*c)\s+/i;
const CMD_PREFIX_RE = /^"?(?:[A-Za-z]:\\[^"]*\\)?cmd(?:\.exe)?"?\s+\/[cCkK]\s+/i;

const SWARM_POST_RE = /^swarm_post\s*\(#(\d+)(?:\s+in\s+#([a-z0-9_-]+))?\)/i;
const STEER_RE = /^Steered active turn with board post #(\d+)/i;
const REASONING_HEADLINE_MAX = 96;
const STANDALONE_BOLD_LINE_RE = /^\*\*([^*\n]{2,140})\*\*:?\s*$/;
const ABBREV_END_RE = /\b(?:e\.g|i\.e|vs|etc|fig|ref|approx|min|max|no|dr|mr|mrs|ms|prof|st|jr|sr)\.$/i;

function isMarkdownListLine(line: string): boolean {
  return /^\s*(?:[-*•]\s+|\d+\.\s+)/.test(line);
}

function isMarkdownStructuralStart(lines: string[], idx: number): boolean {
  const line = lines[idx];
  if (!line || !line.trim()) return true;
  const t = line.trim();
  if (/^#{1,6}\s+/.test(t)) return true;
  if (/^(?:---|\*\*\*|___)\s*$/.test(t)) return true;
  if (/^>\s?/.test(t)) return true;
  if (isMarkdownListLine(line)) return true;
  if (t.includes('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1])) return true;
  if (STANDALONE_BOLD_LINE_RE.test(t)) return true;
  return false;
}

function splitSentencesSafe(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  let inBacktick = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '`') {
      inBacktick = !inBacktick;
      continue;
    }
    if (inBacktick) continue;

    if (ch === '.' || ch === '!' || ch === '?') {
      // Allow closing quotes/brackets immediately after sentence-ending punctuation
      let endIdx = i + 1;
      while (endIdx < text.length && /["')\]]/.test(text[endIdx])) {
        endIdx += 1;
      }
      // Must be followed by whitespace and a plausible sentence start (not decimal/filename)
      if (endIdx < text.length && /\s/.test(text[endIdx])) {
        let nextNonWs = endIdx;
        while (nextNonWs < text.length && /\s/.test(text[nextNonWs])) {
          nextNonWs += 1;
        }
        const candidate = text.slice(start, endIdx).trim();
        const nextCh = text[nextNonWs] ?? '';
        const isAbbrev = ch === '.' && ABBREV_END_RE.test(candidate.replace(/["')\]]+$/, ''));
        if (!isAbbrev && candidate.length >= 16 && /[A-Z0-9`"'(*\[]/.test(nextCh)) {
          sentences.push(candidate);
          start = nextNonWs;
          i = nextNonWs - 1;
        }
      }
    }
  }

  const tail = text.slice(start).trim();
  if (tail) sentences.push(tail);
  return sentences;
}

function splitLongProseParagraph(para: string): string[] {
  const normalized = para.replace(/\s+/g, ' ').trim();
  if (normalized.length <= 420) return normalized ? [normalized] : [];

  const sentences = splitSentencesSafe(normalized);
  if (sentences.length < 4) return [normalized];

  const grouped: string[] = [];
  let buf: string[] = [];
  let bufLen = 0;

  for (let idx = 0; idx < sentences.length; idx += 1) {
    const s = sentences[idx];
    const remaining = sentences.length - idx;
    // Avoid leaving a tiny single short sentence orphaned at the very end
    if (buf.length > 0 && (bufLen + s.length > 360 || buf.length >= 3) && !(remaining === 1 && s.length < 90)) {
      grouped.push(buf.join(' '));
      buf = [s];
      bufLen = s.length;
    } else {
      buf.push(s);
      bufLen += (buf.length > 1 ? 1 : 0) + s.length;
    }
  }
  if (buf.length > 0) grouped.push(buf.join(' '));
  return grouped;
}

function structurePlainSegment(seg: string): string[] {
  const out: string[] = [];
  const rawChunks = seg.split(/\n\s*\n+/);

  for (const rawChunk of rawChunks) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;

    const lines = chunk.split('\n').map((l) => l.replace(/[ \t]+$/g, ''));
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }

      // Unclosed fenced code block (e.g. truncated streaming reasoning)
      if (/^```/.test(trimmed)) {
        const fenceLines = lines.slice(i);
        out.push(fenceLines.join('\n').trim());
        break;
      }

      // Horizontal rule
      if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
        out.push(trimmed);
        i += 1;
        continue;
      }

      // Markdown heading (# ... ######)
      if (/^#{1,6}\s+/.test(trimmed)) {
        out.push(trimmed);
        i += 1;
        continue;
      }

      // Standalone bold header line (**Heading**)
      if (STANDALONE_BOLD_LINE_RE.test(trimmed)) {
        out.push(trimmed);
        i += 1;
        continue;
      }

      // GFM table
      if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const tableLines: string[] = [lines[i], lines[i + 1]];
        i += 2;
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          tableLines.push(lines[i]);
          i += 1;
        }
        out.push(tableLines.join('\n'));
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(trimmed)) {
        const quoteLines: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          quoteLines.push(lines[i].trim());
          i += 1;
        }
        out.push(quoteLines.join('\n'));
        continue;
      }

      // List block (unordered or ordered, preserving indented continuation lines)
      if (isMarkdownListLine(line)) {
        const listLines: string[] = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          (isMarkdownListLine(lines[i]) || (/^\s{2,}/.test(lines[i]) && listLines.length > 0))
        ) {
          listLines.push(lines[i]);
          i += 1;
        }
        out.push(listLines.join('\n'));
        continue;
      }

      // Prose lines inside a single-newline chunk
      const proseLines: string[] = [];
      while (i < lines.length && !isMarkdownStructuralStart(lines, i)) {
        proseLines.push(lines[i].trim());
        i += 1;
      }

      if (proseLines.length === 1) {
        out.push(...splitLongProseParagraph(proseLines[0]));
      } else if (proseLines.length > 1) {
        // Group wrapped continuation lines while splitting distinct single-newline thought paragraphs
        let acc = proseLines[0];
        for (let p = 1; p < proseLines.length; p += 1) {
          const prev = proseLines[p - 1];
          const next = proseLines[p];
          const prevEndsThought = /[.!?:]["')\]]?$/.test(prev) && prev.length >= 20 && !ABBREV_END_RE.test(prev);
          const nextStartsThought = /^[A-Z0-9`"'(*\[]/.test(next);
          if (prevEndsThought && nextStartsThought) {
            out.push(...splitLongProseParagraph(acc));
            acc = next;
          } else {
            acc = `${acc} ${next}`;
          }
        }
        out.push(...splitLongProseParagraph(acc));
      }
    }
  }

  return out;
}

function stripInlineMarkdownForHeadline(str: string): string {
  return str
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\*\*\*([^*\n]+?)\*\*\*/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/(^|[\s(>])\*([^*\n]+?)\*(?=[\s).,;:!?)<]|$)/g, '$1$2')
    .replace(/^#{1,6}\s+/, '')
    .replace(/^>\s?/, '')
    .replace(/^\s*(?:[-*•]|\d+\.)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function clampHeadline(str: string, maxLen = REASONING_HEADLINE_MAX): string {
  const clean = str.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxLen * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,;:\-—–]+$/, '')}…`;
}

function extractReasoningHeadline(paragraphs: string[]): string {
  if (paragraphs.length === 0) return '';
  const firstProse = paragraphs.find((p) => !p.startsWith('```') && !/^(?:---|\*\*\*|___)\s*$/.test(p)) ?? paragraphs[0];
  if (firstProse.startsWith('```')) {
    const firstLine = firstProse.split('\n')[0] ?? '';
    const lang = firstLine.replace(/^```/, '').trim();
    return clampHeadline(lang ? `Code snippet (${lang})` : 'Code snippet');
  }

  const firstLine = firstProse.split('\n')[0]?.trim() ?? '';

  // 1. Markdown heading (# Heading)
  const headingMatch = /^#{1,6}\s+(.+)$/.exec(firstLine);
  if (headingMatch) {
    return clampHeadline(stripInlineMarkdownForHeadline(headingMatch[1]));
  }

  // 2. Standalone leading bold header (**Inspecting rim**)
  const boldLineMatch = STANDALONE_BOLD_LINE_RE.exec(firstLine);
  if (boldLineMatch) {
    return clampHeadline(stripInlineMarkdownForHeadline(boldLineMatch[1]).replace(/:\s*$/, ''));
  }

  // 3. First sentence of cleaned prose
  const plain = stripInlineMarkdownForHeadline(firstLine);
  if (!plain) return '';
  const sentences = splitSentencesSafe(plain);
  const lead = sentences[0] || plain;
  return clampHeadline(lead);
}

/**
 * Normalizes, consolidates, and structures raw reasoning trace strings (both Codex
 * bold-headed summaries and multi-paragraph Gemini prose) into clean readable
 * paragraphs, a <= 96 char headline, and word count without breaking Markdown blocks.
 */
export function structureReasoningTrace(rawTexts: string[]): StructuredReasoningTrace {
  const paragraphs: string[] = [];

  for (const raw of rawTexts) {
    if (!raw) continue;
    const normalized = raw
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (!normalized) continue;

    // Preserve fenced code blocks verbatim while structuring surrounding prose
    const segments = normalized.split(/(```[^\n]*\n[\s\S]*?```)/g);
    for (const seg of segments) {
      if (!seg) continue;
      if (seg.startsWith('```') && seg.endsWith('```')) {
        paragraphs.push(seg.trim());
      } else {
        paragraphs.push(...structurePlainSegment(seg));
      }
    }
  }

  if (paragraphs.length === 0) {
    return { text: '', headline: '', paragraphs: [], wordCount: 0 };
  }

  const text = paragraphs.join('\n\n');
  const headline = extractReasoningHeadline(paragraphs);
  const wordSource = text.replace(/```[^\n]*/g, ' ').trim();
  const wordCount = wordSource ? wordSource.split(/\s+/).length : 0;

  return { text, headline, paragraphs, wordCount };
}

function unwrapQuotes(str: string): string {
  const trimmed = str.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === "'" && last === "'") || (first === '"' && last === '"')) {
      return trimmed.slice(1, -1).trim();
    }
  }
  // Handle truncated commands whose opening quote never closed in the stored slice
  if (trimmed.length >= 2 && (trimmed[0] === "'" || trimmed[0] === '"')) {
    const quote = trimmed[0];
    if (trimmed.indexOf(quote, 1) === -1) {
      return trimmed.slice(1).trim();
    }
  }
  return trimmed;
}

function classifyCommand(cmd: string): CommandCategory {
  const c = cmd.trim().toLowerCase();
  if (/^(?:git|gh)\b/.test(c)) return 'git';
  if (/(?:^|\s)(?:npm|pnpm|yarn|bun|npx|tsx|pytest|jest|vitest|cargo|go)\s+(?:run\s+)?test\b|\bpytest\b|\bvitest\b|\bjest\b|\b--test\b/.test(c)) {
    return 'test';
  }
  if (/^(?:get-content|gc|cat|head|tail|sed|awk|rg|grep|select-string|findstr|ls|dir|get-childitem|gci|tree|stat|wc)\b/.test(c)) {
    return 'read';
  }
  if (/(?:^|\s)(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:build|typecheck|lint|compile|check)\b|\btsc\b|\besbuild\b|\bvite\b|\bcargo\s+(?:build|check)\b/.test(c)) {
    return 'build';
  }
  return 'shell';
}

export function parseCommandEvent(summary: string, status?: string): ParsedCommand {
  let exitCode: number | null = null;
  let raw = (summary || '').trim();
  const exitMatch = EXIT_CODE_RE.exec(raw);
  if (exitMatch) {
    exitCode = Number.parseInt(exitMatch[1], 10);
    raw = raw.slice(0, exitMatch.index).trim();
  }

  let display = raw;
  let strippedWrapper = false;
  for (const re of [POWERSHELL_PREFIX_RE, POSIX_SHELL_PREFIX_RE, CMD_PREFIX_RE]) {
    if (re.test(display)) {
      display = display.replace(re, '').trim();
      strippedWrapper = true;
      break;
    }
  }
  display = unwrapQuotes(display).replace(/\s+/g, ' ').trim();
  if (!display) display = raw || 'command';

  const statusLower = (status || '').toLowerCase();
  const failed =
    statusLower === 'failed' ||
    statusLower === 'error' ||
    (exitCode !== null && Number.isFinite(exitCode) && exitCode !== 0);

  return {
    rawCommand: raw || display,
    displayCommand: display,
    exitCode,
    failed,
    strippedWrapper,
    category: classifyCommand(display),
  };
}

export function parseSwarmPostEvent(ev: WorkerEvent): ParsedSwarmPost | null {
  if (ev.kind !== 'tool_call') return null;
  const m = SWARM_POST_RE.exec(ev.summary.trim());
  if (!m) return null;
  return {
    seq: Number.parseInt(m[1], 10),
    channel: m[2] ?? null,
    body: (ev.detail || ev.summary).trim(),
  };
}

export function parseSteerEvent(ev: WorkerEvent): ParsedSteerPrompt | null {
  if (ev.kind !== 'system') return null;
  const m = STEER_RE.exec(ev.summary.trim());
  if (!m) return null;
  return {
    seq: Number.parseInt(m[1], 10),
    body: (ev.detail || ev.summary).trim(),
  };
}

export function isActivityEvent(ev: WorkerEvent): boolean {
  if (ev.kind === 'command' || ev.kind === 'file_change') return true;
  if (ev.kind === 'tool_call') return parseSwarmPostEvent(ev) === null;
  return false;
}

function parseTimestampMs(iso: string): number | null {
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : null;
}

function durationBetween(startIso: string | null | undefined, endIso: string | null | undefined): number | null {
  if (!startIso || !endIso) return null;
  const a = parseTimestampMs(startIso);
  const b = parseTimestampMs(endIso);
  if (a === null || b === null || b < a) return null;
  return Math.round((b - a) / 1000);
}

export function formatStepDuration(sec: number | null): string {
  if (sec === null || sec < 1) return '';
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m < 60) return s > 0 ? `${m}m ${s}s` : `${m}m`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm > 0 ? `${h}h ${rm}m` : `${h}h`;
}

export function formatOutputMeta(detail: string | undefined): string {
  if (!detail) return '';
  const trimmed = detail.trim();
  if (!trimmed) return '';
  const lines = trimmed.split('\n').length;
  const bytes = trimmed.length;
  if (lines === 1 && bytes < 80) return '1 line';
  if (bytes >= 1024) return `${lines} lines · ${(bytes / 1024).toFixed(1)} KB`;
  return `${lines} line${lines === 1 ? '' : 's'}`;
}

function shortPreviewToken(ev: WorkerEvent): string {
  if (ev.kind === 'command') {
    const parsed = parseCommandEvent(ev.summary, ev.status);
    const cleaned = parsed.displayCommand.replace(/^@'\s*/, '').trim();
    return cleaned.length > 34 ? `${cleaned.slice(0, 33)}…` : cleaned;
  }
  if (ev.kind === 'file_change') {
    const first = ev.files?.[0]?.path;
    if (first) {
      const base = first.split(/[\\/]/).pop() || first;
      return ev.files && ev.files.length > 1 ? `${base} +${ev.files.length - 1}` : base;
    }
    return ev.summary.slice(0, 32);
  }
  const clean = ev.summary.replace(/\s+/g, ' ').trim();
  return clean.length > 30 ? `${clean.slice(0, 29)}…` : clean;
}

export function formatActivityGroupLabel(counts: ActivityCounts): string {
  const parts: string[] = [];
  if (counts.commands > 0) {
    parts.push(`Ran ${counts.commands} command${counts.commands === 1 ? '' : 's'}`);
  }
  if (counts.files > 0) {
    parts.push(`Edited ${counts.files} file${counts.files === 1 ? '' : 's'}`);
  }
  if (counts.tools > 0) {
    parts.push(`${counts.tools} tool call${counts.tools === 1 ? '' : 's'}`);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Activity';
}

export function buildInspectorTimeline(events: WorkerEvent[]): TimelineEntry[] {
  const entries: TimelineEntry[] = [];
  let activityRun: WorkerEvent[] = [];
  let reasoningRun: WorkerEvent[] = [];
  let turnNumber = 0;
  let lastTurnStartIso: string | null = null;

  const flushReasoning = (): void => {
    if (reasoningRun.length === 0) return;
    const rawTexts = reasoningRun
      .map((e) => (e.detail || e.summary || '').trim())
      .filter(Boolean);
    const first = reasoningRun[0];
    const count = reasoningRun.length;
    reasoningRun = [];
    if (rawTexts.length === 0) return;

    const structured = structureReasoningTrace(rawTexts);
    if (!structured.text) return;

    entries.push({
      type: 'reasoning',
      id: `reason:${first.id}`,
      event: first,
      text: structured.text,
      headline: structured.headline,
      paragraphs: structured.paragraphs,
      eventCount: count,
      wordCount: structured.wordCount,
    });
  };

  const flushRun = (): void => {
    if (activityRun.length === 0) return;
    if (activityRun.length === 1) {
      const ev = activityRun[0];
      entries.push({ type: 'step', id: `step:${ev.id}`, event: ev });
    } else {
      const counts: ActivityCounts = { commands: 0, files: 0, tools: 0, failed: 0 };
      const preview: string[] = [];
      const seenPreview = new Set<string>();

      for (const ev of activityRun) {
        if (ev.kind === 'command') {
          counts.commands += 1;
          if (parseCommandEvent(ev.summary, ev.status).failed) counts.failed += 1;
        } else if (ev.kind === 'file_change') {
          counts.files += ev.files && ev.files.length > 0 ? ev.files.length : 1;
        } else {
          counts.tools += 1;
          if ((ev.status || '').toLowerCase() === 'failed') counts.failed += 1;
        }
        if (preview.length < 3) {
          const tok = shortPreviewToken(ev);
          if (tok && !seenPreview.has(tok)) {
            seenPreview.add(tok);
            preview.push(tok);
          }
        }
      }

      const first = activityRun[0];
      const last = activityRun[activityRun.length - 1];
      entries.push({
        type: 'activity_group',
        id: `grp:${first.id}`,
        events: activityRun,
        counts,
        startTime: first.time,
        endTime: last.time,
        durationSec: durationBetween(first.time, last.time),
        preview,
      });
    }
    activityRun = [];
  };

  for (const ev of events) {
    if (ev.kind === 'reasoning') {
      flushRun();
      const raw = (ev.detail || ev.summary || '').trim();
      if (raw) reasoningRun.push(ev);
      continue;
    }

    flushReasoning();

    if (isActivityEvent(ev)) {
      activityRun.push(ev);
      continue;
    }

    flushRun();

    if (ev.kind === 'turn_start') {
      turnNumber += 1;
      lastTurnStartIso = ev.time;
      entries.push({
        type: 'turn_start',
        id: `turn:${ev.id}`,
        turnNumber,
        event: ev,
      });
      continue;
    }

    if (ev.kind === 'turn_end') {
      const s = ev.summary.toLowerCase();
      const failed = s.includes('fail') || s.includes('error');
      const interrupted = s.includes('interrupt') || s.includes('cancel');
      entries.push({
        type: 'turn_end',
        id: `end:${ev.id}`,
        event: ev,
        durationSec: durationBetween(lastTurnStartIso, ev.time),
        failed,
        interrupted,
      });
      lastTurnStartIso = null;
      continue;
    }

    if (ev.kind === 'message') {
      const text = (ev.detail || ev.summary || '').trim();
      if (text) {
        entries.push({ type: 'message', id: `msg:${ev.id}`, event: ev, text });
      }
      continue;
    }

    const post = parseSwarmPostEvent(ev);
    if (post) {
      entries.push({
        type: 'board_post',
        id: `post:${ev.id}`,
        event: ev,
        seq: post.seq,
        channel: post.channel,
        text: post.body,
      });
      continue;
    }

    const steer = parseSteerEvent(ev);
    if (steer) {
      entries.push({
        type: 'prompt',
        id: `prompt:${ev.id}`,
        event: ev,
        seq: steer.seq,
        text: steer.body,
      });
      continue;
    }

    if (ev.kind === 'error' || ev.kind === 'approval') {
      entries.push({
        type: 'callout',
        id: `callout:${ev.id}`,
        event: ev,
        severity: ev.kind === 'error' ? 'err' : 'warn',
      });
      continue;
    }

    entries.push({
      type: 'system',
      id: `sys:${ev.id}`,
      event: ev,
    });
  }

  flushReasoning();
  flushRun();
  return entries;
}

export function isFocusModeEntry(entry: TimelineEntry): boolean {
  return (
    entry.type === 'reasoning' ||
    entry.type === 'message' ||
    entry.type === 'board_post' ||
    entry.type === 'prompt' ||
    entry.type === 'callout' ||
    entry.type === 'turn_start' ||
    entry.type === 'turn_end'
  );
}

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInlineMarkdown(raw: string, seqAttr: string): string {
  // Stash inline code spans and markdown links with unique tokens so bold/italic,
  // @mentions, and #seq refs never corrupt code contents or URLs.
  const tokens: string[] = [];
  const stash = (htmlFrag: string): string => {
    const idx = tokens.length;
    tokens.push(htmlFrag);
    return `\u0000TOK${idx}\u0000`;
  };

  let withPlaceholders = raw.replace(/`([^`\n]+)`/g, (_m, inner: string) =>
    stash(`<code class="ic-inline-code">${escHtml(inner)}</code>`),
  );

  // Markdown links: [label](href) — supports safe https/http/mailto and file:// links
  withPlaceholders = withPlaceholders.replace(
    /\[([^\]\n]+)\]\(([^)\s]+)\)/g,
    (full, label: string, href: string) => {
      const cleanHref = href.trim();
      const labelHtml = escHtml(label).replace(/\u0000TOK(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? '');
      if (/^file:\/\//i.test(cleanHref)) {
        const rawPath = cleanHref.replace(/^file:\/\/\/?/i, '');
        try {
          const decoded = decodeURIComponent(rawPath).replace(/#.*$/, '');
          return stash(
            `<button type="button" class="ic-md-link is-file" data-open-file="${escHtml(decoded)}" title="${escHtml(decoded)}">${labelHtml}</button>`,
          );
        } catch {
          return stash(
            escHtml(full).replace(/\u0000TOK(\d+)\u0000/g, (_m, i: string) => tokens[Number(i)] ?? ''),
          );
        }
      }
      if (/^(?:https?:|mailto:)/i.test(cleanHref)) {
        return stash(
          `<a class="ic-md-link" href="${escHtml(cleanHref)}" target="_blank" rel="noopener noreferrer">${labelHtml}</a>`,
        );
      }
      return full;
    },
  );

  let html = escHtml(withPlaceholders);
  // Bold + italic ***text***
  html = html.replace(/\*\*\*([^*\n]+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  // Bold **text**
  html = html.replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>');
  // Strikethrough ~~text~~
  html = html.replace(/~~([^~\n]+?)~~/g, '<del>$1</del>');
  // Italic *text* (handles *(...)* and spans wrapping inline code placeholders)
  html = html.replace(/(^|[\s(>])\*([^*\n]+?)\*(?=[\s).,;:!?)<]|$)/g, '$1<em>$2</em>');
  // Highlight @#group mentions
  html = html.replace(
    /(^|[^A-Za-z0-9_-])(@#[a-z0-9][a-z0-9_-]{0,23})\b/gi,
    (_m, pre: string, handle: string) => `${pre}<span class="mention-pill is-group">${handle}</span>`,
  );
  // Highlight @agent mentions
  html = html.replace(
    /(^|[^A-Za-z0-9_-])(@[A-Za-z0-9][A-Za-z0-9_-]{0,31})\b/g,
    (_m, pre: string, handle: string) => {
      const isCoord = handle.toLowerCase() === '@coordinator';
      return `${pre}<span class="mention-pill${isCoord ? ' is-coord' : ''}">${handle}</span>`;
    },
  );
  // Clickable #seq board references
  html = html.replace(/(^|[\s(>])#(\d+)\b/g, (_m, pre: string, seq: string) => {
    return `${pre}<button type="button" class="seq-ref" ${seqAttr}="${seq}">#${seq}</button>`;
  });

  // Restore stashed code & link spans (run twice in case a link label contained a code token)
  html = html.replace(/\u0000TOK(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? '');
  return html.replace(/\u0000TOK(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? '');
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes('|')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

export interface MarkdownRenderOptions {
  /** Data attribute used on clickable #seq buttons (e.g. 'data-open-board-seq'). */
  seqAttr?: string;
  /** Include a Copy button on fenced code blocks. */
  copyButtons?: boolean;
}

/**
 * Lightweight, XSS-safe Markdown renderer tailored for Board posts,
 * Inspector reasoning, and assistant messages.
 */
export function renderChatMarkdown(text: string, opts: MarkdownRenderOptions = {}): string {
  const seqAttr = opts.seqAttr ?? 'data-open-board-seq';
  const copyButtons = opts.copyButtons ?? true;
  const normalized = (text || '').replace(/\r\n/g, '\n').trim();
  if (!normalized) return '';

  // Split by fenced code blocks first so their contents are rendered verbatim
  const segments = normalized.split(/(```[^\n]*\n[\s\S]*?```)/g);
  const blocks: string[] = [];

  for (const seg of segments) {
    if (!seg) continue;
    if (seg.startsWith('```') && seg.endsWith('```')) {
      const nl = seg.indexOf('\n');
      const lang = nl > 3 ? seg.slice(3, nl).trim() : '';
      const code = nl >= 0 ? seg.slice(nl + 1, -3).replace(/\n$/, '') : seg.slice(3, -3);
      blocks.push(
        `<div class="ic-code-wrap">` +
          `<div class="ic-code-bar"><span class="ic-code-lang">${escHtml(lang || 'text')}</span>` +
          (copyButtons ? `<button type="button" class="ic-copy-btn" data-copy-code="1">Copy</button>` : '') +
          `</div><pre class="ic-code-pre"><code>${escHtml(code)}</code></pre></div>`,
      );
      continue;
    }

    const lines = seg.split('\n');
    let i = 0;
    const isBlockStart = (idx: number): boolean => {
      const l = lines[idx];
      if (!l || !l.trim()) return true;
      const t = l.trim();
      if (/^(#{1,6})\s+/.test(t)) return true;
      if (/^(?:---|\*\*\*|___)\s*$/.test(t)) return true;
      if (/^>\s?/.test(t)) return true;
      if (/^\s*[-*•]\s+/.test(l)) return true;
      if (/^\s*\d+\.\s+/.test(l)) return true;
      if (t.includes('|') && idx + 1 < lines.length && isTableSeparator(lines[idx + 1])) return true;
      return false;
    };

    while (i < lines.length) {
      const line = lines[i];
      const trimmed = line.trim();
      if (!trimmed) {
        i += 1;
        continue;
      }

      // Horizontal rule
      if (/^(?:---|\*\*\*|___)\s*$/.test(trimmed)) {
        blocks.push('<hr class="ic-md-hr" />');
        i += 1;
        continue;
      }

      // Headings (# through ######)
      const hMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
      if (hMatch) {
        const level = Math.min(4, hMatch[1].length);
        blocks.push(`<div class="ic-md-h ic-md-h${level}">${formatInlineMarkdown(hMatch[2].trim(), seqAttr)}</div>`);
        i += 1;
        continue;
      }

      // GFM Table
      if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
        const headers = splitTableRow(line);
        i += 2;
        const bodyRows: string[][] = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          bodyRows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const thHtml = headers.map((c) => `<th>${formatInlineMarkdown(c, seqAttr)}</th>`).join('');
        const tbHtml = bodyRows
          .map(
            (r) =>
              `<tr>${headers.map((_h, idx) => `<td>${formatInlineMarkdown(r[idx] ?? '', seqAttr)}</td>`).join('')}</tr>`,
          )
          .join('');
        blocks.push(`<div class="ic-md-table-wrap"><table class="ic-md-table"><thead><tr>${thHtml}</tr></thead><tbody>${tbHtml}</tbody></table></div>`);
        continue;
      }

      // Blockquote
      if (/^>\s?/.test(trimmed)) {
        const qLines: string[] = [];
        while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
          qLines.push(formatInlineMarkdown(lines[i].trim().replace(/^>\s?/, ''), seqAttr));
          i += 1;
        }
        blocks.push(`<blockquote class="ic-md-quote">${qLines.join('<br>')}</blockquote>`);
        continue;
      }

      // Unordered list (including GFM task checkboxes - [x] / - [ ])
      if (/^\s*[-*•]\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
          const itemText = lines[i].replace(/^\s*[-*•]\s+/, '');
          const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(itemText);
          if (taskMatch) {
            const done = taskMatch[1].toLowerCase() === 'x';
            items.push(
              `<li class="ic-task-item"><span class="ic-task-box${done ? ' is-done' : ''}" aria-hidden="true">${done ? '✓' : ''}</span><span>${formatInlineMarkdown(taskMatch[2], seqAttr)}</span></li>`,
            );
          } else {
            items.push(`<li>${formatInlineMarkdown(itemText, seqAttr)}</li>`);
          }
          i += 1;
        }
        blocks.push(`<ul class="ic-md-list">${items.join('')}</ul>`);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const items: string[] = [];
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${formatInlineMarkdown(lines[i].replace(/^\s*\d+\.\s+/, ''), seqAttr)}</li>`);
          i += 1;
        }
        blocks.push(`<ol class="ic-md-list">${items.join('')}</ol>`);
        continue;
      }

      // Paragraph lines
      const para: string[] = [];
      while (i < lines.length && !isBlockStart(i)) {
        para.push(formatInlineMarkdown(lines[i], seqAttr));
        i += 1;
      }
      if (para.length > 0) {
        blocks.push(`<p class="ic-md-p">${para.join('<br>')}</p>`);
      }
    }
  }

  return blocks.join('');
}
