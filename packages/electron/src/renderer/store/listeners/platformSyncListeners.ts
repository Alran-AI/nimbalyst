/**
 * Central listener for the Ottili Files sync of Platform projects.
 *
 * Main sends `platform-projects:sync-status-changed` whenever a project's sync state, pending changes, notices or
 * failures change; the status lands in `platformSyncStatusAtom(workspacePath)`. `loadPlatformSyncStatus` asks once
 * for a project shown before its first change arrives.
 */
import { store } from '../index';
import { platformSyncStatusAtom, type PlatformSyncStatus } from '../atoms/platformSync';

export function initPlatformSyncListeners(): () => void {
  return window.electronAPI.on('platform-projects:sync-status-changed', (status: PlatformSyncStatus) => {
    if (!status?.workspacePath) return;
    store.set(platformSyncStatusAtom(status.workspacePath), status);
  });
}

export async function loadPlatformSyncStatus(workspacePath: string): Promise<void> {
  const status = await window.electronAPI.platformProjects.syncStatus(workspacePath).catch(() => null);
  store.set(platformSyncStatusAtom(workspacePath), status);
}
