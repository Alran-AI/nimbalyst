/**
 * Runs the session mirror (`sessionMirror.ts`) of every Platform project this instance has open: the local database
 * on one side, agent-governance (`/v2/agent/sessions`, member sessions) on the other.
 *
 * Opening a project restores its sessions before the window shows them; after that a pass every few seconds records
 * what is new. A failed pass is logged and retried by the next one.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { database } from '../../database/PGLiteDatabaseWorker';
import { platformJson } from './platformClient';
import type { OpenedProject } from './platformProjects';
import { SYNC_STATE_DIR } from './projectSync';
import {
  SessionMirror,
  type LocalMessage,
  type LocalSession,
  type MirrorRemote,
  type MirrorState,
  type MirrorStore,
  type RemoteEntry,
} from './sessionMirror';

const PASS_MS = 10_000;
const running = new Map<string, { timer: NodeJS.Timeout; mirror: SessionMirror }>();

const truthy = (value: unknown) => value === true || value === 1 || value === '1' || value === 't' || value === 'true';

/** JSON columns are objects on PGLite and strings on SQLite; the Platform gets them as values. */
function jsonValue(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try { return JSON.parse(value); } catch { return value; }
}

export const databaseMirrorStore: MirrorStore = {
  async listSessions(workspacePath) {
    const { rows } = await database.query<Record<string, unknown>>('SELECT * FROM ai_sessions WHERE workspace_id = $1', [workspacePath]);
    return rows.map((row) => ({
      id: String(row.id),
      workspace_id: String(row.workspace_id),
      file_path: (row.file_path as string | null) ?? null,
      provider: String(row.provider),
      model: (row.model as string | null) ?? null,
      title: String(row.title ?? ''),
      session_type: (row.session_type as string | null) ?? null,
      mode: (row.mode as string | null) ?? null,
      agent_role: (row.agent_role as string | null) ?? null,
      metadata: jsonValue(row.metadata),
      has_been_named: truthy(row.has_been_named),
      is_archived: truthy(row.is_archived),
      is_pinned: truthy(row.is_pinned),
      provider_session_id: (row.provider_session_id as string | null) ?? null,
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      updated_at: row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
    }));
  },

  async messagesAfter(sessionId, afterId, limit) {
    const { rows } = await database.query<Record<string, unknown>>(
      'SELECT * FROM ai_agent_messages WHERE session_id = $1 AND id > $2 ORDER BY id LIMIT $3',
      [sessionId, afterId, limit],
    );
    return rows.map((row) => ({
      id: Number(row.id),
      session_id: String(row.session_id),
      created_at: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
      source: String(row.source),
      direction: row.direction === 'input' ? 'input' : 'output',
      content: String(row.content ?? ''),
      metadata: jsonValue(row.metadata),
      hidden: truthy(row.hidden),
      provider_message_id: (row.provider_message_id as string | null) ?? null,
      searchable_text: (row.searchable_text as string | null) ?? null,
      message_kind: (row.message_kind as string | null) ?? null,
    }));
  },

  async hasSession(id) {
    const { rows } = await database.query('SELECT id FROM ai_sessions WHERE id = $1', [id]);
    return rows.length > 0;
  },

  async insertSession(session: LocalSession) {
    await database.query(
      `INSERT INTO ai_sessions (id, workspace_id, file_path, provider, model, title, session_type, mode, agent_role, metadata,
         has_been_named, provider_session_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [session.id, session.workspace_id, session.file_path, session.provider, session.model, session.title, session.session_type,
        session.mode, session.agent_role, JSON.stringify(session.metadata ?? {}), session.has_been_named, session.provider_session_id,
        new Date(session.created_at), new Date(session.updated_at)],
    );
    if (session.is_archived || session.is_pinned) {
      await database.query('UPDATE ai_sessions SET is_archived = $2, is_pinned = $3 WHERE id = $1', [session.id, session.is_archived, session.is_pinned]);
    }
  },

  async insertMessages(sessionId, rows: Array<Omit<LocalMessage, 'id' | 'session_id'>>) {
    for (const row of rows) {
      await database.query(
        `INSERT INTO ai_agent_messages (session_id, source, direction, content, metadata, hidden, created_at, provider_message_id,
           searchable, searchable_text, message_kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [sessionId, row.source, row.direction, row.content, row.metadata === null ? null : JSON.stringify(row.metadata), row.hidden,
          new Date(row.created_at), row.provider_message_id, false, row.searchable_text, row.message_kind],
      );
    }
    const { rows: max } = await database.query<{ max: number | string | null }>('SELECT MAX(id) AS max FROM ai_agent_messages WHERE session_id = $1', [sessionId]);
    return Number(max[0]?.max ?? 0);
  },
};

export const platformMirrorRemote: MirrorRemote = {
  async createSession(input) {
    const answer = await platformJson<{ session: { session_id: string } }>('POST', '/v2/agent/sessions', {
      template_id: 'alran.coding', runner: 'member', ...input,
    });
    return { session_id: answer.session.session_id };
  },

  record(sessionId, entries) {
    return platformJson('POST', `/v2/agent/sessions/${encodeURIComponent(sessionId)}/transcript`, { entries });
  },

  async listMemberSessions() {
    const out: Array<{ session_id: string; client_ref: string | null; entity_refs: Array<{ type?: string; id?: string }> }> = [];
    let cursor: string | null = null;
    for (let page = 0; page < 50; page += 1) {
      const query = new URLSearchParams({ runner: 'member', archived: 'all', limit: '200', ...(cursor ? { cursor } : {}) });
      const answer = await platformJson<{ sessions: Array<{ session_id: string; client_ref: string | null; entity_refs: Array<{ type?: string; id?: string }> }>; next_cursor: string | null }>(
        'GET', `/v2/agent/sessions?${query}`,
      );
      out.push(...answer.sessions);
      cursor = answer.next_cursor;
      if (!cursor) break;
    }
    return out;
  },

  async entries(sessionId) {
    const out: RemoteEntry[] = [];
    let after = 0;
    for (;;) {
      const answer = await platformJson<{ events: Array<{ type: string; payload: Record<string, unknown>; client_key: string | null }>; next_after: number }>(
        'GET', `/v2/agent/sessions/${encodeURIComponent(sessionId)}/events?after=${after}&limit=1000`,
      );
      for (const event of answer.events) {
        if (event.client_key) out.push({ key: event.client_key, type: event.type, payload: event.payload });
      }
      if (answer.events.length === 0 || answer.next_after === after) break;
      after = answer.next_after;
    }
    return out;
  },
};

function stateFiles(workingCopy: string) {
  const dir = path.join(workingCopy, SYNC_STATE_DIR);
  return { dir, file: path.join(dir, 'sessions.json') };
}

let saves = 0;

/**
 * Restore the project's sessions, then keep recording. Resolves once the restore is done (or failed: a project
 * still opens without its history, and the failure is logged).
 */
export async function startSessionMirror(opened: OpenedProject, log: (message: string) => void): Promise<void> {
  if (running.has(opened.workingCopy)) return;
  const { dir, file } = stateFiles(opened.workingCopy);
  const mirror = new SessionMirror({
    store: databaseMirrorStore,
    remote: platformMirrorRemote,
    workspacePath: opened.workingCopy,
    projectId: opened.project.project_id,
    loadState: async () => {
      try { return JSON.parse(await fs.readFile(file, 'utf8')) as MirrorState; } catch { return { sessions: {} }; }
    },
    saveState: async (state) => {
      await fs.mkdir(dir, { recursive: true });
      const temp = `${file}.${process.pid}.${(saves += 1)}.tmp`;
      await fs.writeFile(temp, JSON.stringify(state));
      await fs.rename(temp, file);
    },
  });
  let busy = false;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      const result = await mirror.syncOnce();
      if (result.sessions + result.messages > 0) log(`[SessionMirror] recorded ${result.sessions} session change(s), ${result.messages} message(s)`);
      for (const failure of result.failures) log(`[SessionMirror] ${failure}`);
    } catch (error) {
      log(`[SessionMirror] pass failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => { void pass(); }, PASS_MS);
  timer.unref?.();
  running.set(opened.workingCopy, { timer, mirror });
  try {
    const restored = await mirror.restore();
    if (restored.sessions > 0) log(`[SessionMirror] restored ${restored.sessions} session(s), ${restored.messages} message(s) from the Platform`);
  } catch (error) {
    log(`[SessionMirror] restore failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function stopSessionMirror(workingCopy: string): void {
  const entry = running.get(workingCopy);
  if (!entry) return;
  clearInterval(entry.timer);
  running.delete(workingCopy);
}
