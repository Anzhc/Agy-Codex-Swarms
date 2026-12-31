import type { GateStatus, MemberTier, ResourceLockInfo, WorkerRuntime, WorkerStatus } from '../server/types.js';

export type TeamRuntimeMix = 'codex' | 'gemini' | 'mixed';

export interface NeuralTeamSpec {
  id: string;
  label: string;
  description: string;
  color: string;
  runtimeMix: TeamRuntimeMix;
  leadName?: string | null;
  collapsed: boolean;
  targetedNow: boolean;
  pastCount: number;
  memberCount: number;
  workingCount: number;
  approvalCount: number;
  errorCount: number;
}

export interface NeuralNodeSpec {
  id: string;
  name: string;
  kind: 'actor' | 'cluster' | 'ghost';
  tier: MemberTier;
  runtime: WorkerRuntime;
  parent: string | null;
  teamId: string;
  teamColor: string;
  status: WorkerStatus;
  model: string;
  effort: string;
  focus: string | null;
  activity: string | null;
  steps: number;
  posts: number;
  exchanges?: number;
  contextUsed: number;
  contextMax: number | null;
  totalTokens: number;
  presentAtStep: boolean;
  killed: boolean;
  isActiveSender: boolean;
  isActiveTarget: boolean;
  isActiveGroupTarget: boolean;
  broadcastCount: number;
  ownedFiles: string[];
  branchName: string | null;
  baseBranch: string | null;
  gateStatus: GateStatus | null;
  locksHeld: string[];
  locksWaiting: string[];
  pendingProposalIds: string[];
  artifactCount: number;
  clusterMeta?: {
    teamId: string;
    label: string;
    runtimeMix: TeamRuntimeMix;
    memberCount: number;
    workingCount: number;
    pastCount: number;
    leadName?: string | null;
  };
  ghostMeta?: {
    proposalId: string;
    proposer: string;
    ownedFiles: string[];
    conflict: boolean;
  };
}

export interface NeuralEdgeSpec {
  key: string;
  from: string;
  to: string;
  count: number;
  direct: number;
  viaGroup: number;
  viaAll: number;
  activeNow: boolean;
  activeViaGroup: boolean;
  channelColor: string | null;
  hasReverse: boolean;
  hasArtifactAttachment: boolean;
}

export type TaskTabulaStatus = 'working' | 'approval' | 'done' | 'standby' | 'error';

export interface NeuralTaskTabulaSpec {
  id: string;
  title: string;
  subtitle: string;
  teamId: string;
  color: string;
  status: TaskTabulaStatus;
  collapsed: boolean;
  connectedNodeIds: string[];
  workerCount: number;
  workingCount: number;
  stepsTotal: number;
  artifactCount: number;
  locksCount: number;
  gateStatus: GateStatus | null;
  ownedFiles: string[];
}

export interface NeuralGraphInput {
  swarmId: string;
  isLive: boolean;
  isScrubbing: boolean;
  mixedRuntime: boolean;
  showTasks: boolean;
  searchQuery: string;
  selectedNodeId: string | null;
  selectedEdgeKey: string | null;
  selectedLockName: string | null;
  selectedTaskId: string | null;
  teams: NeuralTeamSpec[];
  nodes: NeuralNodeSpec[];
  edges: NeuralEdgeSpec[];
  tasks: NeuralTaskTabulaSpec[];
  locks: ResourceLockInfo[];
}

export interface NeuralHoverState {
  kind: 'node' | 'edge' | 'team' | 'task';
  id: string;
  screenX: number;
  screenY: number;
}

export interface NeuralGraphCallbacks {
  onSelectNode: (nodeId: string | null) => void;
  onSelectEdge: (edgeKey: string | null) => void;
  onSelectTask?: (taskId: string | null) => void;
  onToggleTaskCollapse?: (taskId: string) => void;
  onDoubleClickNode?: (nodeId: string) => void;
  onToggleTeamCollapse: (teamId: string) => void;
  onHoverChange: (hover: NeuralHoverState | null) => void;
  onZoomChange: (zoomPct: number) => void;
  onFreezeChange: (frozen: boolean) => void;
}

export interface Point2D {
  x: number;
  y: number;
}

export interface Rect2D {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface NeuralBody {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  anchorX: number;
  anchorY: number;
  teamAnchorX: number;
  teamAnchorY: number;
  teamFootprintR: number;
  sameTeamPad: number;
  spec: NeuralNodeSpec;
}

interface TeamCoopPair {
  teamA: string;
  teamB: string;
  pairKey: string;
  weight: number;
}

interface TeamHullInfo {
  teamId: string;
  members: NeuralBody[];
  cx: number;
  cy: number;
  r: number;
  visualR: number;
}

interface TaskBody {
  id: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  w: number;
  h: number;
  titleLines: string[];
  bodyLines: string[];
  headerH: number;
  anchorX: number;
  anchorY: number;
  footprintR: number;
  layoutSig: string;
  spec: NeuralTaskTabulaSpec;
}

interface TaskToggleHit {
  taskId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface NeuralSpring {
  a: NeuralBody;
  b: NeuralBody;
  rest: number;
  k: number;
  kind: 'hierarchy' | 'overseer' | 'ghost' | 'message';
  weight?: number;
}

interface SpatialHashWorkspace {
  head: Map<number, number>;
  next: Int32Array;
  cellX: Int32Array;
  cellY: Int32Array;
}

interface CachedTeamHull {
  teamId: string;
  cx: number;
  cy: number;
  maxR: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  hullPolygon: Point2D[];
  hub: NeuralBody | null;
  allKilled: boolean;
  memberCount: number;
}

interface PreviousGraphLayout {
  teamAnchors: Map<string, Point2D>;
  teamFootprints: Map<string, number>;
  teamCollapsed: Map<string, boolean>;
  memberLocalOffsets: Map<string, Point2D>;
}

interface TeamHeaderHit {
  teamId: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ResolvedTheme {
  bg: string;
  card: string;
  surface: string;
  fg: string;
  fg2: string;
  fg3: string;
  border: string;
  border2: string;
  accent: string;
  ok: string;
  warn: string;
  err: string;
  violet: string;
  gold: string;
  groupPurple: string;
  font: string;
  mono: string;
}

const MAX_VELOCITY = 7.5;
const GOLDEN_ANGLE = 2.399963229728653;
const DRAG_THRESHOLD_PX = 4;
const TASK_CARD_W = 268;
const TASK_COLLAPSED_W = 194;
const TASK_COLLAPSED_H = 30;
const TASK_TITLE_LINE_H = 16.5;
const TASK_BODY_LINE_H = 16;

// Precomputed 6-petal unit circle angles for single-stroke Codex blossom rendering
const CODEX_PETAL_ANGLES = Array.from({ length: 6 }, (_, i) => (i * Math.PI) / 3);
const CODEX_PETAL_COS = CODEX_PETAL_ANGLES.map((a) => Math.cos(a));
const CODEX_PETAL_SIN = CODEX_PETAL_ANGLES.map((a) => Math.sin(a));

// ============================================================================
// Pure geometry & color helpers (exported for unit testing)
// ============================================================================

export function parseColorToRgba(color: string, alpha: number): string {
  const a = Math.max(0, Math.min(1, Number.isFinite(alpha) ? alpha : 1));
  const raw = (color || '').trim();
  if (!raw) return `rgba(148, 163, 184, ${a})`;

  if (raw.startsWith('#')) {
    const hex = raw.slice(1);
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
    } else if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16);
      const g = parseInt(hex.slice(2, 4), 16);
      const b = parseInt(hex.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${a})`;
      }
    }
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)/i.exec(raw);
  if (rgbMatch) {
    const r = Math.round(Number(rgbMatch[1]));
    const g = Math.round(Number(rgbMatch[2]));
    const b = Math.round(Number(rgbMatch[3]));
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  // Fallback for oklch/hsl/named colors via CSS color-mix when parsed later, or raw return
  return raw;
}

export function computeQuadControl(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  hasReverse: boolean,
): { mx: number; my: number } {
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / dist;
  const ny = dx / dist;
  const minBow = Math.min(hasReverse ? 24 : 15, dist * (hasReverse ? 0.32 : 0.22));
  const bow = Math.min(48, Math.max(minBow, dist * 0.17));
  return {
    mx: (ax + bx) / 2 + nx * bow,
    my: (ay + by) / 2 + ny * bow,
  };
}

export function quadPointAt(
  ax: number,
  ay: number,
  mx: number,
  my: number,
  bx: number,
  by: number,
  t: number,
): Point2D {
  const u = 1 - t;
  return {
    x: u * u * ax + 2 * u * t * mx + t * t * bx,
    y: u * u * ay + 2 * u * t * my + t * t * by,
  };
}

export function quadTangentAt(
  ax: number,
  ay: number,
  mx: number,
  my: number,
  bx: number,
  by: number,
  t: number,
): Point2D {
  const u = 1 - t;
  return {
    x: 2 * u * (mx - ax) + 2 * t * (bx - mx),
    y: 2 * u * (my - ay) + 2 * t * (by - my),
  };
}

export function distToQuadratic(
  px: number,
  py: number,
  ax: number,
  ay: number,
  mx: number,
  my: number,
  bx: number,
  by: number,
  samples = 16,
): number {
  let best = Infinity;
  let prev = { x: ax, y: ay };
  for (let i = 1; i <= samples; i++) {
    const cur = quadPointAt(ax, ay, mx, my, bx, by, i / samples);
    const vx = cur.x - prev.x;
    const vy = cur.y - prev.y;
    const lenSq = vx * vx + vy * vy;
    let proj = 0;
    if (lenSq > 0.0001) {
      proj = Math.max(0, Math.min(1, ((px - prev.x) * vx + (py - prev.y) * vy) / lenSq));
    }
    const cx = prev.x + vx * proj;
    const cy = prev.y + vy * proj;
    const d = Math.hypot(px - cx, py - cy);
    if (d < best) best = d;
    prev = cur;
  }
  return best;
}

export function computeBoundingBox(
  bodies: Array<{ x: number; y: number; r: number }>,
): { minX: number; minY: number; maxX: number; maxY: number } | null {
  if (bodies.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const b of bodies) {
    const pad = Math.max(36, b.r + 28);
    if (b.x - pad < minX) minX = b.x - pad;
    if (b.y - pad < minY) minY = b.y - pad;
    if (b.x + pad > maxX) maxX = b.x + pad;
    if (b.y + pad > maxY) maxY = b.y + pad;
  }
  return { minX, minY, maxX, maxY };
}

export function rectsOverlap(a: Rect2D, b: Rect2D): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

export function teamRuntimeMix(runtimes: Iterable<WorkerRuntime>): TeamRuntimeMix {
  let hasCodex = false;
  let hasGemini = false;
  for (const rt of runtimes) {
    if (rt === 'gemini') hasGemini = true;
    else hasCodex = true;
    if (hasCodex && hasGemini) return 'mixed';
  }
  return hasGemini ? 'gemini' : 'codex';
}

export function messagePullStrength(weightedExchanges: number): number {
  if (!Number.isFinite(weightedExchanges) || weightedExchanges <= 0) return 0;
  // Soft Obsidian-like pull for casual 1-3 message exchanges, ramping nonlinearly
  // so heavily collaborating pairs still cluster tightly up to the 0.022 cap.
  const norm = Math.min(1, Math.log1p(weightedExchanges) / Math.log1p(42));
  return Math.min(0.022, 0.0008 + 0.0212 * Math.pow(norm, 1.8));
}

export function nodeRadiusFor(
  spec: Pick<NeuralNodeSpec, 'kind' | 'tier' | 'steps' | 'posts' | 'exchanges' | 'clusterMeta'> & {
    killed?: boolean;
    status?: WorkerStatus;
  },
): number {
  const exchanges = Math.max(0, spec.exchanges ?? 0);
  const steps = Math.max(0, spec.steps);
  const posts = Math.max(0, spec.posts);
  const score = steps * 0.65 + posts * 1.4 + exchanges * 1.1;

  if (spec.kind === 'cluster') {
    const members = Math.max(1, spec.clusterMeta?.memberCount ?? 1);
    return Math.min(31, 22 + Math.sqrt(members) * 2.1);
  }
  if (spec.kind === 'ghost') return 12;
  if (spec.tier === 'coordinator') return 28;

  const isKilled = spec.killed === true || spec.status === 'killed';
  const liveBoost =
    !isKilled &&
    (spec.status === 'working' || spec.status === 'starting' || spec.status === 'needs_approval')
      ? 1.15
      : 0;

  if (spec.tier === 'sub_orchestrator') {
    if (isKilled) {
      return Math.min(16.5, 14 + Math.log1p(score) * 0.55);
    }
    return Math.min(25, 19.5 + liveBoost + Math.log1p(score) * 1.25);
  }
  if (spec.tier === 'deep_worker') {
    if (isKilled) {
      return Math.min(8.5, 6.5 + Math.log1p(score) * 0.4);
    }
    return Math.min(12.5, 8.5 + liveBoost * 0.7 + Math.log1p(score) * 0.9);
  }
  if (spec.tier === 'overseer') {
    if (isKilled) {
      return Math.min(14.5, 11.5 + Math.log1p(score) * 0.55);
    }
    return Math.min(21, 15.5 + liveBoost * 0.8 + Math.log1p(score) * 1.1);
  }
  if (isKilled) {
    return Math.min(11.5, 8.5 + Math.log1p(score) * 0.62);
  }
  return Math.min(21.5, 12 + liveBoost + Math.log1p(score) * 2.15);
}

export interface RingSlotSpec {
  id: string;
  footprintR: number;
}

export interface FilledDiscSlotSpec {
  id: string;
  footprintR: number;
  /** Higher weight pulls a team closer to the inner-mid disc (active/working/exchanging teams). */
  activityWeight?: number;
  /** True when every member of this team is killed/retired (keeps team detached from center). */
  killedOnly?: boolean;
  /** Optional minimum radial distance from @coordinator at (0, 0). */
  minOriginR?: number;
}

export interface FilledDiscEdgeSpec {
  from: string;
  to: string;
  weight: number;
}

export interface FilledDiscOptions {
  /** Minimum clearance gap between neighboring team footprints (default: 26). */
  gap?: number;
  /** Clearance radius kept open around root @coordinator at (0, 0) (default: 92). */
  centerClearance?: number;
  /** Deterministic relaxation passes to keep the disc circular and pull cooperating teams closer (default: 72). */
  relaxIterations?: number;
  /** Optional previous anchors to preserve sector stability across incremental live updates. */
  previousAnchors?: Map<string, Point2D>;
}

export interface FilledDiscResult {
  outerR: number;
  anchors: Map<string, Point2D>;
}

export interface TeamMemberSeedInput {
  id: string;
  isLead: boolean;
  activity: number;
  preferredAngle?: number | null;
  killed?: boolean;
  radius?: number;
  active?: boolean;
}

export interface TeamIntraEdgeSeed {
  from: string;
  to: string;
  weight: number;
}

export interface SimulatedBodyState {
  id: string;
  x: number;
  y: number;
  r: number;
  anchorX: number;
  anchorY: number;
  teamId: string;
  killed: boolean;
}

export function teamFootprintRadius(
  memberCount: number,
  collapsed: boolean,
  killedCount = 0,
): number {
  if (collapsed) return 48;
  const total = Math.max(1, memberCount);
  const killed = Math.max(0, Math.min(total, killedCount));
  const live = total - killed;
  // Compact killed nodes (~9.5-11.5px radius, snug crescent pitch) take ~36% of a live node's area
  const effectiveMembers = live + killed * 0.36;
  return Math.max(52, 26 + Math.sqrt(Math.max(0.5, effectiveMembers)) * 34);
}

export function computeTeamRingAnchors(
  slots: RingSlotSpec[],
  gap = 34,
): { ringR: number; anchors: Map<string, Point2D> } {
  const anchors = new Map<string, Point2D>();
  if (slots.length === 0) return { ringR: 0, anchors };
  if (slots.length === 1 && slots[0].id === '') {
    anchors.set('', { x: 0, y: 0 });
    return { ringR: 0, anchors };
  }

  const spans = slots.map((s) => Math.max(46, s.footprintR) * 2 + gap);
  const totalSpan = spans.reduce((sum, v) => sum + v, 0);
  const maxFootprint = Math.max(...slots.map((s) => s.footprintR));
  const ringR = Math.max(185, maxFootprint + 94, totalSpan / (2 * Math.PI));

  let cursor = slots.length === 2 ? Math.PI : -Math.PI / 2;
  slots.forEach((slot, i) => {
    const sweep = (spans[i] / totalSpan) * Math.PI * 2;
    const midAngle = cursor + sweep / 2;
    anchors.set(slot.id, {
      x: Math.cos(midAngle) * ringR,
      y: Math.sin(midAngle) * ringR,
    });
    cursor += sweep;
  });
  return { ringR, anchors };
}

function smallestValidRayRadius(
  ux: number,
  uy: number,
  slotR: number,
  minR: number,
  gap: number,
  placed: Array<{ x: number; y: number; r: number }>,
): number {
  const intervals: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    const req = slotR + p.r + gap;
    const proj = p.x * ux + p.y * uy;
    const perpSq = p.x * p.x + p.y * p.y - proj * proj;
    const reqSq = req * req;
    if (perpSq < reqSq) {
      const halfChord = Math.sqrt(reqSq - perpSq);
      const end = proj + halfChord;
      if (end > minR) {
        intervals.push({ start: proj - halfChord, end });
      }
    }
  }
  if (intervals.length === 0) return minR;
  intervals.sort((a, b) => a.start - b.start);
  let r = minR;
  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    if (iv.start > r + 0.02) break;
    if (iv.end + 0.05 > r) r = iv.end + 0.05;
  }
  return r;
}

/**
 * Obsidian-style filled circular disc layout for teams around @coordinator at (0, 0).
 * - Orders teams by activity & cooperation weight (busiest/most connected inner-mid, quieter further out).
 * - Places cooperating teams in neighboring sectors and fills the full circular area without overlap.
 * - Keeps small swarms (<= 5 teams) compact and symmetrically balanced.
 */
export function computeFilledDiscAnchors(
  slots: FilledDiscSlotSpec[],
  edges: FilledDiscEdgeSpec[] = [],
  options: FilledDiscOptions = {},
): FilledDiscResult {
  const anchors = new Map<string, Point2D>();
  if (slots.length === 0) return { outerR: 0, anchors };

  const gap = Math.max(8, options.gap ?? 26);
  const centerClearance = Math.max(48, options.centerClearance ?? 92);
  const relaxIterations = Math.max(0, Math.min(180, options.relaxIterations ?? 72));
  const prevAnchors = options.previousAnchors;

  if (slots.length === 1 && slots[0].id === '') {
    anchors.set('', { x: 0, y: 0 });
    return { outerR: Math.max(46, slots[0].footprintR), anchors };
  }
  if (slots.length === 1) {
    const r0 = Math.max(46, slots[0].footprintR);
    const dist = Math.max(centerClearance + r0, 168);
    const prev = prevAnchors?.get(slots[0].id);
    const ang = prev && Math.hypot(prev.x, prev.y) > 1 ? Math.atan2(prev.y, prev.x) : -Math.PI / 2;
    anchors.set(slots[0].id, { x: Math.cos(ang) * dist, y: Math.sin(ang) * dist });
    return { outerR: dist + r0, anchors };
  }

  const slotIds = new Set(slots.map((s) => s.id));
  const adj = new Map<string, Map<string, number>>();
  const totalCoop = new Map<string, number>();
  const undirectedLinks: Array<{ a: string; b: string; weight: number }> = [];
  const pairAcc = new Map<string, { a: string; b: string; weight: number }>();

  for (const e of edges) {
    if (!e || e.from === e.to || !Number.isFinite(e.weight) || e.weight <= 0) continue;
    if (!slotIds.has(e.from) || !slotIds.has(e.to)) continue;
    const [u, v] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
    const key = `${u}\0${v}`;
    const existing = pairAcc.get(key);
    if (existing) existing.weight += e.weight;
    else pairAcc.set(key, { a: u, b: v, weight: e.weight });
  }
  for (const link of pairAcc.values()) {
    undirectedLinks.push(link);
    let ma = adj.get(link.a);
    if (!ma) {
      ma = new Map();
      adj.set(link.a, ma);
    }
    ma.set(link.b, link.weight);
    let mb = adj.get(link.b);
    if (!mb) {
      mb = new Map();
      adj.set(link.b, mb);
    }
    mb.set(link.a, link.weight);
    totalCoop.set(link.a, (totalCoop.get(link.a) ?? 0) + link.weight);
    totalCoop.set(link.b, (totalCoop.get(link.b) ?? 0) + link.weight);
  }

  const scored = slots.map((s) => {
    const r = Math.max(46, s.footprintR);
    const coop = totalCoop.get(s.id) ?? 0;
    const score = (s.activityWeight ?? 0) + coop * 1.4;
    const killedOnly = Boolean(s.killedOnly);
    const minOriginR = Math.max(centerClearance + r, s.minOriginR ?? 0);
    return { id: s.id, r, score, killedOnly, minOriginR };
  });
  scored.sort(
    (a, b) =>
      Number(a.killedOnly) - Number(b.killedOnly) ||
      b.score - a.score ||
      b.r - a.r ||
      a.id.localeCompare(b.id),
  );

  interface PlacedCircle {
    id: string;
    x: number;
    y: number;
    r: number;
    priorityNorm: number;
    killedOnly: boolean;
    minOriginR: number;
  }

  const placed: PlacedCircle[] = [];
  const placedById = new Map<string, PlacedCircle>();
  const n = scored.length;

  if (n <= 5) {
    // Compact balanced polygon around @coordinator, ordered so cooperating teams sit adjacent
    const remaining = [...scored];
    const ordered: typeof scored = [remaining.shift()!];
    while (remaining.length > 0) {
      const prev = ordered[ordered.length - 1];
      const neighbors = adj.get(prev.id);
      let bestIdx = 0;
      let bestW = -1;
      for (let i = 0; i < remaining.length; i++) {
        const w = neighbors?.get(remaining[i].id) ?? 0;
        if (w > bestW) {
          bestW = w;
          bestIdx = i;
        }
      }
      ordered.push(remaining.splice(bestIdx, 1)[0]);
    }

    const spans = ordered.map((s) => s.r * 2 + gap);
    const totalSpan = spans.reduce((acc, v) => acc + v, 0);
    const maxR = Math.max(...ordered.map((s) => s.r));
    const compactRingR = Math.max(centerClearance + maxR, totalSpan / (2 * Math.PI));

    let cursor = n === 2 ? Math.PI : -Math.PI / 2;
    ordered.forEach((s, idx) => {
      const sweep = (spans[idx] / totalSpan) * Math.PI * 2;
      const midAngle = cursor + sweep / 2;
      const prev = prevAnchors?.get(s.id);
      const usePrev = prev && Math.hypot(prev.x, prev.y) > 1;
      const ang = usePrev ? Math.atan2(prev.y, prev.x) : midAngle;
      const dist = Math.max(s.minOriginR, compactRingR);
      const node: PlacedCircle = {
        id: s.id,
        x: Math.cos(ang) * dist,
        y: Math.sin(ang) * dist,
        r: s.r,
        priorityNorm: n > 1 ? 1 - idx / (n - 1) : 1,
        killedOnly: s.killedOnly,
        minOriginR: s.minOriginR,
      };
      placed.push(node);
      placedById.set(node.id, node);
      cursor += sweep;
    });
  } else {
    // Phase A: Activity-ordered filled-disc packing with golden-angle spread & cooperation angular attraction
    const numRays = n > 48 ? 36 : 48;
    for (let i = 0; i < n; i++) {
      const s = scored[i];
      const minR = s.minOriginR;
      const prev = prevAnchors?.get(s.id);
      const hasPrev = Boolean(prev && Math.hypot(prev.x, prev.y) > 1);
      const goldenAngle = -Math.PI / 2 + i * GOLDEN_ANGLE;

      // Gather already-placed cooperating peers
      const coopPeers: Array<{ p: PlacedCircle; w: number }> = [];
      let totalPlacedW = 0;
      const neighbors = adj.get(s.id);
      if (neighbors) {
        for (const [peerId, w] of neighbors.entries()) {
          const pp = placedById.get(peerId);
          if (pp) {
            coopPeers.push({ p: pp, w });
            totalPlacedW += w;
          }
        }
      }

      let prefAngle = goldenAngle;
      if (hasPrev && prev) {
        prefAngle = Math.atan2(prev.y, prev.x);
      } else if (coopPeers.length > 0) {
        let sx = 0;
        let sy = 0;
        for (const cp of coopPeers) {
          const ang = Math.atan2(cp.p.y, cp.p.x);
          sx += Math.cos(ang) * cp.w;
          sy += Math.sin(ang) * cp.w;
        }
        if (Math.hypot(sx, sy) > 0.001) {
          prefAngle = Math.atan2(sy, sx);
        }
      }

      if (i === 0) {
        const node: PlacedCircle = {
          id: s.id,
          x: Math.cos(prefAngle) * minR,
          y: Math.sin(prefAngle) * minR,
          r: s.r,
          priorityNorm: 1,
          killedOnly: s.killedOnly,
          minOriginR: s.minOriginR,
        };
        placed.push(node);
        placedById.set(node.id, node);
        continue;
      }

      const coopFactor = totalPlacedW > 0 ? Math.min(0.55, 0.24 + Math.log1p(totalPlacedW) * 0.11) : 0;
      let bestCost = Infinity;
      let bestX = Math.cos(prefAngle) * minR;
      let bestY = Math.sin(prefAngle) * minR;

      for (let k = 0; k < numRays; k++) {
        const theta = prefAngle + (k / numRays) * Math.PI * 2;
        const ux = Math.cos(theta);
        const uy = Math.sin(theta);
        const r = smallestValidRayRadius(ux, uy, s.r, minR, gap, placed);
        const cx = ux * r;
        const cy = uy * r;

        let cost = r + s.r * 0.35;
        if (coopPeers.length > 0 && totalPlacedW > 0) {
          let wDist = 0;
          for (let c = 0; c < coopPeers.length; c++) {
            const cp = coopPeers[c];
            wDist += Math.hypot(cx - cp.p.x, cy - cp.p.y) * cp.w;
          }
          cost += (wDist / totalPlacedW) * coopFactor;
        }
        if (hasPrev && prev) {
          cost += Math.hypot(cx - prev.x, cy - prev.y) * 0.45;
        } else if (coopPeers.length === 0) {
          const angDiff = Math.abs(Math.atan2(Math.sin(theta - goldenAngle), Math.cos(theta - goldenAngle)));
          cost += angDiff * 6;
        }

        if (cost < bestCost) {
          bestCost = cost;
          bestX = cx;
          bestY = cy;
        }
      }

      const node: PlacedCircle = {
        id: s.id,
        x: bestX,
        y: bestY,
        r: s.r,
        priorityNorm: n > 1 ? 1 - i / (n - 1) : 1,
        killedOnly: s.killedOnly,
        minOriginR: s.minOriginR,
      };
      placed.push(node);
      placedById.set(node.id, node);
    }
  }

  // Phase B: Deterministic disc relaxation (circular centering + cooperation pull + exact non-overlap)
  const linkNodes = undirectedLinks
    .map((l) => {
      const a = placedById.get(l.a);
      const b = placedById.get(l.b);
      return a && b ? { a, b, weight: l.weight } : null;
    })
    .filter((v): v is { a: PlacedCircle; b: PlacedCircle; weight: number } => Boolean(v));

  const effectiveRelax =
    n <= 5
      ? Math.min(28, relaxIterations)
      : n > 50
        ? Math.min(44, relaxIterations)
        : relaxIterations;
  for (let iter = 0; iter < effectiveRelax; iter++) {
    const cool = 1 - (iter / Math.max(1, effectiveRelax)) * 0.48;

    // 1. Gentle radial gravity toward (0, 0) keeps active teams inner-mid while killed-only teams stay gently outside
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      const radPull = (p.killedOnly ? 0.004 : 0.016 + p.priorityNorm * 0.014) * cool;
      p.x -= p.x * radPull;
      p.y -= p.y * radPull;
    }

    // 2. Inter-team cooperation attraction pulls collaborating teams into close neighboring spots
    for (let l = 0; l < linkNodes.length; l++) {
      const { a, b, weight } = linkNodes[l];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      const minSep = a.r + b.r + gap;
      if (d > minSep * 1.03 && d > 0.001) {
        const k = Math.min(0.11, 0.03 + Math.log1p(weight) * 0.024);
        const pull = Math.min(24, (d - minSep) * k) * cool;
        const ux = dx / d;
        const uy = dy / d;
        a.x += ux * pull * 0.5;
        a.y += uy * pull * 0.5;
        b.x -= ux * pull * 0.5;
        b.y -= uy * pull * 0.5;
      }
    }

    // 3. Pairwise circle non-overlap projection (with AABB fast reject)
    for (let i = 0; i < placed.length; i++) {
      const a = placed[i];
      for (let j = i + 1; j < placed.length; j++) {
        const b = placed[j];
        const minSep = a.r + b.r + gap;
        let dx = b.x - a.x;
        if (dx >= minSep || dx <= -minSep) continue;
        let dy = b.y - a.y;
        if (dy >= minSep || dy <= -minSep) continue;
        const distSq = dx * dx + dy * dy;
        if (distSq < minSep * minSep) {
          let d = Math.sqrt(distSq);
          if (d < 0.001) {
            const a0 = ((i * 37 + j * 19) % 360) * 0.0174533;
            dx = Math.cos(a0);
            dy = Math.sin(a0);
            d = 1;
          }
          const shift = (minSep - d) * 0.52;
          const ux = dx / d;
          const uy = dy / d;
          a.x -= ux * shift;
          a.y -= uy * shift;
          b.x += ux * shift;
          b.y += uy * shift;
        }
      }
    }

    // 4. Keep clean central clearance around @coordinator at (0, 0) & archive clearance for killed-only teams
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      const minOrigin = p.minOriginR;
      const dist = Math.hypot(p.x, p.y);
      if (dist < minOrigin) {
        if (dist < 0.001) {
          const ang = -Math.PI / 2 + i * GOLDEN_ANGLE;
          p.x = Math.cos(ang) * minOrigin;
          p.y = Math.sin(ang) * minOrigin;
        } else {
          const scale = minOrigin / dist;
          p.x *= scale;
          p.y *= scale;
        }
      }
    }
  }

  // Final overlap-only projection cleanup to guarantee zero overlapping footprints
  for (let pass = 0; pass < 24; pass++) {
    let anyOverlap = false;
    for (let i = 0; i < placed.length; i++) {
      const a = placed[i];
      for (let j = i + 1; j < placed.length; j++) {
        const b = placed[j];
        const minSep = a.r + b.r + gap;
        let dx = b.x - a.x;
        if (dx >= minSep || dx <= -minSep) continue;
        let dy = b.y - a.y;
        if (dy >= minSep || dy <= -minSep) continue;
        const distSq = dx * dx + dy * dy;
        if (distSq < minSep * minSep - 0.01) {
          anyOverlap = true;
          let d = Math.sqrt(distSq);
          if (d < 0.001) {
            const a0 = ((i * 37 + j * 19) % 360) * 0.0174533;
            dx = Math.cos(a0);
            dy = Math.sin(a0);
            d = 1;
          }
          const shift = (minSep - d) * 0.52;
          const ux = dx / d;
          const uy = dy / d;
          a.x -= ux * shift;
          a.y -= uy * shift;
          b.x += ux * shift;
          b.y += uy * shift;
        }
      }
      const minOrigin = a.minOriginR;
      const dist = Math.hypot(a.x, a.y);
      if (dist < minOrigin - 0.01) {
        anyOverlap = true;
        if (dist < 0.001) {
          const ang = -Math.PI / 2 + i * GOLDEN_ANGLE;
          a.x = Math.cos(ang) * minOrigin;
          a.y = Math.sin(ang) * minOrigin;
        } else {
          const scale = minOrigin / dist;
          a.x *= scale;
          a.y *= scale;
        }
      }
    }
    if (!anyOverlap) break;
  }

  let outerR = 0;
  for (const p of placed) {
    anchors.set(p.id, { x: p.x, y: p.y });
    const extent = Math.hypot(p.x, p.y) + p.r;
    if (extent > outerR) outerR = extent;
  }
  return { outerR, anchors };
}

function stableHash01(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000;
}

function wrapAngleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

/**
 * Generates snug, asymmetric, killed-aware local offsets for members of a team:
 * - Active / live / high-exchange members sit prominently on the inward / peer-facing side (~1.55x diameter).
 * - Quiet / killed historical members tuck compactly in an organic crescent/cloud behind the lead (~1.30-1.38x diameter).
 * - Intra-team talking pairs are seeded side-by-side in readable conversation sub-clusters.
 * - Cross-team collaborators are placed on the facing outer perimeter aligned with their cooperation angle.
 */
export function computeTeamMemberOffsets(
  members: TeamMemberSeedInput[],
  options: {
    aroundCoordinator?: boolean;
    baseAngle?: number;
    spacing?: number;
    intraEdges?: TeamIntraEdgeSeed[];
  } = {},
): Map<string, Point2D> {
  const offsets = new Map<string, Point2D>();
  const m = members.length;
  if (m === 0) return offsets;

  const outAngle = options.baseAngle ?? -Math.PI / 2;
  const inAngle = outAngle + Math.PI;
  const explicitSpacing = options.spacing != null && options.spacing > 0 ? options.spacing : null;

  if (options.aroundCoordinator) {
    // Unassigned-only swarm surrounding @coordinator at (0, 0) with clean central clearance
    const sorted = [...members].sort(
      (a, b) => Number(Boolean(a.killed)) - Number(Boolean(b.killed)) || b.activity - a.activity || a.id.localeCompare(b.id),
    );
    sorted.forEach((mem, k) => {
      const r = 98 + 38 * Math.sqrt(k);
      const ang = outAngle + k * GOLDEN_ANGLE;
      offsets.set(mem.id, { x: Math.cos(ang) * r, y: Math.sin(ang) * r });
    });
    return offsets;
  }

  if (m === 1) {
    offsets.set(members[0].id, { x: 0, y: 0 });
    return offsets;
  }

  // Build intra-team talking adjacency for conversation-aware seeding
  const memberIds = new Set(members.map((mem) => mem.id));
  const intraAdj = new Map<string, Map<string, number>>();
  const intraTalkWeight = new Map<string, number>();
  if (options.intraEdges) {
    for (const e of options.intraEdges) {
      if (!e || e.from === e.to || e.weight <= 0) continue;
      if (!memberIds.has(e.from) || !memberIds.has(e.to)) continue;
      let ma = intraAdj.get(e.from);
      if (!ma) {
        ma = new Map();
        intraAdj.set(e.from, ma);
      }
      ma.set(e.to, (ma.get(e.to) ?? 0) + e.weight);
      let mb = intraAdj.get(e.to);
      if (!mb) {
        mb = new Map();
        intraAdj.set(e.to, mb);
      }
      mb.set(e.from, (mb.get(e.from) ?? 0) + e.weight);
      intraTalkWeight.set(e.from, (intraTalkWeight.get(e.from) ?? 0) + e.weight);
      intraTalkWeight.set(e.to, (intraTalkWeight.get(e.to) ?? 0) + e.weight);
    }
  }

  interface SeedNode {
    mem: TeamMemberSeedInput;
    id: string;
    r: number;
    killed: boolean;
    talkSum: number;
    hasPref: boolean;
    prefAngle: number;
  }

  const seedNodes: SeedNode[] = members.map((mem) => {
    const killed = Boolean(mem.killed);
    const r =
      mem.radius != null && Number.isFinite(mem.radius)
        ? mem.radius
        : mem.isLead
          ? killed
            ? 15
            : 21
          : killed
            ? 9.8
            : 15;
    const hasPref = mem.preferredAngle != null && Number.isFinite(mem.preferredAngle);
    return {
      mem,
      id: mem.id,
      r,
      killed,
      talkSum: intraTalkWeight.get(mem.id) ?? 0,
      hasPref,
      prefAngle: hasPref ? mem.preferredAngle! : outAngle,
    };
  });

  const pairGap = (a: { id: string; r: number; killed: boolean }, b: { id: string; r: number; killed: boolean }): number => {
    const talkW = intraAdj.get(a.id)?.get(b.id) ?? 0;
    let gap: number;
    if (talkW > 0) {
      gap = a.killed && b.killed ? 10.5 : a.killed || b.killed ? 13.5 : 16;
    } else if (a.killed && b.killed) {
      gap = 16.5;
    } else if (a.killed || b.killed) {
      gap = 22.5;
    } else {
      gap = 28;
    }
    if (explicitSpacing !== null) {
      return Math.max(gap, explicitSpacing - (a.r + b.r));
    }
    return gap;
  };

  interface PlacedSeed {
    id: string;
    x: number;
    y: number;
    r: number;
    killed: boolean;
  }

  const placed: PlacedSeed[] = [];
  const placedById = new Map<string, PlacedSeed>();

  const smallestClearRayRadius = (
    ux: number,
    uy: number,
    node: SeedNode,
    minR: number,
  ): number => {
    const intervals: Array<{ start: number; end: number }> = [];
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      const req = node.r + p.r + pairGap(node, p);
      const proj = p.x * ux + p.y * uy;
      const perpSq = p.x * p.x + p.y * p.y - proj * proj;
      const reqSq = req * req;
      if (perpSq < reqSq) {
        const halfChord = Math.sqrt(reqSq - perpSq);
        const end = proj + halfChord;
        if (end > minR) {
          intervals.push({ start: proj - halfChord, end });
        }
      }
    }
    if (intervals.length === 0) return minR;
    intervals.sort((a, b) => a.start - b.start);
    let r = minR;
    for (let i = 0; i < intervals.length; i++) {
      const iv = intervals[i];
      if (iv.start > r + 0.02) break;
      if (iv.end + 0.06 > r) r = iv.end + 0.06;
    }
    return r;
  };

  const isPositionClear = (cx: number, cy: number, node: SeedNode): boolean => {
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i];
      const req = node.r + p.r + pairGap(node, p) - 0.05;
      const dx = cx - p.x;
      const dy = cy - p.y;
      if (dx * dx + dy * dy < req * req) return false;
    }
    return true;
  };

  const leads = seedNodes
    .filter((n) => n.mem.isLead)
    .sort((a, b) => Number(a.killed) - Number(b.killed) || b.mem.activity - a.mem.activity || a.id.localeCompare(b.id));
  const primaryLead = leads[0] ?? null;

  const anchorNode =
    primaryLead ??
    [...seedNodes].sort(
      (a, b) =>
        Number(a.killed) - Number(b.killed) ||
        Number(Boolean(b.mem.active)) - Number(Boolean(a.mem.active)) ||
        b.mem.activity + b.talkSum * 3 - (a.mem.activity + a.talkSum * 3) ||
        a.id.localeCompare(b.id),
    )[0];

  const anchorSeed: PlacedSeed = {
    id: anchorNode.id,
    x: 0,
    y: 0,
    r: anchorNode.r,
    killed: anchorNode.killed,
  };
  placed.push(anchorSeed);
  placedById.set(anchorNode.id, anchorSeed);

  const rest = seedNodes.filter((n) => n !== anchorNode);
  const externalNodes = rest
    .filter((n) => n.hasPref)
    .sort((a, b) => Number(a.killed) - Number(b.killed) || b.mem.activity - a.mem.activity || a.id.localeCompare(b.id));
  const internalNodes = rest.filter((n) => !n.hasPref);

  // Split internal nodes into prominent front/active arc vs snug back crescent/cloud
  const hasLiveInternal = internalNodes.some((n) => !n.killed);
  const hasKilledInternal = internalNodes.some((n) => n.killed);

  const frontSet = new Set<string>();
  if (hasLiveInternal && hasKilledInternal) {
    // Mixed team: live/active workers stand prominently in front; killed tuck in back crescent
    for (const n of internalNodes) {
      if (!n.killed || n.mem.active) frontSet.add(n.id);
    }
  } else if (internalNodes.length > 0) {
    // Homogeneous team (all live or all killed): top active/conversing subset leads in front, rest form organic crescent behind
    const sortedByImportance = [...internalNodes].sort(
      (a, b) =>
        Number(Boolean(b.mem.active)) - Number(Boolean(a.mem.active)) ||
        b.mem.activity + b.talkSum * 3.5 - (a.mem.activity + a.talkSum * 3.5) ||
        a.id.localeCompare(b.id),
    );
    const frontQuota = Math.min(
      sortedByImportance.length,
      Math.max(1, Math.round(sortedByImportance.length * (hasKilledInternal ? 0.22 : 0.36))),
    );
    for (let i = 0; i < frontQuota; i++) {
      frontSet.add(sortedByImportance[i].id);
    }
  }

  // Order internal nodes with conversation-chain grouping so talking teammates place sequentially next to each other
  const orderWithTalkChains = (group: SeedNode[]): SeedNode[] => {
    const remaining = new Map(group.map((n) => [n.id, n]));
    const priorityList = [...group].sort(
      (a, b) =>
        Number(Boolean(b.mem.active)) - Number(Boolean(a.mem.active)) ||
        b.talkSum * 4 + b.mem.activity - (a.talkSum * 4 + a.mem.activity) ||
        a.id.localeCompare(b.id),
    );
    const ordered: SeedNode[] = [];
    for (const seed of priorityList) {
      if (!remaining.has(seed.id)) continue;
      const queue: SeedNode[] = [seed];
      remaining.delete(seed.id);
      while (queue.length > 0) {
        const cur = queue.shift()!;
        ordered.push(cur);
        const nbrs = intraAdj.get(cur.id);
        if (!nbrs) continue;
        const partnerCandidates = Array.from(nbrs.entries())
          .filter(([pid]) => remaining.has(pid))
          .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        for (const [pid] of partnerCandidates) {
          const pn = remaining.get(pid);
          if (pn) {
            remaining.delete(pid);
            queue.push(pn);
          }
        }
      }
    }
    return ordered;
  };

  const frontOrdered = orderWithTalkChains(internalNodes.filter((n) => frontSet.has(n.id)));
  const backOrdered = orderWithTalkChains(internalNodes.filter((n) => !frontSet.has(n.id)));
  const backCount = backOrdered.length;
  const backHalfSweep = Math.min(Math.PI * 0.84, Math.PI * 0.52 + Math.sqrt(Math.max(1, backCount)) * 0.055);

  const placeInternalNode = (node: SeedNode, isFront: boolean): void => {
    const targetAngle = isFront ? inAngle : outAngle;
    const halfSweep = isFront ? Math.PI * 0.56 : backHalfSweep;
    const minFromAnchor = anchorNode.r + node.r + pairGap(node, anchorNode);

    // Gather already-placed intra-team talking partners
    const placedPartners: Array<{ p: PlacedSeed; w: number }> = [];
    let partnerWeightSum = 0;
    const nbrs = intraAdj.get(node.id);
    if (nbrs) {
      for (const [pid, w] of nbrs.entries()) {
        const pp = placedById.get(pid);
        if (pp) {
          placedPartners.push({ p: pp, w });
          partnerWeightSum += w;
        }
      }
    }

    let bestX = Math.cos(targetAngle) * minFromAnchor;
    let bestY = Math.sin(targetAngle) * minFromAnchor;
    let bestCost = Infinity;

    // 1. If talking partners are already placed, sample snug shells immediately adjacent to them!
    if (placedPartners.length > 0) {
      const shellExtras = [0.4, 5.5, 12];
      const angSamples = 20;
      const phase = stableHash01(node.id) * Math.PI * 2;
      for (let pi = 0; pi < placedPartners.length; pi++) {
        const primary = placedPartners[pi].p;
        const baseD = node.r + primary.r + pairGap(node, primary);
        for (let si = 0; si < shellExtras.length; si++) {
          const shellR = baseD + shellExtras[si];
          for (let k = 0; k < angSamples; k++) {
            const theta = phase + (k / angSamples) * Math.PI * 2;
            const cx = primary.x + Math.cos(theta) * shellR;
            const cy = primary.y + Math.sin(theta) * shellR;
            if (!isPositionClear(cx, cy, node)) continue;

            let pDistSum = 0;
            for (let j = 0; j < placedPartners.length; j++) {
              const pp = placedPartners[j];
              pDistSum += Math.hypot(cx - pp.p.x, cy - pp.p.y) * pp.w;
            }
            const avgPartnerDist = pDistSum / Math.max(0.001, partnerWeightSum);
            const radial = Math.hypot(cx, cy);
            const angFromOrigin = radial > 0.5 ? Math.atan2(cy, cx) : targetAngle;
            const angErr = Math.abs(wrapAngleDiff(angFromOrigin, targetAngle));
            const hemiPen = angErr > halfSweep ? (angErr - halfSweep) * 28 : angErr * 3;
            const cost = avgPartnerDist * 2.1 + radial * 0.28 + hemiPen;
            if (cost < bestCost) {
              bestCost = cost;
              bestX = cx;
              bestY = cy;
            }
          }
        }
      }
    }

    // 2. Ray-sweep fallback / general organic asymmetric packing
    if (!Number.isFinite(bestCost)) {
      const numRays = 36;
      const jitterPhase = (stableHash01(node.id) - 0.5) * 0.16;
      for (let k = 0; k < numRays; k++) {
        const theta = targetAngle + jitterPhase + (k / numRays) * Math.PI * 2;
        const ux = Math.cos(theta);
        const uy = Math.sin(theta);
        const rad = smallestClearRayRadius(ux, uy, node, minFromAnchor);
        const angErr = Math.abs(wrapAngleDiff(theta, targetAngle));
        const hemiPen = angErr > halfSweep ? (angErr - halfSweep) * 95 : angErr * 7.5;
        let partnerPen = 0;
        if (placedPartners.length > 0 && partnerWeightSum > 0) {
          const cx = ux * rad;
          const cy = uy * rad;
          let sum = 0;
          for (let j = 0; j < placedPartners.length; j++) {
            sum += Math.hypot(cx - placedPartners[j].p.x, cy - placedPartners[j].p.y) * placedPartners[j].w;
          }
          partnerPen = (sum / partnerWeightSum) * 1.1;
        }
        const cost = rad + hemiPen + partnerPen;
        if (cost < bestCost) {
          bestCost = cost;
          bestX = ux * rad;
          bestY = uy * rad;
        }
      }
    }

    const placedNode: PlacedSeed = {
      id: node.id,
      x: bestX,
      y: bestY,
      r: node.r,
      killed: node.killed,
    };
    placed.push(placedNode);
    placedById.set(node.id, placedNode);
  };

  // Place prominent front/active members first, then snug back crescent, then facing-rim external collaborators
  for (const node of frontOrdered) placeInternalNode(node, true);
  for (const node of backOrdered) placeInternalNode(node, false);

  for (const node of externalNodes) {
    const minFromAnchor = anchorNode.r + node.r + pairGap(node, anchorNode);
    const sweepOffsets = [
      0, -0.1, 0.1, -0.22, 0.22, -0.35, 0.35, -0.5, 0.5, -0.68, 0.68, -0.88, 0.88, -1.12, 1.12, -1.4, 1.4, -1.75, 1.75,
    ];
    let bestX = Math.cos(node.prefAngle) * minFromAnchor;
    let bestY = Math.sin(node.prefAngle) * minFromAnchor;
    let bestCost = Infinity;

    for (let i = 0; i < sweepOffsets.length; i++) {
      const theta = node.prefAngle + sweepOffsets[i];
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const rad = smallestClearRayRadius(ux, uy, node, minFromAnchor);
      const angErr = Math.abs(sweepOffsets[i]);
      // Prefer hugging the facing rim closely along prefAngle
      const cost = rad * 0.85 + angErr * 58;
      if (cost < bestCost) {
        bestCost = cost;
        bestX = ux * rad;
        bestY = uy * rad;
      }
    }

    const placedNode: PlacedSeed = {
      id: node.id,
      x: bestX,
      y: bestY,
      r: node.r,
      killed: node.killed,
    };
    placed.push(placedNode);
    placedById.set(node.id, placedNode);
  }

  // If the team has no dedicated lead, recenter its bounding box cleanly around (0, 0)
  if (!primaryLead && placed.length > 1) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of placed) {
      if (p.x - p.r < minX) minX = p.x - p.r;
      if (p.x + p.r > maxX) maxX = p.x + p.r;
      if (p.y - p.r < minY) minY = p.y - p.r;
      if (p.y + p.r > maxY) maxY = p.y + p.r;
    }
    const shiftX = (minX + maxX) / 2;
    const shiftY = (minY + maxY) / 2;
    for (const p of placed) {
      p.x -= shiftX;
      p.y -= shiftY;
    }
  }

  for (const p of placed) {
    offsets.set(p.id, { x: p.x, y: p.y });
  }
  return offsets;
}

export function wrapLinesWithMeasure(
  text: string,
  maxW: number,
  measure: (s: string) => number,
  maxLines = 10,
): string[] {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean || maxW <= 8) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';

  const pushWordHard = (word: string) => {
    let rem = word;
    while (rem.length > 0 && lines.length < maxLines) {
      let lo = 1;
      let hi = rem.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (measure(rem.slice(0, mid)) <= maxW) lo = mid;
        else hi = mid - 1;
      }
      lines.push(rem.slice(0, lo));
      rem = rem.slice(lo);
    }
  };

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const candidate = cur ? `${cur} ${word}` : word;
    if (measure(candidate) <= maxW) {
      cur = candidate;
      continue;
    }
    if (cur) {
      lines.push(cur);
      cur = '';
      if (lines.length >= maxLines) break;
    }
    if (measure(word) <= maxW) {
      cur = word;
    } else {
      pushWordHard(word);
      if (lines.length >= maxLines) break;
    }
  }
  if (cur && lines.length < maxLines) {
    lines.push(cur);
  }

  // If text overflowed maxLines, add ellipsis cleanly to the final line
  const joined = lines.join(' ');
  if (lines.length === maxLines && joined.length < clean.length) {
    let last = lines[lines.length - 1];
    while (last.length > 1 && measure(last + '…') > maxW) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[lines.length - 1] = last + '…';
  }
  return lines;
}

export function computeTabulaOuterAnchor(
  originX: number,
  originY: number,
  hullRadius: number,
  margin = 205,
  fallbackAngle = -Math.PI / 2,
): Point2D {
  const dist = Math.hypot(originX, originY);
  const nx = dist > 1 ? originX / dist : Math.cos(fallbackAngle);
  const ny = dist > 1 ? originY / dist : Math.sin(fallbackAngle);
  const targetR = dist + Math.max(52, hullRadius) + margin;
  return {
    x: nx * targetR,
    y: ny * targetR,
  };
}

function cross2D(o: Point2D, a: Point2D, b: Point2D): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

/**
 * Computes a smooth, organic padded convex hull enclosing all member circles (x, y, r + pad).
 * Produces graceful rounded pebbles for 1-4 agents and organic clouds/beans for 12-52 agents
 * via Minkowski circle perimeter sampling + Andrew's monotone chain + Chaikin smoothing.
 */
export function computeOrganicTeamHull(
  members: Array<{ x: number; y: number; r: number }>,
  pad = 20,
  smoothIterations = 1,
): Point2D[] {
  if (members.length === 0) return [];

  const samplesPerCircle = members.length <= 4 ? 16 : 12;
  const inflate = 1 / Math.cos(Math.PI / samplesPerCircle) * 1.03;
  const pts: Point2D[] = new Array(members.length * samplesPerCircle);
  let pIdx = 0;

  for (let i = 0; i < members.length; i++) {
    const m = members[i];
    const rad = Math.max(8, m.r + pad) * inflate;
    for (let k = 0; k < samplesPerCircle; k++) {
      const ang = (k * Math.PI * 2) / samplesPerCircle;
      pts[pIdx++] = {
        x: m.x + Math.cos(ang) * rad,
        y: m.y + Math.sin(ang) * rad,
      };
    }
  }

  pts.sort((a, b) => a.x - b.x || a.y - b.y);

  const lower: Point2D[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    while (lower.length >= 2 && cross2D(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }

  const upper: Point2D[] = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross2D(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }

  lower.pop();
  upper.pop();
  let hull = lower.concat(upper);
  if (hull.length < 3) return hull;

  const iters = Math.max(0, Math.min(3, Math.floor(smoothIterations)));
  for (let it = 0; it < iters; it++) {
    const next: Point2D[] = new Array(hull.length * 2);
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      next[i * 2] = { x: a.x * 0.75 + b.x * 0.25, y: a.y * 0.75 + b.y * 0.25 };
      next[i * 2 + 1] = { x: a.x * 0.25 + b.x * 0.75, y: a.y * 0.25 + b.y * 0.75 };
    }
    hull = next;
  }

  return hull;
}

/**
 * Ray-casting point-in-polygon test for closed hulls (returns true if inside or on edge).
 */
export function pointInPolygon(px: number, py: number, polygon: Point2D[]): boolean {
  const n = polygon.length;
  if (n < 3) return false;
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersect = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Finds the exact point on a closed convex hull perimeter intersected by a ray from (cx, cy) at `angle`.
 */
export function hullBoundaryPoint(
  cx: number,
  cy: number,
  polygon: Point2D[],
  angle: number,
  fallbackRadius = 56,
): Point2D {
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const n = polygon.length;
  if (n < 3) {
    return { x: cx + dx * fallbackRadius, y: cy + dy * fallbackRadius };
  }

  let bestT = -1;
  for (let i = 0; i < n; i++) {
    const p1 = polygon[i];
    const p2 = polygon[(i + 1) % n];
    const ex = p2.x - p1.x;
    const ey = p2.y - p1.y;
    const denom = dx * ey - dy * ex;
    if (Math.abs(denom) < 1e-8) continue;
    const qpx = p1.x - cx;
    const qpy = p1.y - cy;
    const t = (qpx * ey - qpy * ex) / denom;
    const u = (qpx * dy - qpy * dx) / denom;
    if (t > 0 && u >= -1e-4 && u <= 1 + 1e-4 && t > bestT) {
      bestT = t;
    }
  }

  if (bestT > 0) {
    return { x: cx + dx * bestT, y: cy + dy * bestT };
  }
  return { x: cx + dx * fallbackRadius, y: cy + dy * fallbackRadius };
}

export interface DistanceTierStats {
  minClearanceAll: number;
  talkingSameTeamMedianDist: number | null;
  talkingSameTeamMedianGap: number | null;
  nonTalkingSameTeamNearestDist: number | null;
  nonTalkingSameTeamNearestGap: number | null;
  nonTalkingSameTeamAllMedianDist: number | null;
  crossTeamNearestDist: number | null;
  crossTeamNearestGap: number | null;
  interToIntraDistRatio: number | null;
  interToIntraGapRatio: number | null;
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Computes 3-tier distance separation statistics on a settled graph:
 * Tier 1 (talking teammates) < Tier 2 (non-talking teammates) < Tier 3 (cross-team nearest nodes).
 */
export function analyzeDistanceTiers(
  bodies: Iterable<Pick<SimulatedBodyState, 'id' | 'x' | 'y' | 'r' | 'teamId'>>,
  edges: Array<Pick<NeuralEdgeSpec, 'from' | 'to' | 'direct' | 'viaGroup'>>,
): DistanceTierStats {
  const list = Array.from(bodies);
  const talkingKeys = new Set<string>();
  for (const e of edges) {
    if (e.from === e.to) continue;
    if (e.direct > 0) {
      const [u, v] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
      talkingKeys.add(`${u}\0${v}`);
    }
  }

  let minClearanceAll = Infinity;
  const talkingDists: number[] = [];
  const talkingGaps: number[] = [];
  const nonTalkingAllDists: number[] = [];
  const nonTalkingNearestDists: number[] = [];
  const nonTalkingNearestGaps: number[] = [];
  const crossTeamNearestDists: number[] = [];
  const crossTeamNearestGaps: number[] = [];

  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    let bestSameDist = Infinity;
    let bestSameGap = Infinity;
    let bestCrossDist = Infinity;
    let bestCrossGap = Infinity;

    for (let j = 0; j < list.length; j++) {
      if (i === j) continue;
      const b = list[j];
      const d = Math.hypot(b.x - a.x, b.y - a.y);
      const gap = d - (a.r + b.r);
      if (j > i && gap < minClearanceAll) minClearanceAll = gap;

      if (!a.teamId || !b.teamId) continue;
      const [u, v] = a.id < b.id ? [a.id, b.id] : [b.id, a.id];
      const talks = talkingKeys.has(`${u}\0${v}`);

      if (a.teamId === b.teamId) {
        if (talks) {
          if (j > i) {
            talkingDists.push(d);
            talkingGaps.push(gap);
          }
        } else {
          if (j > i) nonTalkingAllDists.push(d);
          if (d < bestSameDist) {
            bestSameDist = d;
            bestSameGap = gap;
          }
        }
      } else if (!talks) {
        if (d < bestCrossDist) {
          bestCrossDist = d;
          bestCrossGap = gap;
        }
      }
    }

    if (Number.isFinite(bestSameDist)) {
      nonTalkingNearestDists.push(bestSameDist);
      nonTalkingNearestGaps.push(bestSameGap);
    }
    if (Number.isFinite(bestCrossDist)) {
      crossTeamNearestDists.push(bestCrossDist);
      crossTeamNearestGaps.push(bestCrossGap);
    }
  }

  const talkingSameTeamMedianDist = medianOf(talkingDists);
  const talkingSameTeamMedianGap = medianOf(talkingGaps);
  const nonTalkingSameTeamNearestDist = medianOf(nonTalkingNearestDists);
  const nonTalkingSameTeamNearestGap = medianOf(nonTalkingNearestGaps);
  const nonTalkingSameTeamAllMedianDist = medianOf(nonTalkingAllDists);
  const crossTeamNearestDist = medianOf(crossTeamNearestDists);
  const crossTeamNearestGap = medianOf(crossTeamNearestGaps);

  return {
    minClearanceAll: Number.isFinite(minClearanceAll) ? minClearanceAll : 0,
    talkingSameTeamMedianDist,
    talkingSameTeamMedianGap,
    nonTalkingSameTeamNearestDist,
    nonTalkingSameTeamNearestGap,
    nonTalkingSameTeamAllMedianDist,
    crossTeamNearestDist,
    crossTeamNearestGap,
    interToIntraDistRatio:
      crossTeamNearestDist != null && nonTalkingSameTeamNearestDist != null && nonTalkingSameTeamNearestDist > 0
        ? crossTeamNearestDist / nonTalkingSameTeamNearestDist
        : null,
    interToIntraGapRatio:
      crossTeamNearestGap != null && nonTalkingSameTeamNearestGap != null && nonTalkingSameTeamNearestGap > 0
        ? crossTeamNearestGap / nonTalkingSameTeamNearestGap
        : null,
  };
}

export interface TeamHeaderCandidateInput {
  teamId: string;
  cx: number;
  cy: number;
  hullR: number;
  pillW: number;
  pillH: number;
  priority?: number;
  /** Optional smooth organic hull polygon so the pill anchors tightly to the exact hull perimeter. */
  hullPolygon?: Point2D[];
}

export interface TeamHeaderPlacementResult {
  teamId: string;
  x: number;
  y: number;
  slot: string;
  screenRect: Rect2D;
  worldRect: Rect2D;
  overlapScore: number;
}

function rectOverlapArea(a: Rect2D, b: Rect2D): number {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  if (ox <= 0) return 0;
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (oy <= 0) return 0;
  return ox * oy;
}

/**
 * Places foreground team header pills around each team hull in screen-space while avoiding
 * node icon circles and previously placed team headers.
 */
export function resolveTeamHeaderPlacements(
  headers: TeamHeaderCandidateInput[],
  nodeIcons: Array<{ x: number; y: number; r: number }>,
  camera: { x: number; y: number; z: number },
): TeamHeaderPlacementResult[] {
  if (headers.length === 0) return [];
  const z = Math.max(0.05, camera.z);

  const iconRects: Rect2D[] = new Array(nodeIcons.length);
  for (let i = 0; i < nodeIcons.length; i++) {
    const ic = nodeIcons[i];
    const sx = ic.x * z + camera.x;
    const sy = ic.y * z + camera.y;
    const sr = Math.max(2, ic.r * z + 3);
    iconRects[i] = { x: sx - sr, y: sy - sr, w: sr * 2, h: sr * 2 };
  }

  const ordered = [...headers].sort(
    (a, b) => (a.priority ?? 10) - (b.priority ?? 10) || a.teamId.localeCompare(b.teamId),
  );
  const placedRects: Rect2D[] = [];
  const results: TeamHeaderPlacementResult[] = [];

  for (const h of ordered) {
    const outAng = Math.hypot(h.cx, h.cy) > 1 ? Math.atan2(h.cy, h.cx) : -Math.PI / 2;
    const cosO = Math.cos(outAng);
    const sinO = Math.sin(outAng);
    const poly = h.hullPolygon && h.hullPolygon.length >= 3 ? h.hullPolygon : null;

    const rimPt = (ang: number, outOffset: number): Point2D => {
      if (poly) {
        const bp = hullBoundaryPoint(h.cx, h.cy, poly, ang, h.hullR);
        return { x: bp.x + Math.cos(ang) * outOffset, y: bp.y + Math.sin(ang) * outOffset };
      }
      return {
        x: h.cx + Math.cos(ang) * (h.hullR + outOffset),
        y: h.cy + Math.sin(ang) * (h.hullR + outOffset),
      };
    };

    const rRim = h.hullR;
    const diagX = rRim * 0.68;
    const diagY = rRim * 0.72;
    const rOuter = rRim + h.pillH * 0.2;
    const outerRimPad = Math.abs(cosO) * h.pillW * 0.28 + Math.abs(sinO) * h.pillH * 0.32;

    const candidates: Array<{ slot: string; x: number; y: number }> = poly
      ? [
          { slot: 'top', ...rimPt(-Math.PI / 2, h.pillH * 0.34) },
          { slot: 'outer-radial', ...rimPt(outAng, outerRimPad) },
          { slot: 'top-left', ...rimPt(-Math.PI * 0.72, h.pillH * 0.36) },
          { slot: 'top-right', ...rimPt(-Math.PI * 0.28, h.pillH * 0.36) },
          { slot: 'bottom', ...rimPt(Math.PI / 2, h.pillH * 0.34) },
          { slot: 'bottom-left', ...rimPt(Math.PI * 0.72, h.pillH * 0.36) },
          { slot: 'bottom-right', ...rimPt(Math.PI * 0.28, h.pillH * 0.36) },
          { slot: 'left', ...rimPt(Math.PI, h.pillW * 0.34) },
          { slot: 'right', ...rimPt(0, h.pillW * 0.34) },
          ...Array.from({ length: 8 }, (_, k) => {
            const ang = -Math.PI / 2 + ((k * 2 + 1) * Math.PI) / 8;
            const pad = Math.abs(Math.cos(ang)) * h.pillW * 0.28 + Math.abs(Math.sin(ang)) * h.pillH * 0.34;
            return { slot: `rim-${k}`, ...rimPt(ang, pad) };
          }),
          { slot: 'top-clear', ...rimPt(-Math.PI / 2, h.pillH * 0.96) },
          { slot: 'outer-clear', ...rimPt(outAng, outerRimPad + h.pillH * 0.65) },
          { slot: 'bottom-clear', ...rimPt(Math.PI / 2, h.pillH * 0.96) },
          { slot: 'top-inset', ...rimPt(-Math.PI / 2, -h.pillH * 0.12) },
          { slot: 'bottom-inset', ...rimPt(Math.PI / 2, -h.pillH * 0.12) },
        ]
      : [
          { slot: 'top', x: h.cx, y: h.cy - rRim - h.pillH * 0.16 },
          { slot: 'outer-radial', x: h.cx + cosO * (rRim + h.pillH * 0.28), y: h.cy + sinO * (rRim + h.pillH * 0.28) },
          { slot: 'bottom', x: h.cx, y: h.cy + rRim + h.pillH * 0.16 },
          { slot: 'top-left', x: h.cx - diagX, y: h.cy - diagY - h.pillH * 0.14 },
          { slot: 'top-right', x: h.cx + diagX, y: h.cy - diagY - h.pillH * 0.14 },
          { slot: 'bottom-left', x: h.cx - diagX, y: h.cy + diagY + h.pillH * 0.14 },
          { slot: 'bottom-right', x: h.cx + diagX, y: h.cy + diagY + h.pillH * 0.14 },
          { slot: 'left', x: h.cx - rRim - h.pillW * 0.24, y: h.cy },
          { slot: 'right', x: h.cx + rRim + h.pillW * 0.24, y: h.cy },
          ...Array.from({ length: 8 }, (_, k) => {
            const ang = -Math.PI / 2 + ((k * 2 + 1) * Math.PI) / 8;
            return {
              slot: `rim-${k}`,
              x: h.cx + Math.cos(ang) * rOuter,
              y: h.cy + Math.sin(ang) * rOuter,
            };
          }),
          { slot: 'top-clear', x: h.cx, y: h.cy - rRim - h.pillH * 0.92 },
          { slot: 'outer-clear', x: h.cx + cosO * (rRim + h.pillH * 0.96), y: h.cy + sinO * (rRim + h.pillH * 0.96) },
          { slot: 'bottom-clear', x: h.cx, y: h.cy + rRim + h.pillH * 0.92 },
          { slot: 'top-inset', x: h.cx, y: h.cy - rRim * 0.72 },
          { slot: 'bottom-inset', x: h.cx, y: h.cy + rRim * 0.72 },
        ];

    const hcx = h.cx * z + camera.x;
    const hcy = h.cy * z + camera.y;
    const sw = h.pillW * z;
    const sh = h.pillH * z;
    const searchR = (h.hullR + h.pillW + h.pillH + 36) * z;
    const minSX = hcx - searchR;
    const maxSX = hcx + searchR;
    const minSY = hcy - searchR;
    const maxSY = hcy + searchR;

    const localIcons: Rect2D[] = [];
    for (let k = 0; k < iconRects.length; k++) {
      const ir = iconRects[k];
      if (ir.x + ir.w >= minSX && ir.x <= maxSX && ir.y + ir.h >= minSY && ir.y <= maxSY) {
        localIcons.push(ir);
      }
    }
    const localPlaced: Rect2D[] = [];
    for (let p = 0; p < placedRects.length; p++) {
      const pr = placedRects[p];
      if (pr.x + pr.w >= minSX && pr.x <= maxSX && pr.y + pr.h >= minSY && pr.y <= maxSY) {
        localPlaced.push(pr);
      }
    }

    let bestCand = candidates[0];
    let bestRect: Rect2D = {
      x: bestCand.x * z + camera.x - sw / 2 - 2,
      y: bestCand.y * z + camera.y - sh / 2 - 2,
      w: sw + 4,
      h: sh + 4,
    };
    let bestScore = Infinity;

    for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
      const cand = candidates[cIdx];
      const sx = cand.x * z + camera.x;
      const sy = cand.y * z + camera.y;
      const rect: Rect2D = { x: sx - sw / 2 - 2, y: sy - sh / 2 - 2, w: sw + 4, h: sh + 4 };

      let penalty = 0;
      for (let p = 0; p < localPlaced.length; p++) {
        const area = rectOverlapArea(rect, localPlaced[p]);
        if (area > 0) penalty += area * 5 + 120;
      }
      for (let k = 0; k < localIcons.length; k++) {
        const area = rectOverlapArea(rect, localIcons[k]);
        if (area > 0) penalty += area * 2.2 + 45;
      }

      if (penalty === 0) {
        bestCand = cand;
        bestRect = rect;
        bestScore = 0;
        break;
      }
      // Small slot-order tie-breaker keeps preferred rim slots ahead on equal overlap
      const total = penalty + cIdx * 0.5;
      if (total < bestScore) {
        bestScore = total;
        bestCand = cand;
        bestRect = rect;
      }
    }

    placedRects.push(bestRect);
    results.push({
      teamId: h.teamId,
      x: bestCand.x,
      y: bestCand.y,
      slot: bestCand.slot,
      screenRect: bestRect,
      worldRect: {
        x: bestCand.x - h.pillW / 2,
        y: bestCand.y - h.pillH / 2,
        w: h.pillW,
        h: h.pillH,
      },
      overlapScore: bestScore === Infinity ? 0 : bestScore,
    });
  }

  return results;
}

/**
 * Decides whether an unfocused outer Task Tabula should render as a sleek zoom-adaptive
 * compact pill marker rather than a microscopic full-body card.
 */
export function shouldUseCompactTaskPill(
  camZ: number,
  taskCount: number,
  isFocused: boolean,
): boolean {
  if (isFocused) return false;
  if (camZ < 0.34) return true;
  return camZ < 0.42 && taskCount >= 4;
}

interface ReconciledNodeGraph {
  activeBodies: NeuralBody[];
  activeBodyById: Map<string, NeuralBody>;
  springs: NeuralSpring[];
  messageSprings: NeuralSpring[];
  talkingPairs: Map<string, number>;
  talkAdj: Map<string, Map<string, number>>;
  teamCoopPairs: TeamCoopPair[];
  teamCoopKeys: Set<string>;
  teamCoopAdj: Map<string, Set<string>>;
  teamAnchors: Map<string, Point2D>;
  slotFootprintMap: Map<string, number>;
  teamCollapsedMap: Map<string, boolean>;
  memberLocalOffsets: Map<string, Point2D>;
  discOuterR: number;
  exchangeTotal: number;
  activeSpringWeightTotal: number;
  newBodiesCount: number;
  maxAnchorShift: number;
}

function isKilledSpec(spec: Pick<NeuralNodeSpec, 'killed' | 'status'>): boolean {
  return spec.killed || spec.status === 'killed';
}

function createSpatialHashWorkspace(): SpatialHashWorkspace {
  return {
    head: new Map<number, number>(),
    next: new Int32Array(0),
    cellX: new Int32Array(0),
    cellY: new Int32Array(0),
  };
}

function placeIncrementalDiscAnchors(
  slots: FilledDiscSlotSpec[],
  edges: FilledDiscEdgeSpec[],
  prevAnchors: Map<string, Point2D>,
  prevFootprints: Map<string, number>,
  prevCollapsed: Map<string, boolean>,
  curCollapsed: Map<string, boolean>,
  gap: number,
  centerClearance: number,
): FilledDiscResult {
  const anchors = new Map<string, Point2D>();
  if (slots.length === 0) return { outerR: 0, anchors };

  // Fast path: if every slot already has a stable anchor, unchanged collapse state, and stable footprint,
  // reuse all team anchors verbatim so live messages / clicks NEVER jolt the graph!
  let allStable = true;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (!prevAnchors.has(s.id)) {
      allStable = false;
      break;
    }
    if ((prevCollapsed.get(s.id) ?? false) !== (curCollapsed.get(s.id) ?? false)) {
      allStable = false;
      break;
    }
    const prevR = prevFootprints.get(s.id);
    if (prevR === undefined) {
      allStable = false;
      break;
    }
    const delta = s.footprintR - prevR;
    if (delta > Math.max(24, prevR * 0.28) || delta < -Math.max(36, prevR * 0.45)) {
      allStable = false;
      break;
    }
  }

  if (allStable) {
    let outerR = 0;
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      const pt = prevAnchors.get(s.id)!;
      anchors.set(s.id, { x: pt.x, y: pt.y });
      const ext = Math.hypot(pt.x, pt.y) + Math.max(46, s.footprintR);
      if (ext > outerR) outerR = ext;
    }
    return { outerR, anchors };
  }

  // Incremental placement: keep existing settled teams pinned and place ONLY newly added teams
  // into clear open slots; gently resolve local overlaps if a team expanded/grew.
  const adj = new Map<string, Map<string, number>>();
  for (const e of edges) {
    if (!e || e.from === e.to || !Number.isFinite(e.weight) || e.weight <= 0) continue;
    let ma = adj.get(e.from);
    if (!ma) {
      ma = new Map();
      adj.set(e.from, ma);
    }
    ma.set(e.to, (ma.get(e.to) ?? 0) + e.weight);
    let mb = adj.get(e.to);
    if (!mb) {
      mb = new Map();
      adj.set(e.to, mb);
    }
    mb.set(e.from, (mb.get(e.from) ?? 0) + e.weight);
  }

  interface IncCircle {
    id: string;
    x: number;
    y: number;
    r: number;
    minOriginR: number;
    pinned: boolean;
  }

  const placed: IncCircle[] = [];
  const placedById = new Map<string, IncCircle>();
  const newSlots: FilledDiscSlotSpec[] = [];
  let anyChanged = false;

  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    const r = Math.max(46, s.footprintR);
    const minOriginR = Math.max(centerClearance + r, s.minOriginR ?? 0);
    const prev = prevAnchors.get(s.id);
    if (prev) {
      const prevR = prevFootprints.get(s.id) ?? r;
      const collapsedChanged = (prevCollapsed.get(s.id) ?? false) !== (curCollapsed.get(s.id) ?? false);
      const grew = r - prevR > Math.max(24, prevR * 0.28);
      if (collapsedChanged || grew) anyChanged = true;
      const node: IncCircle = {
        id: s.id,
        x: prev.x,
        y: prev.y,
        r,
        minOriginR,
        pinned: !(collapsedChanged || grew),
      };
      placed.push(node);
      placedById.set(s.id, node);
    } else {
      newSlots.push(s);
    }
  }

  // Place newly added teams cleanly around existing settled teams
  if (newSlots.length > 0) {
    anyChanged = true;
    newSlots.sort(
      (a, b) =>
        Number(Boolean(a.killedOnly)) - Number(Boolean(b.killedOnly)) ||
        (b.activityWeight ?? 0) - (a.activityWeight ?? 0) ||
        a.id.localeCompare(b.id),
    );
    const numRays = 36;
    for (let i = 0; i < newSlots.length; i++) {
      const s = newSlots[i];
      const r = Math.max(46, s.footprintR);
      const minR = Math.max(centerClearance + r, s.minOriginR ?? 0);
      const goldenAngle = -Math.PI / 2 + (placed.length + i) * GOLDEN_ANGLE;

      const coopPeers: Array<{ p: IncCircle; w: number }> = [];
      let totalW = 0;
      const nbrs = adj.get(s.id);
      if (nbrs) {
        for (const [peerId, w] of nbrs.entries()) {
          const pp = placedById.get(peerId);
          if (pp) {
            coopPeers.push({ p: pp, w });
            totalW += w;
          }
        }
      }

      let prefAngle = goldenAngle;
      if (coopPeers.length > 0) {
        let sx = 0;
        let sy = 0;
        for (const cp of coopPeers) {
          const ang = Math.atan2(cp.p.y, cp.p.x);
          sx += Math.cos(ang) * cp.w;
          sy += Math.sin(ang) * cp.w;
        }
        if (Math.hypot(sx, sy) > 0.001) prefAngle = Math.atan2(sy, sx);
      }

      let bestCost = Infinity;
      let bestX = Math.cos(prefAngle) * minR;
      let bestY = Math.sin(prefAngle) * minR;
      for (let k = 0; k < numRays; k++) {
        const theta = prefAngle + (k / numRays) * Math.PI * 2;
        const ux = Math.cos(theta);
        const uy = Math.sin(theta);
        const rad = smallestValidRayRadius(ux, uy, r, minR, gap, placed);
        const cx = ux * rad;
        const cy = uy * rad;
        let cost = rad + r * 0.3;
        if (coopPeers.length > 0 && totalW > 0) {
          let wDist = 0;
          for (let c = 0; c < coopPeers.length; c++) {
            wDist += Math.hypot(cx - coopPeers[c].p.x, cy - coopPeers[c].p.y) * coopPeers[c].w;
          }
          cost += (wDist / totalW) * 0.42;
        }
        if (cost < bestCost) {
          bestCost = cost;
          bestX = cx;
          bestY = cy;
        }
      }

      const node: IncCircle = { id: s.id, x: bestX, y: bestY, r, minOriginR: minR, pinned: false };
      placed.push(node);
      placedById.set(s.id, node);
    }
  }

  // Only resolve actual overlaps involving newly added/expanded circles (leaving settled non-overlapping teams completely still!)
  if (anyChanged) {
    for (let pass = 0; pass < 14; pass++) {
      let moved = false;
      for (let i = 0; i < placed.length; i++) {
        const a = placed[i];
        for (let j = i + 1; j < placed.length; j++) {
          const b = placed[j];
          if (a.pinned && b.pinned) continue;
          const minSep = a.r + b.r + gap;
          let dx = b.x - a.x;
          if (dx >= minSep || dx <= -minSep) continue;
          let dy = b.y - a.y;
          if (dy >= minSep || dy <= -minSep) continue;
          const distSq = dx * dx + dy * dy;
          if (distSq < minSep * minSep - 0.5) {
            moved = true;
            let d = Math.sqrt(distSq);
            if (d < 0.001) {
              const a0 = ((i * 37 + j * 19) % 360) * 0.0174533;
              dx = Math.cos(a0);
              dy = Math.sin(a0);
              d = 1;
            }
            const overlap = minSep - d;
            const ux = dx / d;
            const uy = dy / d;
            const wa = a.pinned ? 0.18 : b.pinned ? 0.82 : 0.5;
            const wb = 1 - wa;
            a.x -= ux * overlap * wa;
            a.y -= uy * overlap * wa;
            b.x += ux * overlap * wb;
            b.y += uy * overlap * wb;
          }
        }
        if (!a.pinned) {
          const dist = Math.hypot(a.x, a.y);
          if (dist < a.minOriginR - 0.5) {
            moved = true;
            if (dist < 0.001) {
              const ang = -Math.PI / 2 + i * GOLDEN_ANGLE;
              a.x = Math.cos(ang) * a.minOriginR;
              a.y = Math.sin(ang) * a.minOriginR;
            } else {
              const scale = a.minOriginR / dist;
              a.x *= scale;
              a.y *= scale;
            }
          }
        }
      }
      if (!moved) break;
    }
  }

  let outerR = 0;
  for (let i = 0; i < placed.length; i++) {
    const p = placed[i];
    anchors.set(p.id, { x: p.x, y: p.y });
    const ext = Math.hypot(p.x, p.y) + p.r;
    if (ext > outerR) outerR = ext;
  }
  return { outerR, anchors };
}

function reconcileNodeGraphState(
  data: NeuralGraphInput,
  bodiesMap: Map<string, NeuralBody>,
  prevLayout?: PreviousGraphLayout | null,
): ReconciledNodeGraph {
  const namedTeams = data.teams.filter((t) => t.id !== '');
  const nodeByIdSpec = new Map<string, NeuralNodeSpec>();
  for (const n of data.nodes) nodeByIdSpec.set(n.id, n);

  // Aggregate per-team activity, live & killed member counts from nodes
  const teamNodeStats = new Map<
    string,
    { posts: number; steps: number; exchanges: number; active: number; killed: number; total: number }
  >();
  let unassignedCount = 0;
  let unassignedKilledCount = 0;
  for (const n of data.nodes) {
    if (n.tier === 'coordinator' || n.tier === 'overseer') continue;
    const killed = isKilledSpec(n);
    if (n.kind === 'actor' && !n.teamId) {
      unassignedCount += 1;
      if (killed) unassignedKilledCount += 1;
    }
    const tid = n.teamId || '';
    let st = teamNodeStats.get(tid);
    if (!st) {
      st = { posts: 0, steps: 0, exchanges: 0, active: 0, killed: 0, total: 0 };
      teamNodeStats.set(tid, st);
    }
    st.posts += Math.max(0, n.posts);
    st.steps += Math.max(0, n.steps);
    st.exchanges += Math.max(0, n.exchanges ?? 0);
    st.total += 1;
    if (killed) st.killed += 1;
    else if (n.presentAtStep) st.active += 1;
  }

  // Aggregate inter-team cooperation edges & Tier 1 directly talking pairs
  const teamCoopMap = new Map<string, TeamCoopPair>();
  const nodeExternalAngles = new Map<string, { sx: number; sy: number; w: number }>();
  const pairWeights = new Map<string, { u: string; v: string; weight: number; direct: number; viaGroup: number }>();
  const talkingPairs = new Map<string, number>();
  const intraEdgesByTeam = new Map<string, TeamIntraEdgeSeed[]>();
  let exchangeTotal = 0;

  for (const e of data.edges) {
    if (e.from === e.to) continue;
    const w = e.direct + e.viaGroup * 0.72 + e.viaAll * 0.14;
    if (w <= 0) continue;
    exchangeTotal += w;
    const [u, v] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
    const pKey = `${u}\0${v}`;
    const existingPair = pairWeights.get(pKey);
    if (existingPair) {
      existingPair.weight += w;
      existingPair.direct += e.direct;
      existingPair.viaGroup += e.viaGroup;
    } else {
      pairWeights.set(pKey, { u, v, weight: w, direct: e.direct, viaGroup: e.viaGroup });
    }

    const fromSpec = nodeByIdSpec.get(e.from);
    const toSpec = nodeByIdSpec.get(e.to);
    if (!fromSpec || !toSpec) continue;
    if (fromSpec.tier === 'coordinator' || toSpec.tier === 'coordinator') continue;
    if (fromSpec.tier === 'overseer' || toSpec.tier === 'overseer') continue;

    const ta = fromSpec.teamId || '';
    const tb = toSpec.teamId || '';
    const teamSz = ta ? (teamNodeStats.get(ta)?.total ?? 1) : 1;
    const directTalkW = e.direct + (teamSz <= 12 ? e.viaGroup * 0.55 : 0);
    if (directTalkW > 0) {
      talkingPairs.set(pKey, (talkingPairs.get(pKey) ?? 0) + directTalkW);
      if (ta !== '' && ta === tb) {
        let list = intraEdgesByTeam.get(ta);
        if (!list) {
          list = [];
          intraEdgesByTeam.set(ta, list);
        }
        list.push({ from: e.from, to: e.to, weight: directTalkW });
      }
    }

    if (ta !== tb) {
      const [t1, t2] = ta < tb ? [ta, tb] : [tb, ta];
      const tk = `${t1}\0${t2}`;
      const existingTeamCoop = teamCoopMap.get(tk);
      if (existingTeamCoop) existingTeamCoop.weight += w;
      else teamCoopMap.set(tk, { teamA: t1, teamB: t2, pairKey: tk, weight: w });
    }
  }

  const teamCoopPairs = Array.from(teamCoopMap.values());
  const teamCoopKeys = new Set(teamCoopMap.keys());
  const discEdges: FilledDiscEdgeSpec[] = teamCoopPairs.map((c) => ({
    from: c.teamA,
    to: c.teamB,
    weight: c.weight,
  }));

  // Pre-build reusable adjacency structures once per reconciliation (eliminates per-frame Map/Set allocation!)
  const talkAdj = new Map<string, Map<string, number>>();
  for (const [key, tw] of talkingPairs.entries()) {
    const sep = key.indexOf('\0');
    if (sep <= 0) continue;
    const u = key.slice(0, sep);
    const v = key.slice(sep + 1);
    let mu = talkAdj.get(u);
    if (!mu) {
      mu = new Map();
      talkAdj.set(u, mu);
    }
    mu.set(v, tw);
    let mv = talkAdj.get(v);
    if (!mv) {
      mv = new Map();
      talkAdj.set(v, mv);
    }
    mv.set(u, tw);
  }
  const teamCoopAdj = new Map<string, Set<string>>();
  for (const key of teamCoopKeys) {
    const sep = key.indexOf('\0');
    if (sep <= 0) continue;
    const t1 = key.slice(0, sep);
    const t2 = key.slice(sep + 1);
    let s1 = teamCoopAdj.get(t1);
    if (!s1) {
      s1 = new Set();
      teamCoopAdj.set(t1, s1);
    }
    s1.add(t2);
    let s2 = teamCoopAdj.get(t2);
    if (!s2) {
      s2 = new Set();
      teamCoopAdj.set(t2, s2);
    }
    s2.add(t1);
  }

  const DISC_GAP = 64;
  const CENTER_CLEARANCE = 128;
  const teamCollapsedMap = new Map<string, boolean>();

  // Determine whether any live teams exist so killed-only teams stay clear of the active center
  let hasAnyLiveTeam = false;
  for (const tm of namedTeams) {
    teamCollapsedMap.set(tm.id, tm.collapsed);
    const st = teamNodeStats.get(tm.id);
    const isLive =
      tm.workingCount > 0 ||
      tm.approvalCount > 0 ||
      tm.errorCount > 0 ||
      Boolean(st && st.active > 0);
    if (isLive) hasAnyLiveTeam = true;
  }
  if (unassignedCount > unassignedKilledCount) hasAnyLiveTeam = true;

  const discSlots: FilledDiscSlotSpec[] = namedTeams.map((tm) => {
    const st = teamNodeStats.get(tm.id);
    const renderedTotal = st ? Math.max(tm.memberCount, st.total) : tm.memberCount;
    const killedCount = st ? st.killed : 0;
    const isLive =
      tm.workingCount > 0 ||
      tm.approvalCount > 0 ||
      tm.errorCount > 0 ||
      Boolean(st && st.active > 0);
    const killedOnly = !isLive && (killedCount > 0 || (st ? st.total > 0 : tm.pastCount > 0));
    const liveActivity =
      tm.workingCount * 16 +
      tm.approvalCount * 14 +
      tm.errorCount * 8 +
      (st ? Math.min(24, st.active * 4.5) : 0) +
      (tm.targetedNow ? 14 : 0);
    const historyScore = st
      ? Math.log1p(st.posts + st.steps * 0.4 + st.exchanges * 1.5) * 3.5
      : 0;
    const footprintR = teamFootprintRadius(renderedTotal, tm.collapsed, killedCount);
    const activityWeight = killedOnly
      ? -200 + historyScore * 0.25 - (tm.collapsed ? 5 : 0)
      : 500 + liveActivity + historyScore - (tm.collapsed ? 5 : 0);
    return {
      id: tm.id,
      footprintR,
      activityWeight,
      killedOnly,
      minOriginR: killedOnly && hasAnyLiveTeam ? CENTER_CLEARANCE + 76 + footprintR : CENTER_CLEARANCE + footprintR,
    };
  });

  if (unassignedCount > 0) {
    teamCollapsedMap.set('', false);
    const st = teamNodeStats.get('');
    const historyScore = st ? Math.log1p(st.posts + st.steps * 0.4 + st.exchanges * 1.5) * 3.8 : 0;
    const killedOnly = unassignedKilledCount >= unassignedCount;
    const footprintR = teamFootprintRadius(unassignedCount, false, unassignedKilledCount);
    discSlots.push({
      id: '',
      footprintR,
      activityWeight: killedOnly ? -200 + historyScore * 0.25 : 500 + historyScore,
      killedOnly,
      minOriginR: killedOnly && hasAnyLiveTeam ? CENTER_CLEARANCE + 76 + footprintR : CENTER_CLEARANCE + footprintR,
    });
  }

  const hasPrevLayout = Boolean(prevLayout && prevLayout.teamAnchors.size > 0);
  const { outerR: discOuterR, anchors: teamAnchors } = hasPrevLayout
    ? placeIncrementalDiscAnchors(
        discSlots,
        discEdges,
        prevLayout!.teamAnchors,
        prevLayout!.teamFootprints,
        prevLayout!.teamCollapsed,
        teamCollapsedMap,
        DISC_GAP,
        CENTER_CLEARANCE,
      )
    : computeFilledDiscAnchors(discSlots, discEdges, {
        gap: DISC_GAP,
        centerClearance: CENTER_CLEARANCE,
        relaxIterations: 72,
      });

  const slotFootprintMap = new Map(discSlots.map((s) => [s.id, s.footprintR]));
  const onlyUnassigned = discSlots.length === 1 && discSlots[0].id === '';

  // Compute preferred cross-team cooperation direction for each node so collaborators face each other!
  for (const { u, v, weight } of pairWeights.values()) {
    const su = nodeByIdSpec.get(u);
    const sv = nodeByIdSpec.get(v);
    if (!su || !sv) continue;
    if (su.tier === 'coordinator' || sv.tier === 'coordinator') continue;
    const tu = su.teamId || '';
    const tv = sv.teamId || '';
    if (tu === tv) continue;
    const au = teamAnchors.get(tu);
    const av = teamAnchors.get(tv);
    if (!au || !av) continue;
    const dx = av.x - au.x;
    const dy = av.y - au.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) continue;
    const ux = dx / dist;
    const uy = dy / dist;

    let eu = nodeExternalAngles.get(u);
    if (!eu) {
      eu = { sx: 0, sy: 0, w: 0 };
      nodeExternalAngles.set(u, eu);
    }
    eu.sx += ux * weight;
    eu.sy += uy * weight;
    eu.w += weight;

    let ev = nodeExternalAngles.get(v);
    if (!ev) {
      ev = { sx: 0, sy: 0, w: 0 };
      nodeExternalAngles.set(v, ev);
    }
    ev.sx -= ux * weight;
    ev.sy -= uy * weight;
    ev.w += weight;
  }

  // Group non-coordinator/non-overseer actor members by team and compute/preserve local offsets
  const membersByTeam = new Map<string, NeuralNodeSpec[]>();
  for (const spec of data.nodes) {
    if (spec.kind !== 'actor' || spec.tier === 'coordinator' || spec.tier === 'overseer') continue;
    const tid = spec.teamId || '';
    let list = membersByTeam.get(tid);
    if (!list) {
      list = [];
      membersByTeam.set(tid, list);
    }
    list.push(spec);
  }

  const memberLocalOffsets = new Map<string, Point2D>();
  const teamMemberCountMap = new Map<string, number>();
  for (const [tid, list] of membersByTeam.entries()) {
    teamMemberCountMap.set(tid, list.length);
    const ta = teamAnchors.get(tid) ?? { x: 0, y: 0 };
    const wasCollapsed = prevLayout?.teamCollapsed.get(tid) === true;

    // Incremental fast path: preserve local offsets of settled members so new messages NEVER reshuffle a team!
    if (hasPrevLayout && !wasCollapsed && prevLayout!.memberLocalOffsets.size > 0) {
      const existingOffsets: Array<{ id: string; x: number; y: number; r: number }> = [];
      const newSpecs: NeuralNodeSpec[] = [];
      for (const spec of list) {
        const prevOff = prevLayout!.memberLocalOffsets.get(spec.id);
        if (prevOff) {
          memberLocalOffsets.set(spec.id, prevOff);
          existingOffsets.push({ id: spec.id, x: prevOff.x, y: prevOff.y, r: nodeRadiusFor(spec) });
        } else {
          newSpecs.push(spec);
        }
      }

      if (existingOffsets.length > 0) {
        // Place ONLY newly spawned members into clean open spots inside this team
        for (let ni = 0; ni < newSpecs.length; ni++) {
          const spec = newSpecs[ni];
          const r = nodeRadiusFor(spec);
          const pad = isKilledSpec(spec) ? 18 : 28;
          // Anchor near parent if inside the same team, else around centroid (0, 0)
          const parentOff = spec.parent ? memberLocalOffsets.get(spec.parent) : null;
          const ox = parentOff ? parentOff.x : 0;
          const oy = parentOff ? parentOff.y : 0;
          let placedPt: Point2D = { x: ox, y: oy };
          let found = false;
          const baseAng = stableHash01(spec.id) * Math.PI * 2;
          for (let ring = 0; ring < 8 && !found; ring++) {
            const rad = 36 + ring * 26;
            for (let k = 0; k < 16; k++) {
              const ang = baseAng + (k / 16) * Math.PI * 2;
              const cx = ox + Math.cos(ang) * rad;
              const cy = oy + Math.sin(ang) * rad;
              let ok = true;
              for (let eIdx = 0; eIdx < existingOffsets.length; eIdx++) {
                const ex = existingOffsets[eIdx];
                const req = r + ex.r + pad;
                const ddx = cx - ex.x;
                const ddy = cy - ex.y;
                if (ddx * ddx + ddy * ddy < req * req) {
                  ok = false;
                  break;
                }
              }
              if (ok) {
                placedPt = { x: cx, y: cy };
                found = true;
                break;
              }
            }
          }
          memberLocalOffsets.set(spec.id, placedPt);
          existingOffsets.push({ id: spec.id, x: placedPt.x, y: placedPt.y, r });
        }
        continue;
      }
    }

    const baseAngle = Math.hypot(ta.x, ta.y) > 1 ? Math.atan2(ta.y, ta.x) : -Math.PI / 2;
    const seedInputs: TeamMemberSeedInput[] = list.map((spec) => {
      const ext = nodeExternalAngles.get(spec.id);
      const preferredAngle =
        ext && Math.hypot(ext.sx, ext.sy) > 0.001 ? Math.atan2(ext.sy, ext.sx) : null;
      const isKilled = isKilledSpec(spec);
      const isActive =
        !isKilled &&
        (spec.status === 'working' ||
          spec.status === 'starting' ||
          spec.status === 'needs_approval' ||
          spec.isActiveSender ||
          spec.isActiveTarget);
      return {
        id: spec.id,
        isLead: spec.tier === 'sub_orchestrator',
        activity: spec.steps * 0.5 + spec.posts * 1.4 + (spec.exchanges ?? 0) * 1.2,
        preferredAngle,
        killed: isKilled,
        radius: nodeRadiusFor(spec),
        active: isActive,
      };
    });
    const offsets = computeTeamMemberOffsets(seedInputs, {
      aroundCoordinator: onlyUnassigned && tid === '',
      baseAngle,
      intraEdges: intraEdgesByTeam.get(tid),
    });

    // Center the asymmetric team cloud cleanly on its reserved disc slot while preserving inward-front / outward-crescent orientation
    let shiftX = 0;
    let shiftY = 0;
    if (!(onlyUnassigned && tid === '') && list.length > 2) {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const spec of list) {
        const pt = offsets.get(spec.id);
        if (!pt) continue;
        const r = nodeRadiusFor(spec);
        if (pt.x - r < minX) minX = pt.x - r;
        if (pt.x + r > maxX) maxX = pt.x + r;
        if (pt.y - r < minY) minY = pt.y - r;
        if (pt.y + r > maxY) maxY = pt.y + r;
      }
      if (Number.isFinite(minX) && Number.isFinite(maxX)) {
        shiftX = (minX + maxX) * 0.5;
        shiftY = (minY + maxY) * 0.5;
      }
    }

    for (const [id, pt] of offsets.entries()) {
      memberLocalOffsets.set(id, { x: pt.x - shiftX, y: pt.y - shiftY });
    }
  }

  let overseerIdx = 0;
  let newBodiesCount = 0;
  let maxAnchorShift = 0;
  const nextBodies: NeuralBody[] = [];
  const nextById = new Map<string, NeuralBody>();

  data.nodes.forEach((spec, idx) => {
    const tid = spec.teamId || '';
    const teamAnchor = teamAnchors.get(tid) ?? { x: 0, y: 0 };
    const teamFp = slotFootprintMap.get(tid) ?? 64;
    const sameTeamPad = isKilledSpec(spec) ? 17 : 31;

    let anchor: Point2D;
    if (spec.tier === 'coordinator') {
      anchor = { x: 0, y: 0 };
    } else if (spec.tier === 'overseer') {
      const existingOverseer = bodiesMap.get(spec.id);
      if (hasPrevLayout && existingOverseer) {
        anchor = { x: existingOverseer.anchorX, y: existingOverseer.anchorY };
      } else {
        const oRadius = Math.max(196, discOuterR + 68);
        const oAngle = -Math.PI * 0.24 + overseerIdx * 0.24;
        anchor = { x: Math.cos(oAngle) * oRadius, y: Math.sin(oAngle) * oRadius };
      }
      overseerIdx += 1;
    } else if (spec.kind === 'ghost' && spec.ghostMeta) {
      const proposerBody = bodiesMap.get(spec.ghostMeta.proposer);
      const base = proposerBody ? { x: proposerBody.x, y: proposerBody.y } : teamAnchor;
      const gAng = idx * GOLDEN_ANGLE;
      anchor = { x: base.x + Math.cos(gAng) * 62, y: base.y + Math.sin(gAng) * 62 };
    } else if (spec.kind === 'cluster') {
      anchor = teamAnchor;
    } else {
      const local = memberLocalOffsets.get(spec.id) ?? { x: 0, y: 0 };
      anchor = { x: teamAnchor.x + local.x, y: teamAnchor.y + local.y };
    }

    let body = bodiesMap.get(spec.id);
    const r = nodeRadiusFor(spec);

    if (!body) {
      newBodiesCount += 1;
      let spawnX = anchor.x;
      let spawnY = anchor.y;
      if (spec.kind === 'cluster' && spec.clusterMeta) {
        const prevMembers = Array.from(bodiesMap.values()).filter(
          (b) => b.spec.kind === 'actor' && b.spec.teamId === spec.clusterMeta!.teamId,
        );
        if (prevMembers.length > 0) {
          spawnX = prevMembers.reduce((s, b) => s + b.x, 0) / prevMembers.length;
          spawnY = prevMembers.reduce((s, b) => s + b.y, 0) / prevMembers.length;
        }
      } else if (spec.kind === 'actor' && spec.tier !== 'coordinator' && spec.tier !== 'overseer') {
        const clusterBody = spec.teamId ? bodiesMap.get('#' + spec.teamId) : null;
        const local = memberLocalOffsets.get(spec.id) ?? { x: 0, y: 0 };
        if (clusterBody) {
          spawnX = clusterBody.x + local.x * 0.72;
          spawnY = clusterBody.y + local.y * 0.72;
        }
      }

      body = {
        id: spec.id,
        x: spawnX,
        y: spawnY,
        vx: 0,
        vy: 0,
        r,
        anchorX: anchor.x,
        anchorY: anchor.y,
        teamAnchorX: teamAnchor.x,
        teamAnchorY: teamAnchor.y,
        teamFootprintR: teamFp,
        sameTeamPad,
        spec,
      };
      bodiesMap.set(spec.id, body);
    } else {
      const shift = Math.hypot(anchor.x - body.anchorX, anchor.y - body.anchorY);
      if (shift > maxAnchorShift) maxAnchorShift = shift;
      body.r = r;
      body.anchorX = anchor.x;
      body.anchorY = anchor.y;
      body.teamAnchorX = teamAnchor.x;
      body.teamAnchorY = teamAnchor.y;
      body.teamFootprintR = teamFp;
      body.sameTeamPad = sameTeamPad;
      body.spec = spec;
    }

    nextBodies.push(body);
    nextById.set(spec.id, body);
  });

  // Build soft Obsidian structural hierarchy springs — ZERO pulling tether from killed agents to @coordinator!
  const springs: NeuralSpring[] = [];
  for (const b of nextBodies) {
    if (b.spec.tier === 'coordinator') continue;
    const parentId = b.spec.parent ?? 'coordinator';
    const parentBody = nextById.get(parentId) ?? nextById.get('coordinator');
    if (!parentBody || parentBody === b) continue;

    // Detach killed agents and killed-only team orbs from @coordinator so they never clutter the center
    if (parentBody.spec.tier === 'coordinator' && isKilledSpec(b.spec)) {
      continue;
    }

    const rawAnchorDist = Math.hypot(b.anchorX - parentBody.anchorX, b.anchorY - parentBody.anchorY);

    if (b.spec.kind === 'ghost') {
      springs.push({ a: parentBody, b, rest: 62, k: 0.022, kind: 'ghost' });
    } else if (b.spec.tier === 'deep_worker') {
      const satRest = parentBody.r + b.r + (isKilledSpec(b.spec) ? 13 : 20);
      springs.push({ a: parentBody, b, rest: satRest, k: 0.022, kind: 'hierarchy' });
    } else if (b.spec.tier === 'overseer') {
      springs.push({ a: parentBody, b, rest: Math.max(168, rawAnchorDist * 0.96), k: 0.0085, kind: 'overseer' });
    } else if (b.spec.kind === 'cluster' || b.spec.tier === 'sub_orchestrator') {
      springs.push({ a: parentBody, b, rest: Math.max(118, rawAnchorDist), k: 0.0038, kind: 'hierarchy' });
    } else if (parentBody.spec.tier === 'coordinator') {
      springs.push({
        a: parentBody,
        b,
        rest: Math.max(118, rawAnchorDist),
        k: 0.0026,
        kind: 'hierarchy',
      });
    } else {
      const teamSize = teamMemberCountMap.get(b.spec.teamId || '') ?? 1;
      const minLocalRest = parentBody.r + b.r + (isKilledSpec(b.spec) ? 17 : 28);
      const adaptiveK = Math.max(0.0022, Math.min(0.0062, 0.0076 / Math.sqrt(Math.max(1, teamSize / 4))));
      springs.push({
        a: parentBody,
        b,
        rest: Math.max(minLocalRest, rawAnchorDist),
        k: adaptiveK,
        kind: 'hierarchy',
      });
    }
  }

  // Build Obsidian-soft cooperation springs that ramp up nonlinearly to cluster hard on heavy connections!
  const messageSprings: NeuralSpring[] = [];
  let activeSpringWeightTotal = 0;
  for (const { u, v, weight, direct } of pairWeights.values()) {
    const a = nextById.get(u);
    const b = nextById.get(v);
    if (!a || !b) continue;
    const baseK = messagePullStrength(weight);
    if (baseK <= 0) continue;
    const sameTeam = a.spec.teamId !== '' && a.spec.teamId === b.spec.teamId;
    const involvesCoord = a.spec.tier === 'coordinator' || b.spec.tier === 'coordinator';
    const aKilled = isKilledSpec(a.spec);
    const bKilled = isKilledSpec(b.spec);
    const bothKilled = aKilled && bKilled;

    if (sameTeam) {
      const talkW = talkingPairs.get(`${u}\0${v}`) ?? 0;
      const effW = talkW > 0 ? talkW : weight * 0.5;
      const norm = Math.min(1, Math.log1p(effW) / Math.log1p(32));
      const tightGap = bothKilled
        ? Math.max(9.5, 16.5 - norm * 7)
        : Math.max(13, 25 - norm * 12);
      const rest = a.r + b.r + tightGap;
      const k =
        direct > 0
          ? Math.min(0.048, 0.0035 + 0.0445 * Math.pow(norm, 1.55))
          : Math.min(0.022, baseK * 1.15);
      messageSprings.push({ a, b, rest, k, kind: 'message', weight: effW });
      activeSpringWeightTotal += effW;
    } else if (involvesCoord) {
      const other = a.spec.tier === 'coordinator' ? b : a;
      // Zero pulling connection from killed agents to @coordinator!
      if (isKilledSpec(other.spec)) continue;
      const teamDist = Math.hypot(other.teamAnchorX, other.teamAnchorY);
      const rest = Math.max(a.r + b.r + 115, teamDist > 20 ? teamDist * 0.9 : 160);
      messageSprings.push({ a, b, rest, k: baseK * 0.16, kind: 'message', weight });
      activeSpringWeightTotal += weight;
    } else {
      const norm = Math.min(1, Math.log1p(weight) / Math.log1p(36));
      const rest = Math.max(a.r + b.r + 44, 110 - norm * 44);
      const k = Math.min(0.036, baseK * 1.65);
      messageSprings.push({ a, b, rest, k, kind: 'message', weight });
      activeSpringWeightTotal += weight;
    }
  }

  return {
    activeBodies: nextBodies,
    activeBodyById: nextById,
    springs,
    messageSprings,
    talkingPairs,
    talkAdj,
    teamCoopPairs,
    teamCoopKeys,
    teamCoopAdj,
    teamAnchors,
    slotFootprintMap,
    teamCollapsedMap,
    memberLocalOffsets,
    discOuterR,
    exchangeTotal,
    activeSpringWeightTotal,
    newBodiesCount,
    maxAnchorShift,
  };
}

function stepNodePhysicsBodies(
  bodies: NeuralBody[],
  springs: NeuralSpring[],
  messageSprings: NeuralSpring[],
  talkingPairs: Map<string, number>,
  teamCoopPairs: TeamCoopPair[],
  teamCoopKeys: Set<string>,
  draggedBody: NeuralBody | null = null,
  precomputed?: {
    talkAdj?: Map<string, Map<string, number>>;
    teamCoopAdj?: Map<string, Set<string>>;
    spatial?: SpatialHashWorkspace;
  },
): { hulls: TeamHullInfo[]; liveOuterR: number; maxV: number } {
  const count = bodies.length;
  if (count === 0) return { hulls: [], liveOuterR: 0, maxV: 0 };

  // 1. Gentle Obsidian anchor gravity + live-only subtle center gravity (killed agents never pulled to center!)
  let hasLiveNonCoord = false;
  let maxNodeR = 16;
  for (let i = 0; i < count; i++) {
    const b = bodies[i];
    if (b.r > maxNodeR) maxNodeR = b.r;
    const isKilled = isKilledSpec(b.spec);
    if (!isKilled && b.spec.tier !== 'coordinator' && b.spec.tier !== 'overseer') {
      hasLiveNonCoord = true;
    }
    if (draggedBody === b) continue;
    const pull =
      b.spec.tier === 'coordinator'
        ? 0.1
        : b.spec.tier === 'overseer'
          ? isKilled
            ? 0.0028
            : 0.0075
          : b.spec.kind === 'cluster' || b.spec.tier === 'sub_orchestrator'
            ? isKilled
              ? 0.002
              : 0.0048
            : b.spec.kind === 'ghost'
              ? 0.0065
              : isKilled
                ? 0.0014
                : 0.0024;
    b.vx += (b.anchorX - b.x) * pull;
    b.vy += (b.anchorY - b.y) * pull;

    if (!isKilled && b.spec.tier !== 'coordinator' && b.spec.tier !== 'overseer') {
      const originDistSq = b.x * b.x + b.y * b.y;
      if (originDistSq > 25600) {
        b.vx -= b.x * 0.00018;
        b.vy -= b.y * 0.00018;
      }
    }
  }

  // 2. Softened Obsidian hierarchy spring stretch
  for (let i = 0; i < springs.length; i++) {
    const sp = springs[i];
    const dx = sp.b.x - sp.a.x;
    const dy = sp.b.y - sp.a.y;
    const d = Math.max(1, Math.hypot(dx, dy));
    const f = Math.max(-0.95, Math.min(0.95, (d - sp.rest) * sp.k));
    const invD = 1 / d;
    const fx = dx * invD * f;
    const fy = dy * invD * f;
    if (draggedBody !== sp.a && sp.a.spec.tier !== 'coordinator') {
      sp.a.vx += fx * 0.45;
      sp.a.vy += fy * 0.45;
    }
    if (draggedBody !== sp.b) {
      sp.b.vx -= fx;
      sp.b.vy -= fy;
    }
  }

  // 2b. Cooperation springs (weight-scaled force cap: light 1-2 msg pings stay whisper-soft even across long distances,
  // while heavy 15-40+ msg collaborations still cluster tightly!)
  for (let i = 0; i < messageSprings.length; i++) {
    const sp = messageSprings[i];
    const dx = sp.b.x - sp.a.x;
    const dy = sp.b.y - sp.a.y;
    const distSq = dx * dx + dy * dy;
    if (distSq <= sp.rest * sp.rest) continue;
    const d = Math.sqrt(distSq);
    const w = sp.weight ?? 1;
    const wNorm = Math.min(1, Math.log1p(Math.max(0, w)) / Math.log1p(36));
    const maxF = 0.1 + 2.35 * Math.pow(wNorm, 1.85);
    const f = Math.min(maxF, (d - sp.rest) * sp.k);
    const invD = 1 / d;
    const fx = dx * invD * f;
    const fy = dy * invD * f;
    if (draggedBody !== sp.a && sp.a.spec.tier !== 'coordinator') {
      sp.a.vx += fx;
      sp.a.vy += fy;
    }
    if (draggedBody !== sp.b && sp.b.spec.tier !== 'coordinator') {
      sp.b.vx -= fx;
      sp.b.vy -= fy;
    }
  }

  // Reuse precomputed adjacency lookups (or build on demand for direct callers)
  let talkAdj = precomputed?.talkAdj;
  if (!talkAdj) {
    talkAdj = new Map<string, Map<string, number>>();
    for (const [key, tw] of talkingPairs.entries()) {
      const sep = key.indexOf('\0');
      if (sep <= 0) continue;
      const u = key.slice(0, sep);
      const v = key.slice(sep + 1);
      let mu = talkAdj.get(u);
      if (!mu) {
        mu = new Map();
        talkAdj.set(u, mu);
      }
      mu.set(v, tw);
      let mv = talkAdj.get(v);
      if (!mv) {
        mv = new Map();
        talkAdj.set(v, mv);
      }
      mv.set(u, tw);
    }
  }

  let teamCoopAdj = precomputed?.teamCoopAdj;
  if (!teamCoopAdj) {
    teamCoopAdj = new Map<string, Set<string>>();
    for (const key of teamCoopKeys) {
      const sep = key.indexOf('\0');
      if (sep <= 0) continue;
      const t1 = key.slice(0, sep);
      const t2 = key.slice(sep + 1);
      let s1 = teamCoopAdj.get(t1);
      if (!s1) {
        s1 = new Set();
        teamCoopAdj.set(t1, s1);
      }
      s1.add(t2);
      let s2 = teamCoopAdj.get(t2);
      if (!s2) {
        s2 = new Set();
        teamCoopAdj.set(t2, s2);
      }
      s2.add(t1);
    }
  }

  // 3. O(N) Spatial-Hash 3-Tier pairwise node repulsion (Tier 1 talking < Tier 2 same-team < Tier 3 cross-team)
  const MAX_CROSS_PAD = 76;
  const cellSize = Math.max(96, maxNodeR * 2 + MAX_CROSS_PAD + 4);
  const invCell = 1 / cellSize;

  const spatial = precomputed?.spatial ?? createSpatialHashWorkspace();
  if (spatial.next.length < count) {
    spatial.next = new Int32Array(count);
    spatial.cellX = new Int32Array(count);
    spatial.cellY = new Int32Array(count);
  }
  const cellHead = spatial.head;
  const cellNext = spatial.next;
  const bodyCX = spatial.cellX;
  const bodyCY = spatial.cellY;
  cellHead.clear();

  for (let i = 0; i < count; i++) {
    const b = bodies[i];
    const cx = Math.max(-32760, Math.min(32760, Math.floor(b.x * invCell)));
    const cy = Math.max(-32760, Math.min(32760, Math.floor(b.y * invCell)));
    bodyCX[i] = cx;
    bodyCY[i] = cy;
    const key = (cx + 32768) * 65536 + (cy + 32768);
    cellNext[i] = cellHead.get(key) ?? -1;
    cellHead.set(key, i);
  }

  for (let i = 0; i < count; i++) {
    const a = bodies[i];
    const aTid = a.spec.teamId;
    const aKilled = isKilledSpec(a.spec);
    const aCanMove = draggedBody !== a && a.spec.tier !== 'coordinator';
    const aTalks = talkAdj.get(a.id);
    const aCoopTeams = aTid ? teamCoopAdj.get(aTid) : undefined;
    const aIsCoord = a.spec.tier === 'coordinator';
    const baseCX = bodyCX[i];
    const baseCY = bodyCY[i];

    for (let oy = -1; oy <= 1; oy++) {
      const ny = baseCY + oy;
      for (let ox = -1; ox <= 1; ox++) {
        const nKey = (baseCX + ox + 32768) * 65536 + (ny + 32768);
        let j = cellHead.get(nKey);
        if (j === undefined) continue;
        while (j !== -1) {
          if (j > i) {
            const b = bodies[j];
            let dx = b.x - a.x;
            let dy = b.y - a.y;
            const distSq = dx * dx + dy * dy;

            const maxMinD = a.r + b.r + MAX_CROSS_PAD;
            if (distSq < maxMinD * maxMinD) {
              const bTid = b.spec.teamId;
              const sameTeam = aTid !== '' && aTid === bTid;
              const bKilled = isKilledSpec(b.spec);
              const talkW = aTalks !== undefined ? aTalks.get(b.id) ?? 0 : 0;
              const talks = talkW > 0;

              let pad: number;
              let innerPad: number;
              const isDeepPair =
                (a.spec.tier === 'deep_worker' && a.spec.parent === b.id) ||
                (b.spec.tier === 'deep_worker' && b.spec.parent === a.id) ||
                (a.spec.tier === 'deep_worker' &&
                  b.spec.tier === 'deep_worker' &&
                  a.spec.parent &&
                  a.spec.parent === b.spec.parent);
              if (isDeepPair) {
                pad = aKilled && bKilled ? 8 : 11;
                innerPad = aKilled && bKilled ? 5.5 : 8;
              } else if (sameTeam) {
                if (talks) {
                  // Tier 1: directly talking teammates snuggle closer with stronger conversation volume
                  const tightBonus = talkW >= 8 ? 2 : 0;
                  pad = aKilled && bKilled ? 10.5 - tightBonus * 0.5 : aKilled || bKilled ? 14 - tightBonus * 0.5 : 16.5 - tightBonus;
                  innerPad = Math.max(7.5, pad - 4);
                } else {
                  // Tier 2: same-team non-talking teammates get clean breathing room
                  pad = aKilled && bKilled ? 17 : aKilled || bKilled ? 24 : 31;
                  innerPad = aKilled && bKilled ? 13 : aKilled || bKilled ? 19 : 25;
                }
              } else if (talks && !aIsCoord && b.spec.tier !== 'coordinator') {
                // Cross-team directly cooperating peers pull close across the inter-team bridge channel
                pad = 40;
                innerPad = 29;
              } else {
                // Tier 3: airy separation between different teams (~2.2-2.6x intra-team gap)
                const coopTeams = aCoopTeams !== undefined && bTid !== '' && aCoopTeams.has(bTid);
                pad = coopTeams ? 64 : MAX_CROSS_PAD;
                innerPad = coopTeams ? 50 : 60;
              }

              const minD = a.r + b.r + pad;
              if (distSq < minD * minD) {
                let d: number;
                if (distSq < 0.25) {
                  const a0 = ((i * 31 + j * 17) % 360) * 0.0174533;
                  dx = Math.cos(a0) * 0.5;
                  dy = Math.sin(a0) * 0.5;
                  d = 0.5;
                } else {
                  d = Math.sqrt(distSq);
                }

                const overlap = (minD - d) / minD;
                let push = overlap * (sameTeam ? 1.85 : 2.15);
                const innerD = a.r + b.r + innerPad;
                if (d < innerD) {
                  push += ((innerD - d) / innerD) * 3.4;
                }
                const invD = 1 / d;
                const px = dx * invD * push;
                const py = dy * invD * push;
                if (aCanMove) {
                  a.vx -= px;
                  a.vy -= py;
                }
                if (draggedBody !== b && b.spec.tier !== 'coordinator') {
                  b.vx += px;
                  b.vy += py;
                }
              }
            }
          }
          j = cellNext[j];
        }
      }
    }
  }

  // 4. Soft team cohesion, inter-team cooperation pull & crisp channel separation
  const teamGroups = new Map<string, NeuralBody[]>();
  for (let i = 0; i < count; i++) {
    const b = bodies[i];
    if (b.spec.kind === 'cluster') {
      teamGroups.set(b.spec.teamId, [b]);
    } else if (b.spec.kind === 'actor' && b.spec.teamId) {
      let list = teamGroups.get(b.spec.teamId);
      if (!list) {
        list = [];
        teamGroups.set(b.spec.teamId, list);
      }
      list.push(b);
    } else if (
      b.spec.kind === 'actor' &&
      !b.spec.teamId &&
      b.spec.tier !== 'coordinator' &&
      b.spec.tier !== 'overseer' &&
      isKilledSpec(b.spec) &&
      draggedBody !== b
    ) {
      // Keep unassigned killed agents outside @coordinator's central clearing
      const minDist = hasLiveNonCoord ? 180 : 124;
      const dSq = b.x * b.x + b.y * b.y;
      if (dSq < minDist * minDist) {
        const d = Math.sqrt(dSq);
        const nx = d > 0.5 ? b.x / d : Math.cos(i * GOLDEN_ANGLE);
        const ny = d > 0.5 ? b.y / d : Math.sin(i * GOLDEN_ANGLE);
        const push = ((minDist - d) / minDist) * 0.85;
        b.vx += nx * push;
        b.vy += ny * push;
      }
    }
  }

  const hulls: TeamHullInfo[] = [];
  const hullByTeamId = new Map<string, TeamHullInfo>();
  const hullAllKilled = new Map<string, boolean>();
  let liveOuterR = 0;
  let hasLiveHull = false;

  for (const [teamId, members] of teamGroups.entries()) {
    let cx = 0;
    let cy = 0;
    let allKilled = true;
    for (let i = 0; i < members.length; i++) {
      cx += members[i].x;
      cy += members[i].y;
      if (!isKilledSpec(members[i].spec)) allKilled = false;
    }
    cx /= members.length;
    cy /= members.length;
    if (!allKilled) hasLiveHull = true;
    hullAllKilled.set(teamId, allKilled);

    const isCluster = members[0].spec.kind === 'cluster';
    let visualR = isCluster ? members[0].r + 24 : 44;
    let sumDistSq = 0;

    if (!isCluster) {
      const leashR = Math.max(members[0].teamFootprintR * 1.15, 84);
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        const dx = m.x - cx;
        const dy = m.y - cy;
        const dm = Math.hypot(dx, dy);
        sumDistSq += dm * dm;
        const vr = dm + m.r + 22;
        if (vr > visualR) visualR = vr;

        // Soft boundary leash keeps each team cohesive while letting cross-team peers lean to the rim
        if (members.length > 1 && dm > leashR && draggedBody !== m) {
          const pull = Math.min(0.95, (dm - leashR) * 0.0075);
          const invDm = 1 / dm;
          m.vx -= dx * invDm * pull;
          m.vy -= dy * invDm * pull;
        }
      }
    }

    const rmsR = Math.sqrt(sumDistSq / Math.max(1, members.length));
    const coreR = isCluster
      ? members[0].r + 24
      : Math.min(visualR, Math.max(members[0].teamFootprintR * 0.88, rmsR * 1.36 + 24));

    const info: TeamHullInfo = { teamId, members, cx, cy, r: coreR, visualR };
    hulls.push(info);
    hullByTeamId.set(teamId, info);
    const outerExt = Math.hypot(cx, cy) + visualR;
    if (outerExt > liveOuterR) liveOuterR = outerExt;
  }

  // 4b. Inter-team cooperation attraction: soft for casual mentions, pulls heavily collaborating teams adjacent!
  for (let i = 0; i < teamCoopPairs.length; i++) {
    const coop = teamCoopPairs[i];
    const ha = hullByTeamId.get(coop.teamA);
    const hb = hullByTeamId.get(coop.teamB);
    if (!ha || !hb) continue;
    const dx = hb.cx - ha.cx;
    const dy = hb.cy - ha.cy;
    const idealDist = ha.r + hb.r + 52;
    const distSq = dx * dx + dy * dy;
    if (distSq <= idealDist * idealDist) continue;
    const d = Math.sqrt(distSq);
    const norm = Math.min(1, Math.log1p(coop.weight) / Math.log1p(38));
    const kTeam = 0.00045 + 0.0052 * Math.pow(norm, 1.5);
    const maxTeamPull = 0.06 + 0.62 * Math.pow(norm, 1.8);
    const pull = Math.min(maxTeamPull, (d - idealDist) * kTeam);
    const invD = 1 / d;
    const px = dx * invD * pull;
    const py = dy * invD * pull;
    for (let m = 0; m < ha.members.length; m++) {
      if (draggedBody !== ha.members[m]) {
        ha.members[m].vx += px;
        ha.members[m].vy += py;
      }
    }
    for (let m = 0; m < hb.members.length; m++) {
      if (draggedBody !== hb.members[m]) {
        hb.members[m].vx -= px;
        hb.members[m].vy -= py;
      }
    }
  }

  // 4c. Coordinator clearance (extra wide for killed-only teams!) & airy inter-team channel separation
  for (let i = 0; i < hulls.length; i++) {
    const ha = hulls[i];
    const aAllKilled = hullAllKilled.get(ha.teamId) === true;
    const distCoordSq = ha.cx * ha.cx + ha.cy * ha.cy;
    const minCoordDist = ha.r + (aAllKilled && hasLiveHull ? 164 : 96);
    if (distCoordSq < minCoordDist * minCoordDist) {
      const distCoord = Math.sqrt(distCoordSq);
      const nx = distCoord > 0.5 ? ha.cx / distCoord : 1;
      const ny = distCoord > 0.5 ? ha.cy / distCoord : 0;
      const push = ((minCoordDist - distCoord) / minCoordDist) * 0.88;
      for (let m = 0; m < ha.members.length; m++) {
        if (draggedBody === ha.members[m]) continue;
        ha.members[m].vx += nx * push;
        ha.members[m].vy += ny * push;
      }
    }

    for (let j = i + 1; j < hulls.length; j++) {
      const hb = hulls[j];
      const pairKey = ha.teamId < hb.teamId ? `${ha.teamId}\0${hb.teamId}` : `${hb.teamId}\0${ha.teamId}`;
      const cooperating = teamCoopKeys.has(pairKey);
      const minD = ha.r + hb.r + (cooperating ? 48 : 66);
      let dx = hb.cx - ha.cx;
      if (dx >= minD || dx <= -minD) continue;
      let dy = hb.cy - ha.cy;
      if (dy >= minD || dy <= -minD) continue;
      const distSq = dx * dx + dy * dy;
      if (distSq >= minD * minD) continue;

      let d: number;
      if (distSq < 0.25) {
        dx = 1;
        dy = 0.5;
        d = Math.hypot(dx, dy);
      } else {
        d = Math.sqrt(distSq);
      }
      const push = Math.min(0.95, ((minD - d) / minD) * (cooperating ? 0.62 : 0.88));
      const invD = 1 / d;
      const px = dx * invD * push;
      const py = dy * invD * push;
      for (let m = 0; m < ha.members.length; m++) {
        if (draggedBody === ha.members[m]) continue;
        ha.members[m].vx -= px;
        ha.members[m].vy -= py;
      }
      for (let m = 0; m < hb.members.length; m++) {
        if (draggedBody === hb.members[m]) continue;
        hb.members[m].vx += px;
        hb.members[m].vy += py;
      }
    }
  }

  // 5. Integrate node bodies with viscous Obsidian damping and smooth speed cap
  let maxV = 0;
  for (let i = 0; i < count; i++) {
    const b = bodies[i];
    if (draggedBody === b) continue;
    b.vx *= 0.74;
    b.vy *= 0.74;
    const speedSq = b.vx * b.vx + b.vy * b.vy;
    let speed = 0;
    if (speedSq > 0) {
      speed = Math.sqrt(speedSq);
      if (speed > MAX_VELOCITY) {
        const scale = MAX_VELOCITY / speed;
        b.vx *= scale;
        b.vy *= scale;
        speed = MAX_VELOCITY;
      }
    }
    b.x += b.vx;
    b.y += b.vy;
    if (speed > maxV) maxV = speed;
    if (b.spec.tier !== 'coordinator') {
      const ext = Math.hypot(b.x, b.y) + b.r + 24;
      if (ext > liveOuterR) liveOuterR = ext;
    }
  }

  return { hulls, liveOuterR, maxV };
}

export interface SimulatedSpringSummary {
  from: string;
  to: string;
  kind: NeuralSpring['kind'];
  k: number;
  rest: number;
}

export interface SimulatedGraphResult {
  bodies: Map<string, SimulatedBodyState>;
  teamAnchors: Map<string, Point2D>;
  discOuterR: number;
  liveOuterR: number;
  springs: SimulatedSpringSummary[];
  messageSprings: SimulatedSpringSummary[];
  maxAnchorShift: number;
}

/**
 * Headless deterministic layout + physics runner using the exact same reconciliation and physics
 * engine as NeuralForceGraph (used for unit tests & layout verification).
 */
export function simulateNeuralGraph(
  data: NeuralGraphInput,
  steps = 72,
): SimulatedGraphResult {
  const bodiesMap = new Map<string, NeuralBody>();
  const spatial = createSpatialHashWorkspace();
  const state = reconcileNodeGraphState(data, bodiesMap);
  let liveOuterR = state.discOuterR;
  for (let i = 0; i < steps; i++) {
    const res = stepNodePhysicsBodies(
      state.activeBodies,
      state.springs,
      state.messageSprings,
      state.talkingPairs,
      state.teamCoopPairs,
      state.teamCoopKeys,
      null,
      { talkAdj: state.talkAdj, teamCoopAdj: state.teamCoopAdj, spatial },
    );
    liveOuterR = res.liveOuterR;
  }
  const bodies = new Map<string, SimulatedBodyState>();
  for (const b of state.activeBodies) {
    bodies.set(b.id, {
      id: b.id,
      x: b.x,
      y: b.y,
      r: b.r,
      anchorX: b.anchorX,
      anchorY: b.anchorY,
      teamId: b.spec.teamId,
      killed: isKilledSpec(b.spec),
    });
  }
  return {
    bodies,
    teamAnchors: state.teamAnchors,
    discOuterR: state.discOuterR,
    liveOuterR,
    springs: state.springs.map((s) => ({ from: s.a.id, to: s.b.id, kind: s.kind, k: s.k, rest: s.rest })),
    messageSprings: state.messageSprings.map((s) => ({ from: s.a.id, to: s.b.id, kind: s.kind, k: s.k, rest: s.rest })),
    maxAnchorShift: state.maxAnchorShift,
  };
}

/**
 * Simulates an initial swarm settling followed by one or more incremental live updates
 * (e.g. new board messages arriving), returning per-step displacement diagnostics.
 */
export function simulateNeuralGraphIncremental(
  initialData: NeuralGraphInput,
  updatedData: NeuralGraphInput,
  initialSteps = 72,
  updateSteps = 30,
): {
  before: SimulatedGraphResult;
  after: SimulatedGraphResult;
  maxBodyDisplacement: number;
  medianBodyDisplacement: number;
  maxTeamAnchorShift: number;
} {
  const bodiesMap = new Map<string, NeuralBody>();
  const spatial = createSpatialHashWorkspace();
  const s1 = reconcileNodeGraphState(initialData, bodiesMap);
  let liveOuterR1 = s1.discOuterR;
  for (let i = 0; i < initialSteps; i++) {
    const res = stepNodePhysicsBodies(
      s1.activeBodies,
      s1.springs,
      s1.messageSprings,
      s1.talkingPairs,
      s1.teamCoopPairs,
      s1.teamCoopKeys,
      null,
      { talkAdj: s1.talkAdj, teamCoopAdj: s1.teamCoopAdj, spatial },
    );
    liveOuterR1 = res.liveOuterR;
  }

  const snapshotBodies = (list: NeuralBody[]): Map<string, SimulatedBodyState> => {
    const out = new Map<string, SimulatedBodyState>();
    for (const b of list) {
      out.set(b.id, {
        id: b.id,
        x: b.x,
        y: b.y,
        r: b.r,
        anchorX: b.anchorX,
        anchorY: b.anchorY,
        teamId: b.spec.teamId,
        killed: isKilledSpec(b.spec),
      });
    }
    return out;
  };

  const beforeBodies = snapshotBodies(s1.activeBodies);
  const before: SimulatedGraphResult = {
    bodies: beforeBodies,
    teamAnchors: new Map(s1.teamAnchors),
    discOuterR: s1.discOuterR,
    liveOuterR: liveOuterR1,
    springs: s1.springs.map((s) => ({ from: s.a.id, to: s.b.id, kind: s.kind, k: s.k, rest: s.rest })),
    messageSprings: s1.messageSprings.map((s) => ({ from: s.a.id, to: s.b.id, kind: s.kind, k: s.k, rest: s.rest })),
    maxAnchorShift: s1.maxAnchorShift,
  };

  const prevLayout: PreviousGraphLayout = {
    teamAnchors: s1.teamAnchors,
    teamFootprints: s1.slotFootprintMap,
    teamCollapsed: s1.teamCollapsedMap,
    memberLocalOffsets: s1.memberLocalOffsets,
  };
  const s2 = reconcileNodeGraphState(updatedData, bodiesMap, prevLayout);
  let liveOuterR2 = s2.discOuterR;
  for (let i = 0; i < updateSteps; i++) {
    const res = stepNodePhysicsBodies(
      s2.activeBodies,
      s2.springs,
      s2.messageSprings,
      s2.talkingPairs,
      s2.teamCoopPairs,
      s2.teamCoopKeys,
      null,
      { talkAdj: s2.talkAdj, teamCoopAdj: s2.teamCoopAdj, spatial },
    );
    liveOuterR2 = res.liveOuterR;
  }

  const afterBodies = snapshotBodies(s2.activeBodies);
  const displacements: number[] = [];
  let maxBodyDisplacement = 0;
  for (const [id, bBefore] of beforeBodies.entries()) {
    const bAfter = afterBodies.get(id);
    if (!bAfter) continue;
    const d = Math.hypot(bAfter.x - bBefore.x, bAfter.y - bBefore.y);
    displacements.push(d);
    if (d > maxBodyDisplacement) maxBodyDisplacement = d;
  }
  const medianBodyDisplacement = medianOf(displacements) ?? 0;

  let maxTeamAnchorShift = 0;
  for (const [tid, aBefore] of before.teamAnchors.entries()) {
    const aAfter = s2.teamAnchors.get(tid);
    if (!aAfter) continue;
    const d = Math.hypot(aAfter.x - aBefore.x, aAfter.y - aBefore.y);
    if (d > maxTeamAnchorShift) maxTeamAnchorShift = d;
  }

  const after: SimulatedGraphResult = {
    bodies: afterBodies,
    teamAnchors: s2.teamAnchors,
    discOuterR: s2.discOuterR,
    liveOuterR: liveOuterR2,
    springs: s2.springs.map((s) => ({ from: s.a.id, to: s.b.id, kind: s.kind, k: s.k, rest: s.rest })),
    messageSprings: s2.messageSprings.map((s) => ({ from: s.a.id, to: s.b.id, kind: s.kind, k: s.k, rest: s.rest })),
    maxAnchorShift: s2.maxAnchorShift,
  };

  return { before, after, maxBodyDisplacement, medianBodyDisplacement, maxTeamAnchorShift };
}

// ============================================================================
// Neural Force Cluster Engine
// ============================================================================

export class NeuralForceGraph {
  private readonly stageEl: HTMLElement;
  private readonly canvasEl: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly cb: NeuralGraphCallbacks;

  private data: NeuralGraphInput | null = null;
  private lastSwarmId: string | null = null;
  private bodiesMap = new Map<string, NeuralBody>();
  private activeBodies: NeuralBody[] = [];
  private activeBodyById = new Map<string, NeuralBody>();
  private tasksMap = new Map<string, TaskBody>();
  private activeTasks: TaskBody[] = [];
  private activeTaskById = new Map<string, TaskBody>();
  private springs: NeuralSpring[] = [];
  private messageSprings: NeuralSpring[] = [];
  private talkingPairs = new Map<string, number>();
  private talkAdj = new Map<string, Map<string, number>>();
  private teamCoopPairs: TeamCoopPair[] = [];
  private teamCoopKeys = new Set<string>();
  private teamCoopAdj = new Map<string, Set<string>>();
  private spatial = createSpatialHashWorkspace();
  private prevLayout: PreviousGraphLayout | null = null;
  private lastTeamAnchors = new Map<string, Point2D>();
  private discOuterR = 0;
  private lastExchangeTotal = 0;
  private lastActiveSpringWeightTotal = 0;
  private teamHeaderHits: TeamHeaderHit[] = [];
  private taskToggleHits: TaskToggleHit[] = [];
  private taskHitRects: Array<{ task: TaskBody; x: number; y: number; w: number; h: number }> = [];

  private physicsVersion = 0;
  private dataVersion = 0;
  private lastPaintTs = 0;
  private dirtyPaint = true;
  private cachedHullsPhysicsVersion = -1;
  private cachedHullsDataVersion = -1;
  private cachedTeamHulls: CachedTeamHull[] = [];
  private cachedTeamHubById = new Map<string, NeuralBody>();
  private cachedTeamMembersMap = new Map<string, NeuralBody[]>();
  private cachedHeaderKey = '';
  private cachedHeaderPlacements: TeamHeaderPlacementResult[] = [];
  private textWidthCache = new Map<string, number>();

  private width = 420;
  private height = 360;
  private dpr = 1;

  private camX = 210;
  private camY = 180;
  private camZ = 1;
  private targetCam: { x: number; y: number; z: number } | null = null;
  private hasAutoFitted = false;

  private frozen = false;
  private energy = 1;
  private tAnim = 0;
  private lastFrameTs = 0;
  private visible = false;
  private rafId: number | null = null;
  private reducedMotion = false;

  private hoverNodeId: string | null = null;
  private hoverEdgeKey: string | null = null;
  private hoverTeamId: string | null = null;
  private hoverTaskId: string | null = null;
  private hoverTaskToggleId: string | null = null;

  private dragBody: { body: NeuralBody; sx: number; sy: number } | null = null;
  private dragTask: { task: TaskBody; sx: number; sy: number; ox: number; oy: number } | null = null;
  private dragPan: { sx: number; sy: number; ox: number; oy: number } | null = null;
  private dragMoved = false;

  private theme: ResolvedTheme;
  private colorCache = new Map<string, string>();
  private probeCanvas: HTMLCanvasElement | null = null;

  private readonly onPointerDownBound: (ev: PointerEvent) => void;
  private readonly onPointerMoveBound: (ev: PointerEvent) => void;
  private readonly onPointerUpBound: (ev: PointerEvent) => void;
  private readonly onPointerLeaveBound: () => void;
  private readonly onWheelBound: (ev: WheelEvent) => void;
  private readonly onDblClickBound: (ev: MouseEvent) => void;

  constructor(stageEl: HTMLElement, canvasEl: HTMLCanvasElement, callbacks: NeuralGraphCallbacks) {
    this.stageEl = stageEl;
    this.canvasEl = canvasEl;
    const ctx = canvasEl.getContext('2d');
    if (!ctx) throw new Error('2D canvas context unavailable');
    this.ctx = ctx;
    this.cb = callbacks;
    this.reducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.theme = this.readTheme();

    this.onPointerDownBound = (ev) => this.handlePointerDown(ev);
    this.onPointerMoveBound = (ev) => this.handlePointerMove(ev);
    this.onPointerUpBound = (ev) => this.handlePointerUp(ev);
    this.onPointerLeaveBound = () => this.handlePointerLeave();
    this.onWheelBound = (ev) => this.handleWheel(ev);
    this.onDblClickBound = (ev) => this.handleDblClick(ev);

    canvasEl.addEventListener('pointerdown', this.onPointerDownBound);
    canvasEl.addEventListener('pointermove', this.onPointerMoveBound);
    canvasEl.addEventListener('pointerup', this.onPointerUpBound);
    canvasEl.addEventListener('pointercancel', this.onPointerUpBound);
    canvasEl.addEventListener('pointerleave', this.onPointerLeaveBound);
    canvasEl.addEventListener('wheel', this.onWheelBound, { passive: false });
    canvasEl.addEventListener('dblclick', this.onDblClickBound);

    this.resize();
  }

  public destroy(): void {
    this.stopLoop();
    this.canvasEl.removeEventListener('pointerdown', this.onPointerDownBound);
    this.canvasEl.removeEventListener('pointermove', this.onPointerMoveBound);
    this.canvasEl.removeEventListener('pointerup', this.onPointerUpBound);
    this.canvasEl.removeEventListener('pointercancel', this.onPointerUpBound);
    this.canvasEl.removeEventListener('pointerleave', this.onPointerLeaveBound);
    this.canvasEl.removeEventListener('wheel', this.onWheelBound);
    this.canvasEl.removeEventListener('dblclick', this.onDblClickBound);
  }

  public isFrozen(): boolean {
    return this.frozen;
  }

  public setFrozen(frozen: boolean): void {
    if (this.frozen === frozen) return;
    this.frozen = frozen;
    if (!frozen) this.energy = Math.max(this.energy, 0.45);
    this.cb.onFreezeChange(this.frozen);
    this.wake();
  }

  public toggleFrozen(): boolean {
    this.setFrozen(!this.frozen);
    return this.frozen;
  }

  public refreshTheme(): void {
    this.colorCache.clear();
    this.textWidthCache.clear();
    this.cachedHeaderKey = '';
    this.theme = this.readTheme();
    this.dirtyPaint = true;
    this.wake();
  }

  public setVisible(visible: boolean): void {
    this.visible = visible;
    if (!visible) {
      this.stopLoop();
      return;
    }
    this.theme = this.readTheme();
    this.dirtyPaint = true;
    this.resize();
    if (!this.hasAutoFitted && this.activeBodies.length > 0) {
      this.fitToView(false);
    }
    this.wake();
  }

  public resize(): void {
    const rect = this.stageEl.getBoundingClientRect();
    const nextW = Math.max(220, Math.floor(rect.width || this.stageEl.clientWidth || 400));
    const nextH = Math.max(180, Math.floor(rect.height || this.stageEl.clientHeight || 340));
    const nextDpr = Math.min(2.5, window.devicePixelRatio || 1);
    const changed = nextW !== this.width || nextH !== this.height || nextDpr !== this.dpr;
    if (!changed) return;

    const prevW = this.width;
    const prevH = this.height;
    this.width = nextW;
    this.height = nextH;
    this.dpr = nextDpr;

    this.canvasEl.width = Math.round(nextW * nextDpr);
    this.canvasEl.height = Math.round(nextH * nextDpr);

    // Keep visual center anchored when side-pane resizes!
    if (this.hasAutoFitted && prevW > 0 && prevH > 0) {
      this.camX += (nextW - prevW) / 2;
      this.camY += (nextH - prevH) / 2;
    } else {
      this.camX = nextW / 2;
      this.camY = nextH / 2;
    }
    // Paint synchronously right after canvas buffer resize to eliminate 1-frame flash/flicker
    this.dirtyPaint = true;
    if (this.visible) {
      this.dirtyPaint = false;
      this.lastPaintTs = performance.now();
      this.paint();
    }
    this.wake();
  }

  public settleAndFit(): void {
    if (!this.frozen && this.activeBodies.length > 0) {
      this.energy = Math.max(this.energy, 0.72);
      for (let i = 0; i < 24; i++) {
        this.stepPhysics();
      }
      this.energy = 0.35;
    }
    this.fitToView(true);
    this.wake();
  }

  public reheat(): void {
    this.bodiesMap.clear();
    this.tasksMap.clear();
    this.lastTeamAnchors.clear();
    this.prevLayout = null;
    this.discOuterR = 0;
    this.lastActiveSpringWeightTotal = 0;
    this.cachedHeaderKey = '';
    this.hasAutoFitted = false;
    if (this.frozen) {
      this.frozen = false;
      this.cb.onFreezeChange(false);
    }
    if (this.data) {
      this.reconcileBodies(this.data, true);
      this.fitToView(true);
    }
    this.dirtyPaint = true;
    this.wake();
  }

  public zoomBy(factor: number): void {
    const cx = this.width / 2;
    const cy = this.height / 2;
    this.zoomAt(cx, cy, factor);
  }

  public fitToView(animate = true): void {
    const frameItems: Array<{ x: number; y: number; r: number }> = [
      ...this.activeBodies,
      ...this.activeTasks.map((t) => ({ x: t.x, y: t.y, r: Math.max(t.w, t.h) / 2 + 12 })),
    ];
    const box = computeBoundingBox(frameItems);
    if (!box) {
      this.targetCam = null;
      this.camX = this.width / 2;
      this.camY = this.height / 2;
      this.camZ = 1;
      this.cb.onZoomChange(100);
      this.wake();
      return;
    }
    const padX = 56;
    const padY = 64;
    const bw = Math.max(120, box.maxX - box.minX + padX * 2);
    const bh = Math.max(120, box.maxY - box.minY + padY * 2);
    const z = Math.max(0.12, Math.min(1.22, Math.min(this.width / bw, this.height / bh)));
    const midX = (box.minX + box.maxX) / 2;
    const midY = (box.minY + box.maxY) / 2;
    const tx = this.width / 2 - midX * z;
    const ty = this.height / 2 - midY * z;
    this.hasAutoFitted = true;

    if (animate && !this.reducedMotion && this.visible) {
      this.targetCam = { x: tx, y: ty, z };
    } else {
      this.targetCam = null;
      this.camX = tx;
      this.camY = ty;
      this.camZ = z;
      this.cb.onZoomChange(Math.round(this.camZ * 100));
    }
    this.wake();
  }

  public focusNode(nodeId: string): void {
    const body = this.activeBodyById.get(nodeId);
    if (!body) return;
    const z = Math.max(this.camZ, 1.0);
    const tx = this.width / 2 - body.x * z;
    const ty = this.height / 2 - body.y * z;
    if (this.reducedMotion || !this.visible) {
      this.targetCam = null;
      this.camX = tx;
      this.camY = ty;
      this.camZ = z;
      this.cb.onZoomChange(Math.round(this.camZ * 100));
    } else {
      this.targetCam = { x: tx, y: ty, z };
    }
    this.wake();
  }

  public setData(next: NeuralGraphInput): void {
    const swarmChanged = next.swarmId !== this.lastSwarmId;
    if (swarmChanged) {
      this.lastSwarmId = next.swarmId;
      this.bodiesMap.clear();
      this.tasksMap.clear();
      this.lastTeamAnchors.clear();
      this.prevLayout = null;
      this.discOuterR = 0;
      this.lastExchangeTotal = 0;
      this.lastActiveSpringWeightTotal = 0;
      this.cachedHeaderKey = '';
      this.cachedHullsPhysicsVersion = -1;
      this.hasAutoFitted = false;
      this.hoverNodeId = null;
      this.hoverEdgeKey = null;
      this.hoverTeamId = null;
      this.hoverTaskId = null;
      this.hoverTaskToggleId = null;
      this.dragBody = null;
      this.dragTask = null;
      this.dragPan = null;
      this.targetCam = null;
    }
    this.data = next;
    this.reconcileBodies(next, swarmChanged);

    if (!this.hasAutoFitted && this.activeBodies.length > 0 && this.visible) {
      this.fitToView(false);
    }
    this.dirtyPaint = true;
    this.wake();
  }

  private reconcileBodies(data: NeuralGraphInput, isFreshSwarm: boolean): void {
    const prevCount = this.activeBodies.length;
    const state = reconcileNodeGraphState(data, this.bodiesMap, isFreshSwarm ? null : this.prevLayout);

    this.activeBodies = state.activeBodies;
    this.activeBodyById = state.activeBodyById;
    this.springs = state.springs;
    this.messageSprings = state.messageSprings;
    this.talkingPairs = state.talkingPairs;
    this.talkAdj = state.talkAdj;
    this.teamCoopPairs = state.teamCoopPairs;
    this.teamCoopKeys = state.teamCoopKeys;
    this.teamCoopAdj = state.teamCoopAdj;
    this.lastTeamAnchors = state.teamAnchors;
    this.prevLayout = {
      teamAnchors: state.teamAnchors,
      teamFootprints: state.slotFootprintMap,
      teamCollapsed: state.teamCollapsedMap,
      memberLocalOffsets: state.memberLocalOffsets,
    };
    this.discOuterR = state.discOuterR;

    const springWeightDelta = Math.abs(state.activeSpringWeightTotal - this.lastActiveSpringWeightTotal);
    const activeSpringsChanged = springWeightDelta > 0.01;
    this.lastExchangeTotal = state.exchangeTotal;
    this.lastActiveSpringWeightTotal = state.activeSpringWeightTotal;
    let maxAnchorShift = state.maxAnchorShift;
    const bodyCountChanged = state.activeBodies.length !== prevCount;

    // Reconcile outer-edge Task Tabulas (orbiting cleanly outside the filled-disc perimeter!)
    const nextTasks: TaskBody[] = [];
    const nextTaskById = new Map<string, TaskBody>();
    let newTasksCount = 0;
    if (data.showTasks && data.tasks.length > 0) {
      data.tasks.forEach((spec, tIdx) => {
        const connected = spec.connectedNodeIds
          .map((id) => state.activeBodyById.get(id))
          .filter((b): b is NeuralBody => Boolean(b));
        if (connected.length === 0) return;

        let baseAnchorX = 0;
        let baseAnchorY = 0;
        if (spec.teamId && state.teamAnchors.has(spec.teamId)) {
          const ta = state.teamAnchors.get(spec.teamId)!;
          baseAnchorX = ta.x;
          baseAnchorY = ta.y;
        } else {
          for (const c of connected) {
            baseAnchorX += c.x;
            baseAnchorY += c.y;
          }
          baseAnchorX /= connected.length;
          baseAnchorY /= connected.length;
        }
        const hullFootprint = spec.teamId
          ? state.slotFootprintMap.get(spec.teamId) ?? 78
          : 56;
        const fallbackAngle = -Math.PI / 2 + (tIdx * Math.PI * 2) / Math.max(1, data.tasks.length);
        const baseOuter = computeTabulaOuterAnchor(baseAnchorX, baseAnchorY, hullFootprint, 175, fallbackAngle);
        const baseOuterR = Math.hypot(baseOuter.x, baseOuter.y);
        const minPerimeterR = state.discOuterR > 0 ? state.discOuterR + 150 : baseOuterR;
        const targetR = Math.max(baseOuterR, minPerimeterR);
        const outer: Point2D =
          baseOuterR > 1
            ? { x: (baseOuter.x / baseOuterR) * targetR, y: (baseOuter.y / baseOuterR) * targetR }
            : { x: Math.cos(fallbackAngle) * targetR, y: Math.sin(fallbackAngle) * targetR };

        const layoutSig = `${spec.collapsed ? 1 : 0}|${spec.title}|${spec.subtitle}`;

        let tb = this.tasksMap.get(spec.id);
        if (!tb) {
          newTasksCount += 1;
          const layout = this.measureTaskLayout(spec);
          tb = {
            id: spec.id,
            x: outer.x,
            y: outer.y,
            vx: 0,
            vy: 0,
            w: layout.w,
            h: layout.h,
            titleLines: layout.titleLines,
            bodyLines: layout.bodyLines,
            headerH: layout.headerH,
            anchorX: outer.x,
            anchorY: outer.y,
            footprintR: hullFootprint,
            layoutSig,
            spec,
          };
          this.tasksMap.set(spec.id, tb);
        } else {
          const shift = Math.hypot(outer.x - tb.anchorX, outer.y - tb.anchorY);
          if (shift > maxAnchorShift) maxAnchorShift = shift;
          if (tb.layoutSig !== layoutSig) {
            const layout = this.measureTaskLayout(spec);
            tb.w = layout.w;
            tb.h = layout.h;
            tb.titleLines = layout.titleLines;
            tb.bodyLines = layout.bodyLines;
            tb.headerH = layout.headerH;
            tb.layoutSig = layoutSig;
            maxAnchorShift = Math.max(maxAnchorShift, 40);
          }
          tb.anchorX = outer.x;
          tb.anchorY = outer.y;
          tb.footprintR = hullFootprint;
          tb.spec = spec;
        }
        nextTasks.push(tb);
        nextTaskById.set(spec.id, tb);
      });
    }
    this.activeTasks = nextTasks;
    this.activeTaskById = nextTaskById;

    this.dataVersion += 1;
    if (isFreshSwarm || state.newBodiesCount > 0 || bodyCountChanged || maxAnchorShift > 0.5) {
      this.physicsVersion += 1;
    }

    if (isFreshSwarm && state.activeBodies.length > 0) {
      this.energy = 1;
      for (let step = 0; step < 56; step++) {
        this.stepPhysics();
      }
      this.energy = 0.28;
    } else if (!this.frozen) {
      if (state.newBodiesCount > 0 || newTasksCount > 0 || maxAnchorShift > 18) {
        // Gentle Obsidian wake when nodes/teams appear or expand — never catapults the whole field
        this.energy = Math.max(this.energy, maxAnchorShift > 80 ? 0.42 : 0.3);
      } else if (activeSpringsChanged) {
        // Subtle localized nudge on new messages (only affected pair glides smoothly)
        this.energy = Math.max(this.energy, 0.16);
      }
    }
  }

  private stepPhysics(): void {
    const bodies = this.activeBodies;
    if (bodies.length === 0) return;

    const draggedBody = this.dragBody ? this.dragBody.body : null;
    const { hulls, liveOuterR, maxV: bodyMaxV } = stepNodePhysicsBodies(
      bodies,
      this.springs,
      this.messageSprings,
      this.talkingPairs,
      this.teamCoopPairs,
      this.teamCoopKeys,
      draggedBody,
      { talkAdj: this.talkAdj, teamCoopAdj: this.teamCoopAdj, spatial: this.spatial },
    );
    this.physicsVersion += 1;
    this.dirtyPaint = true;
    let maxV = bodyMaxV;

    // 6. Outer-edge Task Tabula physics (always orbit cleanly outside the live filled-disc perimeter!)
    if (this.activeTasks.length > 0) {
      const discRimR = Math.max(this.discOuterR, liveOuterR);
      for (const tb of this.activeTasks) {
        if (this.dragTask && this.dragTask.task === tb) continue;
        let cx = 0;
        let cy = 0;
        let nConn = 0;
        let maxConnDist = 0;
        for (const id of tb.spec.connectedNodeIds) {
          const cb = this.activeBodyById.get(id);
          if (!cb) continue;
          cx += cb.x;
          cy += cb.y;
          nConn += 1;
        }
        let targetX = tb.anchorX;
        let targetY = tb.anchorY;
        if (nConn > 0) {
          cx /= nConn;
          cy /= nConn;
          for (const id of tb.spec.connectedNodeIds) {
            const cb = this.activeBodyById.get(id);
            if (!cb) continue;
            const d = Math.hypot(cb.x - cx, cb.y - cy) + cb.r;
            if (d > maxConnDist) maxConnDist = d;
          }
          const outer = computeTabulaOuterAnchor(
            cx,
            cy,
            Math.max(tb.footprintR * 0.85, maxConnDist + 30),
            165 + Math.max(0, (tb.h - 64) * 0.35),
          );
          const outerDist = Math.hypot(outer.x, outer.y);
          const minRimDist = discRimR + 135 + Math.max(0, (tb.h - 64) * 0.35);
          if (outerDist > 1 && outerDist < minRimDist) {
            const scale = minRimDist / outerDist;
            targetX = outer.x * scale;
            targetY = outer.y * scale;
          } else {
            targetX = outer.x;
            targetY = outer.y;
          }
        }
        tb.vx += (targetX - tb.x) * 0.032;
        tb.vy += (targetY - tb.y) * 0.032;

        // Keep generously outside every live team hull so tabulas never overlap inner or outer teams
        const tbDiag = Math.hypot(tb.w / 2, tb.h / 2);
        for (let hIdx = 0; hIdx < hulls.length; hIdx++) {
          const h = hulls[hIdx];
          const dx = tb.x - h.cx;
          const dy = tb.y - h.cy;
          const minClear = h.visualR + tbDiag + 44;
          const distSq = dx * dx + dy * dy;
          if (distSq < minClear * minClear) {
            const d = Math.max(1, Math.sqrt(distSq));
            const push = ((minClear - d) / minClear) * 2.8;
            tb.vx += (dx / d) * push;
            tb.vy += (dy / d) * push;
          }
        }
      }

      // Rectangular pairwise separation between outer Task Tabulas
      const tCount = this.activeTasks.length;
      for (let i = 0; i < tCount; i++) {
        const a = this.activeTasks[i];
        for (let j = i + 1; j < tCount; j++) {
          const b = this.activeTasks[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const reqX = (a.w + b.w) / 2 + 28;
          const reqY = (a.h + b.h) / 2 + 24;
          const penX = reqX - Math.abs(dx);
          const penY = reqY - Math.abs(dy);
          if (penX > 0 && penY > 0) {
            if (penX < penY) {
              const sgn = dx >= 0 ? 1 : -1;
              const push = Math.min(3.5, penX * 0.14);
              if (!this.dragTask || this.dragTask.task !== a) a.vx -= sgn * push;
              if (!this.dragTask || this.dragTask.task !== b) b.vx += sgn * push;
            } else {
              const sgn = dy >= 0 ? 1 : -1;
              const push = Math.min(3.5, penY * 0.14);
              if (!this.dragTask || this.dragTask.task !== a) a.vy -= sgn * push;
              if (!this.dragTask || this.dragTask.task !== b) b.vy += sgn * push;
            }
          }
        }
      }

      for (const tb of this.activeTasks) {
        if (this.dragTask && this.dragTask.task === tb) continue;
        tb.vx *= 0.78;
        tb.vy *= 0.78;
        const speed = Math.hypot(tb.vx, tb.vy);
        if (speed > MAX_VELOCITY) {
          tb.vx = (tb.vx / speed) * MAX_VELOCITY;
          tb.vy = (tb.vy / speed) * MAX_VELOCITY;
        }
        tb.x += tb.vx;
        tb.y += tb.vy;
        if (speed > maxV) maxV = speed;
      }
    }

    this.energy = this.dragBody || this.dragTask ? 1 : Math.min(1, maxV * 0.45 + this.energy * 0.935);
  }

  private needsContinuousFrames(): boolean {
    if (!this.visible || !this.data) return false;
    if (this.dragBody || this.dragTask || this.dragPan || this.targetCam) return true;
    if (!this.frozen && this.energy > 0.015) return true;
    if (this.reducedMotion) return false;
    // Animate smoothly when there are active message packets, working/approval pulses, focused peer edges, or lock contention
    if (this.data.edges.some((e) => e.activeNow || e.key === this.data?.selectedEdgeKey)) return true;
    const focusNodeId = this.hoverNodeId ?? this.data.selectedNodeId;
    if (focusNodeId && this.data.edges.some((e) => e.from === focusNodeId || e.to === focusNodeId)) return true;
    if (this.data.isLive && this.data.selectedLockName) return true;
    if (
      this.activeBodies.some(
        (b) =>
          b.spec.presentAtStep &&
          !b.spec.killed &&
          (b.spec.status === 'working' || b.spec.status === 'starting' || b.spec.status === 'needs_approval'),
      )
    ) {
      return true;
    }
    return false;
  }

  private wake(): void {
    if (!this.visible) return;
    if (this.rafId !== null) return;
    this.lastFrameTs = performance.now();
    this.rafId = requestAnimationFrame((ts) => this.tick(ts));
  }

  private stopLoop(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private tick(ts: number): void {
    this.rafId = null;
    if (!this.visible) return;

    const dt = Math.min(0.05, Math.max(0.004, (ts - this.lastFrameTs) / 1000));
    this.lastFrameTs = ts;
    this.tAnim += dt;

    // Smooth camera lerp for Fit / Focus
    if (this.targetCam) {
      const k = 1 - Math.exp(-dt * 14);
      this.camX += (this.targetCam.x - this.camX) * k;
      this.camY += (this.targetCam.y - this.camY) * k;
      this.camZ += (this.targetCam.z - this.camZ) * k;
      if (
        Math.abs(this.targetCam.x - this.camX) < 0.4 &&
        Math.abs(this.targetCam.y - this.camY) < 0.4 &&
        Math.abs(this.targetCam.z - this.camZ) < 0.004
      ) {
        this.camX = this.targetCam.x;
        this.camY = this.targetCam.y;
        this.camZ = this.targetCam.z;
        this.targetCam = null;
      }
      this.dirtyPaint = true;
      this.cb.onZoomChange(Math.round(this.camZ * 100));
    }

    const physicsActive = !this.frozen && this.energy > 0.015;
    if (physicsActive) {
      this.stepPhysics();
    }

    const needsHighFps = Boolean(this.dragBody || this.dragTask || this.dragPan || this.targetCam || physicsActive);
    const minPaintInterval =
      !needsHighFps && this.activeBodies.length >= 300
        ? 66
        : !needsHighFps && this.activeBodies.length >= 120
          ? 45
          : 0;

    if (this.dirtyPaint || needsHighFps || minPaintInterval === 0 || ts - this.lastPaintTs >= minPaintInterval) {
      this.dirtyPaint = false;
      this.lastPaintTs = ts;
      this.paint();
    }

    if (this.needsContinuousFrames()) {
      this.rafId = requestAnimationFrame((nextTs) => this.tick(nextTs));
    }
  }

  private measureTextCached(ctx: CanvasRenderingContext2D, font: string, text: string): number {
    const key = `${font}\0${text}`;
    const cached = this.textWidthCache.get(key);
    if (cached !== undefined) return cached;
    ctx.font = font;
    const w = ctx.measureText(text).width;
    if (this.textWidthCache.size >= 4000) this.textWidthCache.clear();
    this.textWidthCache.set(key, w);
    return w;
  }

  private ensureTeamHullCache(data: NeuralGraphInput): void {
    if (
      this.cachedHullsPhysicsVersion === this.physicsVersion &&
      this.cachedHullsDataVersion === this.dataVersion
    ) {
      return;
    }
    this.cachedHullsPhysicsVersion = this.physicsVersion;
    this.cachedHullsDataVersion = this.dataVersion;

    const teamMembersMap = new Map<string, NeuralBody[]>();
    for (let i = 0; i < this.activeBodies.length; i++) {
      const b = this.activeBodies[i];
      if (b.spec.kind !== 'actor' || !b.spec.teamId) continue;
      let list = teamMembersMap.get(b.spec.teamId);
      if (!list) {
        list = [];
        teamMembersMap.set(b.spec.teamId, list);
      }
      list.push(b);
    }

    const hulls: CachedTeamHull[] = [];
    const teamHubById = new Map<string, NeuralBody>();

    for (let tIdx = 0; tIdx < data.teams.length; tIdx++) {
      const tm = data.teams[tIdx];
      if (!tm.id || tm.collapsed) continue;
      const members = teamMembersMap.get(tm.id);
      if (!members || members.length === 0) continue;

      let cx = 0;
      let cy = 0;
      let allKilled = true;
      for (let i = 0; i < members.length; i++) {
        const b = members[i];
        cx += b.x;
        cy += b.y;
        if (!isKilledSpec(b.spec)) allKilled = false;
      }
      cx /= members.length;
      cy /= members.length;

      let maxR = 46;
      for (let i = 0; i < members.length; i++) {
        const b = members[i];
        const d = Math.hypot(b.x - cx, b.y - cy) + b.r + 24;
        if (d > maxR) maxR = d;
      }

      let hub: NeuralBody | null = null;
      if (tm.leadName) {
        hub = members.find((m) => m.id === tm.leadName || m.spec.name === tm.leadName) ?? null;
      }
      if (!hub) {
        const subOrchs = members
          .filter((m) => m.spec.tier === 'sub_orchestrator')
          .sort((a, b) => Number(isKilledSpec(a.spec)) - Number(isKilledSpec(b.spec)) || b.r - a.r);
        hub = subOrchs[0] ?? null;
      }
      if (!hub) {
        const ranked = [...members].sort((a, b) => {
          const liveDiff = Number(isKilledSpec(a.spec)) - Number(isKilledSpec(b.spec));
          if (liveDiff !== 0) return liveDiff;
          const actDiff = b.spec.posts + (b.spec.exchanges ?? 0) - (a.spec.posts + (a.spec.exchanges ?? 0));
          if (Math.abs(actDiff) > 2) return actDiff;
          return Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y);
        });
        hub = ranked[0] ?? null;
      }
      if (hub) teamHubById.set(tm.id, hub);

      const hullPad = allKilled ? 17 : 19;
      const hullPolygon = computeOrganicTeamHull(members, hullPad, 1);

      let minX = cx - maxR;
      let maxX = cx + maxR;
      let minY = cy - maxR;
      let maxY = cy + maxR;
      if (hullPolygon.length >= 3) {
        minX = Infinity;
        maxX = -Infinity;
        minY = Infinity;
        maxY = -Infinity;
        for (let i = 0; i < hullPolygon.length; i++) {
          const pt = hullPolygon[i];
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
      }

      hulls.push({
        teamId: tm.id,
        cx,
        cy,
        maxR,
        minX,
        minY,
        maxX,
        maxY,
        hullPolygon,
        hub,
        allKilled,
        memberCount: members.length,
      });
    }

    this.cachedTeamMembersMap = teamMembersMap;
    this.cachedTeamHubById = teamHubById;
    this.cachedTeamHulls = hulls;
  }

  private paint(): void {
    const data = this.data;
    const ctx = this.ctx;
    const C = this.theme;
    const W = this.width;
    const H = this.height;

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);

    if (!data || this.activeBodies.length === 0) {
      ctx.restore();
      return;
    }

    ctx.translate(this.camX, this.camY);
    ctx.scale(this.camZ, this.camZ);

    // Compute visible world viewport once for fast frustum culling across all layers
    const invZ = 1 / Math.max(0.05, this.camZ);
    const cullPad = 96 * invZ;
    const viewMinX = -this.camX * invZ - cullPad;
    const viewMaxX = (W - this.camX) * invZ + cullPad;
    const viewMinY = -this.camY * invZ - cullPad;
    const viewMaxY = (H - this.camY) * invZ + cullPad;
    const massiveGraph = this.activeBodies.length >= 150 || data.teams.length >= 22;

    const searchQ = data.searchQuery.trim().toLowerCase();
    const matchesSearch = (spec: NeuralNodeSpec): boolean => {
      if (!searchQ) return true;
      return (
        spec.name.toLowerCase().includes(searchQ) ||
        spec.teamId.toLowerCase().includes(searchQ) ||
        (spec.focus ?? '').toLowerCase().includes(searchQ) ||
        spec.model.toLowerCase().includes(searchQ) ||
        spec.ownedFiles.some((f) => f.toLowerCase().includes(searchQ))
      );
    };

    // Determine ego-focus spotlight set (1-hop Obsidian neighborhood of pinned/hovered node, task, edge, or lock)
    const focusNodeId = this.hoverNodeId ?? data.selectedNodeId;
    const focusEdgeKey = this.hoverEdgeKey ?? data.selectedEdgeKey;
    const focusTaskId = this.hoverTaskId ?? data.selectedTaskId;
    const spotlight = new Set<string>();
    const cooperatingPeers = new Set<string>();

    if (focusTaskId && this.activeTaskById.has(focusTaskId)) {
      const tb = this.activeTaskById.get(focusTaskId)!;
      for (const cid of tb.spec.connectedNodeIds) spotlight.add(cid);
      if (tb.spec.teamId) {
        for (const b of this.activeBodies) {
          if (b.spec.teamId === tb.spec.teamId) spotlight.add(b.id);
        }
      }
    } else if (focusNodeId && this.activeBodyById.has(focusNodeId)) {
      spotlight.add(focusNodeId);
      for (const e of data.edges) {
        if (e.from === focusNodeId || e.to === focusNodeId) {
          spotlight.add(e.from);
          spotlight.add(e.to);
          if (e.from !== focusNodeId) cooperatingPeers.add(e.from);
          if (e.to !== focusNodeId) cooperatingPeers.add(e.to);
        }
      }
      const focusBody = this.activeBodyById.get(focusNodeId)!;
      if (focusBody.spec.parent) spotlight.add(focusBody.spec.parent);
      for (const b of this.activeBodies) {
        if (b.spec.parent === focusNodeId) spotlight.add(b.id);
      }
    } else if (focusEdgeKey) {
      const edge = data.edges.find((e) => e.key === focusEdgeKey);
      if (edge) {
        spotlight.add(edge.from);
        spotlight.add(edge.to);
        cooperatingPeers.add(edge.from);
        cooperatingPeers.add(edge.to);
      }
    } else if (data.isLive && data.selectedLockName) {
      const lock = data.locks.find((l) => l.name === data.selectedLockName);
      if (lock) {
        const holders = lock.holders?.length ? lock.holders.map((h) => h.holder) : [lock.holder];
        for (const h of holders) spotlight.add(h);
        for (const w of lock.waiters) spotlight.add(w);
      }
    }

    // ------------------------------------------------------------------------
    // Layer 1: Soft Organic Area-Highlight Team Regions (cached hulls + viewport frustum culling!)
    // ------------------------------------------------------------------------
    this.ensureTeamHullCache(data);
    const teamColorMap = new Map<string, string>();
    const teamById = new Map<string, NeuralTeamSpec>();
    for (const tm of data.teams) {
      teamById.set(tm.id, tm);
      teamColorMap.set(tm.id, this.resolveColor(tm.color));
    }
    const teamMembersMap = this.cachedTeamMembersMap;
    const teamHubById = this.cachedTeamHubById;
    const teamAllKilledById = new Map<string, boolean>();
    this.teamHeaderHits = [];

    interface PendingTeamHeader {
      team: NeuralTeamSpec;
      cx: number;
      cy: number;
      maxR: number;
      hullPolygon: Point2D[];
      tCol: string;
      teamHovered: boolean;
      teamDim: boolean;
      hasSpotlight: boolean;
      memberCount: number;
    }
    const pendingTeamHeaders: PendingTeamHeader[] = [];

    const largeSwarm = data.teams.length >= 10;
    for (let hIdx = 0; hIdx < this.cachedTeamHulls.length; hIdx++) {
      const ch = this.cachedTeamHulls[hIdx];
      const tm = teamById.get(ch.teamId);
      if (!tm || tm.collapsed) continue;
      teamAllKilledById.set(ch.teamId, ch.allKilled);

      const members = teamMembersMap.get(ch.teamId);
      if (!members || members.length === 0) continue;

      const tCol = teamColorMap.get(tm.id) ?? C.groupPurple;
      const teamHovered = this.hoverTeamId === tm.id;
      const hasSpotlight = spotlight.size > 0 && members.some((m) => spotlight.has(m.id));
      const teamDim = spotlight.size > 0 && !hasSpotlight;
      const isHot = tm.targetedNow || teamHovered;

      const hullVisible =
        ch.maxX >= viewMinX &&
        ch.minX <= viewMaxX &&
        ch.maxY >= viewMinY &&
        ch.minY <= viewMaxY;

      if (hullVisible && ch.hullPolygon.length >= 3) {
        ctx.save();
        ctx.globalAlpha = teamDim ? 0.2 : 1;

        if (massiveGraph && !isHot && !hasSpotlight && this.camZ < 0.65) {
          // Flat translucent fill at low zoom avoids creating 80+ radial gradients per frame
          ctx.fillStyle = this.rgba(tCol, 0.11);
        } else {
          const grad = ctx.createRadialGradient(ch.cx, ch.cy, 4, ch.cx, ch.cy, Math.max(36, ch.maxR));
          grad.addColorStop(0, this.rgba(tCol, isHot ? 0.165 : hasSpotlight ? 0.14 : 0.125));
          grad.addColorStop(0.72, this.rgba(tCol, isHot ? 0.135 : hasSpotlight ? 0.115 : 0.105));
          grad.addColorStop(1, this.rgba(tCol, isHot ? 0.11 : hasSpotlight ? 0.095 : 0.088));
          ctx.fillStyle = grad;
        }
        this.traceOrganicHullPath(ctx, ch.hullPolygon);
        ctx.fill();

        // Crisp calm hairline perimeter (solid, brightening smoothly on hover/targeted)
        ctx.strokeStyle = this.rgba(
          tCol,
          tm.targetedNow ? 0.74 : teamHovered ? 0.68 : hasSpotlight ? 0.44 : 0.31,
        );
        ctx.lineWidth = isHot ? 1.55 : 1.15;
        ctx.lineJoin = 'round';
        ctx.setLineDash([]);
        this.traceOrganicHullPath(ctx, ch.hullPolygon);
        ctx.stroke();
        ctx.restore();
      }

      pendingTeamHeaders.push({
        team: tm,
        cx: ch.cx,
        cy: ch.cy,
        maxR: ch.maxR,
        hullPolygon: ch.hullPolygon,
        tCol,
        teamHovered,
        teamDim,
        hasSpotlight,
        memberCount: ch.memberCount,
      });
    }

    // ------------------------------------------------------------------------
    // Layer 2: Clean Hierarchical Spokes (@coordinator -> LIVE team leads/hubs/orbs + subtle intra-team tree)
    // Killed-only teams and killed agents stay detached from @coordinator unless hovered/selected!
    // ------------------------------------------------------------------------
    const coordBody = this.activeBodyById.get('coordinator') ?? null;

    if (coordBody) {
      const drawCoordSpoke = (
        target: NeuralBody,
        strokeColor: string,
        isActiveTeam: boolean,
        dashed = false,
      ): void => {
        const minX = Math.min(coordBody.x, target.x) - 24;
        const maxX = Math.max(coordBody.x, target.x) + 24;
        const minY = Math.min(coordBody.y, target.y) - 24;
        const maxY = Math.max(coordBody.y, target.y) + 24;
        if (maxX < viewMinX || minX > viewMaxX || maxY < viewMinY || minY > viewMaxY) return;

        const touchesFocus = Boolean(focusNodeId && (focusNodeId === coordBody.id || focusNodeId === target.id));
        const inSpot = spotlight.size > 0 && spotlight.has(coordBody.id) && spotlight.has(target.id);
        const dim = spotlight.size > 0 && !inSpot;
        const dx = target.x - coordBody.x;
        const dy = target.y - coordBody.y;
        const dist = Math.max(1, Math.hypot(dx, dy));
        const nx = -dy / dist;
        const ny = dx / dist;
        const curveSign = Math.atan2(dy, dx) >= 0 ? 1 : -1;
        const bow = Math.min(18, dist * 0.052) * curveSign;
        const mx = (coordBody.x + target.x) * 0.5 + nx * bow;
        const my = (coordBody.y + target.y) * 0.5 + ny * bow;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(coordBody.x, coordBody.y);
        ctx.quadraticCurveTo(mx, my, target.x, target.y);
        ctx.strokeStyle = strokeColor;
        ctx.lineWidth = touchesFocus ? 1.55 : 1.12;
        ctx.setLineDash(dashed ? [4, 4] : []);
        ctx.globalAlpha = dim
          ? 0.025
          : touchesFocus
            ? 0.56
            : inSpot
              ? 0.3
              : dashed
                ? 0.22
                : isActiveTeam
                  ? 0.21
                  : 0.165;
        ctx.stroke();
        ctx.restore();
      };

      // 2a. One graceful spoke from @coordinator to each live expanded team's lead/hub (dead teams shown only on focus)
      for (const [tid, hub] of teamHubById.entries()) {
        const tm = teamById.get(tid);
        const allKilled = teamAllKilledById.get(tid) === true;
        const focusedHere =
          focusNodeId === hub.id ||
          this.hoverTeamId === tid ||
          (spotlight.size > 0 && spotlight.has(hub.id) && focusNodeId !== coordBody.id);
        if (allKilled && !focusedHere) continue;
        const tCol = teamColorMap.get(tid) ?? C.fg3;
        const isActiveTeam = Boolean(
          tm && (tm.workingCount > 0 || tm.approvalCount > 0 || tm.targetedNow || !isKilledSpec(hub.spec)),
        );
        drawCoordSpoke(hub, tCol, isActiveTeam, false);
      }

      // 2b. Clean spokes to live collapsed team orbs, solo unassigned workers, and overseers
      for (const b of this.activeBodies) {
        if (b === coordBody) continue;
        const bKilled = isKilledSpec(b.spec);
        const focusedHere =
          focusNodeId === b.id ||
          (b.spec.kind === 'cluster' && this.hoverTeamId === b.spec.teamId) ||
          (spotlight.size > 0 && spotlight.has(b.id) && focusNodeId !== coordBody.id);
        if (bKilled && !focusedHere) continue;

        if (b.spec.kind === 'cluster') {
          const tCol = teamColorMap.get(b.spec.teamId) ?? this.resolveColor(b.spec.teamColor || C.groupPurple);
          drawCoordSpoke(b, tCol, Boolean(b.spec.clusterMeta?.workingCount), false);
        } else if (b.spec.tier === 'overseer') {
          drawCoordSpoke(b, C.violet, !bKilled, true);
        } else if (b.spec.kind === 'actor' && !b.spec.teamId) {
          drawCoordSpoke(b, C.accent, !bKilled, false);
        }
      }

      // 2c. If a specific leaf worker under @coordinator is hovered/selected, reveal its direct spoke in spotlight
      if (focusNodeId && focusNodeId !== coordBody.id) {
        const fb = this.activeBodyById.get(focusNodeId);
        if (
          fb &&
          fb.spec.kind === 'actor' &&
          fb.spec.teamId &&
          teamHubById.get(fb.spec.teamId) !== fb &&
          (fb.spec.parent === 'coordinator' || !fb.spec.parent)
        ) {
          const tCol = teamColorMap.get(fb.spec.teamId) ?? C.accent;
          drawCoordSpoke(fb, tCol, true, false);
        }
      }
    }

    // 2d. Subtle intra-team lead/hub -> member structure (culls off-screen & low-zoom dead hairlines on massive graphs)
    const skipLowZoomDeadTree = massiveGraph && this.camZ < 0.42 && spotlight.size === 0;
    for (const [tid, members] of teamMembersMap.entries()) {
      if (members.length <= 1) continue;
      const hub = teamHubById.get(tid);
      if (!hub) continue;
      const tCol = teamColorMap.get(tid) ?? C.border2;
      const memberSet = new Set(members.map((m) => m.id));
      const hasFormalLead = hub.spec.tier === 'sub_orchestrator';

      for (const m of members) {
        if (m === hub) continue;
        if (skipLowZoomDeadTree && isKilledSpec(m.spec)) continue;
        const parentBody =
          m.spec.parent && m.spec.parent !== 'coordinator' && memberSet.has(m.spec.parent)
            ? this.activeBodyById.get(m.spec.parent) ?? hub
            : hub;
        if (parentBody === m) continue;
        const minX = Math.min(parentBody.x, m.x);
        const maxX = Math.max(parentBody.x, m.x);
        const minY = Math.min(parentBody.y, m.y);
        const maxY = Math.max(parentBody.y, m.y);
        if (maxX < viewMinX || minX > viewMaxX || maxY < viewMinY || minY > viewMaxY) continue;

        const touchesFocus = Boolean(focusNodeId && (focusNodeId === parentBody.id || focusNodeId === m.id));
        const inSpot = spotlight.size > 0 && spotlight.has(parentBody.id) && spotlight.has(m.id);
        const dim = spotlight.size > 0 && !inSpot;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(parentBody.x, parentBody.y);
        ctx.lineTo(m.x, m.y);
        ctx.strokeStyle = tCol;
        ctx.lineWidth = touchesFocus ? 1.3 : 0.92;
        ctx.globalAlpha = dim
          ? 0.02
          : touchesFocus
            ? 0.52
            : inSpot
              ? 0.28
              : m.spec.killed
                ? hasFormalLead
                  ? 0.115
                  : 0.08
                : hasFormalLead
                  ? 0.185
                  : 0.145;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2e. Ghost proposal tethers
    for (const sp of this.springs) {
      if (sp.kind !== 'ghost') continue;
      const inSpot = spotlight.size > 0 && spotlight.has(sp.a.id) && spotlight.has(sp.b.id);
      const dim = spotlight.size > 0 && !inSpot;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sp.a.x, sp.a.y);
      ctx.lineTo(sp.b.x, sp.b.y);
      ctx.strokeStyle = sp.b.spec.ghostMeta?.conflict ? C.warn : C.accent;
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.globalAlpha = dim ? 0.05 : 0.65;
      ctx.stroke();
      ctx.restore();
    }
    ctx.setLineDash([]);

    // ------------------------------------------------------------------------
    // Layer 2b: Outer Task Tabula Tethers (connects outer task cards -> workers/teams)
    // ------------------------------------------------------------------------
    const matchesTaskSearch = (spec: NeuralTaskTabulaSpec): boolean => {
      if (!searchQ) return true;
      return (
        spec.title.toLowerCase().includes(searchQ) ||
        spec.subtitle.toLowerCase().includes(searchQ) ||
        spec.teamId.toLowerCase().includes(searchQ) ||
        spec.ownedFiles.some((f) => f.toLowerCase().includes(searchQ)) ||
        spec.connectedNodeIds.some((id) => {
          const nb = this.activeBodyById.get(id);
          return nb ? matchesSearch(nb.spec) : false;
        })
      );
    };

    const isTaskSpotlighted = (tb: TaskBody): boolean => {
      if (focusTaskId === tb.id) return true;
      if (focusNodeId && tb.spec.connectedNodeIds.includes(focusNodeId)) return true;
      if (this.hoverTeamId && tb.spec.teamId === this.hoverTeamId) return true;
      return false;
    };

    const getTaskLiveDims = (tb: TaskBody, hot: boolean): { w: number; h: number; compact: boolean } => {
      const compact = shouldUseCompactTaskPill(this.camZ, this.activeTasks.length, hot && !tb.spec.collapsed);
      if (!compact) return { w: tb.w, h: tb.h, compact: false };
      // Sleek compact zoom pill capped inside the expanded card footprint so hover expansion never flickers
      const maxW = tb.spec.collapsed ? TASK_COLLAPSED_W : Math.max(tb.w, TASK_CARD_W) - 4;
      const maxH = tb.spec.collapsed ? 38 : Math.min(50, Math.max(40, tb.h));
      const pillH = Math.min(maxH, Math.max(36, 14 / Math.max(0.24, this.camZ)));
      const pillW = Math.min(maxW, Math.max(186, Math.min(262, pillH * 5.2)));
      return { w: pillW, h: pillH, compact: true };
    };

    if (this.activeTasks.length > 0) {
      for (const tb of this.activeTasks) {
        const hot = isTaskSpotlighted(tb);
        const taskDim =
          ((spotlight.size > 0 || focusTaskId !== null) && !hot) ||
          !matchesTaskSearch(tb.spec);
        const col = this.resolveColor(tb.spec.color || C.accent);
        const dims = getTaskLiveDims(tb, hot);
        const sock = this.clipRectSocket(tb.x, tb.y, dims.w / 2, dims.h / 2, 0, 0);

        for (const cid of tb.spec.connectedNodeIds) {
          const nb = this.activeBodyById.get(cid);
          if (!nb) continue;
          const mx = (sock.x + nb.x) / 2;
          const my = (sock.y + nb.y) / 2;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(sock.x, sock.y);
          ctx.quadraticCurveTo(mx, my, nb.x, nb.y);
          ctx.strokeStyle = col;
          ctx.lineWidth = hot ? 2.1 : 1.15;
          ctx.setLineDash(tb.spec.status === 'working' || hot ? [] : [4, 4]);
          ctx.globalAlpha = taskDim ? 0.06 : hot ? 0.85 : 0.25;
          ctx.stroke();
          ctx.setLineDash([]);

          // Active work pulse bead flowing between working node and its outer Task Tabula
          if (
            !taskDim &&
            !this.reducedMotion &&
            (nb.spec.status === 'working' || nb.spec.status === 'starting') &&
            !nb.spec.killed
          ) {
            const u = (this.tAnim * 0.48) % 1;
            const px = nb.x + (sock.x - nb.x) * u;
            const py = nb.y + (sock.y - nb.y) * u;
            ctx.globalAlpha = 0.88;
            ctx.fillStyle = col;
            ctx.beginPath();
            ctx.arc(px, py, 3, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.restore();
        }
      }
    }

    // ------------------------------------------------------------------------
    // Layer 3: Cooperation-First Curved Discussion Arcs + Luminous Packets + Count Badges
    // ------------------------------------------------------------------------
    const edgeRenderRank = (e: NeuralEdgeSpec): number => {
      if (e.activeNow || e.key === focusEdgeKey) return 5;
      if (focusNodeId && (e.from === focusNodeId || e.to === focusNodeId)) return 4;
      const a = this.activeBodyById.get(e.from);
      const b = this.activeBodyById.get(e.to);
      if (!a || !b) return 0;
      const isOnlyAll = e.direct === 0 && e.viaGroup === 0;
      if (isOnlyAll) return 0;
      const isCoord = a.spec.tier === 'coordinator' || b.spec.tier === 'coordinator';
      if (isCoord) return 1;
      const isCrossTeam = a.spec.teamId !== b.spec.teamId && (a.spec.teamId !== '' || b.spec.teamId !== '');
      return isCrossTeam ? 3 : 2;
    };

    const sortedEdges = [...data.edges].sort((a, b) => edgeRenderRank(a) - edgeRenderRank(b) || a.count - b.count);

    const edgeLabels: Array<{ x: number; y: number; text: string; color: string; bold: boolean; alpha: number }> = [];

    for (const e of sortedEdges) {
      const a = this.activeBodyById.get(e.from);
      const b = this.activeBodyById.get(e.to);
      if (!a || !b) continue;

      // Frustum cull off-screen edges cheaply before curve math or gradient creation
      const eMinX = Math.min(a.x, b.x) - 52;
      const eMaxX = Math.max(a.x, b.x) + 52;
      const eMinY = Math.min(a.y, b.y) - 52;
      const eMaxY = Math.max(a.y, b.y) + 52;
      if (eMaxX < viewMinX || eMinX > viewMaxX || eMaxY < viewMinY || eMinY > viewMaxY) continue;

      const isSelectedEdge = focusEdgeKey === e.key;
      const touchesFocus = Boolean(focusNodeId && (e.from === focusNodeId || e.to === focusNodeId));
      const isHot = e.activeNow || isSelectedEdge || touchesFocus;
      const dim = spotlight.size > 0 && !isHot;

      const isCoordEdge = a.spec.tier === 'coordinator' || b.spec.tier === 'coordinator';
      // Hide stale historical coordinator<->killed arcs by default (reveal smoothly on hover/selection/activeNow)
      if (isCoordEdge && !isHot) {
        const otherNode = a.spec.tier === 'coordinator' ? b : a;
        if (isKilledSpec(otherNode.spec)) continue;
      }
      const isCrossTeam = !isCoordEdge && a.spec.teamId !== b.spec.teamId && (a.spec.teamId !== '' || b.spec.teamId !== '');
      const isPeerIntraTeam = !isCoordEdge && !isCrossTeam;
      const isOnlyAll = e.direct === 0 && e.viaGroup === 0;
      const isGroupEdge = e.activeViaGroup || (e.viaGroup > 0 && e.direct === 0);

      const { mx, my } = computeQuadControl(a.x, a.y, b.x, b.y, e.hasReverse);
      const fromTeamCol = (a.spec.teamId && teamColorMap.get(a.spec.teamId)) || C.accent;
      const toTeamCol = (b.spec.teamId && teamColorMap.get(b.spec.teamId)) || C.gold;

      const solidStroke =
        e.activeNow && e.channelColor
          ? this.resolveColor(e.channelColor)
          : e.hasArtifactAttachment && isHot
            ? C.violet
            : isGroupEdge
              ? C.groupPurple
              : isCrossTeam && !isOnlyAll
                ? isHot
                  ? C.gold
                  : toTeamCol
                : isPeerIntraTeam && !isOnlyAll
                  ? isHot
                    ? C.accent
                    : fromTeamCol
                  : isHot
                    ? C.accent
                    : C.fg2;

      let strokeStyle: string | CanvasGradient = solidStroke;
      if (
        isCrossTeam &&
        !isOnlyAll &&
        !e.activeNow &&
        !isGroupEdge &&
        !(e.hasArtifactAttachment && isHot) &&
        !(massiveGraph && !isHot && this.camZ < 0.55)
      ) {
        const edgeLen = Math.hypot(b.x - a.x, b.y - a.y);
        if (edgeLen > 4) {
          const grad = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
          grad.addColorStop(0, fromTeamCol);
          if (isHot) grad.addColorStop(0.5, C.gold);
          grad.addColorStop(1, toTeamCol);
          strokeStyle = grad;
        }
      }

      const weightNorm = Math.min(1, Math.log2(e.count + 1) / 4.2);
      const width =
        e.activeNow || isSelectedEdge
          ? 2.75
          : touchesFocus
            ? 2.25
            : isOnlyAll
              ? 1.0
              : isCrossTeam
                ? Math.min(3.6, 1.5 + Math.log2(e.count + 1) * 0.56)
                : isPeerIntraTeam
                  ? Math.min(3.0, 1.25 + Math.log2(e.count + 1) * 0.48)
                  : Math.min(2.1, 0.95 + Math.log2(e.count + 1) * 0.28);

      const alpha = dim
        ? 0.04
        : e.activeNow || isSelectedEdge
          ? 0.96
          : touchesFocus
            ? 0.9
            : isOnlyAll
              ? data.isScrubbing
                ? 0.11
                : 0.16
              : isCrossTeam
                ? data.isScrubbing
                  ? 0.34
                  : 0.54 + weightNorm * 0.24
                : isPeerIntraTeam
                  ? data.isScrubbing
                    ? 0.28
                    : 0.42 + weightNorm * 0.2
                  : data.isScrubbing
                    ? 0.14
                    : 0.18 + weightNorm * 0.13;

      ctx.save();
      ctx.lineCap = 'round';

      // Soft luminous underglow for cross-team cooperation bridges & spotlighted discussions
      if (!dim && !isOnlyAll && (isHot || isCrossTeam)) {
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.quadraticCurveTo(mx, my, b.x, b.y);
        ctx.strokeStyle = strokeStyle;
        ctx.lineWidth = width + (isCrossTeam ? 3.8 : 3.2);
        ctx.globalAlpha = alpha * (isHot ? 0.25 : 0.18);
        ctx.stroke();
      }

      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.quadraticCurveTo(mx, my, b.x, b.y);
      ctx.strokeStyle = strokeStyle;
      ctx.lineWidth = width;
      if (isOnlyAll && !e.activeNow) ctx.setLineDash([4, 5]);
      ctx.globalAlpha = alpha;
      ctx.stroke();
      ctx.setLineDash([]);

      // Crisp directional arrowhead cleanly placed right outside destination node boundary
      if (!dim && (isHot || (e.count >= 1 && (this.camZ >= 0.36 || isCrossTeam)))) {
        const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        const clearSpan = Math.max(4, dist - a.r - b.r);
        const tArrow = Math.max(0.54, Math.min(0.95, 1 - (b.r + 3.5) / dist));
        const tip = quadPointAt(a.x, a.y, mx, my, b.x, b.y, tArrow);
        const tan = quadTangentAt(a.x, a.y, mx, my, b.x, b.y, tArrow);
        const ang = Math.atan2(tan.y, tan.x);
        const rawArrowLen = isHot ? 8.2 : isCrossTeam ? 7.2 : 5.8;
        const arrowLen = Math.min(rawArrowLen, Math.max(4.4, clearSpan * 0.48));
        ctx.fillStyle = solidStroke;
        ctx.globalAlpha = Math.min(1, alpha + 0.18);
        ctx.beginPath();
        ctx.moveTo(tip.x, tip.y);
        ctx.lineTo(tip.x - Math.cos(ang - 0.42) * arrowLen, tip.y - Math.sin(ang - 0.42) * arrowLen);
        ctx.lineTo(tip.x - Math.cos(ang + 0.42) * arrowLen, tip.y - Math.sin(ang + 0.42) * arrowLen);
        ctx.closePath();
        ctx.fill();
      }

      // Moving luminous light packet on active or selected edge (and gentle flow glint on hovered neighborhood edges!)
      if ((e.activeNow || isSelectedEdge) && !dim) {
        const u = this.reducedMotion ? 0.72 : (this.tAnim * 0.62) % 1;
        const pt = quadPointAt(a.x, a.y, mx, my, b.x, b.y, u);
        ctx.globalAlpha = 0.34;
        ctx.fillStyle = solidStroke;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 7.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = 1;
        ctx.fillStyle = solidStroke;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 3.6, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = '#ffffff';
        ctx.globalAlpha = 0.85;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (touchesFocus && !dim && !this.reducedMotion && !isOnlyAll) {
        const u = (this.tAnim * 0.44 + (e.from.length % 5) * 0.17) % 1;
        const pt = quadPointAt(a.x, a.y, mx, my, b.x, b.y, u);
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = solidStroke;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 5.2, 0, Math.PI * 2);
        ctx.fill();

        ctx.globalAlpha = 0.92;
        ctx.fillStyle = solidStroke;
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      if (
        !dim &&
        (e.activeNow ||
          isSelectedEdge ||
          touchesFocus ||
          (isCrossTeam && !isOnlyAll && e.count >= 2 && (this.camZ >= 0.38 || e.count >= 4)) ||
          (isPeerIntraTeam && !isOnlyAll && e.count >= 2 && this.camZ >= 0.62) ||
          (e.count > 1 && this.camZ >= 0.72))
      ) {
        const mid = quadPointAt(a.x, a.y, mx, my, b.x, b.y, 0.5);
        edgeLabels.push({
          x: mid.x,
          y: mid.y,
          text: String(e.count),
          color: isHot || isCrossTeam ? solidStroke : C.fg2,
          bold: isHot || isCrossTeam,
          alpha: isHot ? 0.96 : isCrossTeam ? 0.86 : 0.74,
        });
      }
    }

    const edgeFontSize = Math.max(11.5, Math.min(16, 12 / Math.max(0.65, Math.min(1.1, this.camZ))));
    const placedEdgeRects: Rect2D[] = [];
    edgeLabels.sort((a, b) => Number(b.bold) - Number(a.bold) || Number(b.text) - Number(a.text));
    for (const lbl of edgeLabels) {
      const sx = lbl.x * this.camZ + this.camX;
      const sy = lbl.y * this.camZ + this.camY;
      const r: Rect2D = { x: sx - 11, y: sy - 9, w: 22, h: 18 };
      if (!lbl.bold && placedEdgeRects.some((p) => rectsOverlap(p, r))) continue;
      placedEdgeRects.push(r);
      ctx.save();
      ctx.globalAlpha = lbl.alpha;
      ctx.font = `${lbl.bold ? '700' : '600'} ${edgeFontSize.toFixed(1)}px ${C.mono}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = C.bg;
      ctx.strokeText(lbl.text, lbl.x, lbl.y);
      ctx.fillStyle = lbl.color;
      ctx.fillText(lbl.text, lbl.x, lbl.y);
      ctx.restore();
    }

    // ------------------------------------------------------------------------
    // Layer 4: Live Lock Contention Amber Arcs
    // ------------------------------------------------------------------------
    if (data.isLive && data.locks.length > 0) {
      const lockHolders = (l: ResourceLockInfo) =>
        l.holders?.length ? l.holders.map((h) => h.holder) : [l.holder];
      const locksToDraw = data.selectedLockName
        ? data.locks.filter((l) => l.name === data.selectedLockName)
        : focusNodeId
          ? data.locks.filter((l) => lockHolders(l).includes(focusNodeId) || l.waiters.includes(focusNodeId))
          : [];

      for (const lk of locksToDraw) {
        const holderBodies = lockHolders(lk)
          .map((hid) => this.activeBodyById.get(hid))
          .filter((b): b is NeuralBody => Boolean(b));
        if (holderBodies.length === 0) continue;
        const slotSuffix =
          (lk.effectiveConcurrency ?? 1) > 1 || holderBodies.length > 1
            ? ` ${holderBodies.length}/${lk.effectiveConcurrency ?? holderBodies.length}`
            : '';
        for (const wid of lk.waiters) {
          const wb = this.activeBodyById.get(wid);
          if (!wb) continue;
          holderBodies.forEach((hb, idx) => {
            ctx.save();
            ctx.strokeStyle = C.warn;
            ctx.lineWidth = idx === 0 ? 2.2 : 1.5;
            ctx.setLineDash([6, 4]);
            ctx.lineDashOffset = this.reducedMotion ? 0 : -this.tAnim * 24;
            ctx.globalAlpha = idx === 0 ? 0.92 : 0.6;
            ctx.beginPath();
            ctx.moveTo(wb.x, wb.y);
            ctx.lineTo(hb.x, hb.y);
            ctx.stroke();
            ctx.setLineDash([]);

            if (idx === 0) {
              const mx = (wb.x + hb.x) / 2;
              const my = (wb.y + hb.y) / 2 - 10;
              ctx.font = `600 12.5px ${C.mono}`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.lineWidth = 3.5;
              ctx.strokeStyle = C.bg;
              ctx.strokeText(`🔒 ${lk.name}${slotSuffix}`, mx, my);
              ctx.fillStyle = C.warn;
              ctx.fillText(`🔒 ${lk.name}${slotSuffix}`, mx, my);
            }
            ctx.restore();
          });
        }
      }
    }

    // ------------------------------------------------------------------------
    // Layer 5: Glowing Activity-Scaled Nodes + Context Rings (frustum culled + zoom-adaptive LOD!)
    // ------------------------------------------------------------------------
    const pulseWave = this.reducedMotion ? 0.5 : 0.5 + 0.5 * Math.sin(this.tAnim * 3.1);

    for (let bIdx = 0; bIdx < this.activeBodies.length; bIdx++) {
      const b = this.activeBodies[bIdx];
      const padBound = b.r + 22;
      if (
        b.x + padBound < viewMinX ||
        b.x - padBound > viewMaxX ||
        b.y + padBound < viewMinY ||
        b.y - padBound > viewMaxY
      ) {
        continue;
      }

      const s = b.spec;
      const sc = this.statusColor(s.status);
      const isMatch = matchesSearch(s);
      const dim = (spotlight.size > 0 && !spotlight.has(b.id)) || !isMatch;
      const isSel = data.selectedNodeId === b.id || this.hoverNodeId === b.id;
      const isFocusedOrSpot = isSel || (spotlight.size > 0 && spotlight.has(b.id));
      const isWorking = s.presentAtStep && !s.killed && (s.status === 'working' || s.status === 'starting');
      const isApproval = s.presentAtStep && !s.killed && s.status === 'needs_approval';
      const screenR = b.r * this.camZ;
      const microDetail = screenR < 4.2 && !isSel && !isFocusedOrSpot && s.kind === 'actor' && s.tier !== 'coordinator';
      const lowDetail =
        !microDetail &&
        massiveGraph &&
        screenR < 6.8 &&
        !isSel &&
        !isFocusedOrSpot &&
        s.kind === 'actor' &&
        s.tier !== 'coordinator';
      const baseAlpha = !s.presentAtStep
        ? 0.22
        : s.killed
          ? isFocusedOrSpot
            ? 0.95
            : 0.58
          : s.kind === 'ghost'
            ? 0.82
            : 1;

      const isCoopPeer = cooperatingPeers.has(b.id);
      ctx.save();
      ctx.globalAlpha = dim ? Math.min(0.13, baseAlpha) : baseAlpha;

      // Subtle breathing halo ONLY for active/selected/approval/working/cooperating-peer/search-matched nodes
      if (isSel || s.isActiveSender || s.isActiveTarget || isApproval || (searchQ && isMatch)) {
        const haloColor = isApproval
          ? C.warn
          : isSel
            ? C.accent
            : s.isActiveGroupTarget
              ? C.groupPurple
              : s.isActiveSender
                ? C.ok
                : C.accent;
        const haloR = b.r + (isApproval ? 8 + pulseWave * 3 : 7);
        ctx.beginPath();
        ctx.arc(b.x, b.y, haloR, 0, Math.PI * 2);
        ctx.fillStyle = this.rgba(haloColor, isApproval ? 0.26 : 0.2);
        ctx.fill();
      } else if (isCoopPeer && !dim) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 5.5, 0, Math.PI * 2);
        ctx.fillStyle = this.rgba(C.gold, 0.17);
        ctx.fill();
      } else if (isWorking && !dim) {
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 4.5 + pulseWave * 2.5, 0, Math.PI * 2);
        ctx.fillStyle = this.rgba(C.ok, 0.08 + pulseWave * 0.12);
        ctx.fill();
      }

      // Collapsed team cluster orb gets a soft miniature nebula ring
      if (s.kind === 'cluster') {
        const tCol = this.resolveColor(s.teamColor || C.groupPurple);
        const grad = ctx.createRadialGradient(b.x, b.y, 4, b.x, b.y, b.r + 16);
        grad.addColorStop(0, this.rgba(tCol, 0.34));
        grad.addColorStop(1, this.rgba(tCol, 0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 16, 0, Math.PI * 2);
        ctx.fill();
      }

      // Subtle warm glow behind orchestrator & sub-orchestrator nodes
      const isCoordNode = s.kind === 'actor' && s.tier === 'coordinator';
      const isSubOrchNode = s.kind === 'actor' && s.tier === 'sub_orchestrator';
      const isGoldenNode = isCoordNode || isSubOrchNode;
      if (isGoldenNode && !s.killed && !dim && !microDetail) {
        const glowR = b.r + (isCoordNode ? 14 : 9);
        const glow = ctx.createRadialGradient(b.x, b.y, b.r * 0.45, b.x, b.y, glowR);
        glow.addColorStop(0, isCoordNode ? 'rgba(245, 158, 11, 0.36)' : 'rgba(234, 138, 21, 0.26)');
        glow.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(b.x, b.y, glowR, 0, Math.PI * 2);
        ctx.fill();
      }

      // Main circular node body
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
      if (isGoldenNode) {
        if (microDetail || lowDetail) {
          ctx.fillStyle = s.killed ? '#664219' : isCoordNode ? '#e8820c' : '#d9720a';
        } else {
          const grad = ctx.createRadialGradient(
            b.x - b.r * 0.3,
            b.y - b.r * 0.32,
            b.r * 0.12,
            b.x,
            b.y,
            b.r * 1.05,
          );
          if (s.killed) {
            grad.addColorStop(0, '#7c5120');
            grad.addColorStop(1, '#4a2e10');
          } else if (isCoordNode) {
            grad.addColorStop(0, '#ffb938');
            grad.addColorStop(0.55, '#e8820c');
            grad.addColorStop(1, '#b54d06');
          } else {
            grad.addColorStop(0, '#f7a528');
            grad.addColorStop(0.58, '#d9720a');
            grad.addColorStop(1, '#9e4306');
          }
          ctx.fillStyle = grad;
        }
      } else {
        ctx.fillStyle = s.kind === 'ghost' ? this.rgba(C.card, 0.72) : C.card;
      }
      ctx.fill();

      const borderCol = isSel
        ? C.accent
        : s.kind === 'cluster'
          ? teamColorMap.get(s.teamId) ?? this.resolveColor(s.teamColor || C.groupPurple)
          : s.kind === 'ghost'
            ? s.ghostMeta?.conflict
              ? C.warn
              : C.accent
            : s.tier === 'overseer'
              ? C.violet
              : s.tier === 'deep_worker'
                ? '#22d3ee'
                : s.tier === 'sub_orchestrator'
                  ? '#fcd34d'
                  : s.tier === 'coordinator'
                    ? s.isActiveSender
                      ? C.ok
                      : '#fde68a'
                    : s.teamId
                      ? teamColorMap.get(s.teamId) ?? sc
                      : sc;

      ctx.lineWidth = isSel
        ? 2.8
        : s.tier === 'coordinator'
          ? 2.6
          : s.kind === 'cluster' || (s.tier === 'sub_orchestrator' && !s.killed)
            ? 2.3
            : s.killed
              ? b.r < 13
                ? 1.35
                : 1.7
              : 1.85;
      ctx.strokeStyle = borderCol;
      const useDash =
        !microDetail &&
        !(lowDetail && s.killed) &&
        (s.tier === 'overseer' || s.tier === 'deep_worker' || s.killed || !s.presentAtStep || s.kind === 'ghost');
      if (useDash) {
        ctx.setLineDash(s.tier === 'deep_worker' ? [2.2, 2.0] : s.killed && b.r < 13 ? [2.6, 2.0] : [3.5, 2.5]);
      }
      ctx.stroke();
      if (useDash) ctx.setLineDash([]);

      // Context occupancy outer progress arc (only when contextMax is known and visible at zoom!)
      if (!microDetail && s.kind === 'actor' && s.contextMax && s.contextMax > 0 && s.contextUsed > 0) {
        const pct = Math.max(0.03, Math.min(1, s.contextUsed / s.contextMax));
        const arcColor = pct >= 0.85 ? C.err : pct >= 0.7 ? C.warn : C.accent;
        // Subtle background track
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 3.8, 0, Math.PI * 2);
        ctx.strokeStyle = this.rgba(C.fg, 0.08);
        ctx.lineWidth = 2;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r + 3.8, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pct);
        ctx.strokeStyle = arcColor;
        ctx.lineWidth = 2.3;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      // Inner brand logo (Gemini 4-point sparkle / Codex 6-petal blossom / lightweight LOD mark at low zoom)
      if (s.kind === 'cluster' && s.clusterMeta) {
        this.drawTeamRuntimeEmblem(ctx, b.x, b.y, b.r, s.clusterMeta.runtimeMix, 'orb');

        // Crisp member count badge tucked neatly on the outer bottom-right rim so it never blocks the logo
        const badgeText = String(s.clusterMeta.memberCount);
        const badgeFont = `700 10.5px ${C.mono}`;
        ctx.font = badgeFont;
        const bw = Math.max(17, this.measureTextCached(ctx, badgeFont, badgeText) + 8);
        const bh = 16;
        const bx = b.x + b.r * 0.82;
        const by = b.y + b.r * 0.82;
        ctx.fillStyle = C.bg;
        this.roundRect(ctx, bx - bw / 2 - 1.4, by - bh / 2 - 1.4, bw + 2.8, bh + 2.8, bh / 2 + 1.4);
        ctx.fill();
        ctx.fillStyle = C.card;
        ctx.strokeStyle =
          s.status === 'needs_approval'
            ? C.warn
            : s.status === 'working'
              ? C.ok
              : borderCol;
        ctx.lineWidth = 1.4;
        this.roundRect(ctx, bx - bw / 2, by - bh / 2, bw, bh, bh / 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = C.fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(badgeText, bx, by + 0.5);
      } else if (s.kind === 'ghost') {
        ctx.fillStyle = s.ghostMeta?.conflict ? C.warn : C.accent;
        ctx.font = `700 11.5px ${C.mono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('+', b.x, b.y + 0.5);
      } else if (microDetail) {
        // Sub-9px zoomed-out node: crisp inner dot (avoids 3000+ micro-petal arcs on 500-node overviews!)
        const isGemini = s.runtime === 'gemini';
        ctx.fillStyle = isGoldenNode ? '#fffdf7' : isGemini ? C.violet : isWorking ? C.ok : borderCol;
        ctx.beginPath();
        ctx.arc(b.x, b.y, Math.max(2, b.r * 0.34), 0, Math.PI * 2);
        ctx.fill();
      } else if (lowDetail) {
        const isGemini = s.runtime === 'gemini';
        const logoR = b.r * 0.48;
        const logoColor =
          s.killed
            ? isGoldenNode
              ? 'rgba(255, 245, 220, 0.84)'
              : isGemini
                ? this.rgba(C.violet, 0.82)
                : C.fg2
            : isGoldenNode
              ? '#fffdf7'
              : isGemini
                ? C.violet
                : C.fg;
        if (isGemini) {
          ctx.fillStyle = logoColor;
          ctx.beginPath();
          ctx.moveTo(b.x, b.y - logoR);
          ctx.lineTo(b.x + logoR * 0.72, b.y);
          ctx.lineTo(b.x, b.y + logoR);
          ctx.lineTo(b.x - logoR * 0.72, b.y);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.strokeStyle = logoColor;
          ctx.lineWidth = Math.max(1.2, b.r * 0.14);
          ctx.beginPath();
          ctx.arc(b.x, b.y, logoR * 0.78, 0, Math.PI * 2);
          ctx.stroke();
        }
        if (!s.killed && (isWorking || isApproval)) {
          ctx.beginPath();
          ctx.arc(b.x + b.r * 0.72, b.y + b.r * 0.72, 3.8, 0, Math.PI * 2);
          ctx.fillStyle = sc;
          ctx.fill();
        }
      } else {
        const isGemini = s.tier === 'coordinator' || s.runtime === 'gemini';
        const logoR = b.r * (isGemini ? 0.58 : 0.63);
        const logoColor =
          s.killed && !isFocusedOrSpot
            ? isGoldenNode
              ? 'rgba(255, 245, 220, 0.86)'
              : isGemini
                ? this.rgba(C.violet, 0.82)
                : C.fg2
            : isGoldenNode
              ? '#fffdf7'
              : isGemini
                ? C.violet
                : C.fg;
        if (isGemini) {
          this.drawGeminiLogo(ctx, b.x, b.y, logoR, logoColor);
        } else {
          this.drawCodexLogo(ctx, b.x, b.y, logoR, logoColor);
        }

        // Crisp status pip tucked on bottom-right rim for worker/lead/overseer nodes
        if (s.tier !== 'coordinator') {
          const pipX = b.x + b.r * 0.72;
          const pipY = b.y + b.r * 0.72;
          const pipR = s.killed
            ? Math.max(2.1, Math.min(2.8, b.r * 0.24))
            : isWorking || isApproval
              ? 4.2
              : 3.4;
          ctx.beginPath();
          ctx.arc(pipX, pipY, pipR + (s.killed ? 0.95 : 1.2), 0, Math.PI * 2);
          ctx.fillStyle = C.bg;
          ctx.fill();

          ctx.beginPath();
          ctx.arc(pipX, pipY, pipR, 0, Math.PI * 2);
          if (s.status === 'waiting') {
            ctx.fillStyle = C.card;
            ctx.fill();
            ctx.strokeStyle = C.fg2;
            ctx.lineWidth = 1.4;
            ctx.stroke();
          } else {
            ctx.fillStyle = sc;
            ctx.fill();
          }
        }
      }

      // Micro signal badges around top-right / top-left (minimal, zero clutter)
      if (!dim && !microDetail && s.kind === 'actor') {
        let badgeOffsetY = -b.r + 1;
        const badgeX = b.x + b.r + 5;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        if (data.isLive && (s.locksHeld.length > 0 || s.locksWaiting.length > 0)) {
          ctx.font = `11px ${C.font}`;
          ctx.fillStyle = C.warn;
          ctx.fillText(s.locksHeld.length > 0 ? '🔒' : '⏳', badgeX, badgeOffsetY);
          badgeOffsetY += 12;
        }
        if (data.isLive && s.pendingProposalIds.length > 0) {
          ctx.font = `700 11px ${C.mono}`;
          ctx.fillStyle = C.accent;
          ctx.fillText('⑂', badgeX, badgeOffsetY);
          badgeOffsetY += 12;
        }
        if (s.artifactCount > 0) {
          ctx.fillStyle = C.violet;
          ctx.beginPath();
          ctx.arc(b.x - b.r - 3.5, b.y - b.r + 3.5, 3, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }

    // ------------------------------------------------------------------------
    // Layer 6: Foreground Team Header Pills (pan-invariant cache!) + Collision-Smart Crisp Node Labels
    // (Drawn AFTER all edges & node icons so team headers are NEVER obscured!)
    // ------------------------------------------------------------------------
    const placedLabels: Rect2D[] = [];

    // 6a. Place & draw foreground team header pills avoiding node icons and other team headers
    if (pendingTeamHeaders.length > 0) {
      const maxTeamFont = largeSwarm ? 19.5 : 22;
      const teamFontSize = Math.max(13, Math.min(maxTeamFont, 14 / Math.max(0.54, Math.min(1.1, this.camZ))));
      const teamFont = `600 ${teamFontSize.toFixed(1)}px ${C.font}`;
      const iconS = teamFontSize * 0.48;
      const iconW = iconS * 2.2;
      const iconGap = 6;
      const pillH = Math.max(24, teamFontSize + 9);

      const pendingById = new Map<
        string,
        PendingTeamHeader & { labelText: string; contentW: number; pillW: number }
      >();
      const candidateInputs: TeamHeaderCandidateInput[] = [];

      ctx.font = teamFont;
      for (const ph of pendingTeamHeaders) {
        const labelText = `#${ph.team.id}${ph.team.pastCount > 0 ? ` (+${ph.team.pastCount} past)` : ''} ▾`;
        const textW = this.measureTextCached(ctx, teamFont, labelText);
        const contentW = iconW + iconGap + textW;
        const pillW = contentW + 18;
        const priority =
          ph.teamHovered || ph.team.targetedNow
            ? 0
            : ph.hasSpotlight
              ? 1
              : ph.team.workingCount > 0 || ph.team.approvalCount > 0
                ? 2
                : 3 + Math.max(0, 20 - ph.memberCount) * 0.05;
        pendingById.set(ph.team.id, { ...ph, labelText, contentW, pillW });
        candidateInputs.push({
          teamId: ph.team.id,
          cx: ph.cx,
          cy: ph.cy,
          hullR: ph.maxR,
          pillW,
          pillH,
          priority,
          hullPolygon: ph.hullPolygon,
        });
      }

      // Header placement overlaps are mathematically invariant to camera pan (camX, camY)!
      // Cache using world-origin camera {x:0, y:0, z:camZ} so panning & ambient pulses do ZERO layout work!
      const headerCacheKey = `${this.physicsVersion}|${this.dataVersion}|${Math.round(this.camZ * 200)}|${this.hoverTeamId ?? ''}|${focusNodeId ?? ''}|${focusEdgeKey ?? ''}|${focusTaskId ?? ''}|${searchQ}`;
      let placements: TeamHeaderPlacementResult[];
      if (this.cachedHeaderKey === headerCacheKey) {
        placements = this.cachedHeaderPlacements;
      } else {
        const coordObstacle = this.activeBodyById.get('coordinator');
        const headerObstacleBodies = coordObstacle
          ? [
              ...this.activeBodies,
              // Reserve a clean label zone directly beneath @coordinator so nearby team pills never collide with "@coordinator"
              { x: coordObstacle.x, y: coordObstacle.y + coordObstacle.r + 22, r: 22 },
              { x: coordObstacle.x - 36, y: coordObstacle.y + coordObstacle.r + 22, r: 14 },
              { x: coordObstacle.x + 36, y: coordObstacle.y + coordObstacle.r + 22, r: 14 },
            ]
          : this.activeBodies;

        placements = resolveTeamHeaderPlacements(candidateInputs, headerObstacleBodies, {
          x: 0,
          y: 0,
          z: this.camZ,
        });
        this.cachedHeaderKey = headerCacheKey;
        this.cachedHeaderPlacements = placements;
      }

      // Draw non-hovered first, hovered/targeted on top
      const drawOrder = [...placements].sort((a, b) => {
        const pa = pendingById.get(a.teamId);
        const pb = pendingById.get(b.teamId);
        return Number(Boolean(pa?.teamHovered || pa?.team.targetedNow)) - Number(Boolean(pb?.teamHovered || pb?.team.targetedNow));
      });

      const simpleHeaderEmblem = massiveGraph && this.camZ < 0.5;
      for (const pl of drawOrder) {
        const ph = pendingById.get(pl.teamId);
        if (!ph) continue;
        const wr = pl.worldRect;
        if (
          wr.x + wr.w < viewMinX ||
          wr.x > viewMaxX ||
          wr.y + wr.h < viewMinY ||
          wr.y > viewMaxY
        ) {
          continue;
        }
        const isActive = ph.teamHovered || ph.team.targetedNow;
        const startX = pl.x - ph.contentW / 2;

        ctx.save();
        ctx.globalAlpha = ph.teamDim ? 0.22 : 1;
        ctx.font = teamFont;
        ctx.textBaseline = 'middle';

        // Crisp subtle pill backdrop so foreground team headers stay readable over dense graphs
        ctx.fillStyle = this.rgba(C.card, isActive ? 0.96 : 0.86);
        ctx.strokeStyle = this.rgba(ph.tCol, isActive ? 0.8 : 0.38);
        ctx.lineWidth = isActive ? 1.35 : 0.95;
        this.roundRect(ctx, wr.x, wr.y, wr.w, wr.h, pillH / 2);
        ctx.fill();
        ctx.stroke();

        if (simpleHeaderEmblem && !isActive) {
          const ex = startX + iconW / 2;
          const ey = pl.y;
          if (ph.team.runtimeMix === 'gemini') {
            ctx.fillStyle = C.violet;
            ctx.beginPath();
            ctx.arc(ex, ey, iconS * 0.72, 0, Math.PI * 2);
            ctx.fill();
          } else if (ph.team.runtimeMix === 'codex') {
            ctx.fillStyle = C.fg;
            ctx.beginPath();
            ctx.arc(ex, ey, iconS * 0.68, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.fillStyle = C.fg;
            ctx.beginPath();
            ctx.arc(ex - iconS * 0.42, ey, iconS * 0.52, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = C.violet;
            ctx.beginPath();
            ctx.arc(ex + iconS * 0.42, ey, iconS * 0.52, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          this.drawTeamRuntimeEmblem(ctx, startX + iconW / 2, pl.y, iconS, ph.team.runtimeMix, 'inline');
        }

        ctx.textAlign = 'left';
        ctx.fillStyle = isActive ? ph.tCol : this.rgba(ph.tCol, 0.94);
        ctx.fillText(ph.labelText, startX + iconW + iconGap, pl.y + 0.3);
        ctx.restore();

        this.teamHeaderHits.push({
          teamId: ph.team.id,
          x: wr.x,
          y: wr.y,
          w: wr.w,
          h: wr.h,
        });
        placedLabels.push({
          x: pl.screenRect.x + this.camX,
          y: pl.screenRect.y + this.camY,
          w: pl.screenRect.w,
          h: pl.screenRect.h,
        });
      }
    }

    // Pre-compute visible node icon screen-space bounds for collision-smart worker labels
    const bodyIconRects = new Map<string, Rect2D>();
    for (let i = 0; i < this.activeBodies.length; i++) {
      const b = this.activeBodies[i];
      if (
        b.x + b.r + 24 < viewMinX ||
        b.x - b.r - 24 > viewMaxX ||
        b.y + b.r + 24 < viewMinY ||
        b.y - b.r - 24 > viewMaxY
      ) {
        continue;
      }
      const sx = b.x * this.camZ + this.camX;
      const sy = b.y * this.camZ + this.camY;
      const sr = Math.max(2, b.r * this.camZ + 2);
      bodyIconRects.set(b.id, { x: sx - sr, y: sy - sr, w: sr * 2, h: sr * 2 });
    }

    // 6b. Place collision-smart worker & orb labels (respecting reserved foreground team headers)
    const labelPriority = (b: NeuralBody): number => {
      const s = b.spec;
      if (this.hoverNodeId === b.id || data.selectedNodeId === b.id) return 0;
      if (s.isActiveSender || s.isActiveTarget) return 1;
      if (s.tier === 'coordinator') return 2;
      if (cooperatingPeers.has(b.id)) return 2.5;
      if (s.kind === 'cluster' || ((s.tier === 'sub_orchestrator' || s.tier === 'overseer') && !s.killed)) return 3;
      if (searchQ && matchesSearch(s)) return 4;
      if (spotlight.has(b.id)) return 5;
      if (s.tier === 'sub_orchestrator' || s.tier === 'overseer') return 5.5;
      if (s.status === 'needs_approval' || s.status === 'working' || s.status === 'starting') return 6;
      if (s.kind === 'ghost') return 7;
      return 8;
    };

    const labelOrder = [...this.activeBodies].sort(
      (a, b) =>
        labelPriority(a) - labelPriority(b) ||
        b.r - a.r,
    );
    const denseMode = this.activeBodies.length >= 26 && this.camZ < 1.15;

    for (const b of labelOrder) {
      if (!bodyIconRects.has(b.id)) continue;
      const s = b.spec;
      const prio = labelPriority(b);
      const isMatch = matchesSearch(s);
      const dim = (spotlight.size > 0 && !spotlight.has(b.id)) || !isMatch;
      const forceShow = prio <= 4 && (prio !== 2.5 || cooperatingPeers.size <= 24);

      if (denseMode && !forceShow && !spotlight.has(b.id) && prio >= 8) continue;

      const labelText =
        s.kind === 'cluster' && s.clusterMeta
          ? `#${s.clusterMeta.teamId} (${s.clusterMeta.memberCount}${s.clusterMeta.workingCount ? `·${s.clusterMeta.workingCount}w` : ''}) ▸`
          : s.kind === 'ghost'
            ? `+${s.name}`
            : `@${s.name}`;

      const baseFontSize = Math.max(13, Math.min(20, 14 / Math.max(0.62, Math.min(1.1, this.camZ))));
      const fontSize =
        s.tier === 'coordinator' || s.kind === 'cluster' || s.tier === 'sub_orchestrator'
          ? baseFontSize + 1.5
          : baseFontSize;
      const bold = prio <= 3 || data.selectedNodeId === b.id || this.hoverNodeId === b.id;
      const labelFont = `${bold ? '600' : '500'} ${fontSize.toFixed(1)}px ${C.font}`;
      ctx.font = labelFont;

      const worldTextW = this.measureTextCached(ctx, labelFont, labelText);
      const labelY = b.y + b.r + fontSize * 0.9 + 6;
      const tw = worldTextW * this.camZ;
      const th = (fontSize + 5) * this.camZ;
      const sx = b.x * this.camZ + this.camX;
      const sy = labelY * this.camZ + this.camY;
      const rect: Rect2D = { x: sx - tw / 2 - 5, y: sy - th / 2, w: tw + 10, h: th };

      if (!forceShow) {
        if (placedLabels.some((p) => rectsOverlap(p, rect))) {
          continue;
        }
        let hitsOtherIcon = false;
        for (const [otherId, iconRect] of bodyIconRects.entries()) {
          if (otherId !== b.id && rectsOverlap(iconRect, rect)) {
            hitsOtherIcon = true;
            break;
          }
        }
        if (hitsOtherIcon) continue;
      }
      placedLabels.push(rect);

      ctx.save();
      ctx.globalAlpha = dim ? 0.12 : !s.presentAtStep ? 0.38 : s.killed ? 0.62 : 0.98;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      // Register collapsed cluster orb label as a clickable expand pill!
      if (s.kind === 'cluster' && s.clusterMeta) {
        const pillW = worldTextW + 18;
        const pillH = Math.max(24, fontSize + 9);
        const tCol = this.resolveColor(s.teamColor || C.fg);
        const hovered = this.hoverTeamId === s.clusterMeta.teamId;
        if (hovered) {
          ctx.fillStyle = this.rgba(C.card, 0.92);
          ctx.strokeStyle = this.rgba(tCol, 0.75);
          ctx.lineWidth = 1.25;
          this.roundRect(ctx, b.x - pillW / 2, labelY - pillH / 2, pillW, pillH, pillH / 2);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.lineWidth = 4;
          ctx.lineJoin = 'round';
          ctx.strokeStyle = C.bg;
          ctx.strokeText(labelText, b.x, labelY);
        }
        ctx.fillStyle = tCol;
        ctx.fillText(labelText, b.x, labelY);

        this.teamHeaderHits.push({
          teamId: s.clusterMeta.teamId,
          x: b.x - pillW / 2,
          y: labelY - pillH / 2,
          w: pillW,
          h: pillH,
        });
      } else {
        ctx.lineWidth = 4;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = C.bg;
        ctx.strokeText(labelText, b.x, labelY);
        ctx.fillStyle = s.kind === 'ghost' ? C.accent : bold ? C.fg : this.rgba(C.fg, 0.88);
        ctx.fillText(labelText, b.x, labelY);
      }
      ctx.restore();
    }

    // ------------------------------------------------------------------------
    // Layer 7: Outer-Edge Task Tabula Cards (Zoom-adaptive sleek compact pills + full detail on hover/zoom!)
    // ------------------------------------------------------------------------
    this.taskToggleHits = [];
    this.taskHitRects = [];
    if (this.activeTasks.length > 0) {
      // Draw unfocused compact pills first and hovered/selected expanded cards on top
      const orderedTasks = [...this.activeTasks].sort(
        (a, b) => Number(isTaskSpotlighted(a) || this.hoverTaskToggleId === a.id) - Number(isTaskSpotlighted(b) || this.hoverTaskToggleId === b.id),
      );

      for (const tb of orderedTasks) {
        const s = tb.spec;
        const hot = isTaskSpotlighted(tb) || this.hoverTaskToggleId === tb.id;
        const taskDim =
          ((spotlight.size > 0 || focusTaskId !== null) && !hot) ||
          !matchesTaskSearch(s);
        const tCol = this.resolveColor(s.color || C.accent);
        const stCol =
          s.status === 'working'
            ? C.ok
            : s.status === 'approval'
              ? C.warn
              : s.status === 'error'
                ? C.err
                : s.status === 'done'
                  ? C.fg3
                  : C.fg2;
        const live = getTaskLiveDims(tb, hot);
        const left = tb.x - live.w / 2;
        const top = tb.y - live.h / 2;

        this.taskHitRects.push({ task: tb, x: left, y: top, w: live.w, h: live.h });

        ctx.save();
        ctx.globalAlpha = taskDim ? 0.16 : s.status === 'done' && !hot ? 0.8 : 0.98;

        if (live.compact) {
          // Sleek zoom-adaptive compact pill marker (status dot + readable title + worker count)
          const radius = live.h / 2;
          if (s.status === 'working' || s.status === 'approval') {
            ctx.fillStyle = this.rgba(s.status === 'approval' ? C.warn : tCol, 0.12);
            this.roundRect(ctx, left - 4, top - 4, live.w + 8, live.h + 8, radius + 4);
            ctx.fill();
          }

          ctx.fillStyle = this.rgba(C.card, 0.94);
          this.roundRect(ctx, left, top, live.w, live.h, radius);
          ctx.fill();

          ctx.save();
          this.roundRect(ctx, left, top, live.w, live.h, radius);
          ctx.clip();
          ctx.fillStyle = this.rgba(tCol, 0.12);
          ctx.fillRect(left, top, live.w, live.h);
          ctx.restore();

          ctx.strokeStyle = hot
            ? C.accent
            : s.status === 'approval'
              ? C.warn
              : s.status === 'error'
                ? C.err
                : this.rgba(tCol, 0.64);
          ctx.lineWidth = hot ? 2.2 : 1.65;
          this.roundRect(ctx, left, top, live.w, live.h, radius);
          ctx.stroke();

          // Inner-facing socket jack dot
          const sock = this.clipRectSocket(tb.x, tb.y, live.w / 2, live.h / 2, 0, 0);
          ctx.fillStyle = C.bg;
          ctx.beginPath();
          ctx.arc(sock.x, sock.y, 4.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = tCol;
          ctx.beginPath();
          ctx.arc(sock.x, sock.y, 2.9, 0, Math.PI * 2);
          ctx.fill();

          const dotR = Math.max(4.5, live.h * 0.13);
          const dotX = left + Math.max(16, live.h * 0.42);
          const midY = tb.y;
          ctx.beginPath();
          ctx.arc(dotX, midY, dotR, 0, Math.PI * 2);
          if (s.status === 'standby') {
            ctx.strokeStyle = stCol;
            ctx.lineWidth = 1.8;
            ctx.stroke();
          } else {
            ctx.fillStyle = stCol;
            ctx.fill();
          }

          // Compact worker count badge on right
          const countFont = Math.max(13, Math.min(18, live.h * 0.36));
          const countTxt = s.workingCount > 0 ? `${s.workingCount}/${s.workerCount}` : `${s.workerCount}a`;
          ctx.font = `700 ${countFont.toFixed(1)}px ${C.mono}`;
          const countW = ctx.measureText(countTxt).width + 14;
          const countH = Math.max(20, live.h * 0.56);
          const countRight = left + live.w - Math.max(10, live.h * 0.24);
          ctx.fillStyle = this.rgba(stCol, 0.18);
          this.roundRect(ctx, countRight - countW, midY - countH / 2, countW, countH, countH / 2);
          ctx.fill();
          ctx.fillStyle = stCol;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(countTxt, countRight - countW / 2, midY + 0.5);

          // Crisp zoom-readable title
          const titleFont = Math.max(15, Math.min(22, live.h * 0.44));
          ctx.font = `600 ${titleFont.toFixed(1)}px ${C.font}`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillStyle = C.fg;
          const titleX = dotX + dotR + 8;
          const availTitleW = Math.max(48, countRight - countW - 8 - titleX);
          ctx.fillText(this.fitText(ctx, s.title, availTitleW), titleX, midY + 0.5);

          ctx.restore();
          continue;
        }

        // Subtle outer glow when hovered/selected or actively worked on
        if (hot || s.status === 'working') {
          ctx.fillStyle = this.rgba(hot ? C.accent : tCol, hot ? 0.18 : 0.09);
          this.roundRect(ctx, left - 4, top - 4, tb.w + 8, tb.h + 8, 12);
          ctx.fill();
        }

        // Card surface
        ctx.fillStyle = this.rgba(C.card, 0.95);
        this.roundRect(ctx, left, top, tb.w, tb.h, 9);
        ctx.fill();

        // Clipped left accent bar + header band tint
        ctx.save();
        this.roundRect(ctx, left, top, tb.w, tb.h, 9);
        ctx.clip();
        ctx.fillStyle = tCol;
        ctx.fillRect(left, top, 4, tb.h);
        ctx.fillStyle = this.rgba(tCol, hot ? 0.16 : 0.08);
        ctx.fillRect(left + 4, top, tb.w - 4, tb.headerH);
        ctx.restore();

        // Card border
        ctx.strokeStyle = hot
          ? C.accent
          : s.status === 'approval'
            ? C.warn
            : s.status === 'error'
              ? C.err
              : this.rgba(tCol, 0.56);
        ctx.lineWidth = hot ? 2.1 : 1.3;
        this.roundRect(ctx, left, top, tb.w, tb.h, 9);
        ctx.stroke();

        // Inner-facing socket jack dot on the edge facing center (0, 0)
        const sock = this.clipRectSocket(tb.x, tb.y, tb.w / 2, tb.h / 2, 0, 0);
        ctx.fillStyle = C.bg;
        ctx.beginPath();
        ctx.arc(sock.x, sock.y, 4.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = hot ? C.accent : tCol;
        ctx.beginPath();
        ctx.arc(sock.x, sock.y, 2.8, 0, Math.PI * 2);
        ctx.fill();

        const padL = left + 12;
        const padR = left + tb.w - 8;

        // Top-right clickable collapse/expand button ('▾' / '▸')
        const toggleW = 20;
        const toggleH = 18;
        const toggleX = padR - toggleW;
        const toggleY = top + 6;
        const toggleHovered = this.hoverTaskToggleId === tb.id;
        ctx.fillStyle = toggleHovered ? this.rgba(tCol, 0.28) : this.rgba(C.fg, 0.07);
        this.roundRect(ctx, toggleX, toggleY, toggleW, toggleH, 5);
        ctx.fill();
        ctx.fillStyle = toggleHovered ? C.fg : C.fg2;
        ctx.font = `700 11px ${C.font}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.collapsed ? '▸' : '▾', toggleX + toggleW / 2, toggleY + toggleH / 2 + 0.5);

        this.taskToggleHits.push({
          taskId: tb.id,
          x: toggleX,
          y: toggleY,
          w: toggleW,
          h: toggleH,
        });

        // Status/steps compact pill left of toggle button
        const badgeTxt =
          s.status === 'approval'
            ? 'approval'
            : s.workingCount > 0
              ? `${s.workingCount}w`
              : s.stepsTotal > 0
                ? `${s.stepsTotal}s`
                : s.status;
        ctx.font = `600 10.5px ${C.mono}`;
        const badgeW = ctx.measureText(badgeTxt).width + 9;
        const badgeRight = toggleX - 5;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = this.rgba(stCol, 0.16);
        this.roundRect(ctx, badgeRight - badgeW, top + 7, badgeW, 16, 8);
        ctx.fill();
        ctx.fillStyle = stCol;
        ctx.fillText(badgeTxt, badgeRight - 4.5, top + 15);

        // Status dot
        ctx.beginPath();
        ctx.arc(padL + 3.5, top + 15, 3.4, 0, Math.PI * 2);
        if (s.status === 'standby') {
          ctx.strokeStyle = stCol;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        } else {
          ctx.fillStyle = stCol;
          ctx.fill();
        }

        // Title lines (full text wrapped cleanly up to 2 lines when expanded)
        ctx.font = `600 13.5px ${C.font}`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = C.fg;
        if (s.collapsed) {
          const avail = Math.max(40, badgeRight - badgeW - 6 - (padL + 12));
          ctx.fillText(this.fitText(ctx, s.title, avail), padL + 12, top + 15);
        } else {
          tb.titleLines.forEach((line, idx) => {
            ctx.fillText(line, idx === 0 ? padL + 12 : padL, top + 15 + idx * TASK_TITLE_LINE_H);
          });

          // Full wrapped task description / focus body
          ctx.font = `400 12.2px ${C.font}`;
          ctx.fillStyle = this.rgba(C.fg, 0.86);
          const bodyTop = top + tb.headerH + 12;
          tb.bodyLines.forEach((line, idx) => {
            ctx.fillText(line, padL, bodyTop + idx * TASK_BODY_LINE_H);
          });

          // Footer metadata strip
          const metaParts = [
            `${s.workerCount} ${s.workerCount === 1 ? 'agent' : 'agents'}`,
            s.stepsTotal > 0 ? `${s.stepsTotal} steps` : null,
            s.artifactCount > 0 ? `▣${s.artifactCount}` : null,
            s.locksCount > 0 ? `🔒${s.locksCount}` : null,
          ].filter(Boolean);
          ctx.font = `500 10.5px ${C.mono}`;
          ctx.fillStyle = C.fg2;
          ctx.fillText(this.fitText(ctx, metaParts.join(' · '), tb.w - 22), padL, top + tb.h - 11.5);
        }

        ctx.restore();
      }
    }

    ctx.restore();
  }

  // ==========================================================================
  // Pointer, Drag, Pan & Zoom Interactions
  // ==========================================================================

  private toWorld(ev: PointerEvent | WheelEvent | MouseEvent): Point2D {
    const rect = this.canvasEl.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left - this.camX) / this.camZ,
      y: (ev.clientY - rect.top - this.camY) / this.camZ,
    };
  }

  private hitBody(wx: number, wy: number): NeuralBody | null {
    const minHit = 15 / Math.max(0.45, this.camZ);
    let best: NeuralBody | null = null;
    let bestScore = Infinity;
    for (let i = this.activeBodies.length - 1; i >= 0; i--) {
      const b = this.activeBodies[i];
      const hitR = Math.max(minHit, b.r + 5);
      const d = Math.hypot(wx - b.x, wy - b.y);
      if (d <= hitR) {
        // Prefer closest node; break near-ties cleanly in favor of live/larger nodes
        const score = d - (b.spec.killed ? 0 : 1.5);
        if (score < bestScore) {
          bestScore = score;
          best = b;
        }
      }
    }
    return best;
  }

  private hitTeamHeader(wx: number, wy: number): string | null {
    const pad = Math.min(8, 4 / Math.max(0.25, this.camZ));
    for (let i = this.teamHeaderHits.length - 1; i >= 0; i--) {
      const h = this.teamHeaderHits[i];
      if (wx >= h.x - pad && wx <= h.x + h.w + pad && wy >= h.y - pad && wy <= h.y + h.h + pad) {
        return h.teamId;
      }
    }
    return null;
  }

  private hitTaskToggle(wx: number, wy: number): string | null {
    const pad = Math.min(8, 4 / Math.max(0.2, this.camZ));
    for (let i = this.taskToggleHits.length - 1; i >= 0; i--) {
      const h = this.taskToggleHits[i];
      if (wx >= h.x - pad && wx <= h.x + h.w + pad && wy >= h.y - pad && wy <= h.y + h.h + pad) {
        return h.taskId;
      }
    }
    return null;
  }

  private hitTask(wx: number, wy: number): TaskBody | null {
    const pad = Math.min(6, 3 / Math.max(0.2, this.camZ));
    if (this.taskHitRects.length > 0) {
      for (let i = this.taskHitRects.length - 1; i >= 0; i--) {
        const h = this.taskHitRects[i];
        if (wx >= h.x - pad && wx <= h.x + h.w + pad && wy >= h.y - pad && wy <= h.y + h.h + pad) {
          return h.task;
        }
      }
      return null;
    }
    for (let i = this.activeTasks.length - 1; i >= 0; i--) {
      const tb = this.activeTasks[i];
      if (
        wx >= tb.x - tb.w / 2 - pad &&
        wx <= tb.x + tb.w / 2 + pad &&
        wy >= tb.y - tb.h / 2 - pad &&
        wy <= tb.y + tb.h / 2 + pad
      ) {
        return tb;
      }
    }
    return null;
  }

  private hitEdge(wx: number, wy: number): NeuralEdgeSpec | null {
    if (!this.data) return null;
    const tolerance = 13 / Math.max(0.45, this.camZ);
    const boxPad = tolerance + 52;
    let bestEdge: NeuralEdgeSpec | null = null;
    let bestDist = tolerance;
    for (const e of this.data.edges) {
      const a = this.activeBodyById.get(e.from);
      const b = this.activeBodyById.get(e.to);
      if (!a || !b) continue;
      if (
        wx < Math.min(a.x, b.x) - boxPad ||
        wx > Math.max(a.x, b.x) + boxPad ||
        wy < Math.min(a.y, b.y) - boxPad ||
        wy > Math.max(a.y, b.y) + boxPad
      ) {
        continue;
      }
      const { mx, my } = computeQuadControl(a.x, a.y, b.x, b.y, e.hasReverse);
      const d = distToQuadratic(wx, wy, a.x, a.y, mx, my, b.x, b.y, 16);
      if (d < bestDist) {
        bestDist = d;
        bestEdge = e;
      }
    }
    return bestEdge;
  }

  private handlePointerDown(ev: PointerEvent): void {
    if (ev.button !== 0) return;
    this.targetCam = null;
    const p = this.toWorld(ev);

    // Check clickable team header pill and task collapse/expand button first
    const headerTeam = this.hitTeamHeader(p.x, p.y);
    if (headerTeam) {
      this.cb.onToggleTeamCollapse(headerTeam);
      return;
    }

    const taskToggle = this.hitTaskToggle(p.x, p.y);
    if (taskToggle) {
      this.cb.onToggleTaskCollapse?.(taskToggle);
      return;
    }

    const body = this.hitBody(p.x, p.y);
    const task = body ? null : this.hitTask(p.x, p.y);
    this.dragMoved = false;

    if (body) {
      this.dragBody = { body, sx: ev.clientX, sy: ev.clientY };
      if (!this.frozen) this.energy = 1;
    } else if (task) {
      this.dragTask = { task, sx: ev.clientX, sy: ev.clientY, ox: task.x - p.x, oy: task.y - p.y };
      if (!this.frozen) this.energy = Math.max(this.energy, 0.7);
    } else {
      this.dragPan = { sx: ev.clientX, sy: ev.clientY, ox: this.camX, oy: this.camY };
    }

    this.stageEl.classList.add('is-dragging');
    try {
      this.canvasEl.setPointerCapture(ev.pointerId);
    } catch {
      // ignore if capture rejected
    }
    this.wake();
  }

  private handlePointerMove(ev: PointerEvent): void {
    const rect = this.canvasEl.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;
    const p = this.toWorld(ev);

    if (this.dragBody) {
      if (Math.hypot(ev.clientX - this.dragBody.sx, ev.clientY - this.dragBody.sy) > DRAG_THRESHOLD_PX) {
        this.dragMoved = true;
      }
      this.dragBody.body.x = p.x;
      this.dragBody.body.y = p.y;
      this.dragBody.body.vx = 0;
      this.dragBody.body.vy = 0;
      this.physicsVersion += 1;
      this.dirtyPaint = true;
      if (!this.frozen) this.energy = 1;
      if (this.dragMoved) this.emitHover(null);
      this.wake();
      return;
    }

    if (this.dragTask) {
      if (Math.hypot(ev.clientX - this.dragTask.sx, ev.clientY - this.dragTask.sy) > DRAG_THRESHOLD_PX) {
        this.dragMoved = true;
      }
      this.dragTask.task.x = p.x + this.dragTask.ox;
      this.dragTask.task.y = p.y + this.dragTask.oy;
      this.dragTask.task.vx = 0;
      this.dragTask.task.vy = 0;
      this.dirtyPaint = true;
      if (!this.frozen) this.energy = Math.max(this.energy, 0.7);
      if (this.dragMoved) this.emitHover(null);
      this.wake();
      return;
    }

    if (this.dragPan) {
      if (Math.hypot(ev.clientX - this.dragPan.sx, ev.clientY - this.dragPan.sy) > DRAG_THRESHOLD_PX) {
        this.dragMoved = true;
      }
      this.camX = this.dragPan.ox + (ev.clientX - this.dragPan.sx);
      this.camY = this.dragPan.oy + (ev.clientY - this.dragPan.sy);
      this.dirtyPaint = true;
      if (this.dragMoved) this.emitHover(null);
      this.wake();
      return;
    }

    // Hover detection: team header pill > task collapse toggle > node > task tabula > edge > background
    const ht = this.hitTeamHeader(p.x, p.y);
    if (ht) {
      const changed =
        this.hoverTeamId !== ht ||
        this.hoverNodeId !== null ||
        this.hoverEdgeKey !== null ||
        this.hoverTaskId !== null ||
        this.hoverTaskToggleId !== null;
      this.hoverNodeId = null;
      this.hoverEdgeKey = null;
      this.hoverTaskId = null;
      this.hoverTaskToggleId = null;
      this.hoverTeamId = ht;
      this.canvasEl.style.cursor = 'pointer';
      this.emitHover({ kind: 'team', id: ht, screenX: sx, screenY: sy });
      if (changed) {
        this.dirtyPaint = true;
        this.wake();
      }
      return;
    }

    const htt = this.hitTaskToggle(p.x, p.y);
    if (htt) {
      const changed =
        this.hoverTaskToggleId !== htt ||
        this.hoverTaskId !== htt ||
        this.hoverNodeId !== null ||
        this.hoverEdgeKey !== null ||
        this.hoverTeamId !== null;
      this.hoverNodeId = null;
      this.hoverEdgeKey = null;
      this.hoverTeamId = null;
      this.hoverTaskId = htt;
      this.hoverTaskToggleId = htt;
      this.canvasEl.style.cursor = 'pointer';
      this.emitHover({ kind: 'task', id: htt, screenX: sx, screenY: sy });
      if (changed) {
        this.dirtyPaint = true;
        this.wake();
      }
      return;
    }

    const hb = this.hitBody(p.x, p.y);
    if (hb) {
      const changed =
        this.hoverNodeId !== hb.id ||
        this.hoverEdgeKey !== null ||
        this.hoverTeamId !== null ||
        this.hoverTaskId !== null ||
        this.hoverTaskToggleId !== null;
      this.hoverNodeId = hb.id;
      this.hoverEdgeKey = null;
      this.hoverTeamId = null;
      this.hoverTaskId = null;
      this.hoverTaskToggleId = null;
      this.canvasEl.style.cursor = 'pointer';
      this.emitHover({ kind: 'node', id: hb.id, screenX: sx, screenY: sy });
      if (changed) {
        this.dirtyPaint = true;
        this.wake();
      }
      return;
    }

    const hTask = this.hitTask(p.x, p.y);
    if (hTask) {
      const changed =
        this.hoverTaskId !== hTask.id ||
        this.hoverTaskToggleId !== null ||
        this.hoverNodeId !== null ||
        this.hoverEdgeKey !== null ||
        this.hoverTeamId !== null;
      this.hoverNodeId = null;
      this.hoverEdgeKey = null;
      this.hoverTeamId = null;
      this.hoverTaskToggleId = null;
      this.hoverTaskId = hTask.id;
      this.canvasEl.style.cursor = 'pointer';
      this.emitHover({ kind: 'task', id: hTask.id, screenX: sx, screenY: sy });
      if (changed) {
        this.dirtyPaint = true;
        this.wake();
      }
      return;
    }

    const he = this.hitEdge(p.x, p.y);
    if (he) {
      const changed =
        this.hoverEdgeKey !== he.key ||
        this.hoverNodeId !== null ||
        this.hoverTeamId !== null ||
        this.hoverTaskId !== null ||
        this.hoverTaskToggleId !== null;
      this.hoverNodeId = null;
      this.hoverEdgeKey = he.key;
      this.hoverTeamId = null;
      this.hoverTaskId = null;
      this.hoverTaskToggleId = null;
      this.canvasEl.style.cursor = 'pointer';
      this.emitHover({ kind: 'edge', id: he.key, screenX: sx, screenY: sy });
      if (changed) {
        this.dirtyPaint = true;
        this.wake();
      }
      return;
    }

    const hadHover =
      this.hoverNodeId !== null ||
      this.hoverEdgeKey !== null ||
      this.hoverTeamId !== null ||
      this.hoverTaskId !== null ||
      this.hoverTaskToggleId !== null;
    this.hoverNodeId = null;
    this.hoverEdgeKey = null;
    this.hoverTeamId = null;
    this.hoverTaskId = null;
    this.hoverTaskToggleId = null;
    this.canvasEl.style.cursor = 'grab';
    if (hadHover) {
      this.emitHover(null);
      this.dirtyPaint = true;
      this.wake();
    }
  }

  private handlePointerUp(ev: PointerEvent): void {
    const wasBody = this.dragBody;
    const wasTask = this.dragTask;
    const wasPan = this.dragPan;
    const moved = this.dragMoved;

    this.dragBody = null;
    this.dragTask = null;
    this.dragPan = null;
    this.stageEl.classList.remove('is-dragging');
    try {
      this.canvasEl.releasePointerCapture(ev.pointerId);
    } catch {
      // ignore
    }

    if (!moved) {
      if (wasBody) {
        const id = wasBody.body.id;
        this.cb.onSelectNode(this.data?.selectedNodeId === id ? null : id);
      } else if (wasTask) {
        const id = wasTask.task.id;
        this.cb.onSelectTask?.(this.data?.selectedTaskId === id ? null : id);
      } else if (wasPan) {
        const p = this.toWorld(ev);
        const edge = this.hitEdge(p.x, p.y);
        if (edge) {
          this.cb.onSelectEdge(this.data?.selectedEdgeKey === edge.key ? null : edge.key);
        } else {
          this.cb.onSelectNode(null);
        }
      }
    }
    this.wake();
  }

  private handlePointerLeave(): void {
    if (this.dragBody || this.dragTask || this.dragPan) return;
    if (this.hoverNodeId || this.hoverEdgeKey || this.hoverTeamId || this.hoverTaskId || this.hoverTaskToggleId) {
      this.hoverNodeId = null;
      this.hoverEdgeKey = null;
      this.hoverTeamId = null;
      this.hoverTaskId = null;
      this.hoverTaskToggleId = null;
      this.emitHover(null);
      this.dirtyPaint = true;
      this.wake();
    }
  }

  private handleDblClick(ev: MouseEvent): void {
    const p = this.toWorld(ev);
    const body = this.hitBody(p.x, p.y);
    if (body && body.spec.kind === 'cluster' && body.spec.clusterMeta) {
      this.cb.onToggleTeamCollapse(body.spec.clusterMeta.teamId);
      return;
    }
    if (body && body.spec.kind === 'actor' && body.spec.tier !== 'coordinator') {
      this.cb.onDoubleClickNode?.(body.id);
      return;
    }
    const task = this.hitTask(p.x, p.y);
    if (task) {
      if (task.spec.collapsed) {
        this.cb.onToggleTaskCollapse?.(task.id);
        return;
      }
      const z = Math.max(this.camZ, 0.95);
      const tx = this.width / 2 - task.x * z;
      const ty = this.height / 2 - task.y * z;
      this.targetCam = { x: tx, y: ty, z };
      this.wake();
      return;
    }
    if (!body) {
      this.fitToView(true);
    }
  }

  private handleWheel(ev: WheelEvent): void {
    ev.preventDefault();
    const rect = this.canvasEl.getBoundingClientRect();
    const mx = ev.clientX - rect.left;
    const my = ev.clientY - rect.top;
    const factor = ev.deltaY < 0 ? 1.12 : 0.89;
    this.zoomAt(mx, my, factor);
  }

  private zoomAt(mx: number, my: number, factor: number): void {
    this.targetCam = null;
    const wx = (mx - this.camX) / this.camZ;
    const wy = (my - this.camY) / this.camZ;
    const nz = Math.max(0.15, Math.min(2.4, +(this.camZ * factor).toFixed(3)));
    this.camZ = nz;
    this.camX = mx - wx * nz;
    this.camY = my - wy * nz;
    this.dirtyPaint = true;
    this.cb.onZoomChange(Math.round(nz * 100));
    this.wake();
  }

  private emitHover(hover: NeuralHoverState | null): void {
    this.cb.onHoverChange(hover);
  }

  // ==========================================================================
  // Theme & Drawing Helpers
  // ==========================================================================

  private readTheme(): ResolvedTheme {
    const cs = getComputedStyle(document.documentElement);
    const pick = (name: string, fallback: string) => {
      const v = cs.getPropertyValue(name).trim();
      return v || fallback;
    };
    return {
      bg: pick('--bg', '#0f1115'),
      card: pick('--bg-2', '#161920'),
      surface: pick('--bg-3', '#1f242f'),
      fg: pick('--fg', '#eceff4'),
      fg2: pick('--fg-2', '#9aa5b7'),
      fg3: pick('--fg-3', '#6d788b'),
      border: pick('--border', 'rgba(255,255,255,0.12)'),
      border2: pick('--border-2', 'rgba(255,255,255,0.18)'),
      accent: pick('--accent', '#5ea2ff'),
      ok: pick('--ok', '#34d399'),
      warn: pick('--warn', '#f59e0b'),
      err: pick('--err', '#f87171'),
      violet: pick('--violet', '#bf9bff'),
      gold: pick('--gold', '#f6b94c'),
      groupPurple: '#c084fc',
      font: pick('--font', 'system-ui, -apple-system, sans-serif'),
      mono: pick('--mono', 'ui-monospace, Menlo, Consolas, monospace'),
    };
  }

  private resolveColor(raw: string): string {
    const trimmed = (raw || '').trim();
    if (!trimmed) return this.theme.fg2;
    const cached = this.colorCache.get(trimmed);
    if (cached) return cached;

    let resolved = trimmed;
    if (trimmed.startsWith('var(')) {
      const m = /^var\(\s*(--[^,)\s]+)/.exec(trimmed);
      if (m) {
        const val = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
        if (val) resolved = val;
      }
    }

    // Normalize CSS color via 1x1 canvas pixel read if not hex/rgb (e.g. oklch/hsl/color-mix)
    if (!resolved.startsWith('#') && !/^rgba?\(/i.test(resolved) && typeof document !== 'undefined') {
      try {
        if (!this.probeCanvas) {
          this.probeCanvas = document.createElement('canvas');
          this.probeCanvas.width = 1;
          this.probeCanvas.height = 1;
        }
        const pctx = this.probeCanvas.getContext('2d', { willReadFrequently: true });
        if (pctx) {
          pctx.clearRect(0, 0, 1, 1);
          pctx.fillStyle = resolved;
          pctx.fillRect(0, 0, 1, 1);
          const d = pctx.getImageData(0, 0, 1, 1).data;
          if (d[3] > 0) resolved = `rgb(${d[0]}, ${d[1]}, ${d[2]})`;
        }
      } catch {
        // keep resolved string
      }
    }

    this.colorCache.set(trimmed, resolved);
    return resolved;
  }

  private rgba(color: string, alpha: number): string {
    return parseColorToRgba(this.resolveColor(color), alpha);
  }

  private statusColor(status: WorkerStatus): string {
    if (status === 'working' || status === 'starting') return this.theme.ok;
    if (status === 'needs_approval') return this.theme.warn;
    if (status === 'errored') return this.theme.err;
    if (status === 'killed') return this.theme.fg3;
    return this.theme.fg2;
  }

  private drawTeamRuntimeEmblem(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    size: number,
    mix: TeamRuntimeMix,
    layout: 'orb' | 'inline',
  ): void {
    const C = this.theme;
    const codexR = layout === 'orb' ? size * 0.65 : size * 0.98;
    const geminiR = layout === 'orb' ? size * 0.67 : size * 1.02;

    if (mix === 'codex') {
      this.drawCodexLogo(ctx, x, y, codexR, C.fg);
      return;
    }
    if (mix === 'gemini') {
      this.drawGeminiLogo(ctx, x, y, geminiR, C.violet);
      return;
    }

    // Mixed team: full-size Codex & Gemini logos cleanly split along the '/' diagonal!
    const extent = Math.max(codexR, geminiR) * 1.45;
    const gap = Math.max(1.1, size * (layout === 'orb' ? 0.065 : 0.14));
    const shift = gap * Math.SQRT1_2;

    // Top-left half-plane -> full-size Codex blossom
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x - extent - shift, y - extent - shift);
    ctx.lineTo(x + extent - shift, y - extent - shift);
    ctx.lineTo(x - extent - shift, y + extent - shift);
    ctx.closePath();
    ctx.clip();
    this.drawCodexLogo(ctx, x, y, codexR, C.fg);
    ctx.restore();

    // Bottom-right half-plane -> full-size Gemini sparkle
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(x + extent + shift, y + extent + shift);
    ctx.lineTo(x + extent + shift, y - extent + shift);
    ctx.lineTo(x - extent + shift, y + extent + shift);
    ctx.closePath();
    ctx.clip();
    this.drawGeminiLogo(ctx, x, y, geminiR, C.violet);
    ctx.restore();

    // Crisp diagonal '/' divider cut cleanly across the seam
    const slash = layout === 'orb' ? size * 0.64 : size * 0.96;
    ctx.save();
    ctx.strokeStyle = this.rgba(C.fg2, 0.86);
    ctx.lineWidth = Math.max(1.25, size * (layout === 'orb' ? 0.068 : 0.18));
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - slash, y + slash);
    ctx.lineTo(x + slash, y - slash);
    ctx.stroke();
    ctx.restore();
  }

  private drawGeminiLogo(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.bezierCurveTo(r * 0.14, -r * 0.14, r * 0.14, -r * 0.14, r, 0);
    ctx.bezierCurveTo(r * 0.14, r * 0.14, r * 0.14, r * 0.14, 0, r);
    ctx.bezierCurveTo(-r * 0.14, r * 0.14, -r * 0.14, r * 0.14, -r, 0);
    ctx.bezierCurveTo(-r * 0.14, -r * 0.14, -r * 0.14, -r * 0.14, 0, -r);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  private drawCodexLogo(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, color: string): void {
    // Exact 6-petal OpenAI / Codex interlocking blossom rendered in ONE batched path (6x fewer stroke/save calls!)
    const a = r * 0.34;
    const c = a * Math.sqrt(3);
    const hexY = a / Math.sqrt(3);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.15, r * 0.185);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const cos = CODEX_PETAL_COS[i];
      const sin = CODEX_PETAL_SIN[i];
      const ang = CODEX_PETAL_ANGLES[i];
      const sx = x + (-a * cos - hexY * sin);
      const sy = y + (-a * sin + hexY * cos);
      const lx = x + (-a * cos + c * sin);
      const ly = y + (-a * sin - c * cos);
      const acx = x + c * sin;
      const acy = y - c * cos;
      ctx.moveTo(sx, sy);
      ctx.lineTo(lx, ly);
      ctx.arc(acx, acy, a, Math.PI + ang, Math.PI * 2 + ang, false);
    }
    ctx.stroke();
    ctx.restore();
  }

  private measureTaskLayout(spec: NeuralTaskTabulaSpec): {
    w: number;
    h: number;
    headerH: number;
    titleLines: string[];
    bodyLines: string[];
  } {
    if (spec.collapsed) {
      return {
        w: TASK_COLLAPSED_W,
        h: TASK_COLLAPSED_H,
        headerH: TASK_COLLAPSED_H,
        titleLines: [spec.title],
        bodyLines: [],
      };
    }
    const ctx = this.ctx;
    const C = this.theme;
    const w = TASK_CARD_W;
    ctx.save();
    ctx.font = `600 13.5px ${C.font}`;
    // Reserve right space on line 1 for status badge + collapse button (~74px)
    const titleLines = wrapLinesWithMeasure(spec.title, w - 102, (s) => ctx.measureText(s).width, 2);
    const headerH = 14 + Math.max(1, titleLines.length) * TASK_TITLE_LINE_H;

    ctx.font = `400 12.2px ${C.font}`;
    const bodyText = spec.subtitle || (spec.teamId ? `#${spec.teamId} workstream` : 'Active task');
    const bodyLines = wrapLinesWithMeasure(bodyText, w - 24, (s) => ctx.measureText(s).width, 10);
    ctx.restore();

    const bodyH = Math.max(1, bodyLines.length) * TASK_BODY_LINE_H;
    const footerH = 22;
    const h = Math.round(headerH + 10 + bodyH + footerH);
    return { w, h, headerH, titleLines, bodyLines };
  }

  private clipRectSocket(
    cx: number,
    cy: number,
    halfW: number,
    halfH: number,
    targetX: number,
    targetY: number,
  ): Point2D {
    const dx = targetX - cx;
    const dy = targetY - cy;
    if (Math.hypot(dx, dy) < 0.5) return { x: cx, y: cy + halfH };
    const tx = Math.abs(dx) > 0.001 ? halfW / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 0.001 ? halfH / Math.abs(dy) : Infinity;
    const t = Math.min(tx, ty);
    return { x: cx + dx * t, y: cy + dy * t };
  }

  private fitText(ctx: CanvasRenderingContext2D, text: string, maxW: number): string {
    if (!text) return '';
    if (ctx.measureText(text).width <= maxW) return text;
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(text.slice(0, mid) + '…').width <= maxW) lo = mid;
      else hi = mid - 1;
    }
    return lo > 0 ? text.slice(0, lo) + '…' : '…';
  }

  private traceOrganicHullPath(ctx: CanvasRenderingContext2D, polygon: Point2D[]): void {
    const n = polygon.length;
    if (n < 3) return;
    const firstMidX = (polygon[n - 1].x + polygon[0].x) * 0.5;
    const firstMidY = (polygon[n - 1].y + polygon[0].y) * 0.5;
    ctx.beginPath();
    ctx.moveTo(firstMidX, firstMidY);
    for (let i = 0; i < n; i++) {
      const cur = polygon[i];
      const nxt = polygon[(i + 1) % n];
      ctx.quadraticCurveTo(cur.x, cur.y, (cur.x + nxt.x) * 0.5, (cur.y + nxt.y) * 0.5);
    }
    ctx.closePath();
  }

  private roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    w: number,
    h: number,
    r: number,
  ): void {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
}
