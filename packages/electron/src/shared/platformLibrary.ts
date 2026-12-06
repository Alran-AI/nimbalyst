/** Wire types of the member's Plugin and Skill Library (`/v2/alran/library` on the Ottili Platform). */

export type PlatformLibraryKind = 'plugin' | 'skill';

export interface PlatformLibraryQuery {
  kind: PlatformLibraryKind;
  q?: string;
  category?: string;
  enabled?: boolean;
  offset?: number;
  limit?: number;
}

export interface PlatformLibraryItem {
  kind: PlatformLibraryKind;
  name: string;
  display_name: string;
  version: string;
  description: string;
  author: string;
  category: string;
  license: string;
  homepage: string;
  skills: number;
  skill_names: string[];
  enabled: boolean;
}

/** The Platform's answer to enabling or disabling an item. */
export interface PlatformLibrarySelection {
  kind: PlatformLibraryKind;
  name: string;
  enabled: boolean;
}

export type PlatformLibraryPage =
  | { available: false }
  | {
      available: true;
      store: string;
      kind: PlatformLibraryKind;
      total: number;
      offset: number;
      items: PlatformLibraryItem[];
      categories: Array<{ name: string; count: number }>;
    };

export interface PlatformLibraryItemResult {
  kind: PlatformLibraryKind;
  name: string;
  action: 'install' | 'remove';
  ok: boolean;
  error: string | null;
}

export interface PlatformLibrarySyncStatus {
  /** `syncing` while a pass runs. */
  state: 'idle' | 'syncing' | 'error';
  lastSyncedAt: string | null;
  /** The failed installs and removals of the last pass. */
  failures: PlatformLibraryItemResult[];
  /** Why the last pass could not run at all. */
  error: string | null;
  /** What the last successful pass left installed by this sync. */
  installed: { plugins: string[]; skills: string[] };
}
