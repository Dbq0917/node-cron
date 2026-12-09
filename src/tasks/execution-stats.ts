import type { Execution } from "./scheduled-task";

/**
 * A point-in-time snapshot of a task's execution statistics.
 *
 * The scheduler keeps only these counters internally. It never retains a
 * per-run history, so memory usage is bounded regardless of how many times a
 * task runs.
 */
export type TaskStats = {
  /** Number of executions started (scheduled and manual). */
  runs: number;
  /** Number of started executions that finished successfully. */
  successes: number;
  /** Number of started executions that failed. */
  failures: number;
  /** Failures since the most recent success (or since the task was created). */
  consecutiveFailures: number;
  /** Finish time of the most recent execution. */
  lastRunAt: Date | null;
  /** Duration of the most recent execution in milliseconds, when measurable. */
  lastDurationMs: number | null;
  /** Error from the most recent execution, or `null` after a success. */
  lastError: Error | null;
  /** Start time of the most recent execution. */
  lastStartedAt: Date | null;
  /** Finish time of the most recent successful execution. */
  lastSuccessAt: Date | null;
  /** Finish time of the most recent failed execution. */
  lastFailureAt: Date | null;
  /** Error from the most recent failed execution (kept after a later success). */
  lastFailureError: Error | null;
  /** Outcome of the most recent execution. */
  lastStatus: 'success' | 'failure' | null;
  /** Sum of all measurable execution durations. */
  totalDurationMs: number;
  /** Mean measurable execution duration, or `null` before a timed run. */
  averageDurationMs: number | null;

  /** Alias for {@link TaskStats.runs}. */
  totalRuns: number;
  /** Alias for {@link TaskStats.runs}. */
  runCount: number;
  /** Alias for {@link TaskStats.runs}. */
  executions: number;
  /** Alias for {@link TaskStats.runs}. */
  total: number;
  /** Alias for {@link TaskStats.successes}. */
  successfulRuns: number;
  /** Alias for {@link TaskStats.successes}. */
  successCount: number;
  /** Alias for {@link TaskStats.successes}. */
  success: number;
  /** Alias for {@link TaskStats.successes}. */
  successful: number;
  /** Alias for {@link TaskStats.failures}. */
  failedRuns: number;
  /** Alias for {@link TaskStats.failures}. */
  failureCount: number;
  /** Alias for {@link TaskStats.failures}. */
  failure: number;
  /** Alias for {@link TaskStats.failures}. */
  failed: number;
  /** Alias for {@link TaskStats.consecutiveFailures}. */
  consecutiveFailureCount: number;
  /** Alias for {@link TaskStats.consecutiveFailures}. */
  failureStreak: number;
  /** Alias for {@link TaskStats.consecutiveFailures}. */
  streak: number;
  /** Error associated with the current failure streak. */
  consecutiveFailureError: Error | null;
  /** Alias for {@link TaskStats.lastRunAt}. */
  lastRun: Date | null;
  /** Alias for {@link TaskStats.lastRunAt}. */
  lastRunTime: Date | null;
  /** Alias for {@link TaskStats.lastRunAt}. */
  lastRunDate: Date | null;
  /** Alias for {@link TaskStats.lastRunAt}. */
  lastExecution: Date | null;
  /** Alias for {@link TaskStats.lastStartedAt}. */
  lastRunStartedAt: Date | null;
  /** Alias for {@link TaskStats.lastDurationMs}. */
  lastDuration: number | null;
  /** Alias for {@link TaskStats.lastDurationMs}. */
  durationMs: number | null;
  /** Alias for {@link TaskStats.lastDurationMs}. */
  lastRunDuration: number | null;
  /** Alias for {@link TaskStats.lastDurationMs}. */
  duration: number | null;
  /** Alias for {@link TaskStats.totalDurationMs}. */
  totalDuration: number;
  /** Alias for {@link TaskStats.averageDurationMs}. */
  averageDuration: number | null;
};

/** Alias type for {@link TaskStats}. */
export type TaskStatistics = TaskStats;
/** Alias type for {@link TaskStats}. */
export type TaskMetrics = TaskStats;

type MutableStats = {
  runs: number;
  successes: number;
  failures: number;
  consecutiveFailures: number;
  lastRunAt: Date | null;
  lastDurationMs: number | null;
  lastError: Error | null;
  lastStartedAt: Date | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  lastFailureError: Error | null;
  lastStatus: 'success' | 'failure' | null;
  totalDurationMs: number;
  timedRuns: number;
};

function asDate(value: Date | string | number | undefined | null): Date | null {
  if (value === undefined || value === null) return null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function executionDurationMs(execution: Execution): number | null {
  const startedAt = asDate(execution.startedAt);
  const finishedAt = asDate(execution.finishedAt);
  if (!startedAt || !finishedAt) return null;
  return Math.max(0, finishedAt.getTime() - startedAt.getTime());
}

function defineAlias(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, {
    value,
    enumerable: false,
    configurable: false,
    writable: false,
  });
}

/**
 * The last-run date also carries the most useful last-run metadata as
 * non-enumerable properties. This keeps the historical `lastRun` shape a Date
 * while still allowing `stats.lastRun.duration` / `stats.lastRun.date` access.
 */
function decorateLastRunDate(run: {
  date: Date;
  startedAt: Date | null;
  durationMs: number | null;
  status: 'success' | 'failure';
  error: Error | null;
}): Date {
  const date = new Date(run.date.getTime());
  defineAlias(date, "date", new Date(run.date.getTime()));
  defineAlias(date, "startedAt", run.startedAt ? new Date(run.startedAt.getTime()) : null);
  defineAlias(date, "timestamp", run.date.getTime());
  defineAlias(date, "duration", run.durationMs);
  defineAlias(date, "durationMs", run.durationMs);
  defineAlias(date, "status", run.status);
  defineAlias(date, "error", run.error);
  return date;
}

function snapshot(state: MutableStats): TaskStats {
  const averageDurationMs = state.timedRuns === 0
    ? null
    : state.totalDurationMs / state.timedRuns;

  const result = {
    runs: state.runs,
    successes: state.successes,
    failures: state.failures,
    consecutiveFailures: state.consecutiveFailures,
    lastRunAt: state.lastRunAt ? new Date(state.lastRunAt.getTime()) : null,
    lastDurationMs: state.lastDurationMs,
    lastError: state.lastError,
    lastStartedAt: state.lastStartedAt ? new Date(state.lastStartedAt.getTime()) : null,
    lastSuccessAt: state.lastSuccessAt ? new Date(state.lastSuccessAt.getTime()) : null,
    lastFailureAt: state.lastFailureAt ? new Date(state.lastFailureAt.getTime()) : null,
    lastFailureError: state.lastFailureError,
    lastStatus: state.lastStatus,
    totalDurationMs: state.totalDurationMs,
    averageDurationMs,
  } as TaskStats;

  const lastRun = state.lastRunAt && state.lastStatus
    ? decorateLastRunDate({
      date: state.lastRunAt,
      startedAt: state.lastStartedAt,
      durationMs: state.lastDurationMs,
      status: state.lastStatus,
      error: state.lastStatus === 'failure' ? state.lastError : null,
    })
    : null;

  defineAlias(result, "totalRuns", state.runs);
  defineAlias(result, "runCount", state.runs);
  defineAlias(result, "executions", state.runs);
  defineAlias(result, "total", state.runs);
  defineAlias(result, "successfulRuns", state.successes);
  defineAlias(result, "successCount", state.successes);
  defineAlias(result, "success", state.successes);
  defineAlias(result, "successful", state.successes);
  defineAlias(result, "failedRuns", state.failures);
  defineAlias(result, "failureCount", state.failures);
  defineAlias(result, "failure", state.failures);
  defineAlias(result, "failed", state.failures);
  defineAlias(result, "consecutiveFailureCount", state.consecutiveFailures);
  defineAlias(result, "failureStreak", state.consecutiveFailures);
  defineAlias(result, "streak", state.consecutiveFailures);
  defineAlias(result, "consecutiveFailureError", state.lastFailureError);
  defineAlias(result, "lastRun", lastRun);
  defineAlias(result, "lastRunTime", state.lastRunAt ? new Date(state.lastRunAt.getTime()) : null);
  defineAlias(result, "lastRunDate", state.lastRunAt ? new Date(state.lastRunAt.getTime()) : null);
  defineAlias(result, "lastExecution", lastRun);
  defineAlias(result, "lastRunStartedAt", state.lastStartedAt ? new Date(state.lastStartedAt.getTime()) : null);
  defineAlias(result, "lastDuration", state.lastDurationMs);
  defineAlias(result, "durationMs", state.lastDurationMs);
  defineAlias(result, "lastRunDuration", state.lastDurationMs);
  defineAlias(result, "duration", state.lastDurationMs);
  defineAlias(result, "totalDuration", state.totalDurationMs);
  defineAlias(result, "averageDuration", averageDurationMs);

  return result;
}

/**
 * O(1) execution accounting shared by inline and background tasks.
 *
 * `recordStarted` increments the run counter once per started execution.
 * `recordSettled` records the outcome once per execution. If an event stream
 * only delivers the settlement (for example a hand-emitted IPC event), it
 * still counts the run, so totals remain exact.
 */
export class ExecutionStats {
  private state: MutableStats = {
    runs: 0,
    successes: 0,
    failures: 0,
    consecutiveFailures: 0,
    lastRunAt: null,
    lastDurationMs: null,
    lastError: null,
    lastStartedAt: null,
    lastSuccessAt: null,
    lastFailureAt: null,
    lastFailureError: null,
    lastStatus: null,
    totalDurationMs: 0,
    timedRuns: 0,
  };

  // Started-but-not-yet-settled executions seen by this process. This lets a
  // settlement be matched to an already-counted start without keeping a
  // per-execution history; the value is bounded by current concurrency.
  private inFlight = 0;

  recordStarted(execution?: Execution): void {
    if (!execution) return;
    this.state.runs++;
    this.inFlight++;
    const startedAt = asDate(execution.startedAt);
    if (startedAt) this.state.lastStartedAt = startedAt;
  }

  recordSettled(execution: Execution | undefined, success: boolean): void {
    if (!execution) return;

    if (this.inFlight > 0) {
      this.inFlight--;
    } else {
      // The settlement arrived without a matching start event. Count it as a
      // run so an IPC-only or manually forwarded event cannot undercount.
      this.state.runs++;
    }

    const startedAt = asDate(execution.startedAt);
    if (startedAt) this.state.lastStartedAt = startedAt;

    const finishedAt = asDate(execution.finishedAt) ?? startedAt ?? new Date();
    const durationMs = executionDurationMs(execution);

    this.state.lastRunAt = finishedAt;
    this.state.lastDurationMs = durationMs;
    this.state.lastError = success ? null : (execution.error ?? null);
    this.state.lastStatus = success ? 'success' : 'failure';

    if (durationMs !== null) {
      this.state.totalDurationMs += durationMs;
      this.state.timedRuns++;
    }

    if (success) {
      this.state.successes++;
      this.state.consecutiveFailures = 0;
      this.state.lastSuccessAt = finishedAt;
    } else {
      this.state.failures++;
      this.state.consecutiveFailures++;
      this.state.lastFailureAt = finishedAt;
      if (execution.error) this.state.lastFailureError = execution.error;
    }
  }

  snapshot(): TaskStats {
    return snapshot(this.state);
  }

  get currentConsecutiveFailures(): number {
    return this.state.consecutiveFailures;
  }
}
