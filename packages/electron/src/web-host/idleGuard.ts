/**
 * When a member's host instance may shut down: `idleMs` after its last browser tab closed, and only
 * when no agent session is still running. A running agent keeps the instance alive with no tab
 * open; it is checked again every `recheckMs` until it finished, then the instance stops.
 */
export interface IdleGuardOptions {
  idleMs: number;
  recheckMs?: number;
  /** Open browser tabs of this instance. */
  openTabs: () => number;
  /** Why the instance must keep running without tabs (for example running agent sessions), or null. */
  busyReason: () => string | null;
  onIdle: () => void;
  log?: (line: string) => void;
}

export interface IdleGuard {
  /** Call whenever a tab closed or the instance started. */
  schedule(): void;
  cancel(): void;
}

export function createIdleGuard({ idleMs, recheckMs = 60_000, openTabs, busyReason, onIdle, log = () => {} }: IdleGuardOptions): IdleGuard {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastReason: string | null = null;

  const cancel = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const check = () => {
    timer = null;
    if (openTabs() > 0) return;
    const reason = busyReason();
    if (reason) {
      if (reason !== lastReason) log(`[alran-host] no tab open, kept running: ${reason}`);
      lastReason = reason;
      timer = setTimeout(check, recheckMs);
      return;
    }
    log(`[alran-host] idle for ${Math.round(idleMs / 1000)} s with no tab and no running agent session, stopping`);
    onIdle();
  };

  return {
    schedule() {
      cancel();
      lastReason = null;
      if (openTabs() > 0) return;
      timer = setTimeout(check, idleMs);
    },
    cancel,
  };
}
