import type { PlatformLibraryItem, PlatformLibrarySyncStatus } from '../../../../shared/platformLibrary';

/**
 * What Alran Code in this instance has made of one library item, from the main process's last sync pass:
 * `pending` while the item's enabled state and what is installed disagree and no failure was reported.
 */
export type LibraryInstallState =
  | { kind: 'installed' }
  | { kind: 'pending'; action: 'install' | 'remove' }
  | { kind: 'failed'; action: 'install' | 'remove'; error: string }
  | null;

export function libraryInstallState(
  item: Pick<PlatformLibraryItem, 'kind' | 'name' | 'enabled'>,
  status: PlatformLibrarySyncStatus | null,
): LibraryInstallState {
  if (!status) return null;
  const failure = status.failures.find((result) => result.kind === item.kind && result.name === item.name);
  if (failure) return { kind: 'failed', action: failure.action, error: failure.error ?? '' };
  const installed = (item.kind === 'plugin' ? status.installed.plugins : status.installed.skills).includes(item.name);
  if (item.enabled) return installed ? { kind: 'installed' } : { kind: 'pending', action: 'install' };
  return installed ? { kind: 'pending', action: 'remove' } : null;
}

/**
 * Whether the panel should keep asking for the sync status: a pass is running, or a shown item still waits for
 * one. A pass that could not run at all stops the polling; its error is shown instead.
 */
export function libraryAwaitsSync(
  items: ReadonlyArray<Pick<PlatformLibraryItem, 'kind' | 'name' | 'enabled'>>,
  status: PlatformLibrarySyncStatus | null,
): boolean {
  if (!status) return false;
  if (status.state === 'syncing') return true;
  if (status.state === 'error') return false;
  return items.some((item) => libraryInstallState(item, status)?.kind === 'pending');
}
