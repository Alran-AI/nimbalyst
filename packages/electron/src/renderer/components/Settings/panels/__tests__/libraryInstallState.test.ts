// @vitest-environment node
import { describe, expect, it } from 'vitest';

import type { PlatformLibrarySyncStatus } from '../../../../../shared/platformLibrary';
import { libraryAwaitsSync, libraryInstallState } from '../libraryInstallState';

function status(overrides: Partial<PlatformLibrarySyncStatus> = {}): PlatformLibrarySyncStatus {
  return { state: 'idle', lastSyncedAt: '2026-12-06T12:00:00.000Z', failures: [], error: null, installed: { plugins: [], skills: [] }, ...overrides };
}

describe('library install state in Settings', () => {
  it('shows an enabled item as pending until the sync installed it, then as installed', () => {
    const item = { kind: 'plugin' as const, name: 'skill-seekers', enabled: true };
    expect(libraryInstallState(item, status())).toEqual({ kind: 'pending', action: 'install' });
    expect(libraryInstallState(item, status({ installed: { plugins: ['skill-seekers'], skills: [] } }))).toEqual({ kind: 'installed' });
  });

  it('tells Plugins and Skills of the same name apart', () => {
    const skill = { kind: 'skill' as const, name: 'pdf', enabled: true };
    expect(libraryInstallState(skill, status({ installed: { plugins: ['pdf'], skills: [] } }))).toEqual({ kind: 'pending', action: 'install' });
  });

  it('shows a disabled item as pending removal while it is still installed', () => {
    const item = { kind: 'skill' as const, name: 'pdf', enabled: false };
    expect(libraryInstallState(item, status({ installed: { plugins: [], skills: ['pdf'] } }))).toEqual({ kind: 'pending', action: 'remove' });
    expect(libraryInstallState(item, status())).toBeNull();
  });

  it('reports the failure of the last pass instead of pending', () => {
    const item = { kind: 'skill' as const, name: 'missing', enabled: true };
    const failed = status({ failures: [{ kind: 'skill', name: 'missing', action: 'install', ok: false, error: 'not in the store' }] });
    expect(libraryInstallState(item, failed)).toEqual({ kind: 'failed', action: 'install', error: 'not in the store' });
    expect(libraryAwaitsSync([item], failed)).toBe(false);
  });

  it('keeps polling while a pass runs or a shown item waits, and stops once in step or when the pass could not run', () => {
    const item = { kind: 'plugin' as const, name: 'skill-seekers', enabled: true };
    expect(libraryAwaitsSync([], status({ state: 'syncing' }))).toBe(true);
    expect(libraryAwaitsSync([item], status())).toBe(true);
    expect(libraryAwaitsSync([item], status({ installed: { plugins: ['skill-seekers'], skills: [] } }))).toBe(false);
    expect(libraryAwaitsSync([item], status({ state: 'error', error: 'Platform unreachable' }))).toBe(false);
  });
});
