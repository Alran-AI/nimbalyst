#!/usr/bin/env node
/**
 * Alran web host: serves the Alran renderer (packages/electron, browser build in out/web), starts
 * each member's own Alran host instance (the main process, see ./instances.mjs and
 * src/web-host/instance.ts) and is the browser's only door to the Ottili Platform.
 *
 *   - `/alran-host/ws` is the tab's IPC channel: the session cookie is checked, the member's
 *     instance is started if needed, and frames are piped to it over its Unix socket;
 *   - `/alran-host/login` starts sign-in (the Platform's OIDC flow; the local test world's
 *     password form only when ALRAN_DEV_PASSWORD_LOGIN=1 against a loopback Platform).
 *
 * The same shape as every Platform product (apps/console, tooling/starters/product-starter):
 *   - sign-in is the Platform's OIDC flow; the Platform's callback appends a one-time
 *     `ottili_handoff` code to OUR callback, and this process redeems it server to server at
 *     `POST /v2/auth/sessions/handoff`;
 *   - the Platform session id stays in this process. The browser holds ONE opaque HttpOnly cookie
 *     (`alran_sid`) and never sees a Platform credential, so nothing is in localStorage;
 *   - `/v2/*` (REST and the agent-event SSE stream) is forwarded with `x-ottili-session` added, and
 *     the collab WebSocket `/v2/alran-collab/sync/{room}` is forwarded with `?token=<session>` added.
 *
 * One setting names the backend: ALRAN_PLATFORM_URL. There is no other upstream host.
 *
 *   ALRAN_PLATFORM_URL=https://platform.example \
 *   ALRAN_PUBLIC_URL=https://alran.example \
 *   PORT=8080 node packages/electron/web-host/server.mjs
 *
 * Environment:
 *   ALRAN_PLATFORM_URL        required. The Platform gateway origin.
 *   ALRAN_PUBLIC_URL          this host as the browser reaches it (for the OIDC callback; must be
 *                             registered in the Platform's OTTILI_OIDC_CALLBACK_URIS as
 *                             `${ALRAN_PUBLIC_URL}/auth/callback`). Default http://127.0.0.1:$PORT.
 *   ALRAN_PLATFORM_BROWSER_URL the Platform as the BROWSER reaches it for the login redirect, when it
 *                             differs from ALRAN_PLATFORM_URL (e.g. inside docker). Default: ALRAN_PLATFORM_URL.
 *   PORT / HOST               listen address. Default 8080 / 127.0.0.1.
 *   ALRAN_TLS_CERT / ALRAN_TLS_KEY  PEM files; when both are set the host serves HTTPS.
 *   ALRAN_STATIC_DIR          built app. Default ../dist next to this file.
 *   ALRAN_DEV_PASSWORD_LOGIN  "1" enables POST /auth/dev-login (username/password against the
 *                             Platform's legacy `POST /v2/auth/sessions`). For local test worlds only;
 *                             refused unless the Platform URL is loopback.
 */
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import { createInstanceManager, instanceLimits } from './instances.mjs';
import { createEgressProxy } from './egressProxy.mjs';
import { createPlatformGate } from './platformGate.mjs';

export const COOKIE_NAME = 'alran_sid';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.map': 'application/json',
};
// Hop-by-hop headers and the browser's own credentials never travel upstream.
const DROP_REQUEST_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te',
  'cookie', 'authorization', 'x-ottili-session', 'origin', 'referer',
]);
const DROP_RESPONSE_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'set-cookie']);

export function readCookie(header, name) {
  for (const part of String(header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return null;
}

export function sessionCookie(value, { secure, clear = false }) {
  return `${COOKIE_NAME}=${clear ? '' : value}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}${
    clear ? '; Max-Age=0' : `; Max-Age=${SESSION_TTL_MS / 1000}`
  }`;
}

/** Browser sessions of this process: opaque id -> { sessionId, companyId, subjectId, expiresAt }. */
export function createSessionStore({ now = () => Date.now() } = {}) {
  const rows = new Map();
  return {
    create(entry) {
      const id = randomBytes(24).toString('base64url');
      rows.set(id, { ...entry, localExpiry: now() + SESSION_TTL_MS });
      return id;
    },
    get(id) {
      const row = id ? rows.get(id) : undefined;
      if (!row) return null;
      const platformExpiry = row.expiresAt ? Date.parse(row.expiresAt) : Infinity;
      if (row.localExpiry < now() || platformExpiry < now()) {
        rows.delete(id);
        return null;
      }
      return row;
    },
    destroy(id) {
      rows.delete(id);
    },
    /** The member's most recent live session (several tabs or browsers may hold one each). */
    findLive(companyId, subjectId) {
      let found = null;
      for (const id of [...rows.keys()]) {
        const row = this.get(id);
        if (row && row.subjectId === subjectId && row.companyId === companyId) found = row;
      }
      return found;
    },
    size: () => rows.size,
  };
}

/** Where the browser goes to sign in. `return_to` is our absolute callback. */
export function oidcLoginUrl({ platformBrowserUrl, callback, prompt }) {
  const q = new URLSearchParams({ return_to: callback });
  if (prompt) q.set('prompt', prompt);
  return `${platformBrowserUrl}/v2/auth/oidc/login?${q}`;
}

function isLoopback(url) {
  const host = new URL(url).hostname;
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

async function readJson(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error('body too large'), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  return text ? JSON.parse(text) : {};
}

function sendJson(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

/** Only same-origin paths are accepted after sign-in. */
function safeReturn(value) {
  return typeof value === 'string' && /^\/(?!\/)[^\s]*$/.test(value) ? value : '/';
}

/** Sign-in form of the local Platform test world (ALRAN_DEV_PASSWORD_LOGIN only). */
function devLoginPage(returnTo) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Sign in - Ottili Platform (development)</title>
<style>body{font:14px system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f4f4f5;color:#18181b}form{background:#fff;padding:28px;border-radius:10px;box-shadow:0 1px 3px #0002;width:300px;display:grid;gap:12px}h1{font-size:16px;margin:0}p{margin:0;color:#71717a;font-size:12px}input,button{font:inherit;padding:8px 10px;border-radius:6px;border:1px solid #d4d4d8}button{background:#18181b;color:#fff;border:0;cursor:pointer}#e{color:#b91c1c}</style></head>
<body><form id="f"><h1>Ottili Platform</h1><p>Development sign-in of the local test world. Production uses the Platform's single sign-on.</p>
<input name="username" autocomplete="username" placeholder="Username" required><input name="password" type="password" autocomplete="current-password" placeholder="Password" required>
<button>Sign in</button><p id="e" role="alert"></p></form>
<script>document.getElementById('f').addEventListener('submit',async(ev)=>{ev.preventDefault();const d=new FormData(ev.target);const r=await fetch('/auth/dev-login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:d.get('username'),password:d.get('password')})});if(r.ok){location.assign(${JSON.stringify(returnTo)});}else{document.getElementById('e').textContent='Sign-in failed ('+r.status+')';}});</script></body></html>`;
}

export function createAlranHost(options) {
  const platformUrl = String(options.platformUrl ?? '').replace(/\/+$/, '');
  if (!/^https?:\/\//.test(platformUrl)) throw new Error('ALRAN_PLATFORM_URL must be an http(s) URL');
  const platformBrowserUrl = String(options.platformBrowserUrl || platformUrl).replace(/\/+$/, '');
  const publicUrl = String(options.publicUrl).replace(/\/+$/, '');
  const secureCookie = publicUrl.startsWith('https://');
  const staticDir = options.staticDir;
  const sessions = options.sessions ?? createSessionStore();
  const devPasswordLogin = options.devPasswordLogin === true;
  if (devPasswordLogin && !isLoopback(platformUrl)) {
    throw new Error('ALRAN_DEV_PASSWORD_LOGIN is only allowed against a loopback Platform');
  }
  const upstream = new URL(platformUrl);
  const transport = upstream.protocol === 'https:' ? https : http;
  const fetchImpl = options.fetch ?? globalThis.fetch;

  function current(req) {
    const id = readCookie(req.headers.cookie, COOKIE_NAME);
    return { id, row: sessions.get(id) };
  }

  async function redeemHandoff(code) {
    const response = await fetchImpl(`${platformUrl}/v2/auth/sessions/handoff`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ code }),
    });
    const text = await response.text();
    if (!response.ok) throw Object.assign(new Error(`handoff refused: HTTP ${response.status}`), { status: response.status, body: text });
    const body = JSON.parse(text);
    return body?.data ?? body;
  }

  function signIn(res, session, location) {
    const id = sessions.create({
      sessionId: session.session_id,
      companyId: session.company_id ?? null,
      subjectId: session.subject_id,
      expiresAt: session.expires_at ?? null,
    });
    const headers = { 'set-cookie': sessionCookie(id, { secure: secureCookie }), 'cache-control': 'no-store' };
    if (location) {
      res.writeHead(303, { ...headers, location, 'referrer-policy': 'no-referrer' });
      res.end();
    } else {
      sendJson(res, 200, { signedIn: true }, headers);
    }
  }

  async function handleAuth(req, res, url) {
    const route = url.pathname;
    if (route === '/alran-host/login' && req.method === 'GET') {
      const returnTo = safeReturn(url.searchParams.get('return_to'));
      if (!devPasswordLogin) {
        res.writeHead(303, { location: '/auth/login', 'cache-control': 'no-store' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'" });
      return res.end(devLoginPage(returnTo));
    }
    if (route === '/auth/login' && req.method === 'GET') {
      const prompt = url.searchParams.get('prompt');
      res.writeHead(303, {
        location: oidcLoginUrl({
          platformBrowserUrl,
          callback: `${publicUrl}/auth/callback`,
          prompt: ['none', 'login', 'select_account'].includes(prompt) ? prompt : null,
        }),
        'cache-control': 'no-store',
      });
      return res.end();
    }
    if (route === '/auth/callback' && req.method === 'GET') {
      const error = url.searchParams.get('error');
      const code = url.searchParams.get('ottili_handoff');
      if (error || !code) {
        res.writeHead(303, { location: `/?login_error=${encodeURIComponent(error || 'missing_handoff')}` });
        return res.end();
      }
      try {
        const session = await redeemHandoff(code);
        return signIn(res, session, '/');
      } catch (err) {
        res.writeHead(303, { location: `/?login_error=${err.status === 401 ? 'login_expired' : 'handoff_failed'}` });
        return res.end();
      }
    }
    if (route === '/auth/me' && req.method === 'GET') {
      const { row } = current(req);
      if (!row) return sendJson(res, 200, { signedIn: false, devPasswordLogin });
      return sendJson(res, 200, {
        signedIn: true,
        subjectId: row.subjectId,
        companyId: row.companyId,
        expiresAt: row.expiresAt,
        devPasswordLogin,
      });
    }
    if (route === '/auth/logout' && req.method === 'POST') {
      const { id, row } = current(req);
      if (row) {
        await fetchImpl(`${platformUrl}/v2/auth/sessions/sign-out`, {
          method: 'POST',
          headers: { 'x-ottili-session': row.sessionId, 'content-type': 'application/json' },
          body: '{}',
        }).catch(() => {});
        sessions.destroy(id);
      }
      return sendJson(res, 200, { signedIn: false }, { 'set-cookie': sessionCookie('', { secure: secureCookie, clear: true }) });
    }
    if (route === '/auth/dev-login' && req.method === 'POST' && devPasswordLogin) {
      const body = await readJson(req);
      const response = await fetchImpl(`${platformUrl}/v2/auth/sessions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: String(body.username ?? ''), password: String(body.password ?? '') }),
      });
      const text = await response.text();
      if (!response.ok) return sendJson(res, response.status, { signedIn: false, error: `HTTP ${response.status}` });
      const parsed = JSON.parse(text);
      return signIn(res, (parsed.data ?? parsed).session, null);
    }
    return sendJson(res, 404, { error: 'not_found' });
  }

  function proxyHttp(req, res, url, row) {
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!DROP_REQUEST_HEADERS.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
    }
    headers.host = upstream.host;
    if (row) headers['x-ottili-session'] = row.sessionId;
    const upstreamReq = transport.request(
      {
        protocol: upstream.protocol,
        hostname: upstream.hostname,
        port: upstream.port || undefined,
        method: req.method,
        path: url.pathname + url.search,
        headers,
      },
      (upstreamRes) => {
        if (upstreamRes.statusCode === 401 && row) {
          // The Platform session ended (idle/absolute expiry or revocation). Forget it so /auth/me
          // tells the app to sign in again.
          const id = readCookie(req.headers.cookie, COOKIE_NAME);
          sessions.destroy(id);
        }
        const out = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (!DROP_RESPONSE_HEADERS.has(key.toLowerCase()) && value !== undefined) out[key] = value;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, out);
        // SSE: flush each chunk as it arrives.
        if (typeof res.flushHeaders === 'function') res.flushHeaders();
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on('error', (err) => {
      if (process.env.ALRAN_WEB_DEBUG) console.error('[alran-web] upstream error', err);
      if (!res.headersSent) sendJson(res, 502, { schema_version: 'ottili.problem/v1', code: 'dependency_unavailable', title: 'Platform unreachable', status: 502 });
      else res.end();
    });
    // The browser went away (closed tab, aborted SSE): stop the upstream request too.
    res.on('close', () => {
      if (!res.writableFinished) upstreamReq.destroy();
    });
    req.pipe(upstreamReq);
  }

  function serveStatic(req, res, url) {
    if (!staticDir || !existsSync(staticDir)) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Alran renderer not built (run `pnpm --dir packages/electron build:web`).');
    }
    const safe = path.normalize(decodeURIComponent(url.pathname)).replace(/^([/\\]*\.\.)+/, '');
    let file = path.join(staticDir, safe);
    if (!file.startsWith(staticDir) || !existsSync(file) || statSync(file).isDirectory()) {
      file = path.join(staticDir, 'index.html'); // SPA fallback
    }
    const ext = path.extname(file);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': ext === '.html' ? 'no-store' : 'public, max-age=3600',
      'x-content-type-options': 'nosniff',
    });
    createReadStream(file).pipe(res);
  }

  async function onRequest(req, res) {
    const url = new URL(req.url ?? '/', publicUrl);
    try {
      if (url.pathname.startsWith('/auth/') || url.pathname === '/alran-host/login') return await handleAuth(req, res, url);
      if (url.pathname === '/config.js') {
        // Same origin: the page talks to this host (whatever name the browser used for it), which
        // forwards to ALRAN_PLATFORM_URL. The page therefore needs no platformUrl at all.
        res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
        return res.end('window.__ALRAN_CONFIG__ = {};\n');
      }
      if (url.pathname.startsWith('/v2/')) {
        const { row } = current(req);
        return proxyHttp(req, res, url, row);
      }
      return serveStatic(req, res, url);
    } catch (err) {
      if (!res.headersSent) sendJson(res, err.status ?? 500, { error: err.status === 413 ? 'body_too_large' : 'internal_error' });
    }
  }

  /** The collab socket: same path upstream, with the session as `token`. */
  function onUpgrade(req, socket, head) {
    const url = new URL(req.url ?? '/', publicUrl);
    const { row } = current(req);
    if (url.pathname === '/alran-host/ws') return onTab(req, socket, head, url, row);
    if (!url.pathname.startsWith('/v2/alran-collab/sync/') || !row) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    url.searchParams.delete('token');
    url.searchParams.set('token', row.sessionId);
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      const lower = key.toLowerCase();
      if (lower === 'cookie' || lower === 'host' || lower === 'origin') continue;
      headers[key] = value;
    }
    headers.host = upstream.host;
    const upstreamReq = transport.request({
      protocol: upstream.protocol,
      hostname: upstream.hostname,
      port: upstream.port || undefined,
      method: 'GET',
      path: url.pathname + url.search,
      headers,
    });
    upstreamReq.on('upgrade', (upstreamRes, upstreamSocket, upstreamHead) => {
      const lines = [`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}`];
      for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
        lines.push(`${upstreamRes.rawHeaders[i]}: ${upstreamRes.rawHeaders[i + 1]}`);
      }
      socket.write(`${lines.join('\r\n')}\r\n\r\n`);
      if (upstreamHead?.length) socket.write(upstreamHead);
      if (head?.length) upstreamSocket.write(head);
      upstreamSocket.pipe(socket).pipe(upstreamSocket);
      upstreamSocket.on('error', () => socket.destroy());
      socket.on('error', () => upstreamSocket.destroy());
    });
    upstreamReq.on('response', (upstreamRes) => {
      // Refused before the upgrade (401/403/422): pass the status on and close.
      socket.end(`HTTP/1.1 ${upstreamRes.statusCode} ${upstreamRes.statusMessage}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      upstreamRes.resume();
    });
    upstreamReq.on('error', () => socket.destroy());
    upstreamReq.end();
  }

  const tabSockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });
  const instances = options.instances ?? null;

  /** A tab's IPC channel, piped to the member's own instance. */
  function onTab(req, socket, head, url, row) {
    tabSockets.handleUpgrade(req, socket, head, async (browser) => {
      if (!row) return browser.close(4401, 'unauthenticated');
      if (!instances) return browser.close(1011, 'no Alran host instances configured');
      if (!row.companyId) {
        // Password and OIDC sessions without a selected company: use the member's company when
        // there is exactly one (several: the first; choosing one is the team switcher's job).
        try {
          const response = await fetchImpl(`${platformUrl}/v2/companies`, { headers: { 'x-ottili-session': row.sessionId, accept: 'application/json' } });
          const body = response.ok ? await response.json() : null;
          const companies = (body?.data ?? body)?.companies ?? [];
          if (companies.length > 0) row.companyId = companies[0].company_id;
        } catch { /* reported below */ }
      }
      if (!row.companyId) return browser.close(4403, 'no active company');
      const buffered = [];
      const early = (data) => buffered.push(String(data));
      browser.on('message', early);
      let hostSocket;
      try {
        hostSocket = await instances.ensure({ companyId: row.companyId, subjectId: row.subjectId, displayName: null });
      } catch (error) {
        console.error(`alran-web: instance for ${row.companyId}/${row.subjectId} did not start`, error);
        return browser.close(1011, String(error?.message ?? error).slice(0, 120));
      }
      const query = new URLSearchParams();
      for (const key of ['window', 'prefersDark', 'width', 'height', 'dpr', 'locale']) {
        const value = url.searchParams.get(key);
        if (value !== null && value.length <= 64) query.set(key, value);
      }
      const host = new WebSocket(`ws+unix://${hostSocket}:/tab?${query}`, { maxPayload: 64 * 1024 * 1024 });
      host.on('open', () => {
        browser.off('message', early);
        for (const text of buffered.splice(0)) host.send(text);
        browser.on('message', (data) => host.readyState === WebSocket.OPEN && host.send(String(data)));
      });
      host.on('message', (data) => browser.readyState === WebSocket.OPEN && browser.send(String(data)));
      host.on('close', (code, reason) => browser.readyState === WebSocket.OPEN && browser.close(code === 1005 ? 1011 : code, String(reason || 'Alran host instance closed')));
      host.on('error', (error) => browser.readyState === WebSocket.OPEN && browser.close(1011, String(error.message).slice(0, 120)));
      browser.on('close', () => host.close());
    });
  }

  // The renderer needs a secure context (crypto.randomUUID, crypto.subtle, clipboard), as it has
  // in Electron: serve HTTPS when a certificate is configured.
  const server = options.tls ? https.createServer(options.tls, onRequest) : http.createServer(onRequest);
  server.on('upgrade', onUpgrade);
  return { server, sessions };
}

/** `{ token, companyId }` from a stored Platform session file (`alran login` writes one). */
export function readAiCredential(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof parsed?.sessionId !== 'string' || parsed.sessionId === '') throw new Error(`${file} holds no session`);
  return { token: parsed.sessionId, companyId: typeof parsed.companyId === 'string' ? parsed.companyId : null };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sessions = createSessionStore();
  const gate = createPlatformGate({
    platformUrl: String(process.env.ALRAN_PLATFORM_URL ?? '').replace(/\/+$/, ''),
    sessions,
    // Model calls of Alran Code: the Ottili AI Platform and the credential this host uses for it
    // (a stored Platform session file, read on every call so a renewed session is picked up).
    aiUrl: process.env.ALRAN_AI_URL || null,
    aiCredential: process.env.ALRAN_AI_SESSION_FILE ? () => readAiCredential(process.env.ALRAN_AI_SESSION_FILE) : null,
    // Comma-separated subject ids allowed to use that credential; unset means every member.
    aiMembers: process.env.ALRAN_AI_MEMBERS ? process.env.ALRAN_AI_MEMBERS.split(',').map((id) => id.trim()).filter(Boolean) : null,
    log: (line) => console.log(line),
  });
  const instances = createInstanceManager({
    root: path.resolve(process.env.ALRAN_HOST_ROOT ?? path.join(here, '..', '..', '..', '.alran-host-data')),
    runDir: process.env.ALRAN_HOST_RUN_DIR ?? '/run/alran-host',
    appRoot: path.resolve(here, '..', '..', '..'),
    bwrap: process.env.ALRAN_HOST_SANDBOX === 'none' ? null : (process.env.ALRAN_HOST_BWRAP ?? '/usr/bin/bwrap'),
    idleSeconds: Number(process.env.ALRAN_HOST_IDLE_SECONDS ?? 900),
    platformGate: gate,
    egressProxy: createEgressProxy({ log: (line) => console.log(line) }),
    limits: instanceLimits(process.env),
    log: (line) => console.log(line),
  });
  // A stopped door stops its member instances cleanly; none outlives it.
  let stopping = false;
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      if (stopping) return;
      stopping = true;
      console.log(`alran-web: ${signal}, stopping ${instances.instances.size} member instance(s)`);
      instances.closeAll().finally(() => process.exit(0));
    });
  }
  const { server } = createAlranHost({
    sessions,
    platformUrl: process.env.ALRAN_PLATFORM_URL,
    platformBrowserUrl: process.env.ALRAN_PLATFORM_BROWSER_URL,
    publicUrl: process.env.ALRAN_PUBLIC_URL ?? `http://${host}:${port}`,
    staticDir: path.resolve(process.env.ALRAN_STATIC_DIR ?? path.join(here, '..', 'out', 'web')),
    tls: process.env.ALRAN_TLS_CERT && process.env.ALRAN_TLS_KEY
      ? { cert: readFileSync(process.env.ALRAN_TLS_CERT), key: readFileSync(process.env.ALRAN_TLS_KEY) }
      : null,
    devPasswordLogin: process.env.ALRAN_DEV_PASSWORD_LOGIN === '1',
    instances,
  });
  server.listen(port, host, () => {
    console.log(`alran-web: ${process.env.ALRAN_TLS_CERT ? 'https' : 'http'}://${host}:${port} -> ${process.env.ALRAN_PLATFORM_URL}`);
  });
}
