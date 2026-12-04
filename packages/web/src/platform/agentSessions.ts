/**
 * Agent sessions on the Ottili Platform (`/v2/agent/*`, agent-governance). The browser only creates
 * sessions, sends turns and reads events; the agent (Alran Code over ACP) runs server-side and
 * inference never leaves the Platform.
 *
 * `/v2/agent/sessions` replaces the earlier `/v1/sessions` client (the v1 path is the standalone
 * governance server's and is not reachable through the gateway).
 */
import { PlatformApiError, readProblem, type PlatformHttp } from './http';
import { readSse } from './sse';

export type SessionState = 'cold' | 'warming' | 'active' | 'idle' | 'suspended' | 'terminated';
export type TurnState = 'queued' | 'running' | 'waiting_human' | 'waiting_approval' | 'completed' | 'cancelled' | 'failed';
export type AutonomyTier = 'T0' | 'T1' | 'T2' | 'T3' | 'T4' | 'T5';

export const FINAL_TURN_STATES: ReadonlySet<TurnState> = new Set(['completed', 'cancelled', 'failed']);

export interface AgentTemplate {
  template_id: string;
  version?: string | number;
  title?: string;
  description?: string;
}

export interface AgentSession {
  session_id: string;
  company_id: string;
  user_id: string;
  template_id: string;
  title?: string;
  archived?: boolean;
  state: SessionState;
  toolset?: string[];
  autonomy?: { selected?: AutonomyTier; ceiling?: AutonomyTier; effective?: AutonomyTier };
  budget?: { currency?: string; cap_minor?: number | null; cost_total_minor?: number; reserved_minor?: number };
  created_at?: string;
  updated_at?: string;
  last_active_at?: string;
}

export interface AgentTurn {
  turn_id: string;
  session_id: string;
  idx: number;
  role?: string;
  state: TurnState;
  error_class?: string | null;
  created_at?: string;
  started_at?: string | null;
  ended_at?: string | null;
}

export interface AgentSessionEvent {
  /** On SSE frames this is the sequence number as a string; on the poll read the service's id. */
  event_id: string;
  turn_id: string | null;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  replay?: boolean;
  created_at?: string;
}

/**
 * The client's permission modes (the desktop `PermissionMode` plus `auto`, which the old type
 * could not express; HARNESS-REQUIREMENTS.md §10.1 item 4). The Platform expresses approval
 * policy as an autonomy tier; the session's ceiling still clamps whatever is asked for.
 */
export type PermissionMode = 'ask' | 'auto' | 'allow-all' | 'bypass-all';

export function autonomyForPermissionMode(mode: PermissionMode): AutonomyTier {
  switch (mode) {
    case 'ask':
      return 'T1';
    case 'auto':
      return 'T2';
    case 'allow-all':
      return 'T3';
    case 'bypass-all':
      return 'T4';
  }
}

export interface CreateSessionInput {
  templateId: string;
  title?: string;
  permissionMode?: PermissionMode;
  /**
   * The tools the agent may use. Forwarded as the session `toolset` (the desktop client dropped
   * a meta-agent's `allowedTools` on the floor; HARNESS-REQUIREMENTS.md §10.1 item 5).
   */
  allowedTools?: string[];
  workspaceType?: 'scratch' | 'git' | 'docs' | 'files-only';
  git?: { url: string; branch?: string };
  budgetCapMinor?: number;
}

export function createSessionBody(input: CreateSessionInput): Record<string, unknown> {
  const body: Record<string, unknown> = { template_id: input.templateId };
  if (input.title) body.title = input.title.slice(0, 200);
  if (input.permissionMode) body.autonomy = autonomyForPermissionMode(input.permissionMode);
  if (input.allowedTools && input.allowedTools.length > 0) body.toolset = [...new Set(input.allowedTools)];
  // Without a repository the agent works in a scratch workspace; a template whose default is a
  // git workspace (alran.coding) otherwise refuses the session for want of `workspace_git.url`.
  body.workspace_type = input.workspaceType ?? (input.git ? 'git' : 'scratch');
  if (input.git) body.workspace_git = { url: input.git.url, ...(input.git.branch ? { branch: input.git.branch } : {}) };
  if (typeof input.budgetCapMinor === 'number') body.budget_cap_minor = input.budgetCapMinor;
  return body;
}

export interface StreamOptions {
  /** Resume above this sequence. */
  after?: number;
  signal?: AbortSignal;
  /** Delay before reconnecting after the gateway closes a stream (bounded lifetime) or a network error. */
  reconnectDelayMs?: number;
  onEvent: (event: AgentSessionEvent) => void;
  onStatus?: (status: 'connecting' | 'open' | 'reconnecting' | 'closed', error?: unknown) => void;
}

function sessionPath(sessionId: string, rest = ''): string {
  return `/v2/agent/sessions/${encodeURIComponent(sessionId)}${rest}`;
}

/** An SSE frame's `data:` is the v2 envelope around the event. */
export function eventFromFrameData(data: string): AgentSessionEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data);
  } catch {
    return null;
  }
  const inner = (parsed && typeof parsed === 'object' && 'data' in parsed ? (parsed as { data: unknown }).data : parsed) as
    | Partial<AgentSessionEvent>
    | null;
  if (!inner || typeof inner !== 'object' || typeof inner.seq !== 'number' || typeof inner.type !== 'string') return null;
  return {
    event_id: String(inner.event_id ?? inner.seq),
    turn_id: inner.turn_id ?? null,
    seq: inner.seq,
    type: inner.type,
    payload: (inner.payload as Record<string, unknown>) ?? {},
    replay: inner.replay === true,
    created_at: inner.created_at,
  };
}

export class AgentSessionsClient {
  constructor(private readonly http: PlatformHttp) {}

  async templates(): Promise<AgentTemplate[]> {
    return (await this.http.get<{ templates: AgentTemplate[] }>('/v2/agent/templates')).templates;
  }

  async list(opts: { archived?: boolean; cursor?: string; limit?: number } = {}): Promise<{ sessions: AgentSession[]; next_cursor: string | null }> {
    return this.http.get('/v2/agent/sessions', { query: { archived: opts.archived, cursor: opts.cursor, limit: opts.limit } });
  }

  async create(input: CreateSessionInput): Promise<AgentSession> {
    return (await this.http.post<{ session: AgentSession }>('/v2/agent/sessions', createSessionBody(input), { idempotencyKey: true })).session;
  }

  async get(sessionId: string): Promise<AgentSession> {
    return (await this.http.get<{ session: AgentSession }>(sessionPath(sessionId))).session;
  }

  async rename(sessionId: string, title: string): Promise<AgentSession> {
    return (await this.http.patch<{ session: AgentSession }>(sessionPath(sessionId), { title: title.slice(0, 200) })).session;
  }

  async setArchived(sessionId: string, archived: boolean): Promise<AgentSession> {
    return (await this.http.patch<{ session: AgentSession }>(sessionPath(sessionId), { archived })).session;
  }

  async setPermissionMode(sessionId: string, mode: PermissionMode): Promise<AgentSession> {
    return (await this.http.patch<{ session: AgentSession }>(sessionPath(sessionId), { autonomy: autonomyForPermissionMode(mode) })).session;
  }

  async remove(sessionId: string): Promise<void> {
    await this.http.delete(sessionPath(sessionId));
  }

  async postTurn(sessionId: string, content: string): Promise<AgentTurn> {
    const answer = await this.http.post<{ turn: AgentTurn }>(sessionPath(sessionId, '/turns'), { content }, { idempotencyKey: true });
    return answer.turn;
  }

  async getTurn(sessionId: string, turnId: string): Promise<AgentTurn> {
    return (await this.http.get<{ turn: AgentTurn }>(sessionPath(sessionId, `/turns/${encodeURIComponent(turnId)}`))).turn;
  }

  /** The stop button. The Platform adapter forwards it to the harness as ACP `session/cancel`. */
  async cancelTurn(sessionId: string, turnId: string): Promise<AgentTurn> {
    return (await this.http.post<{ turn: AgentTurn }>(sessionPath(sessionId, `/turns/${encodeURIComponent(turnId)}/cancel`), {}, { idempotencyKey: true })).turn;
  }

  async listEvents(sessionId: string, after = 0, limit?: number): Promise<{ events: AgentSessionEvent[]; next_after: number }> {
    return this.http.get(sessionPath(sessionId, '/events'), { query: { after, limit } });
  }

  /**
   * Live events with resume. Each connection is bounded by the gateway's stream lifetime; when it
   * ends, the stream reconnects with `Last-Event-ID` (and `after`) set to the last seen `seq`, so
   * nothing is delivered twice or skipped. Resolves when `signal` aborts or a non-retryable error
   * (401/403/404) ends the stream.
   */
  async stream(sessionId: string, opts: StreamOptions): Promise<number> {
    let after = opts.after ?? 0;
    const delay = opts.reconnectDelayMs ?? 1000;
    let first = true;
    while (!opts.signal?.aborted) {
      opts.onStatus?.(first ? 'connecting' : 'reconnecting');
      first = false;
      try {
        const response = await this.http.fetchRaw('GET', sessionPath(sessionId, '/events'), {
          query: { after },
          headers: { accept: 'text/event-stream', ...(after > 0 ? { 'last-event-id': String(after) } : {}) },
          signal: opts.signal,
        });
        if (!response.ok || !response.body) {
          const error = new PlatformApiError(response.status, await readProblem(response), `HTTP ${response.status}`);
          if ([401, 403, 404, 422].includes(response.status)) {
            opts.onStatus?.('closed', error);
            return after;
          }
          throw error;
        }
        opts.onStatus?.('open');
        for await (const frame of readSse(response.body, opts.signal)) {
          const event = eventFromFrameData(frame.data);
          if (!event || event.seq <= after) continue;
          after = event.seq;
          opts.onEvent(event);
        }
      } catch (error) {
        if (opts.signal?.aborted) break;
        opts.onStatus?.('reconnecting', error);
      }
      if (opts.signal?.aborted) break;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    opts.onStatus?.('closed');
    return after;
  }
}
