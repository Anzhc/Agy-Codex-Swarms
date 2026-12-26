import type { ResourceLockInfo } from './types.js';

interface Request {
  swarmId: string;
  name: string;
  holder: string;
  ttlSeconds?: number;
  waitSeconds?: number;
  releaseOnTurnEnd?: boolean;
}

interface Result {
  acquired: boolean;
  name: string;
  holder: string;
  waitedMs: number;
  expiresAt?: string;
  waiters?: string[];
}

interface Waiter {
  request: Request;
  start: number;
  deadline: number;
  timer: NodeJS.Timeout;
  resolve: (result: Result) => void;
}

interface Lease {
  info: Omit<ResourceLockInfo, 'waiters'>;
  queue: Waiter[];
  timer: NodeJS.Timeout;
}

export class ResourceLockManager {
  private readonly swarms = new Map<string, Map<string, Lease>>();

  constructor(private readonly changed: () => void = () => {}) {}

  private result(lease: Lease, start: number, acquired: boolean): Result {
    const { name, holder, expiresAt } = lease.info;
    return { acquired, name, holder, expiresAt, waitedMs: Date.now() - start,
      waiters: lease.queue.map(w => w.request.holder) };
  }

  private grant(request: Request, start: number, queue: Waiter[], previous?: Lease): Result {
    const { swarmId, name, holder } = request;
    const leases = this.swarms.get(swarmId) ?? new Map<string, Lease>();
    this.swarms.set(swarmId, leases);
    if (previous) clearTimeout(previous.timer);
    const ttl = Math.max(5, Math.min(600, request.ttlSeconds ?? 180)) * 1000;
    const lease: Lease = {
      info: {
        name, holder,
        acquiredAt: previous?.info.acquiredAt ?? new Date().toISOString(),
        expiresAt: new Date(Date.now() + ttl).toISOString(),
        releaseOnTurnEnd: request.releaseOnTurnEnd ?? previous?.info.releaseOnTurnEnd ?? true,
      },
      queue,
      timer: setTimeout(() => {
        if (leases.get(name) === lease) this.advance(swarmId, lease);
      }, ttl).unref(),
    };
    leases.set(name, lease);
    this.changed();
    return this.result(lease, start, true);
  }

  private advance(swarmId: string, lease: Lease): void {
    clearTimeout(lease.timer);
    const leases = this.swarms.get(swarmId)!;
    leases.delete(lease.info.name);
    // Transfer ownership synchronously so new requests cannot jump the queue.
    while (lease.queue.length) {
      const next = lease.queue.shift()!;
      clearTimeout(next.timer);
      if (Date.now() >= next.deadline) {
        next.resolve(this.result(lease, next.start, false));
        continue;
      }
      next.resolve(this.grant(next.request, next.start, lease.queue));
      return;
    }
    if (!leases.size) this.swarms.delete(swarmId);
    this.changed();
  }

  private current(swarmId: string, name: string): Lease | undefined {
    const lease = this.swarms.get(swarmId)?.get(name);
    if (lease && Date.parse(lease.info.expiresAt) <= Date.now()) this.advance(swarmId, lease);
    return this.swarms.get(swarmId)?.get(name);
  }

  async acquire(request: Request): Promise<Result> {
    const { swarmId, name, holder } = request;
    if (!name.trim() || !holder.trim()) throw new Error('Resource name and holder are required.');
    const start = Date.now();
    const lease = this.current(swarmId, name);
    if (!lease || lease.info.holder === holder) return this.grant(request, start, lease?.queue ?? [], lease);
    // Leave room for the response under Node's 300s fetch headers timeout.
    const wait = Math.max(0, Math.min(request.waitSeconds ?? 45, 270)) * 1000;
    if (!wait) return this.result(lease, start, false);
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        const active = this.current(swarmId, name);
        if (active) this.cancel(active, w => w === waiter);
      }, wait);
      const waiter = { request, start, deadline: start + wait, timer, resolve };
      lease.queue.push(waiter);
      this.changed();
    });
  }

  private cancel(lease: Lease, matches: (w: Waiter) => boolean): void {
    const removed = lease.queue.filter(matches);
    if (!removed.length) return;
    lease.queue = lease.queue.filter(w => !matches(w));
    for (const waiter of removed) {
      clearTimeout(waiter.timer);
      waiter.resolve(this.result(lease, waiter.start, false));
    }
    this.changed();
  }

  release(swarmId: string, name: string, holder: string) {
    const lease = this.current(swarmId, name);
    if (!lease) return { released: false, note: name + ' is not locked.' };
    if (lease.info.holder !== holder) return { released: false, note: name + ' is held by @' + lease.info.holder };
    this.advance(swarmId, lease);
    return { released: true, note: 'Released ' + name };
  }

  forceUnlock(swarmId: string, name: string) {
    const lease = this.current(swarmId, name);
    if (!lease) return { unlocked: false, note: name + ' is not locked.' };
    this.advance(swarmId, lease);
    return { unlocked: true, prevHolder: lease.info.holder, note: 'Unlocked ' + name };
  }

  releaseAllForHolder(swarmId: string, holder: string, opts?: { onlyTurnEnd?: boolean }): string[] {
    const released: string[] = [];
    for (const lease of [...this.swarms.get(swarmId)?.values() ?? []]) {
      this.cancel(lease, w => w.request.holder === holder && (!opts?.onlyTurnEnd || w.request.releaseOnTurnEnd !== false));
      if (lease.info.holder === holder && (!opts?.onlyTurnEnd || lease.info.releaseOnTurnEnd)) {
        this.advance(swarmId, lease);
        released.push(lease.info.name);
      }
    }
    return released;
  }

  list(swarmId: string): ResourceLockInfo[] {
    const result: ResourceLockInfo[] = [];
    for (const name of [...this.swarms.get(swarmId)?.keys() ?? []]) {
      const lease = this.current(swarmId, name);
      if (lease) result.push({ ...lease.info, waiters: lease.queue.map(w => w.request.holder) });
    }
    return result;
  }

  countActive(swarmId: string): number {
    return this.list(swarmId).length;
  }

  clearSwarm(swarmId: string): void {
    for (const lease of this.swarms.get(swarmId)?.values() ?? []) {
      clearTimeout(lease.timer);
      this.cancel(lease, () => true);
    }
    if (this.swarms.delete(swarmId)) this.changed();
  }

  shutdown(): void {
    for (const id of this.swarms.keys()) this.clearSwarm(id);
  }
}
