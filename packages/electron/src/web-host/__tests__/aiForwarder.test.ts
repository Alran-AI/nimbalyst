// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { configureAlranCodeForForwarder, startAiForwarder, type AiForwarder } from '../aiForwarder';

let dir: string;
let gate: http.Server;
let seen: Array<{ path: string; authorization: string | undefined; body: string }>;
let forwarder: AiForwarder | null;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alran-ai-fwd-'));
  seen = [];
  gate = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ path: req.url ?? '', authorization: req.headers.authorization, body });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => gate.listen(path.join(dir, 'platform.sock'), () => r()));
  forwarder = null;
});

afterEach(async () => {
  await forwarder?.close();
  await new Promise<void>((r) => gate.close(() => r()));
  fs.rmSync(dir, { recursive: true, force: true });
});

async function post(url: string, authorization?: string) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(authorization ? { authorization } : {}) }, body: '{"model":"m"}' });
  return { status: res.status, body: await res.text() };
}

describe('Alran Code model forwarder', () => {
  it('sends calls carrying its token through the gate socket as /ai/v1, without the token', async () => {
    forwarder = await startAiForwarder(path.join(dir, 'platform.sock'));
    const res = await post(`${forwarder.baseUrl}/chat/completions`, `Bearer ${forwarder.token}`);
    expect(res).toEqual({ status: 200, body: 'data: [DONE]\n\n' });
    expect(seen).toEqual([{ path: '/ai/v1/chat/completions', authorization: undefined, body: '{"model":"m"}' }]);
  });

  it('refuses any other caller on the shared loopback', async () => {
    forwarder = await startAiForwarder(path.join(dir, 'platform.sock'));
    expect((await post(`${forwarder.baseUrl}/chat/completions`)).status).toBe(401);
    expect((await post(`${forwarder.baseUrl}/chat/completions`, 'Bearer guess')).status).toBe(401);
    expect(seen).toEqual([]);
  });

  it('points Alran Code at the forwarder and keeps a session a real login wrote', () => {
    const env: NodeJS.ProcessEnv = {};
    const member = { companyId: 'co1', subjectId: 'alice' };
    configureAlranCodeForForwarder({ baseUrl: 'http://127.0.0.1:4000/v1', token: 'tok' }, member, dir, env);
    expect(env).toMatchObject({ ALRAN_API_BASE: 'http://127.0.0.1:4000/v1', ALRAN_API_KEY: 'tok', ALRAN_API_BASE_ALLOW_HTTP: '1' });
    const file = path.join(dir, '.alran', 'auth', 'platform', 'prod', 'platform-session.json');
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ sessionId: 'tok', companyId: 'co1', via: 'alran-host' });
    expect(fs.statSync(file).mode & 0o077).toBe(0);
    // A later start replaces its own file, but never one from `alran login`.
    configureAlranCodeForForwarder({ baseUrl: 'http://127.0.0.1:4001/v1', token: 'tok2' }, member, dir, env);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).sessionId).toBe('tok2');
    fs.writeFileSync(file, JSON.stringify({ sessionId: 'real', via: 'oidc' }));
    configureAlranCodeForForwarder({ baseUrl: 'http://127.0.0.1:4002/v1', token: 'tok3' }, member, dir, env);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).sessionId).toBe('real');
  });
});
