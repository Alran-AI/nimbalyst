import { atom } from 'jotai';
import { atomFamily } from '../debug/atomFamilyRegistry';

/** The Ottili Files sync of one Platform project's working copy, as the main process reports it. */
export interface PlatformSyncStatus {
  projectId: string;
  workspacePath: string;
  state: 'synced' | 'syncing' | 'failing';
  pendingChanges: number;
  lastSyncedAt: string | null;
  cursor: number;
  trackedFiles: number;
  notices: Array<{ kind: string; path: string; detail?: string }>;
  failures: Array<{ at: string; message: string }>;
}

/** Per working copy; null for a folder that is not a synced Platform project (or not known yet). */
export const platformSyncStatusAtom = atomFamily((_workspacePath: string) => atom<PlatformSyncStatus | null>(null));
