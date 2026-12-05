// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { hasHostCapability } from '../hostCapabilities';
import { BROWSER_CAPABILITIES } from '../../../web/capabilities';

afterEach(() => { delete (globalThis as { ALRAN_HOST_CAPABILITIES?: unknown }).ALRAN_HOST_CAPABILITIES; });

describe('hasHostCapability', () => {
  it('has every capability in Electron, where the browser host sets nothing', () => {
    expect(hasHostCapability('nativeFileDialogs')).toBe(true);
  });

  it('lacks what the browser host lacks', () => {
    (globalThis as { ALRAN_HOST_CAPABILITIES?: unknown }).ALRAN_HOST_CAPABILITIES = BROWSER_CAPABILITIES;
    expect(hasHostCapability('nativeFileDialogs')).toBe(false);
    expect(hasHostCapability('tray')).toBe(false);
  });
});
