/**
 * The member's Plugin and Skill Library in Settings: browse the Platform's store (`/v2/alran/library`), enable or
 * disable an item there, and see what this instance's Alran Code has installed (`librarySyncManager.ts`).
 */
import { safeHandle } from '../utils/ipcRegistry';
import { logger } from '../utils/logger';
import { isPlatformConnected, platformJson } from '../services/platform/platformClient';
import type { PlatformLibraryQuery as LibraryQuery } from '../../shared/platformLibrary';
import { getLibrarySyncStatus, startLibrarySync, syncLibraryNow } from '../services/platform/librarySyncManager';

function checkKind(kind: unknown): 'plugin' | 'skill' {
  if (kind !== 'plugin' && kind !== 'skill') throw new Error('library kind must be "plugin" or "skill"');
  return kind;
}

function libraryLog(message: string): void {
  logger.main.info(`[Library] ${message}`);
}

export function registerPlatformLibraryHandlers(): void {
  safeHandle('platform-library:list', async (_event, query: LibraryQuery) => {
    if (!isPlatformConnected()) return { available: false as const };
    const params = new URLSearchParams({ kind: checkKind(query?.kind) });
    if (query.q?.trim()) params.set('q', query.q.trim());
    if (query.category) params.set('category', query.category);
    if (query.enabled) params.set('enabled', 'true');
    params.set('offset', String(Math.max(0, Math.floor(query.offset ?? 0))));
    params.set('limit', String(Math.min(200, Math.max(1, Math.floor(query.limit ?? 50)))));
    const page = await platformJson<Record<string, unknown>>('GET', `/v2/alran/library?${params}`);
    return { available: true as const, ...page };
  });

  safeHandle('platform-library:set-enabled', async (_event, kind: unknown, name: unknown, enabled: unknown) => {
    const checked = checkKind(kind);
    if (typeof name !== 'string' || name.length === 0) throw new Error('platform-library:set-enabled requires name');
    if (typeof enabled !== 'boolean') throw new Error('platform-library:set-enabled requires enabled');
    const itemPath = `/v2/alran/library/${checked}/${encodeURIComponent(name)}`;
    const item = enabled ? await platformJson('PUT', itemPath, {}) : await platformJson('DELETE', itemPath);
    // Alran Code follows right away; the panel polls the status while it installs.
    void syncLibraryNow(libraryLog);
    return item;
  });

  safeHandle('platform-library:sync-status', async () => getLibrarySyncStatus());

  startLibrarySync(libraryLog);
}
