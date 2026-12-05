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
 * The browser workbench (packages/electron/web-host) provides the real bridge
 * at runtime; this stub only keeps the runtime package compiling on its own.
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
