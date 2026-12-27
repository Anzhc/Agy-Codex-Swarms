import type { ResourceLockHolder, ResourceLockInfo, ResourceLockWaiter } from './types.js';

export const MAX_LOCK_CONCURRENCY = 64;

interface Request {
  swarmId: string;
  name: string;
  holder: string;
  ttlSeconds?: number;
  waitSeconds?: number;
  releaseOnTurnEnd?: boolean;
  concurrency?: number;
}

interface Result {
  acquired: boolean;
  name: string;
  holder: string;
  holders: string[];
  concurrency: number;
  effectiveConcurrency: number;
  activeCount: number;
  waitedMs: number;
  expiresAt?: string;
  waiters?: string[];
}

interface HolderLease extends ResourceLockHolder {
  timer: NodeJS.Timeout;
}

interface Waiter {
  request: Request;
  concurrency: number;
  start: number;
  deadline: number;
  timer: NodeJS.Timeout;
  resolve: (result: Result) => void;
}

interface LockEntry {
  name: string;
  holders: HolderLease[];
  queue: Waiter[];
}

function normalizeConcurrency(value: number | undefined, fallback = 1): number {
  const raw = value ?? fallback;
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(MAX_LOCK_CONCURRENCY, Math.floor(raw)));
}

function effectiveConcurrency(holders: readonly ResourceLockHolder[]): number {
  if (!holders.length) return 0;
  let min = Infinity;
  for (const h of holders) if (h.concurrency < min) min = h.concurrency;
  return min;
}

function canAdmit(holders: readonly ResourceLockHolder[], concurrency: number): boolean {
  if (!holders.length) return true;
  const nextCount = holders.length + 1;
  return nextCount <= concurrency && nextCount <= effectiveConcurrency(holders);
}

export class ResourceLockManager {
  private readonly swarms = new Map<string, Map<string, LockEntry>>();

  constructor(private readonly changed: () => void = () => {}) {}

  private toInfo(entry: LockEntry): ResourceLockInfo {
    const primary = entry.holders[0];
    const latestExpiry = entry.holders.reduce(
      (max, h) => (Date.parse(h.expiresAt) > Date.parse(max) ? h.expiresAt : max),
      primary.expiresAt,
    );
    const holders: ResourceLockHolder[] = entry.holders.map(({ timer: _timer, ...info }) => info);
    const waiterDetails: ResourceLockWaiter[] = entry.queue.map(w => ({
      holder: w.request.holder,
      concurrency: w.concurrency,
    }));
    return {
      name: entry.name,
      holder: primary.holder,
      holders,
      effectiveConcurrency: effectiveConcurrency(entry.holders),
      acquiredAt: primary.acquiredAt,
      expiresAt: latestExpiry,
      releaseOnTurnEnd: entry.holders.every(h => h.releaseOnTurnEnd),
      waiters: entry.queue.map(w => w.request.holder),
      waiterDetails,
    };
  }

  private result(entry: LockEntry, start: number, acquired: boolean, caller?: HolderLease): Result {
    const primary = caller ?? entry.holders[0];
    const eff = effectiveConcurrency(entry.holders);
    return {
      acquired,
      name: entry.name,
      holder: primary?.holder ?? '',
      holders: entry.holders.map(h => h.holder),
      concurrency: caller?.concurrency ?? eff,
      effectiveConcurrency: eff,
      activeCount: entry.holders.length,
      expiresAt: primary?.expiresAt,
      waitedMs: Date.now() - start,
      waiters: entry.queue.map(w => w.request.holder),
    };
  }

  private createHolderLease(
    swarmId: string,
    entry: LockEntry,
    request: Request,
    concurrency: number,
    previous?: HolderLease,
  ): HolderLease {
    if (previous) clearTimeout(previous.timer);
    const ttl = Math.max(5, Math.min(600, request.ttlSeconds ?? 180)) * 1000;
    const now = Date.now();
    const lease: HolderLease = {
      holder: request.holder,
      concurrency,
      acquiredAt: previous?.acquiredAt ?? new Date(now).toISOString(),
      expiresAt: new Date(now + ttl).toISOString(),
      releaseOnTurnEnd: request.releaseOnTurnEnd ?? previous?.releaseOnTurnEnd ?? true,
      timer: setTimeout(() => {
        const active = this.swarms.get(swarmId)?.get(entry.name);
        if (active === entry && entry.holders.includes(lease)) {
          this.evictHolder(swarmId, entry, lease);
        }
      }, ttl).unref(),
    };
    return lease;
  }

  private cleanupIfEmpty(swarmId: string, entry: LockEntry): void {
    if (entry.holders.length || entry.queue.length) return;
    const leases = this.swarms.get(swarmId);
    if (!leases) return;
    if (leases.get(entry.name) === entry) leases.delete(entry.name);
    if (!leases.size) this.swarms.delete(swarmId);
  }

  private drainQueue(swarmId: string, entry: LockEntry): void {
    const now = Date.now();
    const admitted: Array<{ waiter: Waiter; lease: HolderLease }> = [];
    const remaining: Waiter[] = [];
    const expired: Waiter[] = [];

    // Scan FIFO: compatible waiters may bypass a queued solo (concurrency=1) waiter
    // whenever the currently active cohort still has room for them.
    for (const waiter of entry.queue) {
      if (now >= waiter.deadline) {
        clearTimeout(waiter.timer);
        expired.push(waiter);
        continue;
      }
      const existing = entry.holders.find(h => h.holder === waiter.request.holder);
      if (existing) {
        if (waiter.request.concurrency !== undefined && waiter.concurrency < entry.holders.length) {
          remaining.push(waiter);
          continue;
        }
        clearTimeout(waiter.timer);
        const nextConcurrency = normalizeConcurrency(waiter.request.concurrency, existing.concurrency);
        const updated = this.createHolderLease(swarmId, entry, waiter.request, nextConcurrency, existing);
        entry.holders[entry.holders.indexOf(existing)] = updated;
        admitted.push({ waiter, lease: updated });
        continue;
      }
      if (canAdmit(entry.holders, waiter.concurrency)) {
        clearTimeout(waiter.timer);
        const lease = this.createHolderLease(swarmId, entry, waiter.request, waiter.concurrency);
        entry.holders.push(lease);
        admitted.push({ waiter, lease });
      } else {
        remaining.push(waiter);
      }
    }

    entry.queue = remaining;
    this.cleanupIfEmpty(swarmId, entry);
    this.changed();

    for (const waiter of expired) {
      waiter.resolve(this.result(entry, waiter.start, false));
    }
    for (const { waiter, lease } of admitted) {
      waiter.resolve(this.result(entry, waiter.start, true, lease));
    }
  }

  private evictHolder(swarmId: string, entry: LockEntry, lease: HolderLease): void {
    clearTimeout(lease.timer);
    const idx = entry.holders.indexOf(lease);
    if (idx < 0) return;
    entry.holders.splice(idx, 1);
    this.drainQueue(swarmId, entry);
  }

  private current(swarmId: string, name: string): LockEntry | undefined {
    const entry = this.swarms.get(swarmId)?.get(name);
    if (!entry) return undefined;
    const now = Date.now();
    const stale = entry.holders.filter(h => Date.parse(h.expiresAt) <= now);
    if (stale.length) {
      for (const h of stale) {
        clearTimeout(h.timer);
        const idx = entry.holders.indexOf(h);
        if (idx >= 0) entry.holders.splice(idx, 1);
      }
      this.drainQueue(swarmId, entry);
    }
    return this.swarms.get(swarmId)?.get(name);
  }

  async acquire(request: Request): Promise<Result> {
    const { swarmId, name, holder } = request;
    if (!name.trim() || !holder.trim()) throw new Error('Resource name and holder are required.');
    const start = Date.now();
    let entry = this.current(swarmId, name);

    if (!entry) {
      const leases = this.swarms.get(swarmId) ?? new Map<string, LockEntry>();
      this.swarms.set(swarmId, leases);
      entry = { name, holders: [], queue: [] };
      leases.set(name, entry);
      const concurrency = normalizeConcurrency(request.concurrency, 1);
      const lease = this.createHolderLease(swarmId, entry, request, concurrency);
      entry.holders.push(lease);
      this.changed();
      return this.result(entry, start, true, lease);
    }

    const existing = entry.holders.find(h => h.holder === holder);
    if (existing) {
      const concurrency = normalizeConcurrency(request.concurrency, existing.concurrency);
      if (concurrency < entry.holders.length) {
        throw new Error(
          `Cannot lower concurrency on "${name}" to ${concurrency} while ${entry.holders.length} holders are active; release and re-acquire standalone.`,
        );
      }
      const prevEff = effectiveConcurrency(entry.holders);
      const updated = this.createHolderLease(swarmId, entry, request, concurrency, existing);
      entry.holders[entry.holders.indexOf(existing)] = updated;
      if (effectiveConcurrency(entry.holders) > prevEff && entry.queue.length) {
        this.drainQueue(swarmId, entry);
      } else {
        this.changed();
      }
      return this.result(entry, start, true, updated);
    }

    const concurrency = normalizeConcurrency(request.concurrency, 1);
    if (canAdmit(entry.holders, concurrency)) {
      const lease = this.createHolderLease(swarmId, entry, request, concurrency);
      entry.holders.push(lease);
      this.changed();
      return this.result(entry, start, true, lease);
    }

    // Leave room for the response under Node's 300s fetch headers timeout.
    const wait = Math.max(0, Math.min(request.waitSeconds ?? 45, 270)) * 1000;
    if (!wait) return this.result(entry, start, false);

    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const active = this.current(swarmId, name);
        if (active) this.cancel(swarmId, active, w => w === waiter);
      }, wait);
      const waiter: Waiter = { request, concurrency, start, deadline: start + wait, timer, resolve };
      entry!.queue.push(waiter);
      this.changed();
    });
  }

  private cancel(swarmId: string, entry: LockEntry, matches: (w: Waiter) => boolean): void {
    const removed = entry.queue.filter(matches);
    if (!removed.length) return;
    entry.queue = entry.queue.filter(w => !matches(w));
    this.cleanupIfEmpty(swarmId, entry);
    this.changed();
    for (const waiter of removed) {
      clearTimeout(waiter.timer);
      waiter.resolve(this.result(entry, waiter.start, false));
    }
  }

  release(swarmId: string, name: string, holder: string) {
    const entry = this.current(swarmId, name);
    if (!entry) return { released: false, note: name + ' is not locked.' };
    const lease = entry.holders.find(h => h.holder === holder);
    if (!lease) {
      const owners = entry.holders.map(h => '@' + h.holder).join(', ');
      return { released: false, note: name + ' is held by ' + owners };
    }
    this.evictHolder(swarmId, entry, lease);
    return { released: true, note: 'Released ' + name };
  }

  forceUnlock(swarmId: string, name: string, holder?: string) {
    const entry = this.current(swarmId, name);
    if (!entry) return { unlocked: false, note: name + ' is not locked.' };
    if (holder) {
      const lease = entry.holders.find(h => h.holder === holder);
      if (!lease) return { unlocked: false, note: `${name} is not held by @${holder}.` };
      this.evictHolder(swarmId, entry, lease);
      return { unlocked: true, prevHolder: holder, prevHolders: [holder], note: `Unlocked ${name} for @${holder}` };
    }
    const prevHolders = entry.holders.map(h => h.holder);
    for (const h of entry.holders) clearTimeout(h.timer);
    entry.holders = [];
    this.drainQueue(swarmId, entry);
    return { unlocked: true, prevHolder: prevHolders[0], prevHolders, note: 'Unlocked ' + name };
  }

  releaseAllForHolder(swarmId: string, holder: string, opts?: { onlyTurnEnd?: boolean }): string[] {
    const released: string[] = [];
    for (const entry of [...this.swarms.get(swarmId)?.values() ?? []]) {
      this.cancel(
        swarmId,
        entry,
        w => w.request.holder === holder && (!opts?.onlyTurnEnd || w.request.releaseOnTurnEnd !== false),
      );
      const lease = entry.holders.find(h => h.holder === holder);
      if (lease && (!opts?.onlyTurnEnd || lease.releaseOnTurnEnd)) {
        this.evictHolder(swarmId, entry, lease);
        released.push(entry.name);
      }
    }
    return released;
  }

  list(swarmId: string): ResourceLockInfo[] {
    const result: ResourceLockInfo[] = [];
    for (const name of [...this.swarms.get(swarmId)?.keys() ?? []]) {
      const entry = this.current(swarmId, name);
      if (entry && entry.holders.length) result.push(this.toInfo(entry));
    }
    return result;
  }

  countActive(swarmId: string): number {
    return this.list(swarmId).length;
  }

  clearSwarm(swarmId: string): void {
    for (const entry of this.swarms.get(swarmId)?.values() ?? []) {
      for (const h of entry.holders) clearTimeout(h.timer);
      entry.holders = [];
      this.cancel(swarmId, entry, () => true);
    }
    if (this.swarms.delete(swarmId)) this.changed();
  }

  shutdown(): void {
    for (const id of this.swarms.keys()) this.clearSwarm(id);
  }
}
