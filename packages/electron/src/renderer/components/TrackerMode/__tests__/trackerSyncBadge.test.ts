// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '../../../i18n';
import { trackerSyncBadge } from '../trackerSyncBadge';

const WS = '/home/alran/projects/proj_ZR7BA4HR8N33EJARRKXX';

describe('trackerSyncBadge', () => {
  afterEach(() => setLocale('en'));

  it('shows a published item of a workspace without a team room as local, not pending', () => {
    setLocale('en');
    expect(trackerSyncBadge('pending', { workspacePath: WS, status: 'disconnected', projectId: null }, WS)).toMatchObject({ label: 'local', tone: 'neutral' });
    expect(trackerSyncBadge('pending', null, WS)).toMatchObject({ label: 'local', tone: 'neutral' });
    expect(trackerSyncBadge('pending', { workspacePath: '/other', status: 'connected', projectId: 'p1' }, WS).tone).toBe('neutral');
  });

  it('keeps pending while the workspace has a room the item waits for', () => {
    setLocale('en');
    expect(trackerSyncBadge('pending', { workspacePath: WS, status: 'connecting', projectId: 'p1' }, WS)).toEqual({ label: 'pending', tone: 'pending' });
    expect(trackerSyncBadge('synced', null, WS)).toEqual({ label: 'synced', tone: 'synced' });
  });

  it('speaks German for a German browser', () => {
    setLocale('de');
    expect(trackerSyncBadge('pending', null, WS).label).toBe('lokal');
  });
});
