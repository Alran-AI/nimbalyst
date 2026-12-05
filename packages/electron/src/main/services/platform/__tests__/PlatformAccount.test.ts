// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getPlatformAccountState, getPlatformMember } from '../PlatformAccount';
import { PlatformRequestError, platformJson } from '../platformClient';

const MEMBER = JSON.stringify({ subjectId: 'alice', companyId: 'co1', displayName: null });

describe('getPlatformMember', () => {
  it('is null outside the browser build', () => {
    expect(getPlatformMember({})).toBeNull();
  });

  it('reads the member the web host started the instance for', () => {
    expect(getPlatformMember({ ALRAN_HOST_IDENTITY: MEMBER })).toEqual({ subjectId: 'alice', companyId: 'co1', displayName: null });
  });

  it('refuses a malformed identity instead of guessing', () => {
    expect(() => getPlatformMember({ ALRAN_HOST_IDENTITY: '{"subjectId":"../x","companyId":"co1"}' })).toThrow(/malformed/);
    expect(() => getPlatformMember({ ALRAN_HOST_IDENTITY: 'nope' })).toThrow(/JSON/);
  });
});

describe('Platform account over the member socket', () => {
  let dir: string;
  let server: http.Server;
  let reply: { status: number; body: unknown };
  const saved = { identity: process.env.ALRAN_HOST_IDENTITY, socket: process.env.ALRAN_PLATFORM_SOCKET };

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'alran-acct-'));
    const socketPath = path.join(dir, 'platform.sock');
    server = http.createServer((req, res) => {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    });
    await new Promise<void>((r) => server.listen(socketPath, () => r()));
    process.env.ALRAN_HOST_IDENTITY = MEMBER;
    process.env.ALRAN_PLATFORM_SOCKET = socketPath;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
    for (const [key, value] of [['ALRAN_HOST_IDENTITY', saved.identity], ['ALRAN_PLATFORM_SOCKET', saved.socket]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('shows the member profile from the Platform', async () => {
    reply = { status: 200, body: { data: { profile: { subject_id: 'alice', display_name: 'Alice A.', locale: 'de', time_zone: 'Europe/Berlin' } } } };
    const state = await getPlatformAccountState();
    expect(state).toEqual({
      signedIn: true,
      member: { subjectId: 'alice', companyId: 'co1', displayName: null },
      profile: { displayName: 'Alice A.', locale: 'de', timeZone: 'Europe/Berlin' },
      profileError: null,
    });
  });

  it('reports a profile for another member as an error, never as this account', async () => {
    reply = { status: 200, body: { data: { profile: { subject_id: 'bob', display_name: 'Bob', locale: null, time_zone: null } } } };
    const state = await getPlatformAccountState();
    expect(state.profile).toBeNull();
    expect(state.profileError).toMatch(/different member/);
  });

  it('reports a signed-out member instead of an empty profile', async () => {
    reply = { status: 401, body: { code: 'member_signed_out', title: 'The member has no live Ottili Platform session' } };
    const state = await getPlatformAccountState();
    expect(state.profile).toBeNull();
    expect(state.profileError).toMatch(/401 member_signed_out/);
    await expect(platformJson('GET', '/v2/profile')).rejects.toBeInstanceOf(PlatformRequestError);
  });
});
