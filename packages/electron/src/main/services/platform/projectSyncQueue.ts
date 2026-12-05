/**
 * Turns watcher events of one working copy into ordered sync work.
 *
 * - Debounced per path: an editor saving on every pause produces one version per quiet period
 *   (5 s), and a file saved without pause still goes up at least once a minute.
 * - Serialized: one operation at a time, so a pull never interleaves with a push of the same file.
 * - Renames: an unlink followed within the debounce window by an add of identical bytes is sent as
 *   a move, which keeps the file id and its version history in Files.
 * - Polling: the change feed is read on an interval when nothing local is pending.
 */
import { readFile } from 'node:fs/promises';
import * as path from 'node:path';
import { sha256Digest } from './ottiliFiles';
import type { ProjectSync } from './projectSync';

export interface QueueTimers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

const realTimers: QueueTimers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as NodeJS.Timeout),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
};

export class ProjectSyncQueue {
  private chain: Promise<void> = Promise.resolve();
  private readonly pending = new Map<string, { kind: 'push' | 'unlink'; handle: unknown; since: number }>();
  private poller: unknown = null;
  private readonly failures: Array<{ at: Date; message: string }> = [];
  private inFlight = 0;
  private lastSuccess: Date | null = null;
  private lastFailure: Date | null = null;

  constructor(
    private readonly sync: ProjectSync,
    private readonly root: string,
    private readonly options: { debounceMs?: number; maxWaitMs?: number; pollMs?: number; timers?: QueueTimers; now?: () => number; log?: (message: string) => void; onActivity?: () => void } = {},
  ) {}

  private get timers(): QueueTimers { return this.options.timers ?? realTimers; }
  private get debounce(): number { return this.options.debounceMs ?? 5000; }
  private get maxWait(): number { return this.options.maxWaitMs ?? 60_000; }
  private now(): number { return (this.options.now ?? Date.now)(); }

  /**
   * What a status surface shows: changes waiting or running, when the last step succeeded, and whether the newest
   * step failed (a later success clears that).
   */
  activity(): { pending: number; running: number; lastSyncedAt: Date | null; failing: boolean } {
    const failing = this.lastFailure !== null && (this.lastSuccess === null || this.lastFailure > this.lastSuccess);
    return { pending: this.pending.size, running: this.inFlight, lastSyncedAt: this.lastSuccess, failing };
  }

  private changed(): void {
    try { this.options.onActivity?.(); } catch { /* a status listener never breaks the sync */ }
  }

  /** Errors since the last call, so a status surface can show them instead of them vanishing. */
  drainFailures(): Array<{ at: Date; message: string }> { return this.failures.splice(0); }

  private rel(absolutePath: string): string | null {
    const rel = path.relative(this.root, absolutePath).split(path.sep).join('/');
    if (!rel || rel.startsWith('..') || this.sync.isIgnored(rel)) return null;
    return rel;
  }

  /** Run `work` after everything queued before it. */
  run(label: string, work: () => Promise<unknown>): Promise<void> {
    this.inFlight += 1;
    this.changed();
    const next = this.chain.then(work).then(
      () => {
        this.inFlight -= 1;
        this.lastSuccess = new Date(this.now());
        this.changed();
      },
      (error: unknown) => {
        this.inFlight -= 1;
        const message = `${label}: ${error instanceof Error ? error.message : String(error)}`;
        this.lastFailure = new Date(this.now());
        this.failures.push({ at: this.lastFailure, message });
        this.options.log?.(message);
        this.changed();
      },
    );
    this.chain = next;
    return next;
  }

  private schedule(rel: string, kind: 'push' | 'unlink', fire: () => void): void {
    const previous = this.pending.get(rel);
    if (previous) this.timers.clearTimeout(previous.handle);
    // Continuous saves keep postponing the upload, but never past maxWait from the first one.
    const since = previous?.kind === kind ? previous.since : this.now();
    const delay = Math.max(0, Math.min(this.debounce, since + this.maxWait - this.now()));
    const handle = this.timers.setTimeout(() => {
      if (this.pending.get(rel)?.handle !== handle) return;
      this.pending.delete(rel);
      fire();
    }, delay);
    this.pending.set(rel, { kind, handle, since });
    if (!previous) this.changed();
  }

  onChanged(absolutePath: string): void {
    const rel = this.rel(absolutePath);
    if (rel === null) return;
    this.schedule(rel, 'push', () => { void this.flushPush(rel); });
  }

  onRemoved(absolutePath: string): void {
    const rel = this.rel(absolutePath);
    if (rel === null) return;
    const fire = (deferred: boolean) => {
      // A push still waiting may be the other half of a rename: let it claim this unlink first.
      const pushWaiting = [...this.pending.values()].some((entry) => entry.kind === 'push');
      if (pushWaiting && !deferred) {
        this.schedule(rel, 'unlink', () => fire(true));
        return;
      }
      void this.run(`delete ${rel}`, () => this.sync.removePath(rel));
    };
    this.schedule(rel, 'unlink', () => fire(false));
  }

  private async flushPush(rel: string): Promise<void> {
    // A pending delete of a tracked file with the same bytes is the other half of a rename.
    let bytes: Buffer | null = null;
    try { bytes = await readFile(path.join(this.root, rel)); } catch { bytes = null; }
    if (bytes !== null) {
      const digest = sha256Digest(bytes);
      for (const [from, entry] of this.pending) {
        const tracked = this.sync.state.files[from];
        if (entry.kind === 'unlink' && tracked && tracked.digest === digest) {
          this.timers.clearTimeout(entry.handle);
          this.pending.delete(from);
          await this.run(`move ${from} -> ${rel}`, () => this.sync.movePath(from, rel));
          return;
        }
      }
    }
    await this.run(`push ${rel}`, () => this.sync.pushPath(rel));
  }

  pull(): Promise<void> {
    return this.run('pull', () => this.sync.pull());
  }

  startPolling(): void {
    if (this.poller !== null) return;
    this.poller = this.timers.setInterval(() => {
      if (this.pending.size === 0) void this.pull();
    }, this.options.pollMs ?? 5000);
  }

  stop(): void {
    if (this.poller !== null) this.timers.clearInterval(this.poller);
    this.poller = null;
    for (const entry of this.pending.values()) this.timers.clearTimeout(entry.handle);
    this.pending.clear();
  }

  /** Wait for queued work (used before closing a project and in tests). */
  idle(): Promise<void> { return this.chain; }
}
