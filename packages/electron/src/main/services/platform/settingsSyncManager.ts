/**
 * Runs `settingsSync.ts` for this instance: the app settings store on one side, `/v2/alran/settings` on the other.
 * The first pass runs at start; later passes every 15 s. A failed pass is logged and retried by the next one.
 */
import { app, BrowserWindow } from 'electron';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import { getDefaultAIModel, getTheme, getThemeIsDark, setDefaultAIModel, setTheme } from '../../utils/store';
import { updateNativeTheme, updateWindowTitleBars } from '../../theme/ThemeManager';
import { isPlatformConnected, platformJson } from './platformClient';
import { syncSettingsOnce, type SettingsSyncDeps, type SettingsSyncState } from './settingsSync';

const PASS_MS = 15_000;
let timer: NodeJS.Timeout | null = null;

function stateFile(): string {
  return path.join(app.getPath('userData'), 'platform-settings-sync.json');
}

const deps: SettingsSyncDeps = {
  readLocal: () => ({ theme: getTheme() ?? null, themeIsDark: getThemeIsDark() ?? null, model: getDefaultAIModel() ?? null }),
  applyTheme: (theme) => {
    setTheme(theme, theme === 'dark');
    updateNativeTheme();
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send('theme-change', theme);
    }
    updateWindowTitleBars();
  },
  applyModel: (model) => setDefaultAIModel(model),
  get: () => platformJson('GET', '/v2/alran/settings'),
  put: (settings, revision) => platformJson('PUT', '/v2/alran/settings', { settings, revision }, { 'idempotency-key': `alran-settings-${revision}-${Date.now()}` }),
  loadState: () => {
    try { return JSON.parse(readFileSync(stateFile(), 'utf8')) as SettingsSyncState; } catch { return null; }
  },
  saveState: (state) => {
    const target = stateFile();
    writeFileSync(`${target}.tmp`, JSON.stringify(state));
    renameSync(`${target}.tmp`, target);
  },
};

export function startPlatformSettingsSync(log: (message: string) => void): void {
  if (timer !== null || !isPlatformConnected()) return;
  let busy = false;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      const result = await syncSettingsOnce(deps);
      if (result.applied.length > 0) log(`[SettingsSync] applied from the Platform: ${result.applied.join(', ')}`);
      if (result.sent.length > 0) log(`[SettingsSync] saved on the Platform: ${result.sent.join(', ')}`);
    } catch (error) {
      log(`[SettingsSync] pass failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };
  timer = setInterval(() => { void pass(); }, PASS_MS);
  timer.unref?.();
  void pass();
}
