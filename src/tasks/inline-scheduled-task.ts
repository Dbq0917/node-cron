import { EventEmitter } from "events";
import { Execution, LastRun, ScheduledTask, TaskContext, TaskEvent, TaskFn, TaskOptions } from "./scheduled-task";
import { Runner, RunnerOptions } from "../scheduler/runner";
import { TimeMatcher } from "../time/time-matcher";
import { createID } from "../create-id";
import { StateMachine } from "./state-machine";
import logger, { Logger } from "../logger";
import { LocalizedTime } from "../time/localized-time";
import { resolveRunCoordinator, SkipReason } from "../coordinator/run-coordinator";
import { ExecutionStats, TaskStats, executionDurationMs } from "./execution-stats";

class TaskEmitter extends EventEmitter{}

// Isolates user listeners from the task's own control flow: a listener that
// throws synchronously or returns a rejecting promise must not affect the
// execution it was notified about (see InlineScheduledTask event emission).
function safeEmit(emitter: TaskEmitter, event: TaskEvent, context: TaskContext, onError: (error: Error) => void): void {
  // Keep once wrappers so they remove themselves before invoking the listener.
  for (const listener of emitter.rawListeners(event)) {
    try {
      Promise.resolve((listener as (context: TaskContext) => any).call(emitter, context)).catch(onError);
    } catch (error: any) {
      onError(error);
    }
  }
}

export class InlineScheduledTask implements ScheduledTask {
  emitter: TaskEmitter;
  cronExpression: string;
  timeMatcher: TimeMatcher;
  runner: Runner;
  id: string;
  name: string;
  stateMachine: StateMachine;
  timezone?: string;
  logger: Logger;
  suppressMissedWarning: boolean;
  // The last actual execution. Recorded when a run really finishes or fails,
  // keyed off the execution's own timestamps rather than the tick that armed it.
  private _lastRun: LastRun | null = null;
  // Fixed-size counters; no per-run history is retained.
  private _stats = new ExecutionStats();

  constructor(cronExpression: string, taskFn: TaskFn, options?: TaskOptions){
    this.emitter = new TaskEmitter();
    this.cronExpression = cronExpression;

    this.id = createID();
    this.name = options?.name || this.id;
    this.timezone = options?.timezone;
    this.logger = options?.logger || logger;
    this.suppressMissedWarning = options?.suppressMissedWarning || false;

    this.timeMatcher = new TimeMatcher(cronExpression, options?.timezone)
    this.stateMachine = new StateMachine();

    const runnerOptions: RunnerOptions = {
      timezone: options?.timezone,
      noOverlap: options?.noOverlap,
      maxExecutions: options?.maxExecutions,
      maxRandomDelay: options?.maxRandomDelay,
      missedExecutionTolerance: options?.missedExecutionTolerance,
      logger: this.logger,
      beforeRun: (date: Date, execution: Execution) => {
        if(execution.reason === 'scheduled'){
          this.changeState('running');
        }
        // The runner assigns the precise start time immediately after this
        // hook, but expose it now so execution:started listeners and stats can
        // observe it while the task is still running.
        if (!execution.startedAt) execution.startedAt = new Date();
        this._stats.recordStarted(execution);
        this.emit('execution:started', this.createContext(date, execution));
        return true;
      },
      onFinished: (date: Date, execution: Execution) => {
        this.recordExecution(execution, true);
        if(execution.reason === 'scheduled'){
          this.changeState('idle');
        }
        this.emit('execution:finished', this.createContext(date, execution));
        return true;
      },
      onError: (date: Date, error: Error, execution: Execution) => {
        // Record first: a throwing custom logger must not lose the failure.
        this.recordExecution(execution, false);
        this.logger.error(error);
        const context = this.createContext(date, execution);
        context.consecutiveFailures = this._stats.currentConsecutiveFailures;
        context.durationMs = this._lastRun?.durationMs;
        context.stats = this.getStats();
        this.emit('execution:failed', context);
        this.changeState('idle');
      },
      onOverlap: (date: Date) => {
        this.emit('execution:overlap', this.createContext(date));
      },
      onMissedExecution: (date: Date) => {
        // Warn only when the caller is not handling the missed execution
        // themselves (no listener) and has not opted out explicitly.
        const handled = this.emitter.listenerCount('execution:missed') > 0;
        if(!this.suppressMissedWarning && !handled){
          this.logger.warn(`missed execution at ${date}! Possible blocking IO or high CPU user at the same process used by node-cron.`);
        }
        this.emit('execution:missed', this.createContext(date));
      },
      onMaxExecutions: (date: Date) => {
        this.emit('execution:maxReached', this.createContext(date));
        this.destroy();
      },
      // Distributed coordination: only wired when this task opted in
      // (`distributed: true`). A per-task coordinator wins, then the global one,
      // then the env-var default (in a daemon this is the IPC bridge to the parent).
      runCoordinator: options?.distributed ? resolveRunCoordinator(options?.runCoordinator) : undefined,
      coordinatorKeyPrefix: this.name,
      coordinatorTtl: options?.distributedLease,
      onSkipped: (date: Date, reason: SkipReason) => {
        this.emit('execution:skipped', this.createContext(date, undefined, reason));
      },
      unref: options?.unref
    }
    
    this.runner = new Runner(this.timeMatcher, (date, execution) => {
      return taskFn(this.createContext(date, execution));
    }, runnerOptions);
  }

  getNextRun(): Date | null{
    if ( this.stateMachine.state !== 'stopped'){
      return this.runner.nextRun();
    }
    return null;
  }

  getNextRuns(count: number): Date[] {
    const runs: Date[] = [];
    let from = new Date();
    for (let i = 0; i < count; i++) {
      from = this.timeMatcher.getNextMatch(from);
      runs.push(from);
    }
    return runs;
  }

  match(date: Date): boolean {
    return this.timeMatcher.match(date);
  }

  msToNext(): number | null {
    const next = this.getNextRun();
    return next ? next.getTime() - Date.now() : null;
  }

  isBusy(): boolean {
    return this.getStatus() === 'running';
  }

  runsLeft(): number | undefined {
    if (this.runner.maxExecutions == null) return undefined;
    return Math.max(0, this.runner.maxExecutions - this.runner.runCount);
  }

  getPattern(): string {
    return this.cronExpression;
  }

  lastRun(): LastRun | null {
    return this._lastRun;
  }

  getStats(): TaskStats {
    return this._stats.snapshot();
  }

  stats(): TaskStats {
    return this.getStats();
  }

  getExecutionStats(): TaskStats {
    return this.getStats();
  }

  getStatistics(): TaskStats {
    return this.getStats();
  }

  // Capture the real execution time (when the task finished running) along with
  // its result or error. The runner always sets `finishedAt` the moment the
  // task settles (see scheduler/runner.ts) before invoking the finished/failed
  // hooks, so it reflects the actual execution, not a tick check.
  private recordExecution(execution: Execution, success: boolean){
    this._stats.recordSettled(execution, success);
    const date = execution.finishedAt ?? execution.startedAt ?? new Date();
    const durationMs = executionDurationMs(execution);
    const lastRun: LastRun = {
      date,
      consecutiveFailures: this._stats.currentConsecutiveFailures
    };
    if (execution.startedAt) lastRun.startedAt = execution.startedAt;
    if (durationMs !== null) {
      lastRun.durationMs = durationMs;
      // Keep the common shorthand available without changing the canonical
      // field name (existing callers use `date`, result, and error).
      Object.defineProperty(lastRun, "duration", {
        value: durationMs,
        enumerable: false,
      });
    }
    if (execution.error) {
      lastRun.error = execution.error;
    } else {
      lastRun.result = execution.result;
    }
    this._lastRun = lastRun;
  }

  // Isolates user listeners from the task's own control flow (see safeEmit).
  private emit(event: TaskEvent, context: TaskContext): void {
    safeEmit(this.emitter, event, context, (error) => this.logger.error(error));
  }

  private changeState(state){
    if(this.runner.isStarted()){
      this.stateMachine.changeState(state);
    }
  }

  start(): void {
    // A destroyed task has no runner to arm; treat it as a safe no-op.
    if(this.stateMachine.state === 'destroyed') return;

    if(this.runner.isStopped()){
      this.runner.start();
      this.stateMachine.changeState('idle');
      this.emit('task:started', this.createContext(new Date()));
    } 
  }
  
  stop(): void {
    if(this.runner.isStarted()) { 
      this.runner.stop();
      this.stateMachine.changeState('stopped');
      this.emit('task:stopped', this.createContext(new Date()));
    }
  }

  getStatus(): string {
    return this.stateMachine.state;
  }

  unref(): void {
    this.runner.setUnref(true);
  }

  ref(): void {
    this.runner.setUnref(false);
  }
  
  destroy(): void {
    if (this.stateMachine.state === 'destroyed') return;

    this.stop();
    this.stateMachine.changeState('destroyed');
    this.emit('task:destroyed', this.createContext(new Date()));
  }
  
  // Correlated by the execution id the runner invokes: a scheduled fire that
  // settles while this manual run is still in flight must not resolve it.
  execute(executionId?: string) {
    const id = executionId ?? createID();
    return new Promise<any>((resolve, reject) => {
      const onFail = (context: TaskContext) => {
        if (context.execution?.id !== id) return;
        this.off('execution:finished', onFinished);
        this.off('execution:failed', onFail);
        reject(context.execution?.error)
      };

      const onFinished = (context: TaskContext) => {
        if (context.execution?.id !== id) return;
        this.off('execution:finished', onFinished);
        this.off('execution:failed', onFail);
        resolve(context.execution?.result)
      }

      this.on('execution:finished', onFinished);
      this.on('execution:failed', onFail);

      // A failing onError hook (e.g. a throwing logger) rejects here before
      // execution:failed is emitted, so settle the promise ourselves.
      this.runner.execute(id).catch((error: any) => {
        this.off('execution:finished', onFinished);
        this.off('execution:failed', onFail);
        reject(error);
      });
    })
  }

  on(event: TaskEvent, fun: (context: TaskContext) => Promise<void> | void): void {
    this.emitter.on(event, fun);
  }

  off(event: TaskEvent, fun: (context: TaskContext) => Promise<void> | void): void {
    this.emitter.off(event, fun);
  }

  once(event: TaskEvent, fun: (context: TaskContext) => Promise<void> | void): void {
    this.emitter.once(event, fun);
  }

  private createContext(executionDate: Date, execution?: Execution, reason?: SkipReason): TaskContext{
    const localTime = new LocalizedTime(executionDate, this.timezone)
    const ctx: TaskContext = {
      date: localTime.toDate(),
      dateLocalIso: localTime.toISO(),
      triggeredAt: new Date(),
      task: this,
      execution: execution
    }

    if (reason) ctx.reason = reason;

    return ctx;
  }
}
