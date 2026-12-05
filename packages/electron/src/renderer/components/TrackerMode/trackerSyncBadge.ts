import type { TrackerSyncConnectionState } from '../../store/atoms/trackerSync';
import { t } from '../../i18n';

export type TrackerSyncBadgeTone = 'synced' | 'pending' | 'neutral';

export interface TrackerSyncBadge {
  label: string;
  tone: TrackerSyncBadgeTone;
  title?: string;
}

/**
 * What the item's Sync badge says. `pending` means "waiting for the team room", which is only true while the
 * workspace has a room. Without one (no shared tracker yet, as for Platform projects until team rooms exist) the item
 * is local, and saying "pending" would promise a sync that never comes. The stored status stays as it is, so the
 * reconnect drain still publishes these rows once a room appears.
 */
export function trackerSyncBadge(
  syncStatus: string,
  connection: TrackerSyncConnectionState | null,
  workspacePath: string | null | undefined,
): TrackerSyncBadge {
  if (syncStatus === 'synced') return { label: t('tracker.sync.synced'), tone: 'synced' };
  if (syncStatus === 'pending') {
    const hasRoom = connection !== null && connection.workspacePath === workspacePath && connection.projectId !== null;
    return hasRoom
      ? { label: t('tracker.sync.pending'), tone: 'pending' }
      : { label: t('tracker.sync.local'), tone: 'neutral', title: t('tracker.sync.localHint') };
  }
  if (syncStatus === 'local') return { label: t('tracker.sync.local'), tone: 'neutral', title: t('tracker.sync.localHint') };
  return { label: syncStatus, tone: 'neutral' };
}
