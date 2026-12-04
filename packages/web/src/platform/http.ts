/**
 * The Ottili Platform wire, once: the v2 envelope `{schema_version, data, meta}`, the
 * `ottili.problem/v1` error document, the session/company headers and idempotency keys.
 *
 * Credentials are read per request from a provider, never captured, so a refresh or company
 * switch applies to the next call without rebuilding the clients. The session id is held in
 * memory by the auth store; nothing here touches localStorage.
 */

export const SESSION_HEADER = 'x-ottili-session';
export const COMPANY_HEADER = 'x-ottili-company';
export const IDEMPOTENCY_HEADER = 'idempotency-key';

export interface PlatformProblem {
  schema_version?: string;
  type?: string;
  code?: string;
  title?: string;
  status?: number;
  detail?: string;
  request_id?: string;
  trace_id?: string;
  retryable?: boolean;
  field_errors?: unknown;
}

export class PlatformApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem: PlatformProblem | null;
  readonly requestId: string | null;

  constructor(status: number, problem: PlatformProblem | null, fallback: string) {
    const code = problem?.code ?? `http_${status}`;
    super(problem?.detail || problem?.title || fallback);
    this.name = 'PlatformApiError';
    this.status = status;
    this.code = code;
    this.problem = problem;
    this.requestId = problem?.request_id ?? null;
  }

  get retryable(): boolean {
    return this.problem?.retryable === true || this.status === 503 || this.status === 429;
  }
}

export interface PlatformCredentials {
  sessionId: string | null;
  companyId: string | null;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | null | undefined>;
  body?: unknown;
  /** Send an Idempotency-Key. `true` generates one; a string is used verbatim (retries reuse it). */
  idempotencyKey?: boolean | string;
  /** Do not send the company header (routes with `companyScope: 'none'`). */
  noCompany?: boolean;
  /** Do not send the session header (unauthenticated routes such as the handoff redemption). */
  anonymous?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface PlatformHttpOptions {
  baseUrl: string;
  credentials: () => PlatformCredentials;
  fetch?: typeof fetch;
  /**
   * Called once on a 401 for an authenticated request. Return true when the session was renewed;
   * the request is then retried once with the new credentials.
   */
  onUnauthorized?: () => Promise<boolean>;
  newIdempotencyKey?: () => string;
}

export function buildUrl(baseUrl: string, path: string, query?: RequestOptions['query']): string {
  const url = new URL(path.startsWith('/') ? path : `/${path}`, `${baseUrl}/`);
  // `new URL('/v2/x', 'https://h/prefix/')` drops `/prefix`; keep a base path if one was configured.
  const basePath = new URL(baseUrl).pathname.replace(/\/+$/, '');
  if (basePath && !url.pathname.startsWith(`${basePath}/`)) url.pathname = `${basePath}${url.pathname}`;
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue;
    url.searchParams.set(key, String(value));
  }
  return url.toString();
}

function randomKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

export async function readProblem(response: Response): Promise<PlatformProblem | null> {
  const text = await response.text().catch(() => '');
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      // Some legacy routes still answer `{error: {code, message}}`; read it as a problem.
      if (record.error && typeof record.error === 'object') {
        const legacy = record.error as Record<string, unknown>;
        return { code: String(legacy.code ?? ''), title: String(legacy.message ?? ''), status: response.status };
      }
      return record as PlatformProblem;
    }
  } catch {
    // not JSON
  }
  return { title: text.slice(0, 200), status: response.status };
}

/** `{schema_version, data, meta}` → `data`. A body without an envelope is returned as is. */
export function unwrapEnvelope<T>(body: unknown): T {
  if (body && typeof body === 'object' && 'schema_version' in body && 'data' in body) {
    return (body as { data: T }).data;
  }
  return body as T;
}

export class PlatformHttp {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly opts: PlatformHttpOptions;

  constructor(opts: PlatformHttpOptions) {
    this.opts = opts;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.fetchImpl = opts.fetch ?? ((...args) => globalThis.fetch(...args));
  }

  headersFor(options: RequestOptions = {}): Record<string, string> {
    const headers: Record<string, string> = { accept: 'application/json', ...(options.headers ?? {}) };
    if (!options.anonymous) {
      const { sessionId, companyId } = this.opts.credentials();
      if (sessionId) headers[SESSION_HEADER] = sessionId;
      if (companyId && !options.noCompany) headers[COMPANY_HEADER] = companyId;
    }
    return headers;
  }

  /** A raw fetch with credentials (used for SSE). Retries once after a successful renewal on 401. */
  async fetchRaw(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
    const idempotencyKey =
      options.idempotencyKey === true
        ? (this.opts.newIdempotencyKey ?? randomKey)()
        : typeof options.idempotencyKey === 'string'
          ? options.idempotencyKey
          : null;
    const send = () => {
      const headers = this.headersFor(options);
      if (idempotencyKey) headers[IDEMPOTENCY_HEADER] = idempotencyKey;
      let body: BodyInit | undefined;
      if (options.body !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(options.body);
      }
      return this.fetchImpl(buildUrl(this.baseUrl, path, options.query), {
        method,
        headers,
        body,
        signal: options.signal,
        // The Platform's refresh cookie is HttpOnly; it must ride along on refresh/sign-out.
        credentials: 'include',
      });
    };
    let response = await send();
    if (response.status === 401 && !options.anonymous && this.opts.onUnauthorized) {
      if (await this.opts.onUnauthorized()) response = await send();
    }
    return response;
  }

  async request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.fetchRaw(method, path, options);
    if (!response.ok) {
      throw new PlatformApiError(response.status, await readProblem(response), `HTTP ${response.status}`);
    }
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    return unwrapEnvelope<T>(text ? JSON.parse(text) : undefined);
  }

  get<T>(path: string, options?: RequestOptions) {
    return this.request<T>('GET', path, options);
  }
  post<T>(path: string, body?: unknown, options?: RequestOptions) {
    return this.request<T>('POST', path, { ...options, body: body ?? {} });
  }
  patch<T>(path: string, body: unknown, options?: RequestOptions) {
    return this.request<T>('PATCH', path, { ...options, body });
  }
  put<T>(path: string, body: unknown, options?: RequestOptions) {
    return this.request<T>('PUT', path, { ...options, body });
  }
  delete<T>(path: string, options?: RequestOptions) {
    return this.request<T>('DELETE', path, options);
  }
}
