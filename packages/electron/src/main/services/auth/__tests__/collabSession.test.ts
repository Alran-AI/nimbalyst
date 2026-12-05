// @vitest-environment node
import { describe, expect, it } from 'vitest';
import * as collab from '../collabSession';

describe('collaboration session on the Ottili Platform', () => {
  it('reports no session and no credentials, never a success', async () => {
    expect(collab.isAuthenticated()).toBe(false);
    expect(collab.getAuthState().isAuthenticated).toBe(false);
    expect(collab.getPersonalSessionJwt()).toBeNull();
    expect(collab.getAccounts()).toEqual([]);
    expect(await collab.refreshPersonalSessionDetailed('wss://example')).toEqual({ ok: false, reason: 'no-session' });
    expect(await collab.refreshPersonalSession('wss://example')).toBe(false);
  });

  it('fails loudly when a caller tries to store a collaboration token', () => {
    expect(() => collab.updateSessionToken('t')).toThrow(/No collaboration session/);
  });
});
