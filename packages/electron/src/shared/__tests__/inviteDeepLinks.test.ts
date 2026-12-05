// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { parseInviteDeepLink } from '../inviteDeepLinks';

describe('parseInviteDeepLink', () => {
  it('reads the orgId from the authority form the console emits', () => {
    expect(parseInviteDeepLink('alran://invite/org-acme?email=Invitee%40Test.com')).toEqual({
      orgId: 'org-acme',
      email: 'invitee@test.com',
    });
  });

  it('reads the path form, which is how Windows/Linux argv-delivered links parse', () => {
    expect(parseInviteDeepLink('alran:///invite/org-acme')).toEqual({ orgId: 'org-acme' });
  });

  it('rejects a link that is not an invite route, so a mistyped host cannot join a team', () => {
    expect(() => parseInviteDeepLink('alran://doc/doc-1?orgId=org-acme'))
      .toThrow(/not a Alran invite deep link/);
  });

  it('rejects an invite route with no orgId', () => {
    expect(() => parseInviteDeepLink('alran://invite/?email=invitee@test.com'))
      .toThrow(/requires an orgId/);
  });
});
