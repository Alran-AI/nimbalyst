#!/usr/bin/env node
/**
 * Alran web host: serves the browser app and is its only door to the Ottili Platform.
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
 *   PORT=8080 node packages/web/server/server.mjs
 *
 * Environment:
 *   ALRAN_PLATFORM_URL        required. The Platform gateway origin.
 *   ALRAN_PUBLIC_URL          this host as the browser reaches it (for the OIDC callback; must be
 *                             registered in the Platform's OTTILI_OIDC_CALLBACK_URIS as
 *                             `${ALRAN_PUBLIC_URL}/auth/callback`). Default http://127.0.0.1:$PORT.
 *   ALRAN_PLATFORM_BROWSER_URL the Platform as the BROWSER reaches it for the login redirect, when it
 *                             differs from ALRAN_PLATFORM_URL (e.g. inside docker). Default: ALRAN_PLATFORM_URL.
 *   PORT / HOST               listen address. Default 8080 / 127.0.0.1.
 *   ALRAN_STATIC_DIR          built app. Default ../dist next to this file.
 *   ALRAN_DEV_PASSWORD_LOGIN  "1" enables POST /auth/dev-login (username/password against the
 *                             Platform's legacy `POST /v2/auth/sessions`). For local test worlds only;
 *                             refused unless the Platform URL is loopback.
 */
import http from 'node:http';
import https from 'node:https';
import { randomBytes } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
      return res.end('Alran web app not built (run `pnpm --filter @alran/web build`).');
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
      if (url.pathname.startsWith('/auth/')) return await handleAuth(req, res, url);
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

  const server = http.createServer(onRequest);
  server.on('upgrade', onUpgrade);
  return { server, sessions };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  const here = path.dirname(fileURLToPath(import.meta.url));
  const { server } = createAlranHost({
    platformUrl: process.env.ALRAN_PLATFORM_URL,
    platformBrowserUrl: process.env.ALRAN_PLATFORM_BROWSER_URL,
    publicUrl: process.env.ALRAN_PUBLIC_URL ?? `http://${host}:${port}`,
    staticDir: path.resolve(process.env.ALRAN_STATIC_DIR ?? path.join(here, '..', 'dist')),
    devPasswordLogin: process.env.ALRAN_DEV_PASSWORD_LOGIN === '1',
  });
  server.listen(port, host, () => {
    console.log(`alran-web: http://${host}:${port} -> ${process.env.ALRAN_PLATFORM_URL}`);
  });
}
