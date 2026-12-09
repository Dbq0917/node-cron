/**
 * In-process bookkeeping for distributed fires.
 *
 * A coordinator is authoritative across a fleet, but a process can still see
 * the same fire twice (two tasks with the same name, a restart inside the
 * tolerance window, or a coordinator implementation that is not perfectly
 * atomic). This ledger closes that local gap: the first caller wins the slot,
 * later callers are told whether it is still running or already finished.
 *
 * Records are deliberately small and bounded. They only matter until the slot
 * can no longer be retried, so old entries are cheap to forget.
 */
export type LocalRunState = 'running' | 'completed';

type LedgerEntry = {
  state: LocalRunState;
  expiresAt: number;
};

/** How long a completed/started decision is remembered locally. */
const DEFAULT_RETENTION_MS = 5 * 60_000;

/**
 * Upper bound prevents a fleet of per-second jobs from turning the safety net
 * into an unbounded leak. At this point the shared coordinator is still the
 * source of truth.
 */
const DEFAULT_MAX_ENTRIES = 100_000;

const entries = new Map<string, LedgerEntry>();
let namespaces = new WeakMap<object, Map<string, LedgerEntry>>();

let retentionMs = DEFAULT_RETENTION_MS;
let maxEntries = DEFAULT_MAX_ENTRIES;

function nowMs(): number {
  return Date.now();
}

function mapFor(owner?: object): Map<string, LedgerEntry> {
  if (!owner) return entries;
  let map = namespaces.get(owner);
  if (!map) {
    map = new Map<string, LedgerEntry>();
    namespaces.set(owner, map);
  }
  return map;
}

function readLive(map: Map<string, LedgerEntry>, key: string, now: number): LedgerEntry | undefined {
  const entry = map.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= now) {
    map.delete(key);
    return undefined;
  }
  return entry;
}

function evictIfNeeded(map: Map<string, LedgerEntry>): void {
  while (map.size > maxEntries) {
    const oldest = map.keys().next();
    if (oldest.done) return;
    map.delete(oldest.value);
  }
}

export type LocalRunDecision =
  | { accepted: true }
  | { accepted: false; state: LocalRunState };

/**
 * Atomically accepts the first caller for a coordinator key. This is
 * synchronous on purpose: two callbacks resolving in the same tick cannot both
 * observe an empty slot and then both start.
 */
export function acceptLocalRun(key: string, owner?: object): LocalRunDecision {
  const now = nowMs();
  const map = mapFor(owner);
  const existing = readLive(map, key, now);
  if (existing) {
    return { accepted: false, state: existing.state };
  }

  map.set(key, { state: 'running', expiresAt: now + retentionMs });
  evictIfNeeded(map);
  return { accepted: true };
}

/** Marks a fire as finished so a handover cannot run it a second time. */
export function completeLocalRun(key: string, owner?: object): void {
  const now = nowMs();
  const map = mapFor(owner);
  map.set(key, { state: 'completed', expiresAt: now + retentionMs });
  evictIfNeeded(map);
}

 /** Returns the live local state for a key, or `undefined` when unknown. */
export function localRunState(key: string, owner?: object): LocalRunState | undefined {
  return readLive(mapFor(owner), key, nowMs())?.state;
}

/**
 * Test/administration hook. Production code never needs to clear the ledger;
 * entries expire on their own.
 */
export function resetLocalRunLedger(options?: { retentionMs?: number; maxEntries?: number }): void {
  entries.clear();
  namespaces = new WeakMap();
  retentionMs = options?.retentionMs ?? DEFAULT_RETENTION_MS;
  maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
}
