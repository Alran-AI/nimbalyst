/**
 * Capability flags of the browser build. A flag that is `false` names a desktop feature the
 * browser version does not have; its UI entry is removed or shown disabled with the reason
 * (docs/alran/ELECTRONAPI-INVENTORY.md, "disabled in browser").
 *
 * Read in the renderer as `window.ALRAN_WEB_CAPABILITIES` (set by `src/web/boot.ts`) and absent in
 * the desktop build, where every feature is available.
 */
export const BROWSER_CAPABILITIES = Object.freeze({
  /** Native open/save dialogs, "Show in folder", "Open with". */
  nativeFileDialogs: false,
  /** System tray and the menu bar island. */
  tray: false,
  /** Auto-update: the web app updates on deploy. */
  autoUpdate: false,
  /** Global (system-wide) keyboard shortcuts. */
  globalShortcuts: false,
  /** Opening files in a desktop editor or the OS file manager. */
  desktopApps: false,
  /** Installing the `alran` command into the member's own PATH. */
  cliInstall: false,
  /** Local voice engine (microphone pipeline in the main process). */
  voiceMode: false,
  /** The local database browser and database maintenance tools. */
  databaseTools: false,
  /** Nimbalyst personal end-to-end sync: the Platform is the system of record. */
  personalSync: false,
  /** Window chrome controls (full screen, traffic lights, menu bar). */
  windowChrome: false,
  /**
   * Nimbalyst cloud collaboration (teams, shared documents, share links, mobile pairing, devices).
   * The Ottili Platform is the system of record and has no Nimbalyst collaboration server.
   */
  nimbalystCollab: false,
  /** Importing agent logs from other tools on the local disk. */
  externalSessionImport: false,
  /**
   * Claude Code plugin marketplaces. An instance runs Alran Code, whose Plugins and Skills come from the member's
   * library on the Ottili Platform (Settings, Plugins & Skills).
   */
  claudeCodePlugins: false,
});

export type BrowserCapability = keyof typeof BROWSER_CAPABILITIES;
