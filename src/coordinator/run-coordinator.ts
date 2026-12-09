import { EnvVarRunCoordinator } from "./env-var-run-coordinator";

/**
 * What happened to a fire according to the coordinator.
 *
 * `running` means another instance (or another task in this process) currently
 * owns the fire. `completed` means that fire already finished and must not be
 * run again. `not-started` is used by status lookups, not by claims.
 */
export type RunState = 'not-started' | 'running' | 'completed';

/**
 * A claim is richer than a boolean: it tells a losing instance whether it lost
 * because the fire is still running or because it already completed. `retryAt`
 * is the earliest time a lease-based coordinator expects the current owner to
 * have released or expired, so a standby can wait instead of giving up.
 */
export type RunClaim =
  | {
      run: true;
      state: 'running';
      token?: string;
      startedAt?: Date;
    }
  | {
      run: false;
      state: 'running';
      startedAt?: Date;
      retryAt?: number;
    }
  | {
      run: false;
      state: 'completed';
      startedAt?: Date;
      completedAt?: Date;
    };

/**
 * Decides whether the current instance should run a given fire of a task with
 * `distributed: true`. The built-in default (EnvVarRunCoordinator) keys off an
 * env var so a single designated instance runs. For HA, per-fire coordination
 * across a fleet (e.g. a Redis lock), provide one via `setRunCoordinator`.
 */
export interface RunCoordinator {
  /**
   * Return `true` if THIS instance should run the fire identified by `key`,
   * `false` to skip it (another instance handles it). Throw to fail closed
   * (the run is skipped). `ttlMs` is a safety lease hint for lease-based
   * coordinators (a Redis lock uses it; config-based ones ignore it).
   */
  shouldRun?(key: string, ttlMs: number): boolean | Promise<boolean>;
  /**
   * Optional richer form of `shouldRun`. Coordinators that can distinguish
   * "another instance is running" from "this fire already completed" should
   * implement it; the runner reports the precise skip reason and a replacement
   * leader picks up a missed slot through its startup catch-up window.
   */
  claim?(key: string, ttlMs: number): RunClaim | Promise<RunClaim>;
  /**
   * Called after the run completes (success or failure); e.g. release a lock.
   * Exactly-once coordinators should record completion rather than merely
   * delete the key, so a handover cannot re-run the same fire.
   */
  onComplete?(key: string): void | Promise<void>;
}

/** Why a scheduled execution was skipped (carried on `execution:skipped`). */
export type SkipReason =
  | 'not-elected'
  | 'coordinator-error'
  /** Another owner currently holds the fire. */
  | 'in-progress'
  /** The fire already completed and must not run again. */
  | 'already-completed';

let globalRunCoordinator: RunCoordinator | undefined;
let defaultRunCoordinator: EnvVarRunCoordinator | undefined;

/** Sets the process-wide run coordinator used by tasks scheduled with `distributed: true`. */
export function setRunCoordinator(coordinator: RunCoordinator | undefined): void {
  globalRunCoordinator = coordinator;
}

/**
 * Resolves the coordinator a distributed task uses: a per-task one wins, then
 * the global one, then the built-in env-var default. Constructing the default
 * validates the env eagerly, so a misconfiguration fails at schedule time
 * (startup) rather than silently at the first fire.
 */
export function resolveRunCoordinator(perTask?: RunCoordinator): RunCoordinator {
  if (perTask) return perTask;
  if (globalRunCoordinator) return globalRunCoordinator;

  // Validate on every resolution so a missing/invalid env still fails at
  // schedule time, but reuse one instance as the local ownership scope. That
  // lets two tasks with the same name share the in-process fire ledger.
  const validated = new EnvVarRunCoordinator();
  defaultRunCoordinator ??= validated;
  return defaultRunCoordinator;
}
