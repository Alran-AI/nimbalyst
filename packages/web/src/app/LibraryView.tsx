import { useCallback, useEffect, useState } from 'react';
import { services } from '../services';
import type { LibraryItem, LibraryKind, LibraryPage } from '../platform/alranWorkspace';

const PAGE = 40;

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * The Plugin and Skill Library: the Alran store (the same catalogue as `alran plugin` / `alran skills`),
 * searched through the Platform. Enabling an item installs it into your agent's sandbox; it is active
 * from the next session start or wake.
 */
export function LibraryView() {
  const [kind, setKind] = useState<LibraryKind>('plugin');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [category, setCategory] = useState('');
  const [onlyEnabled, setOnlyEnabled] = useState(false);
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<LibraryPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPage(await services.workspace.library({ kind, q: submitted, category: category || undefined, enabled: onlyEnabled, offset, limit: PAGE }));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [kind, submitted, category, onlyEnabled, offset]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggle(item: LibraryItem) {
    setPending(item.name);
    try {
      await services.workspace.setEnabled(item.kind, item.name, !item.enabled);
      setPage((current) => current && { ...current, items: current.items.map((i) => (i.name === item.name ? { ...i, enabled: !item.enabled } : i)) });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(null);
    }
  }

  const reset = (fn: () => void) => { fn(); setOffset(0); };

  return (
    <div className="alran-page alran-library">
      <h2>Library</h2>
      <p className="alran-note">Plugins and Skills from {page?.store ?? 'the Alran store'}. Enabled items are installed into your agent's sandbox and are active from the next session start.</p>
      <div className="alran-toolbar" style={{ padding: '8px 0' }}>
        <div role="tablist" aria-label="Kind" style={{ display: 'flex', gap: 4 }}>
          {(['plugin', 'skill'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={kind === k} className={`alran-btn${kind === k ? ' alran-btn-primary' : ''}`} onClick={() => reset(() => { setKind(k); setCategory(''); })}>
              {k === 'plugin' ? 'Plugins' : 'Skills'}
            </button>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); reset(() => setSubmitted(query.trim())); }} style={{ display: 'flex', gap: 6, flex: 1, minWidth: 240 }}>
          <input className="alran-input" style={{ flex: 1 }} placeholder={`Search ${kind === 'plugin' ? 'Plugins' : 'Skills'}`} value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search the library" />
          <button className="alran-btn" type="submit">Search</button>
        </form>
        <select className="alran-select" value={category} onChange={(e) => reset(() => setCategory(e.target.value))} aria-label="Category">
          <option value="">All categories</option>
          {page?.categories.map((c) => <option key={c.name} value={c.name}>{c.name} ({c.count})</option>)}
        </select>
        <label className="alran-note"><input type="checkbox" checked={onlyEnabled} onChange={(e) => reset(() => setOnlyEnabled(e.target.checked))} /> Enabled only</label>
      </div>
      {error && <div className="alran-error" role="alert">{error}</div>}
      {loading && !page && <p className="alran-note">Loading the store… (the first load reads the whole catalogue)</p>}
      {page && (
        <>
          <p className="alran-note">{page.total} {kind === 'plugin' ? 'Plugins' : 'Skills'}{submitted ? ` matching "${submitted}"` : ''}.</p>
          <div className="alran-library-grid">
            {page.items.map((item) => (
              <article key={item.name} className="alran-library-card" data-library-item={item.name} data-enabled={item.enabled}>
                <header>
                  <strong>{item.display_name}</strong>
                  {item.category && <span className="alran-status">{item.category}</span>}
                </header>
                <p className="alran-library-desc">{item.description}</p>
                <div className="alran-note">
                  {item.name}{item.version ? ` · ${item.version}` : ''}{item.author ? ` · ${item.author}` : ''}{item.license ? ` · ${item.license}` : ''}
                  {item.kind === 'plugin' && item.skills > 0 ? ` · ${item.skills} skills` : ''}
                </div>
                {item.skill_names.length > 0 && <details><summary className="alran-note">Skills</summary><p className="alran-note">{item.skill_names.join(', ')}</p></details>}
                <footer>
                  {item.homepage && <a className="alran-note" href={item.homepage} target="_blank" rel="noreferrer">Homepage</a>}
                  <span style={{ flex: 1 }} />
                  <button className={`alran-btn${item.enabled ? '' : ' alran-btn-primary'}`} disabled={pending === item.name} onClick={() => void toggle(item)} data-action={item.enabled ? 'disable' : 'enable'}>
                    {pending === item.name ? '…' : item.enabled ? 'Disable' : 'Enable'}
                  </button>
                </footer>
              </article>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '12px 0' }}>
            <button className="alran-btn" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>Previous</button>
            <span className="alran-note">{page.total === 0 ? 0 : offset + 1}–{Math.min(offset + PAGE, page.total)} of {page.total}</span>
            <button className="alran-btn" disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>Next</button>
          </div>
        </>
      )}
    </div>
  );
}
