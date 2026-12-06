import React, { useCallback, useEffect, useRef, useState } from 'react';
import { t } from '../../../i18n';
import type {
  PlatformLibraryItem,
  PlatformLibraryKind,
  PlatformLibrarySyncStatus,
} from '../../../../shared/platformLibrary';
import { libraryAwaitsSync, libraryInstallState, type LibraryInstallState } from './libraryInstallState';

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 300;
const STATUS_POLL_MS = 2000;

interface ListState {
  items: PlatformLibraryItem[];
  total: number;
  categories: Array<{ name: string; count: number }>;
}

function messageOf(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

function stateText(state: NonNullable<LibraryInstallState>): { text: string; tone: 'muted' | 'ok' | 'error' } {
  if (state.kind === 'installed') return { text: t('library.installed'), tone: 'ok' };
  if (state.kind === 'failed') return { text: t(state.action === 'install' ? 'library.failed' : 'library.removeFailed', { error: state.error }), tone: 'error' };
  return { text: t(state.action === 'install' ? 'library.installing' : 'library.removing'), tone: 'muted' };
}

/**
 * The member's Plugin and Skill Library on the Ottili Platform: browse the store, enable or disable an item, and
 * see whether Alran Code in this instance has installed it (`librarySyncManager.ts` in main).
 */
export function PlatformLibraryPanel() {
  const [kind, setKind] = useState<PlatformLibraryKind>('plugin');
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [category, setCategory] = useState('');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [list, setList] = useState<ListState | null>(null);
  const [available, setAvailable] = useState(true);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<PlatformLibrarySyncStatus | null>(null);
  const requestId = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(async (offset: number) => {
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const page = await window.electronAPI.platformLibrary.list({
        kind,
        q: debouncedQuery || undefined,
        category: category || undefined,
        enabled: onlyEnabled || undefined,
        offset,
        limit: PAGE_SIZE,
      });
      if (id !== requestId.current) return;
      if (!page.available) {
        setAvailable(false);
        setList(null);
        return;
      }
      setAvailable(true);
      setList((previous) => ({
        items: offset === 0 || !previous ? page.items : [...previous.items, ...page.items],
        total: page.total,
        categories: page.categories,
      }));
    } catch (reason) {
      if (id === requestId.current) setError(messageOf(reason));
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [kind, debouncedQuery, category, onlyEnabled]);

  useEffect(() => { void load(0); }, [load]);

  const refreshStatus = useCallback(() => {
    window.electronAPI.platformLibrary.syncStatus().then(setStatus).catch(() => { /* shown on the next poll */ });
  }, []);

  useEffect(() => { refreshStatus(); }, [refreshStatus]);

  const syncing = busy.size > 0 || libraryAwaitsSync(list?.items ?? [], status);
  useEffect(() => {
    if (!syncing) return;
    const timer = setInterval(refreshStatus, STATUS_POLL_MS);
    return () => clearInterval(timer);
  }, [syncing, refreshStatus]);

  const toggle = (item: PlatformLibraryItem) => {
    const key = `${item.kind}:${item.name}`;
    setBusy((previous) => new Set(previous).add(key));
    setError(null);
    window.electronAPI.platformLibrary
      .setEnabled(item.kind, item.name, !item.enabled)
      .then((next) => {
        setList((previous) => previous && ({
          ...previous,
          items: previous.items.map((candidate) => (candidate.kind === next.kind && candidate.name === next.name ? { ...candidate, enabled: next.enabled } : candidate)),
        }));
      })
      .catch((reason: unknown) => setError(messageOf(reason)))
      .finally(() => {
        setBusy((previous) => { const copy = new Set(previous); copy.delete(key); return copy; });
        refreshStatus();
      });
  };

  const switchKind = (next: PlatformLibraryKind) => {
    if (next === kind) return;
    setKind(next);
    setCategory('');
    setList(null);
  };

  const tabClass = (active: boolean) =>
    `rounded px-3 py-1 text-xs border ${active
      ? 'border-[var(--nim-primary)] text-[var(--nim-text)] bg-[var(--nim-bg-selected)]'
      : 'border-[var(--nim-border)] text-[var(--nim-text-muted)] bg-transparent hover:bg-[var(--nim-bg-hover)]'}`;

  return (
    <div className="platform-library-panel provider-panel flex flex-col" data-testid="platform-library-panel">
      <div className="provider-panel-header mb-5 pb-4 border-b border-[var(--nim-border)]">
        <h3 className="provider-panel-title text-xl font-semibold leading-tight mb-1.5 text-[var(--nim-text)]">{t('library.title')}</h3>
        <p className="provider-panel-description text-[13px] leading-relaxed text-[var(--nim-text-muted)]">{t('library.description')}</p>
      </div>

      {!available && (
        <p className="text-[13px] text-[var(--nim-text-muted)]" data-testid="platform-library-unavailable">{t('library.unavailable')}</p>
      )}

      {available && (
        <>
          <div className="platform-library-toolbar flex flex-wrap items-center gap-2 mb-3">
            <div className="flex gap-1" role="tablist">
              <button type="button" role="tab" aria-selected={kind === 'plugin'} className={tabClass(kind === 'plugin')} onClick={() => switchKind('plugin')} data-testid="platform-library-tab-plugin">
                {t('library.tabPlugins')}
              </button>
              <button type="button" role="tab" aria-selected={kind === 'skill'} className={tabClass(kind === 'skill')} onClick={() => switchKind('skill')} data-testid="platform-library-tab-skill">
                {t('library.tabSkills')}
              </button>
            </div>
            <input
              type="search"
              className="min-w-[160px] flex-1 rounded border border-[var(--nim-border)] bg-[var(--nim-bg)] px-2 py-1 text-[13px] text-[var(--nim-text)]"
              placeholder={t('library.search')}
              aria-label={t('library.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              data-testid="platform-library-search"
            />
            <select
              className="rounded border border-[var(--nim-border)] bg-[var(--nim-bg)] px-2 py-1 text-[13px] text-[var(--nim-text)]"
              value={category}
              onChange={(event) => setCategory(event.target.value)}
              aria-label={t('library.allCategories')}
              data-testid="platform-library-category"
            >
              <option value="">{t('library.allCategories')}</option>
              {(list?.categories ?? []).map((entry) => (
                <option key={entry.name} value={entry.name}>{`${entry.name} (${entry.count})`}</option>
              ))}
            </select>
            <label className="flex items-center gap-1.5 text-[13px] text-[var(--nim-text)]">
              <input type="checkbox" checked={onlyEnabled} onChange={(event) => setOnlyEnabled(event.target.checked)} data-testid="platform-library-only-enabled" />
              {t('library.onlyEnabled')}
            </label>
          </div>

          {status?.error && <p className="text-[13px] text-[var(--nim-error)] mb-2" role="alert">{t('library.syncError', { error: status.error })}</p>}
          {status?.lastSyncedAt && !status.error && (
            <p className="text-xs text-[var(--nim-text-muted)] mb-2" data-testid="platform-library-last-synced">
              {t('library.lastSynced', { time: new Date(status.lastSyncedAt).toLocaleTimeString() })}
            </p>
          )}
          {error && <p className="text-[13px] text-[var(--nim-error)] mb-2" role="alert">{error}</p>}
          {!list && loading && <p className="text-[13px] text-[var(--nim-text-muted)]">{t('library.loading')}</p>}
          {list && list.items.length === 0 && !loading && <p className="text-[13px] text-[var(--nim-text-muted)]">{t('library.empty')}</p>}

          {list && list.items.length > 0 && (
            <>
              <p className="text-xs text-[var(--nim-text-muted)] mb-2">{t('library.count', { shown: list.items.length, total: list.total })}</p>
              <ul className="platform-library-list m-0 p-0 list-none flex flex-col gap-2 select-text" data-testid="platform-library-list">
                {list.items.map((item) => {
                  const key = `${item.kind}:${item.name}`;
                  const installState = libraryInstallState(item, status);
                  const state = installState ? stateText(installState) : null;
                  return (
                    <li key={key} className="platform-library-item flex items-start gap-3 rounded border border-[var(--nim-border)] px-3 py-2" data-testid="platform-library-item" data-name={item.name}>
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <span className="text-[13px] font-semibold text-[var(--nim-text)]">{item.display_name || item.name}</span>
                          {item.version && <span className="text-xs text-[var(--nim-text-muted)]">{item.version}</span>}
                          {item.author && <span className="text-xs text-[var(--nim-text-muted)]">{t('library.by', { author: item.author })}</span>}
                          {item.category && <span className="text-xs text-[var(--nim-text-muted)]">{item.category}</span>}
                          {item.kind === 'plugin' && item.skills > 0 && <span className="text-xs text-[var(--nim-text-muted)]">{item.skills === 1 ? t('library.skillCountOne') : t('library.skillCount', { count: item.skills })}</span>}
                        </div>
                        {item.description && <p className="m-0 mt-1 text-xs leading-relaxed text-[var(--nim-text-muted)] line-clamp-3">{item.description}</p>}
                        {state && (
                          <p
                            className={`m-0 mt-1 text-xs ${state.tone === 'error' ? 'text-[var(--nim-error)]' : state.tone === 'ok' ? 'text-[var(--nim-success)]' : 'text-[var(--nim-text-muted)]'}`}
                            data-testid="platform-library-item-state"
                          >
                            {state.text}
                          </p>
                        )}
                      </div>
                      <button
                        type="button"
                        className="shrink-0 rounded border border-[var(--nim-border)] bg-transparent px-3 py-1 text-xs text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)] disabled:opacity-50"
                        disabled={busy.has(key)}
                        onClick={() => toggle(item)}
                        data-testid="platform-library-toggle"
                      >
                        {item.enabled ? t('library.disable') : t('library.enable')}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {list.items.length < list.total && (
                <button
                  type="button"
                  className="mt-3 self-start rounded border border-[var(--nim-border)] bg-transparent px-3 py-1.5 text-xs text-[var(--nim-text)] hover:bg-[var(--nim-bg-hover)] disabled:opacity-50"
                  disabled={loading}
                  onClick={() => { void load(list.items.length); }}
                  data-testid="platform-library-load-more"
                >
                  {t('library.loadMore')}
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
