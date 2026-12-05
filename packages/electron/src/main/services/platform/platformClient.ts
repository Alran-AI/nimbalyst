/**
 * The Ottili Platform as the signed-in member, from inside the member's Alran host instance.
 *
 * Requests go over the Unix socket the web host serves for this member only
 * (`web-host/platformGate.mjs`, `ALRAN_PLATFORM_SOCKET`). The web host adds the member's own
 * Platform session there; this process never holds a Platform credential. Outside the browser
 * build there is no such socket and every call fails with `PlatformUnavailableError`.
 */
import * as http from 'node:http';

export class PlatformUnavailableError extends Error {
  constructor() {
    super('The Ottili Platform is not connected to this Alran instance');
    this.name = 'PlatformUnavailableError';
  }
}

/** A Platform answer that is not 2xx. `code` is the problem code when the Platform sent one. */
export class PlatformRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string,
  ) {
    super(message);
    this.name = 'PlatformRequestError';
  }
}

export interface PlatformResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

const MAX_RESPONSE_BYTES = 256 * 1024 * 1024;

export function platformSocketPath(): string | null {
  return process.env.ALRAN_PLATFORM_SOCKET || null;
}

export function isPlatformConnected(): boolean {
  return platformSocketPath() !== null;
}

/** Raw request. The caller decides what a non-2xx status means. */
export function platformRequest(
  method: string,
  path: string,
  options: { body?: Buffer | string; headers?: Record<string, string>; timeoutMs?: number } = {},
): Promise<PlatformResponse> {
  const socketPath = platformSocketPath();
  if (!socketPath) return Promise.reject(new PlatformUnavailableError());
  if (!path.startsWith('/v2/')) return Promise.reject(new Error(`Platform path must start with /v2/: ${path}`));
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { accept: 'application/json', ...options.headers };
    if (options.body !== undefined) headers['content-length'] = String(Buffer.byteLength(options.body));
    const req = http.request({ socketPath, method, path, headers, timeout: options.timeoutMs ?? 60_000 }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_RESPONSE_BYTES) {
          req.destroy(new Error(`Platform response for ${path} exceeds ${MAX_RESPONSE_BYTES} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`Platform request ${method} ${path} timed out`)));
    req.on('error', reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

/** JSON request; unwraps the Platform's `{ data }` envelope and throws on non-2xx. */
export async function platformJson<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  const response = await platformRequest(method, path, {
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
  });
  const text = response.body.toString('utf8');
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (response.status < 200 || response.status >= 300) {
    const problem = (parsed ?? {}) as { code?: string; title?: string; detail?: string };
    throw new PlatformRequestError(
      response.status,
      problem.code ?? null,
      `${method} ${path} -> HTTP ${response.status}${problem.code ? ` ${problem.code}` : ''}${problem.detail ? `: ${problem.detail}` : problem.title ? `: ${problem.title}` : ''}`,
    );
  }
  const envelope = parsed as { data?: unknown } | null;
  return (envelope && typeof envelope === 'object' && 'data' in envelope ? envelope.data : parsed) as T;
}
