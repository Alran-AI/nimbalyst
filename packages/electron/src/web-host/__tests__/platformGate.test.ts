// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
// @ts-expect-error plain ESM module of the web host, no type declarations
import { aiUpstreamPath, allowedPlatformPath, createPlatformGate } from '../../../web-host/platformGate.mjs';
// @ts-expect-error plain ESM module of the web host, no type declarations
import { createSessionStore } from '../../../web-host/server.mjs';

interface Seen { path: string; session: string | undefined; company: string | undefined; authorization: string | undefined; cookie: string | undefined }

function request(socketPath: string, method: string, reqPath: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const req = http.request({ socketPath, method, path: reqPath, headers }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('allowedPlatformPath', () => {
  it('accepts Platform API paths with a query', () => {
    expect(allowedPlatformPath('/v2/profile')).toBe(true);
    expect(allowedPlatformPath('/v2/files/folders?cursor=abc')).toBe(true);
  });

  it('refuses session management, other prefixes and traversal', () => {
    expect(allowedPlatformPath('/v2/auth/sessions')).toBe(false);
    expect(allowedPlatformPath('/v1/profile')).toBe(false);
    expect(allowedPlatformPath('/v2/files/../auth/sessions')).toBe(false);
    expect(allowedPlatformPath('/v2/files/%2e%2e/auth/sessions')).toBe(false);
    expect(allowedPlatformPath('/v2/files/%2e%2e/projects')).toBe(false);
    expect(allowedPlatformPath('/v2/files%2F..%2Fauth')).toBe(false);
    expect(allowedPlatformPath('/v2\\auth')).toBe(false);
  });
});

describe('platform gate', () => {
  let dir: string;
  let upstream: http.Server;
  let seen: Seen[];
  let close: (() => Promise<void>) | null;

  beforeEach(async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'alran-gate-'));
    seen = [];
    upstream = http.createServer((req, res) => {
      seen.push({ path: req.url ?? '', session: req.headers['x-ottili-session'] as string | undefined, company: req.headers['x-ottili-company'] as string | undefined, authorization: req.headers.authorization, cookie: req.headers.cookie });
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'leak=1' });
      res.end('{"ok":true}');
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    close = null;
  });

  afterEach(async () => {
    await close?.();
    await new Promise<void>((r) => upstream.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  });

  async function startGate(
    sessions: ReturnType<typeof createSessionStore>,
    member = { companyId: 'co1', subjectId: 'alice' },
    ai: { aiUrl?: string; aiCredential?: () => { token: string; companyId: string | null }; aiMembers?: string[] } = {},
  ) {
    const { port } = upstream.address() as { port: number };
    const gate = createPlatformGate({ platformUrl: `http://127.0.0.1:${port}`, sessions, ...ai });
    const socket = path.join(dir, 'platform.sock');
    const handle = await gate.listen(socket, member);
    close = handle.close;
    return socket;
  }

  it('forwards as the member with their own session and drops the caller credentials', async () => {
    const sessions = createSessionStore();
    sessions.create({ sessionId: 'sess-bob', companyId: 'co1', subjectId: 'bob' });
    sessions.create({ sessionId: 'sess-alice', companyId: 'co1', subjectId: 'alice' });
    const socket = await startGate(sessions);
    const res = await request(socket, 'GET', '/v2/profile', { authorization: 'Bearer stolen', cookie: 'alran_sid=x', 'x-ottili-session': 'forged', 'x-ottili-company': 'co-other' });
    expect(res.status).toBe(200);
    // The member's own company is sent, whatever company the instance named.
    expect(seen).toEqual([{ path: '/v2/profile', session: 'sess-alice', company: 'co1', authorization: undefined, cookie: undefined }]);
  });

  it('answers 401 and forwards nothing when the member has no live session', async () => {
    const sessions = createSessionStore();
    sessions.create({ sessionId: 'sess-bob', companyId: 'co1', subjectId: 'bob' });
    sessions.create({ sessionId: 'sess-alice-other-co', companyId: 'co2', subjectId: 'alice' });
    const socket = await startGate(sessions);
    const res = await request(socket, 'GET', '/v2/profile');
    expect(res.status).toBe(401);
    expect(JSON.parse(res.body).code).toBe('member_signed_out');
    expect(seen).toEqual([]);
  });

  it('refuses session management paths before looking up a session', async () => {
    const sessions = createSessionStore();
    sessions.create({ sessionId: 'sess-alice', companyId: 'co1', subjectId: 'alice' });
    const socket = await startGate(sessions);
    const res = await request(socket, 'POST', '/v2/auth/sessions/sign-out');
    expect(res.status).toBe(403);
    expect(seen).toEqual([]);
  });

  it('sends model calls to the AI Platform with the host credential, never the sandbox one', async () => {
    const sessions = createSessionStore();
    sessions.create({ sessionId: 'sess-alice', companyId: 'co1', subjectId: 'alice' });
    const { port } = upstream.address() as { port: number };
    const socket = await startGate(sessions, undefined, {
      aiUrl: `http://127.0.0.1:${port}/v1`,
      aiCredential: () => ({ token: 'host-ai-token', companyId: 'co-ai' }),
    });
    const res = await request(socket, 'POST', '/ai/v1/chat/completions', { authorization: 'Bearer sandbox-token', 'x-ottili-company': 'co-forged' });
    expect(res.status).toBe(200);
    expect(seen).toEqual([{ path: '/v1/chat/completions', session: undefined, company: 'co-ai', authorization: 'Bearer host-ai-token', cookie: undefined }]);
  });

  it('refuses model calls of a signed-out member and when no AI credential is configured', async () => {
    const sessions = createSessionStore();
    const { port } = upstream.address() as { port: number };
    const socket = await startGate(sessions, undefined, { aiUrl: `http://127.0.0.1:${port}/v1`, aiCredential: () => ({ token: 't', companyId: null }) });
    expect((await request(socket, 'POST', '/ai/v1/chat/completions')).status).toBe(401);
    await close?.();
    sessions.create({ sessionId: 'sess-alice', companyId: 'co1', subjectId: 'alice' });
    const unconfigured = await startGate(sessions);
    const res = await request(unconfigured, 'POST', '/ai/v1/chat/completions');
    expect(res.status).toBe(503);
    expect(JSON.parse(res.body).code).toBe('ai_not_configured');
    expect(seen).toEqual([]);
  });
});

describe('platform gate AI member limit', () => {
  it('lets only the named members use the host AI credential', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'alran-gate-ai-'));
    const hits: string[] = [];
    const upstream = http.createServer((req, res) => { hits.push(req.url ?? ''); res.writeHead(200); res.end('{}'); });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const { port } = upstream.address() as { port: number };
    const sessions = createSessionStore();
    sessions.create({ sessionId: 's-owner', companyId: 'co1', subjectId: 'owner' });
    sessions.create({ sessionId: 's-member', companyId: 'co1', subjectId: 'member' });
    const gate = createPlatformGate({ platformUrl: `http://127.0.0.1:${port}`, sessions, aiUrl: `http://127.0.0.1:${port}/v1`, aiCredential: () => ({ token: 't', companyId: null }), aiMembers: ['owner'] });
    const owner = await gate.listen(path.join(dir, 'owner.sock'), { companyId: 'co1', subjectId: 'owner' });
    const member = await gate.listen(path.join(dir, 'member.sock'), { companyId: 'co1', subjectId: 'member' });
    try {
      expect((await request(path.join(dir, 'owner.sock'), 'POST', '/ai/v1/chat/completions')).status).toBe(200);
      const refused = await request(path.join(dir, 'member.sock'), 'POST', '/ai/v1/chat/completions');
      expect(refused.status).toBe(503);
      expect(hits).toEqual(['/v1/chat/completions']);
    } finally {
      await owner.close(); await member.close();
      await new Promise<void>((r) => upstream.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('platform gate expired host AI credential', () => {
  it('reports a refused host credential as the host operator\'s problem and logs it', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'alran-gate-ai-'));
    const upstream = http.createServer((req, res) => {
      req.resume();
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"This session is not valid.","code":"invalid_session"}}');
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const { port } = upstream.address() as { port: number };
    const sessions = createSessionStore();
    sessions.create({ sessionId: 's-owner', companyId: 'co1', subjectId: 'owner' });
    const lines: string[] = [];
    const gate = createPlatformGate({ platformUrl: `http://127.0.0.1:${port}`, sessions, aiUrl: `http://127.0.0.1:${port}/v1`, aiCredential: () => ({ token: 't', companyId: null }), log: (line: string) => lines.push(line) });
    const owner = await gate.listen(path.join(dir, 'owner.sock'), { companyId: 'co1', subjectId: 'owner' });
    try {
      const res = await request(path.join(dir, 'owner.sock'), 'POST', '/ai/v1/chat/completions');
      expect(res.status).toBe(503);
      const body = JSON.parse(res.body);
      expect(body.code).toBe('ai_host_credential_expired');
      // The member did nothing wrong: the text must not read as a request to sign in.
      expect(body.title).not.toMatch(/sign in|not authenticated|unauthorized|session is not valid/i);
      expect(lines.some((line) => line.includes('AI Platform refused the host credential'))).toBe(true);
    } finally {
      await owner.close();
      await new Promise<void>((r) => upstream.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('aiUpstreamPath', () => {
  it('maps the AI prefix and refuses traversal', () => {
    expect(aiUpstreamPath('/ai/v1/chat/completions')).toBe('/chat/completions');
    expect(aiUpstreamPath('/ai/v1/models?x=1')).toBe('/models?x=1');
    expect(aiUpstreamPath('/ai/v1/../v2/auth')).toBeNull();
    expect(aiUpstreamPath('/ai/v1/%2e%2e/x')).toBeNull();
    expect(aiUpstreamPath('/v2/profile')).toBeNull();
  });
});
