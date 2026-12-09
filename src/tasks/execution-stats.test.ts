import { InlineScheduledTask } from "./inline-scheduled-task";
import BackgroundScheduledTask from "./background-scheduled-task/background-scheduled-task";
import { noopLogger } from "../logger";
import { vi } from "vitest";
import { createTask, getAllTaskStats, getTaskStats } from "../node-cron";

function makeTask(fn: () => any, options: { logger?: typeof noopLogger } = {}){
  return new InlineScheduledTask('* * * * * *', fn, {
    logger: options.logger ?? noopLogger,
  });
}

describe('execution statistics', function(){
  it('starts at zero before the first execution', function(){
    const task = makeTask(() => 'ok');

    expect(task.getStats()).toMatchObject({
      runs: 0,
      successes: 0,
      failures: 0,
      consecutiveFailures: 0,
      lastRunAt: null,
      lastDurationMs: null,
      lastError: null,
      lastStatus: null,
    });
    expect(task.stats().runs).toBe(0);
    expect(task.getExecutionStats().runs).toBe(0);
    expect(task.getStatistics().runs).toBe(0);
    task.destroy();
  });

  it('counts successes, failures, streaks, and the last result', async function(){
    let fail = false;
    const error = new Error('boom');
    const task = makeTask(() => {
      if (fail) throw error;
      return 'ok';
    });

    await task.execute();
    await task.execute();
    fail = true;
    for (let i = 0; i < 17; i++) {
      try { await task.execute(); } catch { /* expected */ }
    }

    const stats = task.getStats();
    expect(stats.runs).toBe(19);
    expect(stats.successes).toBe(2);
    expect(stats.failures).toBe(17);
    expect(stats.consecutiveFailures).toBe(17);
    expect(stats.lastStatus).toBe('failure');
    expect(stats.lastError).toBe(error);
    expect(stats.lastRunAt).toBeInstanceOf(Date);
    expect(stats.lastFailureAt).toBeInstanceOf(Date);
    expect(stats.lastSuccessAt).toBeInstanceOf(Date);

    fail = false;
    await task.execute();
    expect(task.getStats().consecutiveFailures).toBe(0);
    expect(task.getStats().lastError).toBeNull();
    expect(task.getStats().lastFailureError).toBe(error);
    expect(task.lastRun()?.consecutiveFailures).toBe(0);
    task.destroy();
  });

  it('records the last execution duration on both stats and lastRun()', async function(){
    const task = makeTask(async () => {
      await new Promise(resolve => setTimeout(resolve, 20));
      return 'slow';
    });

    await task.execute();

    const stats = task.getStats();
    const last = task.lastRun();
    expect(stats.lastDurationMs).toBeGreaterThanOrEqual(15);
    expect(stats.averageDurationMs).toBe(stats.lastDurationMs);
    expect(last?.durationMs).toBe(stats.lastDurationMs);
    expect(last?.duration).toBe(stats.lastDurationMs);
    expect(last?.startedAt).toBeInstanceOf(Date);
    task.destroy();
  });

  it('exposes the consecutive failure count on execution:failed', async function(){
    const error = new Error('same issue');
    const task = makeTask(() => { throw error; });
    const contexts: any[] = [];
    task.on('execution:failed', context => {
      contexts.push(context);
    });

    for (let i = 0; i < 3; i++) {
      try { await task.execute(); } catch { /* expected */ }
    }

    expect(contexts.map(context => context.consecutiveFailures)).toEqual([1, 2, 3]);
    expect(contexts[2].stats).toMatchObject({
      runs: 3,
      failures: 3,
      consecutiveFailures: 3,
      lastError: error,
    });
    task.destroy();
  });

  it('returns immutable point-in-time snapshots', async function(){
    const task = makeTask(() => 'ok');
    await task.execute();

    const first = task.getStats();
    await task.execute();
    const second = task.getStats();

    expect(first.runs).toBe(1);
    expect(second.runs).toBe(2);
    expect(first).not.toBe(second);
    expect(Object.keys(first).sort()).toEqual(Object.keys(second).sort());
    task.destroy();
  });

  it('counts scheduled fires as well as manual executions', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const task = makeTask(() => 'ok');

    try {
      task.start();
      await vi.advanceTimersByTimeAsync(3000);

      const stats = task.getStats();
      expect(stats.runs).toBe(3);
      expect(stats.successes).toBe(3);
      expect(stats.failures).toBe(0);
      expect(stats.lastStatus).toBe('success');

      await task.execute();
      expect(task.getStats().runs).toBe(4);
    } finally {
      task.destroy();
      vi.useRealTimers();
    }
  });

  it('keeps exact counts across 10,000 mixed executions without growing the snapshot', async function(){
    let index = 0;
    const task = makeTask(() => {
      const current = index++;
      if (current % 3 === 0) throw new Error(`failure ${current}`);
      return current;
    });

    for (let i = 0; i < 10000; i++) {
      try { await task.execute(); } catch { /* expected */ }
    }

    const stats = task.getStats();
    const failures = 3334;
    expect(stats.runs).toBe(10000);
    expect(stats.failures).toBe(failures);
    expect(stats.successes).toBe(10000 - failures);
    expect(stats.runs).toBe(stats.successes + stats.failures);
    expect(Object.keys(task.getStats()).sort()).toEqual(Object.keys(stats).sort());
    task.destroy();
  });

  it('mirrors statistics from background daemon events', function(){
    const task = new BackgroundScheduledTask('* * * * * *', 'unused-task.js', { logger: noopLogger });
    const startedAt = new Date('2026-01-01T00:00:00.000Z');
    const finishedAt = new Date('2026-01-01T00:00:00.150Z');

    task.emitter.emit('execution:started', {
      execution: { id: 'run-1', reason: 'scheduled', startedAt: startedAt.toISOString() }
    } as any);
    task.emitter.emit('execution:finished', {
      execution: { id: 'run-1', reason: 'scheduled', startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString(), result: 'ok' }
    } as any);
    task.emitter.emit('execution:started', {
      execution: { id: 'run-2', reason: 'invoked', startedAt: finishedAt.toISOString() }
    } as any);
    task.emitter.emit('execution:failed', {
      execution: { id: 'run-2', reason: 'invoked', startedAt: finishedAt.toISOString(), finishedAt: '2026-01-01T00:00:00.200Z', error: new Error('boom') }
    } as any);

    const stats = task.getStats();
    expect(stats.runs).toBe(2);
    expect(stats.successes).toBe(1);
    expect(stats.failures).toBe(1);
    expect(stats.consecutiveFailures).toBe(1);
    expect(stats.lastDurationMs).toBe(50);
    expect(task.lastRun()?.durationMs).toBe(50);
  });

  it('exposes per-task and registry-wide statistics', async function(){
    const task = createTask('* * * * * *', () => 'ok', { logger: noopLogger });
    await task.execute();

    expect(getTaskStats(task.id)?.runs).toBe(1);
    expect(getTaskStats('missing')?.runs).toBeUndefined();
    expect(getAllTaskStats().get(task.id)?.successes).toBe(1);
    task.destroy();
    expect(getTaskStats(task.id)).toBeUndefined();
  });
});
