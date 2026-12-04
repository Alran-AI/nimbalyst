/**
 * Alran settings, the Plugin/Skill Library and the harness's own questions on the Platform
 * (`/v2/alran/*`, service `platform.alran-workspace`). The catalogue is the Alran store index that
 * Alran Code's Plugin Store reads; the Platform fetches it, and the agent runtime installs the
 * member's enabled set into their sandbox. Nothing here talks to any host but the Platform.
 */
import type { PlatformHttp } from './http';

export type HarnessPermissionMode = 'default' | 'auto' | 'bypassPermissions';
export type ThemePreference = 'system' | 'light' | 'dark';

export interface AlranSettings {
  model: string | null;
  permission_mode: HarnessPermissionMode | null;
  mode: string | null;
  memory_context: boolean;
  custom_instructions: string | null;
  theme: ThemePreference;
  default_template: string | null;
}

export interface SettingsDocument {
  settings: AlranSettings;
  revision: number;
  updated_at: string | null;
}

export interface HarnessOption {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  type: string;
  current_value: string | null;
  options: Array<{ value: string; name: string }>;
}

export interface HarnessOptions {
  agent: { name?: string; title?: string; version?: string } | null;
  config_options: HarnessOption[];
  modes: { current: string; available: Array<{ id: string; name: string; description: string | null }> } | null;
}

export type LibraryKind = 'plugin' | 'skill';

export interface LibraryItem {
  kind: LibraryKind;
  name: string;
  display_name: string;
  version: string | null;
  description: string;
  author: string | null;
  category: string | null;
  license: string | null;
  homepage: string | null;
  skills: number;
  skill_names: string[];
  enabled: boolean;
}

export interface LibraryPage {
  store: string;
  kind: LibraryKind;
  total: number;
  offset: number;
  items: LibraryItem[];
  categories: Array<{ name: string; count: number }>;
}

export class AlranWorkspaceClient {
  constructor(private readonly http: PlatformHttp) {}

  settings(): Promise<SettingsDocument> {
    return this.http.get<SettingsDocument>('/v2/alran/settings');
  }

  /** Merge-write; `revision` is the one read (0 when none existed). A 409 means someone else wrote first. */
  saveSettings(settings: Partial<AlranSettings>, revision: number): Promise<SettingsDocument> {
    return this.http.put<SettingsDocument>('/v2/alran/settings', { settings, revision }, { idempotencyKey: true });
  }

  harnessOptions(refresh = false): Promise<HarnessOptions> {
    return this.http.get<HarnessOptions>('/v2/alran/harness/options', { query: refresh ? { refresh: 'true' } : {} });
  }

  library(query: { kind: LibraryKind; q?: string; category?: string; enabled?: boolean; offset?: number; limit?: number }): Promise<LibraryPage> {
    const params: Record<string, string | number> = { kind: query.kind };
    if (query.q) params.q = query.q;
    if (query.category) params.category = query.category;
    if (query.enabled) params.enabled = 'true';
    if (query.offset) params.offset = query.offset;
    if (query.limit) params.limit = query.limit;
    return this.http.get<LibraryPage>('/v2/alran/library', { query: params });
  }

  setEnabled(kind: LibraryKind, name: string, enabled: boolean): Promise<{ kind: LibraryKind; name: string; enabled: boolean }> {
    const path = `/v2/alran/library/${kind}/${encodeURIComponent(name)}`;
    return enabled ? this.http.put(path, {}, { idempotencyKey: true }) : this.http.delete(path, { idempotencyKey: true });
  }

  answerPermission(sessionId: string, requestId: string, answer: { optionId: string } | { cancelled: true }) {
    const body = 'optionId' in answer ? { option_id: answer.optionId } : { outcome: 'cancelled' };
    return this.http.post<{ request_id: string; outcome: string; option_id: string | null }>(
      `/v2/alran/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(requestId)}`,
      body,
      { idempotencyKey: true },
    );
  }
}
