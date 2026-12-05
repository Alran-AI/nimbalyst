/**
 * Model calls of Alran Code inside the member's sandbox.
 *
 * Alran Code calls an OpenAI-compatible gateway (`ALRAN_API_BASE`, bearer `ALRAN_API_KEY`). In the
 * host instance that gateway is this forwarder on loopback: it accepts only the random token it
 * handed to Alran Code (loopback is shared with the host, so the token is what keeps other
 * processes out) and sends `/v1/...` through the member's Platform gate socket as `/ai/v1/...`.
 * The gate adds the real credential; nothing in the sandbox ever holds it.
 *
 * Alran Code also requires a stored Platform session before it opens a session. The session file
 * written here names this forwarder and carries the same token, so it is no credential either.
 */
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface AiForwarder {
  /** `ALRAN_API_BASE` for Alran Code. */
  baseUrl: string;
  /** `ALRAN_API_KEY` for Alran Code. */
  token: string;
  close(): Promise<void>;
}

const HOP_BY_HOP = new Set(['host', 'connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'authorization', 'cookie']);

function tokenMatches(header: string | undefined, token: string): boolean {
  const presented = Buffer.from(header?.startsWith('Bearer ') ? header.slice(7) : '');
  const expected = Buffer.from(token);
  return presented.length === expected.length && timingSafeEqual(presented, expected);
}

export async function startAiForwarder(gateSocket: string): Promise<AiForwarder> {
  const token = `alran-host-${randomBytes(24).toString('hex')}`;
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (!tokenMatches(req.headers.authorization, token)) {
      req.resume();
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"unauthorized"}}');
      return;
    }
    if (!url.startsWith('/v1/')) {
      req.resume();
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"not found"}}');
      return;
    }
    const headers: http.OutgoingHttpHeaders = {};
    for (const [key, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(key.toLowerCase()) && value !== undefined) headers[key] = value;
    }
    const upstream = http.request({ socketPath: gateSocket, method: req.method, path: `/ai${url}`, headers }, (answer) => {
      res.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', (error) => {
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Alran host gate unreachable: ${error.message}` } }));
      } else res.end();
    });
    res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
    req.pipe(upstream);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  const { port } = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    token,
    close: () => new Promise((done) => server.close(() => done())),
  };
}

/**
 * Point Alran Code at the forwarder: the environment its child inherits, and the stored session
 * its login check reads (`<home>/.alran/auth/platform/prod/platform-session.json`). A session file
 * that a real `alran login` wrote is left alone.
 */
export function configureAlranCodeForForwarder(
  forwarder: Pick<AiForwarder, 'baseUrl' | 'token'>,
  member: { companyId: string; subjectId: string },
  home: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  env.ALRAN_API_BASE = forwarder.baseUrl;
  env.ALRAN_API_KEY = forwarder.token;
  env.ALRAN_API_BASE_ALLOW_HTTP = '1';
  const dir = path.join(home, '.alran', 'auth', 'platform', 'prod');
  const file = path.join(dir, 'platform-session.json');
  try {
    const existing = JSON.parse(fs.readFileSync(file, 'utf8')) as { via?: string };
    if (existing.via !== 'alran-host') return;
  } catch {
    // No session yet (or an unreadable one this host wrote): write ours.
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({
    sessionId: forwarder.token,
    companyId: member.companyId,
    subjectId: member.subjectId,
    baseUrl: forwarder.baseUrl.replace(/\/v1$/, ''),
    via: 'alran-host',
    storedAtMs: Date.now(),
  }), { mode: 0o600 });
}
