/**
 * Legacy desktop bridge contract (types only).
 *
 * Alran is a web-based product; the Electron shell and its IPC bridge
 * (`window.electronAPI`) have been removed. This stub keeps the historical
 * `window.electronAPI` / `window.electron` access points type-checking so the
 * runtime's optional-bridge call sites (all guarded with `?.`) compile
 * unchanged. The values are never defined in the web app — every call site
 * degrades to the web path.
 *
 * TODO(ade): when packages/web ships its own host bridge (Phase 3), replace
 * this stub with the real, typed contract implemented by the web host.
 */

interface Window {
  electronAPI: any;
  /** Alias kept for legacy call sites. */
  electron: any;
  PLAYWRIGHT?: boolean;
  IS_OFFICIAL_BUILD?: boolean;
  IS_DEV_MODE?: boolean;
  DEV_MODE_LABEL?: string;
}
