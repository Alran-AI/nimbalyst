import type { BrowserCapability } from '../../web/capabilities';

/**
 * Whether the host the main process runs in has a capability. The browser host (src/web-host)
 * sets `ALRAN_HOST_CAPABILITIES` before the main process starts; a flag set to `false` names a
 * desktop feature it does not have. In Electron the object is absent and everything is present.
 */
export function hasHostCapability(name: BrowserCapability): boolean {
  const capabilities = (globalThis as { ALRAN_HOST_CAPABILITIES?: Partial<Record<BrowserCapability, boolean>> })
    .ALRAN_HOST_CAPABILITIES;
  return capabilities?.[name] !== false;
}
