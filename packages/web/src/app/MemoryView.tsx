import { useCallback, useEffect, useState } from 'react';
import { services } from '../services';
import type { SignedIn } from './App';
import type { MemoryNote, MemoryScope } from '../platform/memory';
import { isReadOnlyMember } from '../platform/auth';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Agent memory on `/v2/agent-memory` (replaces the local alran-memory fact files). */
export function MemoryView({ signedIn }: { signedIn: SignedIn }) {
  const [notes, setNotes] = useState<MemoryNote[]>([]);
  const [query, setQuery] = useState('');
  const [text, setText] = useState('');
  const [scope, setScope] = useState<MemoryScope>('user');
  const [error, setError] = useState<string | null>(null);
  const readOnly = isReadOnlyMember(signedIn.company);

  const load = useCallback(async (q: string) => {
    try {
      setNotes(q.trim() ? await services.memory.recall({ query: q.trim(), limit: 50 }) : (await services.memory.list({ limit: 100 })).items);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void load('');
  }, [load]);

  async function remember() {
    if (!text.trim()) return;
    try {
      await services.memory.remember({ text: text.trim(), scope, source: 'alran-web' });
      setText('');
      await load(query);
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function importFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    try {
      const contents = await Promise.all([...files].map(async (f) => ({ markdown: await f.text() })));
      const result = await services.memory.importFiles(contents, { scope });
      setError(null);
      window.alert(`Imported ${result.items.length} notes.`);
      await load(query);
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <div className="alran-page alran-memory">
      <h2>Memory</h2>
      <p className="alran-note">What Alran remembers for you (private) and for the company (shared). Stored on the Ottili Platform.</p>
      <div className="alran-toolbar" style={{ padding: 0, border: 0 }}>
        <input className="alran-input" style={{ flex: 1 }} placeholder="Search memory" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void load(query)} aria-label="Search memory" />
        <button className="alran-btn" onClick={() => void load(query)}>Search</button>
      </div>
      <div className="alran-toolbar" style={{ padding: '8px 0', border: 0 }}>
        <input className="alran-input" style={{ flex: 1 }} placeholder="Remember…" value={text} onChange={(e) => setText(e.target.value)} aria-label="New memory" />
        <select className="alran-select" value={scope} onChange={(e) => setScope(e.target.value as MemoryScope)} aria-label="Memory scope">
          <option value="user">Only me</option>
          <option value="company" disabled={readOnly}>Company</option>
        </select>
        <button className="alran-btn alran-btn-primary" onClick={() => void remember()} data-action="remember">Remember</button>
        <label className="alran-btn">Import fact files<input type="file" accept=".md" multiple hidden onChange={(e) => void importFiles(e.target.files)} /></label>
      </div>
      {error && <div className="alran-error" role="alert">{error}</div>}
      <table className="alran-table">
        <thead><tr><th>Note</th><th>Scope</th><th>Category</th><th /></tr></thead>
        <tbody>
          {notes.map((n) => (
            <tr key={n.note_id}>
              <td>{n.text}</td>
              <td>{n.scope}</td>
              <td>{n.category ?? ''}</td>
              <td><button className="alran-btn" onClick={() => void services.memory.forget(n.note_id).then(() => load(query), (err) => setError(errorText(err)))}>Forget</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {notes.length === 0 && !error && <p className="alran-note">Nothing remembered yet.</p>}
    </div>
  );
}
