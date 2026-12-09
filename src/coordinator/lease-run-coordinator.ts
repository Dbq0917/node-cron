import { createID } from "../create-id";
import { RunClaim, RunCoordinator, RunState } from "./run-coordinator";

/** Minimal shared key/value contract needed by LeaseRunCoordinator. */
export interface RunStore {
  get<T = unknown>(key: string): T | null | Promise<T | null>;
  set(key: string, value: unknown, options?: { ttl?: number }): void | Promise<void>;
  remove(key: string): void | Promise<void>;
  /**
   * Optional atomic create. Shared stores backed by Redis/Postgres should
   * implement this (for example `SET NX PX`) to make the claim race-free.
   */
  setIfAbsent?(key: string, value: unknown, options?: { ttl?: number }): boolean | Promise<boolean>;
}

type StoredLease =
  | {
      token: string;
      state: 'running';
      startedAt: number;
      expiresAt: number;
    }
  | {
      token: string;
      state: 'completed';
      startedAt: number;
      completedAt: number;
      expiresAt: number;
    };

type MemoryEntry = {
  value: unknown;
  expiresAt: number;
};

/**
 * Dependency-free store useful for a single process or tests. It honours the
 * per-write TTL, so a crashed process's lease disappears automatically.
 */
export class MemoryRunStore implements RunStore {
  private entries = new Map<string, MemoryEntry>();
  private maxEntries: number;

  constructor(options?: { maxEntries?: number }) {
    this.maxEntries = options?.maxEntries ?? 100_000;
  }

  private live(key: string): MemoryEntry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    return entry;
  }

  private write(key: string, value: unknown, ttl?: number): void {
    const expiresAt = ttl === undefined ? Number.POSITIVE_INFINITY : Date.now() + ttl;
    this.entries.set(key, { value, expiresAt });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) return;
      this.entries.delete(oldest.value);
    }
  }

  get<T = unknown>(key: string): T | null {
    return (this.live(key)?.value as T | undefined) ?? null;
  }

  set(key: string, value: unknown, options?: { ttl?: number }): void {
    this.write(key, value, options?.ttl);
  }

  remove(key: string): void {
    this.entries.delete(key);
  }

  setIfAbsent(key: string, value: unknown, options?: { ttl?: number }): boolean {
    if (this.live(key)) return false;
    this.write(key, value, options?.ttl);
    return true;
  }

  clear(): void {
    this.entries.clear();
  }
}

export type LeaseRunCoordinatorOptions = {
  /** Prefix applied to every claim key. */
  keyPrefix?: string;
  /** Completion records are retained this long to stop a handover re-running. */
  completionRetentionMs?: number;
  /** Optional sink for renewal failures. */
  logger?: { warn(...args: unknown[]): void };
  /** Clock injection for deterministic tests. */
  now?: () => number;
};

const DEFAULT_COMPLETION_RETENTION_MS = 5 * 60_000;

/**
 * A completion-aware, lease-based coordinator.
 *
 * A claim writes a running record with a token. The owner renews that record
 * while the task is in flight, so a slow task is not mistaken for a dead owner.
 * Completion replaces the record with `state: "completed"` for a retention
 * window instead of deleting it. A standby that races the same fire then sees
 * "already completed" and cannot produce a second delivery during handover.
 *
 * If the owner is killed, renewals stop, the lease expires, and the next
 * instance can claim the fire. The store is injected, so the same class works
 * with Redis, a database, or the in-memory store above.
 */
export class LeaseRunCoordinator implements RunCoordinator {
  private readonly store: RunStore;
  private readonly keyPrefix: string;
  private readonly completionRetentionMs: number;
  private readonly logger?: { warn(...args: unknown[]): void };
  private readonly now: () => number;
  private readonly tokens = new Map<string, string>();
  private readonly heartbeats = new Map<string, NodeJS.Timeout>();

  constructor(store: RunStore = new MemoryRunStore(), options?: LeaseRunCoordinatorOptions) {
    this.store = store;
    this.keyPrefix = options?.keyPrefix ?? 'node-cron:run:';
    this.completionRetentionMs = options?.completionRetentionMs ?? DEFAULT_COMPLETION_RETENTION_MS;
    this.logger = options?.logger;
    this.now = options?.now ?? (() => Date.now());
  }

  private storageKey(key: string): string {
    return this.keyPrefix + key;
  }

  private isRunning(record: StoredLease, now: number): boolean {
    return record.state === 'running' && record.expiresAt > now;
  }

  private async read(key: string): Promise<StoredLease | null> {
    const value = await this.store.get<StoredLease>(this.storageKey(key));
    if (!value || (value.state !== 'running' && value.state !== 'completed')) {
      return null;
    }
    if (value.expiresAt <= this.now()) {
      await this.store.remove(this.storageKey(key));
      return null;
    }
    return value;
  }

  private async write(key: string, record: StoredLease, ttlMs: number): Promise<void> {
    await this.store.set(this.storageKey(key), record, { ttl: ttlMs });
  }

  private async tryAcquire(key: string, ttlMs: number, token: string): Promise<boolean> {
    const now = this.now();
    const lease: StoredLease = {
      token,
      state: 'running',
      startedAt: now,
      expiresAt: now + ttlMs,
    };
    const storageKey = this.storageKey(key);

    if (this.store.setIfAbsent) {
      const acquired = await this.store.setIfAbsent(storageKey, lease, { ttl: ttlMs });
      return acquired;
    }

    const existing = await this.read(key);
    // `read` already drops expired records, so any record that survives is
    // still authoritative: either another owner is running or this fire
    // already completed.
    if (existing) return false;

    await this.write(key, lease, ttlMs);
    // Some stores have no create-if-absent primitive. Verify the committed
    // token so the loser of a read-check-write race still loses cleanly.
    const committed = await this.read(key);
    return committed?.token === token && committed.state === 'running';
  }

  private async claimWithToken(key: string, ttlMs: number): Promise<{ claim: RunClaim; token?: string }> {
    const token = createID();
    const acquired = await this.tryAcquire(key, ttlMs, token);

    if (acquired) {
      this.tokens.set(key, token);
      this.startHeartbeat(key, ttlMs, token);
      return {
        claim: { run: true, state: 'running', token, startedAt: new Date(this.now()) },
        token,
      };
    }

    const existing = await this.read(key);
    if (!existing) {
      // Another writer claimed and released between our check and our read.
      // Treat it as running; the runner decides whether to retry or skip.
      return { claim: { run: false, state: 'running', retryAt: this.now() + 1 } };
    }

    if (existing.state === 'completed') {
      return {
        claim: {
          run: false,
          state: 'completed',
          startedAt: new Date(existing.startedAt),
          completedAt: new Date(existing.completedAt),
        },
      };
    }

    return {
      claim: {
        run: false,
        state: 'running',
        startedAt: new Date(existing.startedAt),
        retryAt: Math.max(this.now() + 1, existing.expiresAt + 1),
      },
    };
  }

  claim(key: string, ttlMs: number): Promise<RunClaim> {
    return this.claimWithToken(key, ttlMs).then(result => result.claim);
  }

  async shouldRun(key: string, ttlMs: number): Promise<boolean> {
    return (await this.claim(key, ttlMs)).run;
  }

  async getStatus(key: string): Promise<
    { state: RunState; startedAt?: Date; completedAt?: Date } | null
  > {
    const record = await this.read(key);
    if (!record) return { state: 'not-started' };
    if (record.state === 'completed') {
      return {
        state: 'completed',
        startedAt: new Date(record.startedAt),
        completedAt: new Date(record.completedAt),
      };
    }
    return {
      state: this.isRunning(record, this.now()) ? 'running' : 'not-started',
      startedAt: this.isRunning(record, this.now()) ? new Date(record.startedAt) : undefined,
    };
  }

  async onComplete(key: string): Promise<void> {
    const token = this.tokens.get(key);
    this.stopHeartbeat(key);
    this.tokens.delete(key);
    if (token === undefined) return;

    try {
      const record = await this.read(key);
      if (!record || record.token !== token || record.state !== 'running') return;
      const now = this.now();
      await this.write(key, {
        token,
        state: 'completed',
        startedAt: record.startedAt,
        completedAt: now,
        expiresAt: now + this.completionRetentionMs,
      }, this.completionRetentionMs);
    } catch (error: any) {
      this.logger?.warn('node-cron: failed to record completed run', error);
    }
  }

  private startHeartbeat(key: string, ttlMs: number, token: string): void {
    this.stopHeartbeat(key);
    const interval = Math.max(50, Math.floor(ttlMs / 3));
    const tick = async () => {
      if (this.tokens.get(key) !== token) return;
      try {
        const renewed = await this.renew(key, ttlMs, token);
        if (!renewed) {
          this.stopHeartbeat(key);
          this.tokens.delete(key);
          return;
        }
      } catch (error: any) {
        this.logger?.warn('node-cron: failed to renew run lease', error);
      }
      const timer = setTimeout(tick, interval);
      if (this.tokens.get(key) === token) {
        timer.unref?.();
        this.heartbeats.set(key, timer);
      }
    };
    const timer = setTimeout(tick, interval);
    timer.unref?.();
    this.heartbeats.set(key, timer);
  }

  private async renew(key: string, ttlMs: number, token: string): Promise<boolean> {
    const record = await this.read(key);
    if (!record || record.token !== token || record.state !== 'running') return false;
    const now = this.now();
    await this.write(key, {
      token,
      state: 'running',
      startedAt: record.startedAt,
      expiresAt: now + ttlMs,
    }, ttlMs);
    return true;
  }

  private stopHeartbeat(key: string): void {
    const timer = this.heartbeats.get(key);
    if (timer) clearTimeout(timer);
    this.heartbeats.delete(key);
  }

  /** Stops every renewal timer (useful in tests and process teardown). */
  dispose(): void {
    for (const timer of this.heartbeats.values()) clearTimeout(timer);
    this.heartbeats.clear();
    this.tokens.clear();
  }
}

/** Convenience coordinator backed by the in-memory store. */
export class MemoryRunCoordinator extends LeaseRunCoordinator {
  constructor(options?: LeaseRunCoordinatorOptions) {
    super(new MemoryRunStore(), options);
  }
}
