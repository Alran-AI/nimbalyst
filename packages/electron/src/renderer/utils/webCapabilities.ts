import type { BrowserCapability } from '../../web/capabilities';

/**
 * Whether this build has a capability. The browser build sets
 * `window.ALRAN_WEB_CAPABILITIES` at boot (src/web/boot.ts); a flag set to
 * `false` there names a feature the browser version does not have. Without the
 * object (the desktop build) every capability is present.
 */
export function hasCapability(name: BrowserCapability): boolean {
  const capabilities = (globalThis as { ALRAN_WEB_CAPABILITIES?: Partial<Record<BrowserCapability, boolean>> })
    .ALRAN_WEB_CAPABILITIES;
  return capabilities?.[name] !== false;
}
