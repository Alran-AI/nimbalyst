/**
 * Keeps the member's Alran settings that the Platform knows (`/v2/alran/settings`: theme and default model) the same
 * in this instance and on the Platform, so a new sandbox, or another Ottili surface, starts with them.
 *
 * Each pass reads the Platform first, then writes local changes. A field is applied locally only when the Platform's
 * value changed since the last pass, and sent only when the local value changed; when both changed the Platform's
 * value wins. On an instance's first pass the Platform only fills settings still at their default, so an existing
 * sandbox's own choices are kept and sent. Writes carry the revision read, so a concurrent writer gets a conflict and the next pass merges again.
 *
 * Local themes the Platform has no name for map onto its three: `auto` is `system`, any dark theme is `dark`. Applying
 * `dark` keeps a local dark theme (such as `crystal-dark`) as it is.
 */
export interface SyncedSettings {
  theme: 'system' | 'light' | 'dark' | null;
  model: string | null;
}

export interface SettingsSyncState {
  revision: number;
  /** The values both sides agreed on after the last pass. */
  synced: SyncedSettings;
}

export interface SettingsSyncDeps {
  readLocal(): { theme: string | null; themeIsDark: boolean | null; model: string | null };
  applyTheme(theme: 'auto' | 'light' | 'dark'): void;
  applyModel(model: string): void;
  get(): Promise<{ settings: Record<string, unknown>; revision: number }>;
  put(settings: Partial<SyncedSettings>, revision: number): Promise<{ settings: Record<string, unknown>; revision: number }>;
  loadState(): SettingsSyncState | null;
  saveState(state: SettingsSyncState): void;
}

export function platformThemeOf(theme: string | null, isDark: boolean | null): SyncedSettings['theme'] {
  if (!theme) return null;
  if (theme === 'auto' || theme === 'system') return 'system';
  if (theme === 'light') return 'light';
  if (theme === 'dark') return 'dark';
  // Other themes (crystal-dark, extension themes) by their brightness.
  if (isDark === null) return null;
  return isDark ? 'dark' : 'light';
}

function remoteOf(settings: Record<string, unknown>): SyncedSettings {
  const theme = settings.theme;
  return {
    theme: theme === 'system' || theme === 'light' || theme === 'dark' ? theme : null,
    model: typeof settings.model === 'string' && settings.model ? settings.model : null,
  };
}

function localOf(deps: SettingsSyncDeps): SyncedSettings {
  const local = deps.readLocal();
  return { theme: platformThemeOf(local.theme, local.themeIsDark), model: local.model || null };
}

const FIELDS = ['theme', 'model'] as const;

export async function syncSettingsOnce(deps: SettingsSyncDeps): Promise<{ applied: string[]; sent: string[] }> {
  const state = deps.loadState() ?? { revision: -1, synced: { theme: null, model: null } };
  const first = state.revision < 0;
  const remoteAnswer = await deps.get();
  const remote = remoteOf(remoteAnswer.settings);
  const applied: string[] = [];

  // 1. What changed on the Platform since the last pass. On the first pass the Platform only fills settings this
  // instance still has at their default (a new sandbox); an instance with its own choices keeps them and sends them.
  if (first ? remoteAnswer.revision > 0 : remoteAnswer.revision !== state.revision) {
    const local = localOf(deps);
    const raw = deps.readLocal();
    const atDefault = { theme: !raw.theme || raw.theme === 'system' || raw.theme === 'auto', model: !raw.model };
    for (const field of FIELDS) {
      const value = remote[field];
      if (value === null || value === state.synced[field] || value === local[field]) continue;
      if (first && !atDefault[field]) continue;
      if (field === 'theme') deps.applyTheme(value === 'system' ? 'auto' : (value as 'light' | 'dark'));
      else deps.applyModel(value);
      applied.push(field);
    }
    for (const field of FIELDS) if (remote[field] !== null) state.synced[field] = remote[field] as never;
  }
  state.revision = remoteAnswer.revision;

  // 2. What changed here since the last pass.
  const local = localOf(deps);
  const changes: Partial<SyncedSettings> = {};
  for (const field of FIELDS) {
    if (local[field] !== null && local[field] !== state.synced[field] && local[field] !== remote[field]) {
      (changes as Record<string, unknown>)[field] = local[field];
    }
  }
  const sent = Object.keys(changes);
  if (sent.length > 0) {
    const written = await deps.put(changes, state.revision);
    state.revision = written.revision;
    const now = remoteOf(written.settings);
    for (const field of FIELDS) if (now[field] !== null) state.synced[field] = now[field] as never;
  } else {
    for (const field of FIELDS) if (local[field] !== null && local[field] === remote[field]) state.synced[field] = local[field] as never;
  }
  deps.saveState(state);
  return { applied, sent };
}
