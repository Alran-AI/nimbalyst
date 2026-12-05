/**
 * The Platform gate of one member's Alran host instance.
 *
 * The instance (the main process in the member's sandbox) calls the Ottili Platform as that member:
 * the Unix socket served here lives in that member's run directory, which only that member's
 * sandbox mounts, so every request on it is the member's. The gate adds the member's own live
 * Platform session (held by the web host, never handed to the sandbox) and forwards to the Platform.
 *
 *   - only `/v2/...` paths, never `/v2/auth/...` (the instance cannot create, refresh or end sessions);
 *   - the instance's own credentials and hop-by-hop headers are dropped;
 *   - no live browser session of the member: 401 `member_signed_out`, nothing is forwarded;
 *   - a session of another member is never used: the lookup is by company and subject.
 *
 * Model calls of Alran Code (`/ai/v1/...`, OpenAI-compatible) go to the Ottili AI Platform with
 * the AI credential the web host holds (`aiCredential()`), never one from the sandbox, and only
 * while the member is signed in. Without an AI configuration the path is refused.
 */
import http from 'node:http';
import https from 'node:https';
import { rmSync } from 'node:fs';

const DROP_REQUEST_HEADERS = new Set([
  'host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te',
  'cookie', 'authorization', 'x-ottili-session', 'x-ottili-company', 'origin', 'referer',
]);
const DROP_RESPONSE_HEADERS = new Set(['connection', 'keep-alive', 'transfer-encoding', 'set-cookie']);
const METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

function problem(res, status, code, title) {
  res.writeHead(status, { 'content-type': 'application/problem+json', 'cache-control': 'no-store' });
  res.end(JSON.stringify({ schema_version: 'ottili.problem/v1', code, title, status }));
}

/** The upstream path of an AI request (`/ai/v1/chat/completions` -> `/chat/completions`), or null. */
export function aiUpstreamPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length > 4096 || !rawPath.startsWith('/ai/v1/')) return null;
  if (/(^|\/)\.\.?(\/|$)|%2e|%2f|%5c|\\/i.test(rawPath.split('?')[0])) return null;
  return rawPath.slice('/ai/v1'.length);
}

/** Whether the instance may send this request path to the Platform. */
export function allowedPlatformPath(rawPath) {
  if (typeof rawPath !== 'string' || rawPath.length > 4096) return false;
  let pathname;
  try {
    pathname = new URL(rawPath, 'http://gate').pathname;
  } catch {
    return false;
  }
  if (!pathname.startsWith('/v2/') || pathname.startsWith('/v2/auth/')) return false;
  // `..` (also percent-encoded), encoded slashes and backslashes never reach the Platform.
  if (/(^|\/)\.\.?(\/|$)|%2e|%2f|%5c|\\/i.test(rawPath.split('?')[0])) return false;
  return true;
}

/**
 * @param {object} options
 * @param {string} options.platformUrl the Platform gateway origin
 * @param {{ findLive(companyId: string, subjectId: string): { sessionId: string } | null }} options.sessions
 */
export function createPlatformGate({ platformUrl, sessions, aiUrl = null, aiCredential = null, aiMembers = null, log = () => {} }) {
  const upstream = new URL(platformUrl);
  const transport = upstream.protocol === 'https:' ? https : http;
  const aiUpstream = aiUrl ? new URL(aiUrl.replace(/\/+$/, '')) : null;

  /** Send `req` to `target` (a full URL) with `headers`, streaming both ways. */
  function forward(req, res, target, headers, intercept = null) {
    const via = target.protocol === 'https:' ? https : http;
    const upstreamReq = via.request(
      { protocol: target.protocol, hostname: target.hostname, port: target.port || undefined, method: req.method, path: `${target.pathname}${target.search}`, headers },
      (upstreamRes) => {
        if (intercept?.(upstreamRes)) {
          upstreamRes.resume();
          return;
        }
        const out = {};
        for (const [key, value] of Object.entries(upstreamRes.headers)) {
          if (!DROP_RESPONSE_HEADERS.has(key.toLowerCase()) && value !== undefined) out[key] = value;
        }
        res.writeHead(upstreamRes.statusCode ?? 502, out);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on('error', (error) => {
      log(`[platform-gate] upstream error: ${error.message}`);
      if (!res.headersSent) problem(res, 502, 'dependency_unavailable', 'Upstream unreachable');
      else res.end();
    });
    res.on('close', () => {
      if (!res.writableFinished) upstreamReq.destroy();
    });
    req.pipe(upstreamReq);
  }

  function copyHeaders(req) {
    const headers = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!DROP_REQUEST_HEADERS.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
    }
    return headers;
  }

  /** Serve the gate for one member on `socketPath`. Resolves with `close()`. */
  function listen(socketPath, member) {
    if (!member?.companyId || !member?.subjectId) throw new Error('Platform gate needs the member company and subject');
    rmSync(socketPath, { force: true });
    const server = http.createServer((req, res) => {
      const aiPath = aiUpstreamPath(req.url);
      if (aiPath !== null && (req.method === 'POST' || req.method === 'GET')) {
        // `aiMembers` (subject ids) limits whose calls the host credential pays for.
        if (!aiUpstream || !aiCredential || (aiMembers !== null && !aiMembers.includes(member.subjectId))) {
          req.resume();
          return problem(res, 503, 'ai_not_configured', 'Model calls are not configured on this Alran host');
        }
        if (!sessions.findLive(member.companyId, member.subjectId)) {
          req.resume();
          return problem(res, 401, 'member_signed_out', 'The member has no live Ottili Platform session');
        }
        let credential;
        try {
          credential = aiCredential();
        } catch (error) {
          log(`[platform-gate] AI credential unavailable: ${error instanceof Error ? error.message : String(error)}`);
          credential = null;
        }
        if (!credential?.token) {
          req.resume();
          return problem(res, 503, 'ai_not_configured', 'Model calls are not configured on this Alran host');
        }
        const headers = copyHeaders(req);
        headers.host = aiUpstream.host;
        headers.authorization = `Bearer ${credential.token}`;
        if (credential.companyId) headers['x-ottili-company'] = credential.companyId;
        return forward(req, res, new URL(`${aiUpstream.pathname}${aiPath}`, aiUpstream), headers, (upstreamRes) => {
          // A 401 here is about the host's credential, not the member: passed through, Alran Code
          // would tell the member to sign in again, which cannot help.
          if (upstreamRes.statusCode !== 401) return false;
          log(`[platform-gate] AI Platform refused the host credential (${member.subjectId}); renew the host login named by ALRAN_AI_SESSION_FILE`);
          problem(res, 503, 'ai_host_credential_expired', 'The model access of this Alran host has ended; the host operator has to renew it');
          return true;
        });
      }
      if (!METHODS.has(req.method ?? '') || !allowedPlatformPath(req.url)) {
        req.resume();
        return problem(res, 403, 'forbidden_path', 'This path is not available to the Alran host instance');
      }
      const row = sessions.findLive(member.companyId, member.subjectId);
      if (!row) {
        req.resume();
        return problem(res, 401, 'member_signed_out', 'The member has no live Ottili Platform session');
      }
      const headers = copyHeaders(req);
      headers.host = upstream.host;
      headers['x-ottili-session'] = row.sessionId;
      // The member's own company, never one the instance names: company-scoped routes require it.
      headers['x-ottili-company'] = member.companyId;
      forward(req, res, new URL(req.url, upstream), headers);
    });
    return new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(socketPath, () => {
        server.off('error', reject);
        resolve({
          close: () => new Promise((done) => server.close(() => { rmSync(socketPath, { force: true }); done(); })),
        });
      });
    });
  }

  return { listen };
}
