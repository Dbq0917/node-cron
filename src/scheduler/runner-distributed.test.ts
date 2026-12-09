import { Runner } from './runner';
import { TimeMatcher } from '../time/time-matcher';
import { RunClaim, RunCoordinator } from '../coordinator/run-coordinator';
import { resetLocalRunLedger } from '../coordinator/run-ledger';

describe('scheduler/runner distributed handover', function(){
  afterEach(() => {
    vi.useRealTimers();
    resetLocalRunLedger();
  });

  it('catches up the slot that just passed when a distributed process starts late', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.500Z'));
    resetLocalRunLedger();

    const runs: string[] = [];
    const coordinator: RunCoordinator = {
      async claim(): Promise<RunClaim> {
        return { run: true, state: 'running' };
      },
      async onComplete() {},
    };
    const runner = new Runner(new TimeMatcher('* * * * * *', 'UTC'), async (date) => {
      runs.push(date.toISOString());
    }, {
      runCoordinator: coordinator,
      coordinatorKeyPrefix: 'catch-up',
    });

    runner.start();
    await vi.advanceTimersByTimeAsync(10);
    runner.stop();

    expect(runs).toEqual(['2026-01-01T00:00:00.000Z']);
  });

  it('does not let a handover instance run the same fire twice', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.500Z'));
    resetLocalRunLedger();

    let state: 'not-started' | 'running' | 'completed' = 'not-started';
    let runs = 0;
    const reasons: string[] = [];
    let releaseRun: () => void = () => {};
    const runGate = new Promise<void>(resolve => { releaseRun = resolve; });
    const coordinator: RunCoordinator = {
      async claim(): Promise<RunClaim> {
        if (state === 'not-started') {
          state = 'running';
          return { run: true, state: 'running' };
        }
        if (state === 'running') {
          return { run: false, state: 'running', startedAt: new Date() };
        }
        return { run: false, state: 'completed', completedAt: new Date() };
      },
      async onComplete() {
        state = 'completed';
      },
    };
    const makeRunner = () => new Runner(new TimeMatcher('* * * * * *', 'UTC'), async () => {
      runs++;
      await runGate;
    }, {
      runCoordinator: coordinator,
      coordinatorKeyPrefix: 'handover',
      onSkipped(_date, reason) {
        reasons.push(reason);
      },
    });

    const first = makeRunner();
    const second = makeRunner();
    first.start();
    second.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(runs).toBe(1);
    expect(reasons).toContain('in-progress');

    releaseRun();
    await vi.advanceTimersByTimeAsync(0);

    const replacement = makeRunner();
    replacement.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(runs).toBe(1);
    expect(reasons).toContain('already-completed');

    first.stop();
    second.stop();
    replacement.stop();
  });

  it('runs the current slot when startup lands exactly on the tolerance boundary', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:01.000Z'));
    resetLocalRunLedger();

    const runs: string[] = [];
    const coordinator: RunCoordinator = {
      async claim(): Promise<RunClaim> {
        return { run: true, state: 'running' };
      },
      async onComplete() {},
    };
    const runner = new Runner(new TimeMatcher('* * * * * *', 'UTC'), async (date) => {
      runs.push(date.toISOString());
    }, {
      runCoordinator: coordinator,
      coordinatorKeyPrefix: 'catch-up-boundary',
      missedExecutionTolerance: 1000,
    });

    runner.start();
    await vi.advanceTimersByTimeAsync(10);
    runner.stop();

    expect(runs).toEqual(['2026-01-01T00:00:01.000Z']);
  });

  it('still deduplicates when a legacy coordinator grants the same fire twice', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.500Z'));
    resetLocalRunLedger();

    let runs = 0;
    const reasons: string[] = [];
    let releaseRun: () => void = () => {};
    const runGate = new Promise<void>(resolve => { releaseRun = resolve; });
    const coordinator: RunCoordinator = {
      async shouldRun() {
        return true;
      },
      async onComplete() {},
    };
    const makeRunner = () => new Runner(new TimeMatcher('* * * * * *', 'UTC'), async () => {
      runs++;
      await runGate;
    }, {
      runCoordinator: coordinator,
      coordinatorKeyPrefix: 'legacy-handover',
      onSkipped(_date, reason) {
        reasons.push(reason);
      },
    });

    const first = makeRunner();
    const second = makeRunner();
    first.start();
    second.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(runs).toBe(1);
    expect(reasons).toContain('in-progress');

    releaseRun();
    await vi.advanceTimersByTimeAsync(0);

    const replacement = makeRunner();
    replacement.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(runs).toBe(1);
    expect(reasons).toContain('already-completed');

    first.stop();
    second.stop();
    replacement.stop();
  });
});
