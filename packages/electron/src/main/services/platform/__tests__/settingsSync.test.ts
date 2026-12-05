// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { platformThemeOf, syncSettingsOnce, type SettingsSyncDeps, type SettingsSyncState } from '../settingsSync';

/** One instance's settings store and the Platform's settings record, shared between instances. */
class Platform {
  settings: Record<string, unknown> = { theme: 'system', model: null };
  revision = 0;
  async get() { return { settings: { ...this.settings }, revision: this.revision }; }
  async put(settings: Record<string, unknown>, revision: number) {
    if (revision !== this.revision) throw new Error('revision_mismatch');
    this.settings = { ...this.settings, ...settings };
    this.revision += 1;
    return this.get();
  }
}

function instance(platform: Platform, local: { theme: string; themeIsDark?: boolean; model: string | null }) {
  let state: SettingsSyncState | null = null;
  const deps: SettingsSyncDeps = {
    readLocal: () => ({ theme: local.theme, themeIsDark: local.themeIsDark ?? null, model: local.model }),
    applyTheme: (theme) => { local.theme = theme; local.themeIsDark = theme === 'dark'; },
    applyModel: (model) => { local.model = model; },
    get: () => platform.get(),
    put: (settings, revision) => platform.put(settings, revision),
    loadState: () => (state ? structuredClone(state) : null),
    saveState: (next) => { state = structuredClone(next); },
  };
  return { local, sync: () => syncSettingsOnce(deps) };
}

describe('settings sync with the Platform', () => {
  it('saves the first instance settings on the Platform, and a new sandbox starts with them', async () => {
    const platform = new Platform();
    const first = instance(platform, { theme: 'dark', model: 'alran-code:opus' });
    expect(await first.sync()).toEqual({ applied: [], sent: ['theme', 'model'] });
    expect(platform.settings).toEqual({ theme: 'dark', model: 'alran-code:opus' });

    const fresh = instance(platform, { theme: 'system', model: null });
    expect(await fresh.sync()).toEqual({ applied: ['theme', 'model'], sent: [] });
    expect(fresh.local).toEqual(expect.objectContaining({ theme: 'dark', model: 'alran-code:opus' }));
    expect(await fresh.sync()).toEqual({ applied: [], sent: [] });
  });

  it('sends a local change once and applies a change made elsewhere', async () => {
    const platform = new Platform();
    const a = instance(platform, { theme: 'light', model: 'm1' });
    const b = instance(platform, { theme: 'light', model: 'm1' });
    await a.sync();
    await b.sync();
    a.local.theme = 'dark';
    a.local.themeIsDark = true;
    expect(await a.sync()).toEqual({ applied: [], sent: ['theme'] });
    expect(await a.sync()).toEqual({ applied: [], sent: [] });
    expect(await b.sync()).toEqual({ applied: ['theme'], sent: [] });
    expect(b.local.theme).toBe('dark');
  });

  it('lets the Platform win when both sides changed the same setting', async () => {
    const platform = new Platform();
    const a = instance(platform, { theme: 'light', model: 'm1' });
    const b = instance(platform, { theme: 'light', model: 'm1' });
    await a.sync();
    await b.sync();
    a.local.model = 'm2';
    await a.sync();
    b.local.model = 'm3';
    expect(await b.sync()).toEqual({ applied: ['model'], sent: [] });
    expect(b.local.model).toBe('m2');
  });

  it('keeps a local dark theme that the Platform only knows as dark', async () => {
    const platform = new Platform();
    const a = instance(platform, { theme: 'crystal-dark', themeIsDark: true, model: null });
    await a.sync();
    expect(platform.settings.theme).toBe('dark');
    const b = instance(platform, { theme: 'crystal-dark', themeIsDark: true, model: null });
    expect(await b.sync()).toEqual({ applied: [], sent: [] });
    expect(b.local.theme).toBe('crystal-dark');
    expect(platformThemeOf('auto', null)).toBe('system');
  });

  it('keeps an existing instance\'s own settings on its first pass and sends them', async () => {
    const platform = new Platform();
    platform.settings = { theme: 'system', model: 'old-model' };
    platform.revision = 4;
    const existing = instance(platform, { theme: 'light', model: 'current-model' });
    expect(await existing.sync()).toEqual({ applied: [], sent: ['theme', 'model'] });
    expect(existing.local).toEqual(expect.objectContaining({ theme: 'light', model: 'current-model' }));
    expect(platform.settings).toEqual({ theme: 'light', model: 'current-model' });
  });
});
