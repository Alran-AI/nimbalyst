import { useEffect, useState } from 'react';
import { services } from '../services';
import { setThemeChoice } from '../theme';
import type { AlranSettings, HarnessOptions, SettingsDocument } from '../platform/alranWorkspace';
import type { AgentTemplate } from '../platform/agentSessions';

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The member's Alran settings: what the agent harness starts each session with, and the page's own preferences. */
export function SettingsView({ onSaved }: { onSaved?: (doc: SettingsDocument) => void }) {
  const [doc, setDoc] = useState<SettingsDocument | null>(null);
  const [draft, setDraft] = useState<AlranSettings | null>(null);
  const [options, setOptions] = useState<HarnessOptions | null>(null);
  const [optionsError, setOptionsError] = useState<string | null>(null);
  const [templates, setTemplates] = useState<AgentTemplate[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    services.workspace.settings().then((d) => { setDoc(d); setDraft(d.settings); }, (err) => setError(errorText(err)));
    services.workspace.harnessOptions().then(setOptions, (err) => setOptionsError(errorText(err)));
    services.agent.templates().then(setTemplates, () => {});
  }, []);

  if (error && !draft) return <div className="alran-page"><div className="alran-error" role="alert">{error}</div></div>;
  if (!draft || !doc) return <div className="alran-page alran-note">Loading settings…</div>;

  const model = options?.config_options.find((o) => o.id === 'model');
  const permission = options?.config_options.find((o) => o.id === 'permissionMode');
  const set = <K extends keyof AlranSettings>(key: K, value: AlranSettings[K]) => {
    setSaved(false);
    setDraft({ ...draft, [key]: value });
  };

  async function save() {
    if (!draft || !doc) return;
    setBusy(true);
    setError(null);
    try {
      const next = await services.workspace.saveSettings(draft, doc.revision);
      setDoc(next);
      setDraft(next.settings);
      setThemeChoice(next.settings.theme);
      setSaved(true);
      onSaved?.(next);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="alran-page alran-settings">
      <h2>Settings</h2>
      <p className="alran-note">Saved on the Ottili Platform for your account in this company. The agent applies them when a session starts or wakes.</p>

      <h3>Agent</h3>
      {optionsError && <div className="alran-note" role="status">The agent harness did not answer ({optionsError}); the lists below show only the saved values.</div>}
      {options?.agent && <p className="alran-note">Harness: {options.agent.title ?? options.agent.name} {options.agent.version}</p>}
      <div className="alran-form">
        <label htmlFor="set-model">Model</label>
        <select id="set-model" className="alran-select" value={draft.model ?? ''} onChange={(e) => set('model', e.target.value || null)}>
          <option value="">Harness default{model?.current_value ? ` (${model.options.find((o) => o.value === model.current_value)?.name ?? model.current_value})` : ''}</option>
          {draft.model && !model?.options.some((o) => o.value === draft.model) && <option value={draft.model}>{draft.model}</option>}
          {model?.options.map((o) => <option key={o.value} value={o.value}>{o.name}</option>)}
        </select>

        <label htmlFor="set-permission">Tool permissions</label>
        <select id="set-permission" className="alran-select" value={draft.permission_mode ?? ''} onChange={(e) => set('permission_mode', (e.target.value || null) as AlranSettings['permission_mode'])}>
          <option value="">Harness default</option>
          {(permission?.options ?? [{ value: 'default', name: 'Ask' }, { value: 'auto', name: 'Auto' }, { value: 'bypassPermissions', name: 'Full access' }]).map((o) => (
            <option key={o.value} value={o.value}>{o.name}</option>
          ))}
        </select>
        <span className="alran-note alran-form-hint">"Ask" shows each permission request in the session for you to answer.</span>

        <label htmlFor="set-mode">Mode</label>
        <select id="set-mode" className="alran-select" value={draft.mode ?? ''} onChange={(e) => set('mode', e.target.value || null)}>
          <option value="">Harness default</option>
          {(options?.modes?.available ?? [{ id: 'default', name: 'Default', description: null }, { id: 'plan', name: 'Plan', description: null }]).map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>

        <label htmlFor="set-template">Default template</label>
        <select id="set-template" className="alran-select" value={draft.default_template ?? ''} onChange={(e) => set('default_template', e.target.value || null)}>
          <option value="">Platform default</option>
          {templates.map((t) => <option key={t.template_id} value={t.template_id}>{t.title ?? t.template_id}</option>)}
        </select>

        <label htmlFor="set-memory">Memory</label>
        <label className="alran-check"><input id="set-memory" type="checkbox" checked={draft.memory_context} onChange={(e) => set('memory_context', e.target.checked)} /> Give the agent my memory as context on every prompt</label>

        <label htmlFor="set-instructions">Instructions</label>
        <textarea
          id="set-instructions"
          className="alran-textarea"
          maxLength={8000}
          placeholder="Extra instructions the agent follows in every session (optional)"
          value={draft.custom_instructions ?? ''}
          onChange={(e) => set('custom_instructions', e.target.value || null)}
        />
      </div>

      <h3>Appearance</h3>
      <div className="alran-form">
        <label htmlFor="set-theme">Theme</label>
        <select id="set-theme" className="alran-select" value={draft.theme} onChange={(e) => { set('theme', e.target.value as AlranSettings['theme']); setThemeChoice(e.target.value as AlranSettings['theme']); }}>
          <option value="system">System</option>
          <option value="light">Light</option>
          <option value="dark">Dark</option>
        </select>
      </div>

      {error && <div className="alran-error" role="alert">{error}</div>}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 16 }}>
        <button className="alran-btn alran-btn-primary" onClick={() => void save()} disabled={busy} data-action="save-settings">Save</button>
        {saved && <span className="alran-note" role="status">Saved (revision {doc.revision}).</span>}
      </div>
    </div>
  );
}
