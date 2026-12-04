import { useCallback, useEffect, useState } from 'react';
import { services, setActiveCompany, setSignedOutHandler } from '../services';
import { companyLabel, type AuthState, type Company } from '../platform/auth';
import { FEATURES, issueUrl } from '../features';
import { LoginScreen } from './LoginScreen';
import { SessionsView } from './SessionsView';
import { DocumentsView } from './DocumentsView';
import { MemoryView } from './MemoryView';
import { FilesView } from './FilesView';
import { SettingsView } from './SettingsView';
import { LibraryView } from './LibraryView';
import { setThemeChoice } from '../theme';

type Section = 'sessions' | 'documents' | 'memory' | 'files' | 'library' | 'settings';

const SECTIONS: Array<{ id: Section; label: string }> = [
  { id: 'sessions', label: 'Agent sessions' },
  { id: 'documents', label: 'Documents' },
  { id: 'memory', label: 'Memory' },
  { id: 'files', label: 'Files' },
  { id: 'library', label: 'Library' },
  { id: 'settings', label: 'Settings' },
];

export interface SignedIn {
  subjectId: string;
  company: Company;
}

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState<string | null>(null);
  // A document link (`?doc=<id>`) opens the documents section directly.
  const [section, setSection] = useState<Section>(() => (new URLSearchParams(location.search).has('doc') ? 'documents' : 'sessions'));
  const [error, setError] = useState<string | null>(null);
  const [defaultTemplate, setDefaultTemplate] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const me = await services.auth.me();
      setAuth(me);
      if (!me.signedIn) return;
      const list = await services.auth.companies();
      setCompanies(list);
      const initial = list.find((c) => c.company_id === me.companyId) ?? list[0] ?? null;
      setActiveCompany(initial?.company_id ?? null);
      setCompanyId(initial?.company_id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    setSignedOutHandler(() => setAuth({ signedIn: false }));
    void refresh();
  }, [refresh]);

  // The member's saved theme and default template follow them to every browser.
  useEffect(() => {
    if (!companyId) return;
    services.workspace.settings().then((doc) => {
      setThemeChoice(doc.settings.theme);
      setDefaultTemplate(doc.settings.default_template);
    }, () => {});
  }, [companyId]);

  const loginError = new URLSearchParams(location.search).get('login_error');

  if (error && !auth) return <div className="alran-center"><div className="alran-error" role="alert">{error}</div></div>;
  if (!auth) return <div className="alran-center alran-note">Loading…</div>;
  if (!auth.signedIn) return <LoginScreen devPasswordLogin={auth.devPasswordLogin === true} error={loginError} onSignedIn={refresh} />;

  const company = companies.find((c) => c.company_id === companyId) ?? null;
  if (!company || !auth.subjectId) {
    return (
      <div className="alran-center">
        <div className="alran-card">
          <h2>No company</h2>
          <p className="alran-note">Your account is not an active member of any company on this Platform. Ask an administrator for an invitation.</p>
          <button className="alran-btn" onClick={() => void services.auth.logout().then(refresh)}>Sign out</button>
        </div>
      </div>
    );
  }

  const signedIn: SignedIn = { subjectId: auth.subjectId, company };
  const unavailable = Object.values(FEATURES).filter((f) => !f.available);

  return (
    <div className="alran-shell alran-app">
      <nav className="alran-nav" aria-label="Main">
        <div className="alran-brand"><img src="/alran-icon.svg" alt="" />Alran</div>
        <label className="alran-note" htmlFor="alran-company">Company</label>
        <select
          id="alran-company"
          className="alran-select"
          value={company.company_id}
          onChange={(e) => {
            setActiveCompany(e.target.value);
            setCompanyId(e.target.value);
          }}
        >
          {companies.map((c) => <option key={c.company_id} value={c.company_id}>{companyLabel(c)}</option>)}
        </select>
        <div style={{ height: 8 }} />
        {SECTIONS.map((s) => (
          <button key={s.id} className="alran-nav-item" aria-current={section === s.id ? 'page' : undefined} onClick={() => setSection(s.id)}>{s.label}</button>
        ))}
        <div className="alran-nav-footer">
          <details>
            <summary>Not available yet</summary>
            <ul className="alran-unavailable">
              {unavailable.map((f) => (
                <li key={f.label}>{f.label} (<a href={issueUrl(f.issue!)} target="_blank" rel="noreferrer">#{f.issue}</a>)</li>
              ))}
            </ul>
          </details>
          <button className="alran-btn" onClick={() => void services.auth.logout().then(refresh)}>Sign out</button>
        </div>
      </nav>
      <main className="alran-main" key={company.company_id}>
        {section === 'sessions' && <SessionsView signedIn={signedIn} defaultTemplate={defaultTemplate} />}
        {section === 'documents' && <DocumentsView signedIn={signedIn} />}
        {section === 'memory' && <MemoryView signedIn={signedIn} />}
        {section === 'files' && <FilesView />}
        {section === 'library' && <LibraryView />}
        {section === 'settings' && <SettingsView onSaved={(doc) => setDefaultTemplate(doc.settings.default_template)} />}
      </main>
    </div>
  );
}
