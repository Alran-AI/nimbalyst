// @vitest-environment node
import { describe, expect, it, vi, afterEach } from 'vitest';
import { createIdleGuard } from '../idleGuard';

afterEach(() => vi.useRealTimers());

describe('idle guard', () => {
  it('stops the instance after the idle time with no tab and no running agent', () => {
    vi.useFakeTimers();
    const onIdle = vi.fn();
    const guard = createIdleGuard({ idleMs: 900_000, openTabs: () => 0, busyReason: () => null, onIdle });
    guard.schedule();
    vi.advanceTimersByTime(899_999);
    expect(onIdle).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('keeps running while an agent session runs, and stops once it finished', () => {
    vi.useFakeTimers();
    let running = 1;
    const onIdle = vi.fn();
    const log = vi.fn();
    const guard = createIdleGuard({
      idleMs: 1000, recheckMs: 500, openTabs: () => 0,
      busyReason: () => (running ? `${running} agent session(s) running` : null), onIdle, log,
    });
    guard.schedule();
    vi.advanceTimersByTime(1000 + 500 * 4);
    expect(onIdle).not.toHaveBeenCalled();
    expect(log.mock.calls.filter(([line]) => String(line).includes('kept running'))).toHaveLength(1);
    running = 0;
    vi.advanceTimersByTime(500);
    expect(onIdle).toHaveBeenCalledTimes(1);
  });

  it('never stops while a tab is open, and a reopened tab cancels the countdown', () => {
    vi.useFakeTimers();
    let tabs = 1;
    const onIdle = vi.fn();
    const guard = createIdleGuard({ idleMs: 1000, openTabs: () => tabs, busyReason: () => null, onIdle });
    guard.schedule();
    vi.advanceTimersByTime(5000);
    tabs = 0;
    guard.schedule();
    vi.advanceTimersByTime(600);
    tabs = 1;
    vi.advanceTimersByTime(5000);
    expect(onIdle).not.toHaveBeenCalled();
  });
});
