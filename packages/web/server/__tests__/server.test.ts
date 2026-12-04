// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createAlranHost } from '../server.mjs';

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

let platform: http.Server;
let host: http.Server;
let platformUrl: string;
let hostUrl: string;
let seen: Seen[];
let upgrades: Seen[];
// Upgraded sockets are not covered by closeAllConnections(); track every socket to end each test cleanly.
const sockets = new Set<import('node:net').Socket>();

function listen(server: http.Server): Promise<string> {
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

/** One unmasked server->client text frame (RFC 6455), enough for a relay test. */
function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
}

beforeEach(async () => {
  seen = [];
  upgrades = [];
  platform = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const entry = { method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks).toString() };
      seen.push(entry);
      if (req.url === '/v2/auth/sessions/handoff') {
        const { code } = JSON.parse(entry.body);
        if (code !== 'hnd_good') {
          res.writeHead(401, { 'content-type': 'application/json' });
          return res.end('{"code":"unauthenticated"}');
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ schema_version: 'ottili.envelope/v1', data: { session_id: 'ses_real', company_id: 'cmp_1', subject_id: 'usr_1', expires_at: '2999-01-01T00:00:00Z' } }));
      }
      if (req.url?.startsWith('/v2/agent/sessions/as_1/events')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('id: 1\ndata: {"seq":1}\n\n');
        setTimeout(() => res.end('id: 2\ndata: {"seq":2}\n\n'), 30);
        return;
      }
      if (req.url === '/v2/expired') {
        res.writeHead(401, { 'content-type': 'application/json' });
        return res.end('{"code":"unauthenticated"}');
      }
      res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'platform_refresh=secret; HttpOnly' });
      res.end(JSON.stringify({ schema_version: 'ottili.envelope/v1', data: { ok: true } }));
    });
  });
  platform.on('upgrade', (req, socket) => {
    upgrades.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: '' });
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(textFrame('{"type":"hello"}'));
  });
  platformUrl = await listen(platform);
  const app = createAlranHost({ platformUrl, publicUrl: 'http://alran.test', platformBrowserUrl: 'https://login.platform.test', staticDir: null, devPasswordLogin: true });
  host = app.server;
  hostUrl = await listen(host);
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  host.closeAllConnections();
  platform.closeAllConnections();
  await new Promise((r) => host.close(r));
  await new Promise((r) => platform.close(r));
});

async function signIn(): Promise<string> {
  const response = await fetch(`${hostUrl}/auth/callback?ottili_handoff=hnd_good`, { redirect: 'manual' });
  expect(response.status).toBe(303);
  const cookie = response.headers.get('set-cookie') ?? '';
  expect(cookie).toMatch(/^alran_sid=[A-Za-z0-9_-]{20,}; Path=\/; HttpOnly; SameSite=Lax/);
  return cookie.split(';')[0];
}

describe('Alran web host', () => {
  it('starts sign-in at the Platform OIDC login with our callback as return_to', async () => {
    const response = await fetch(`${hostUrl}/auth/login`, { redirect: 'manual' });
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get('location')!);
    expect(location.origin + location.pathname).toBe('https://login.platform.test/v2/auth/oidc/login');
    expect(location.searchParams.get('return_to')).toBe('http://alran.test/auth/callback');
  });

  it('redeems the handoff server to server and gives the browser only an opaque HttpOnly cookie', async () => {
    const cookie = await signIn();
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/v2/auth/sessions/handoff', body: '{"code":"hnd_good"}' });
    const me = await (await fetch(`${hostUrl}/auth/me`, { headers: { cookie } })).json();
    expect(me).toMatchObject({ signedIn: true, subjectId: 'usr_1', companyId: 'cmp_1' });
    expect(JSON.stringify(me)).not.toContain('ses_real');
    expect(await (await fetch(`${hostUrl}/auth/me`)).json()).toMatchObject({ signedIn: false });
  });

  it('sends a refused or missing handoff back to the sign-in page', async () => {
    const bad = await fetch(`${hostUrl}/auth/callback?ottili_handoff=hnd_old`, { redirect: 'manual' });
    expect(bad.headers.get('location')).toBe('/?login_error=login_expired');
    expect(bad.headers.get('set-cookie')).toBeNull();
    const none = await fetch(`${hostUrl}/auth/callback?error=access_denied`, { redirect: 'manual' });
    expect(none.headers.get('location')).toBe('/?login_error=access_denied');
  });

  it('forwards /v2 with the session header added and the browser credentials removed', async () => {
    const cookie = await signIn();
    const response = await fetch(`${hostUrl}/v2/agent/sessions?archived=false`, {
      method: 'POST',
      headers: { cookie, 'x-ottili-company': 'cmp_1', 'x-ottili-session': 'forged', authorization: 'Bearer x', 'content-type': 'application/json', 'idempotency-key': 'k1' },
      body: '{"template_id":"alran.coding"}',
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    const forwarded = seen.at(-1)!;
    expect(forwarded).toMatchObject({ method: 'POST', url: '/v2/agent/sessions?archived=false', body: '{"template_id":"alran.coding"}' });
    expect(forwarded.headers['x-ottili-session']).toBe('ses_real');
    expect(forwarded.headers['x-ottili-company']).toBe('cmp_1');
    expect(forwarded.headers['idempotency-key']).toBe('k1');
    expect(forwarded.headers.cookie).toBeUndefined();
    expect(forwarded.headers.authorization).toBeUndefined();
  });

  it('forwards without a session when the browser is not signed in', async () => {
    await fetch(`${hostUrl}/v2/companies`, { headers: { 'x-ottili-session': 'forged' } });
    expect(seen.at(-1)!.headers['x-ottili-session']).toBeUndefined();
  });

  it('forgets the browser session when the Platform answers 401', async () => {
    const cookie = await signIn();
    expect((await fetch(`${hostUrl}/v2/expired`, { headers: { cookie } })).status).toBe(401);
    expect(await (await fetch(`${hostUrl}/auth/me`, { headers: { cookie } })).json()).toMatchObject({ signedIn: false });
  });

  it('streams SSE through as it arrives', async () => {
    const cookie = await signIn();
    const response = await fetch(`${hostUrl}/v2/agent/sessions/as_1/events?after=0`, { headers: { cookie, accept: 'text/event-stream' } });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('id: 1');
    expect(first).not.toContain('id: 2');
    let rest = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      rest += new TextDecoder().decode(value);
    }
    expect(rest).toContain('id: 2');
    expect(seen.at(-1)!.headers.accept).toBe('text/event-stream');
  });

  it('relays the collab socket with the Platform session as token, replacing the page placeholder', async () => {
    const cookie = await signIn();
    const ws = new WebSocket(`${hostUrl.replace('http', 'ws')}/v2/alran-collab/sync/org:cmp_1:doc:d1?token=alran-web-host-session&platform=web`, { headers: { cookie } } as never);
    const message = await new Promise<string>((resolve, reject) => {
      ws.addEventListener('message', (e) => resolve(String(e.data)));
      ws.addEventListener('error', () => reject(new Error('socket error')));
    });
    ws.close();
    expect(message).toBe('{"type":"hello"}');
    const url = new URL(upgrades[0].url, 'http://x');
    expect(url.pathname).toBe('/v2/alran-collab/sync/org:cmp_1:doc:d1');
    expect(url.searchParams.getAll('token')).toEqual(['ses_real']);
    expect(url.searchParams.get('platform')).toBe('web');
    expect(upgrades[0].headers.cookie).toBeUndefined();
  });

  it('refuses a collab socket without a signed-in browser', async () => {
    const ws = new WebSocket(`${hostUrl.replace('http', 'ws')}/v2/alran-collab/sync/org:c:doc:d?token=x`);
    const outcome = await new Promise<string>((resolve) => {
      ws.addEventListener('open', () => resolve('open'));
      ws.addEventListener('error', () => resolve('error'));
    });
    expect(outcome).toBe('error');
    expect(upgrades).toHaveLength(0);
  });

  it('allows password sign-in only against a loopback Platform', () => {
    expect(() => createAlranHost({ platformUrl: 'https://platform.example', publicUrl: 'http://a', devPasswordLogin: true })).toThrow(/loopback/);
    expect(() => createAlranHost({ platformUrl: 'ftp://x', publicUrl: 'http://a' })).toThrow(/http/);
  });
});
