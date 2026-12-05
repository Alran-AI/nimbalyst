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
export function createPlatformGate({ platformUrl, sessions, log = () => {} }) {
  const upstream = new URL(platformUrl);
  const transport = upstream.protocol === 'https:' ? https : http;

  /** Serve the gate for one member on `socketPath`. Resolves with `close()`. */
  function listen(socketPath, member) {
    if (!member?.companyId || !member?.subjectId) throw new Error('Platform gate needs the member company and subject');
    rmSync(socketPath, { force: true });
    const server = http.createServer((req, res) => {
      if (!METHODS.has(req.method ?? '') || !allowedPlatformPath(req.url)) {
        req.resume();
        return problem(res, 403, 'forbidden_path', 'This path is not available to the Alran host instance');
      }
      const row = sessions.findLive(member.companyId, member.subjectId);
      if (!row) {
        req.resume();
        return problem(res, 401, 'member_signed_out', 'The member has no live Ottili Platform session');
      }
      const headers = {};
      for (const [key, value] of Object.entries(req.headers)) {
        if (!DROP_REQUEST_HEADERS.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
      }
      headers.host = upstream.host;
      headers['x-ottili-session'] = row.sessionId;
      // The member's own company, never one the instance names: company-scoped routes require it.
      headers['x-ottili-company'] = member.companyId;
      const upstreamReq = transport.request(
        { protocol: upstream.protocol, hostname: upstream.hostname, port: upstream.port || undefined, method: req.method, path: req.url, headers },
        (upstreamRes) => {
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
        if (!res.headersSent) problem(res, 502, 'dependency_unavailable', 'Platform unreachable');
        else res.end();
      });
      res.on('close', () => {
        if (!res.writableFinished) upstreamReq.destroy();
      });
      req.pipe(upstreamReq);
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
