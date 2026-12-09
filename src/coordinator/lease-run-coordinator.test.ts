import { LeaseRunCoordinator, MemoryRunStore } from './lease-run-coordinator';
import { RunClaim } from './run-coordinator';

describe('LeaseRunCoordinator', function(){
  afterEach(() => {
    vi.useRealTimers();
  });

  function makeCoordinator(options?: { completionRetentionMs?: number }){
    const store = new MemoryRunStore();
    const coordinator = new LeaseRunCoordinator(store, options);
    return { store, coordinator };
  }

  it('lets exactly one claimant win and reports the rest as in progress', async function(){
    const { coordinator } = makeCoordinator();
    const first = await coordinator.claim('job:slot', 30_000) as RunClaim;
    const second = await coordinator.claim('job:slot', 30_000) as RunClaim;

    expect(first.run).toBe(true);
    expect(second).toMatchObject({
      run: false,
      state: 'running',
      startedAt: expect.any(Date),
      retryAt: expect.any(Number),
    });

    coordinator.dispose();
  });

  it('records completion instead of releasing the key, so handover cannot replay it', async function(){
    const { coordinator } = makeCoordinator();
    await coordinator.claim('job:slot', 30_000);
    await coordinator.onComplete('job:slot');

    const replay = await coordinator.claim('job:slot', 30_000) as RunClaim;
    expect(replay).toMatchObject({
      run: false,
      state: 'completed',
      startedAt: expect.any(Date),
      completedAt: expect.any(Date),
    });

    const status = await coordinator.getStatus('job:slot');
    expect(status).toMatchObject({ state: 'completed' });
    coordinator.dispose();
  });

  it('makes an expired lease claimable again after the owner is lost', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { coordinator } = makeCoordinator();

    expect((await coordinator.claim('job:slot', 1000) as RunClaim).run).toBe(true);
    // Simulate a killed process: stop its renewals without completing the fire.
    coordinator.dispose();
    await vi.advanceTimersByTimeAsync(1500);

    const takeover = await coordinator.claim('job:slot', 1000) as RunClaim;
    expect(takeover.run).toBe(true);
    expect((await coordinator.getStatus('job:slot'))?.state).toBe('running');
    coordinator.dispose();
  });

  it('renews a live lease so a slow task is not taken over mid-run', async function(){
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const { coordinator } = makeCoordinator();

    expect((await coordinator.claim('job:slot', 900) as RunClaim).run).toBe(true);
    await vi.advanceTimersByTimeAsync(2000);

    const contender = await coordinator.claim('job:slot', 900) as RunClaim;
    expect(contender.run).toBe(false);
    expect(contender.state).toBe('running');

    await coordinator.onComplete('job:slot');
    coordinator.dispose();
  });
});
