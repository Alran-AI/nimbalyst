// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';
import { hasCapability } from '../webCapabilities';

const scope = globalThis as { ALRAN_WEB_CAPABILITIES?: Record<string, boolean> };

describe('hasCapability', () => {
  afterEach(() => {
    delete scope.ALRAN_WEB_CAPABILITIES;
  });

  it('treats every capability as present in the desktop build (no flags object)', () => {
    expect(hasCapability('voiceMode')).toBe(true);
  });

  it('reports a capability the browser build switched off as missing', () => {
    scope.ALRAN_WEB_CAPABILITIES = { voiceMode: false, tray: true };
    expect(hasCapability('voiceMode')).toBe(false);
    expect(hasCapability('tray')).toBe(true);
  });

  it('keeps a capability the flags object does not name', () => {
    scope.ALRAN_WEB_CAPABILITIES = { tray: false };
    expect(hasCapability('databaseTools')).toBe(true);
  });
});
