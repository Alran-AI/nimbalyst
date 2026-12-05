/**
 * Keeps the agent sessions of one Platform project in agent-governance, so a new sandbox can restore them.
 *
 * Alran Code runs in the member's own sandbox and writes its conversation to the local database. Each session of the
 * project's working copy is a member session on the Platform (`runner: 'member'`, `client_ref` = the local id), and
 * its local rows are recorded there as transcript entries:
 *
 *   alran.member.session.v1   the session row (title, provider, mode, archived, ...), again whenever it changes
 *   alran.member.message.v1   one `ai_agent_messages` row, in id order
 *
 * Keys make a resend harmless: a batch whose answer was lost goes again and the Platform skips what it already has.
 * Message keys carry this sandbox's own epoch, because local ids start over in a new sandbox.
 *
 * `restore()` runs before the project's window opens: every member session of this workspace that the local database
 * does not have is written back, and recorded in the mirror state as already sent.
 */
import { randomUUID } from 'node:crypto';

export interface LocalSession {
  id: string;
  workspace_id: string;
  file_path: string | null;
  provider: string;
  model: string | null;
  title: string;
  session_type: string | null;
  mode: string | null;
  agent_role: string | null;
  metadata: unknown;
  has_been_named: boolean;
  is_archived: boolean;
  is_pinned: boolean;
  provider_session_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface LocalMessage {
  id: number;
  session_id: string;
  created_at: string;
  source: string;
  direction: 'input' | 'output';
  content: string;
  metadata: unknown;
  hidden: boolean;
  provider_message_id: string | null;
  searchable_text: string | null;
  message_kind: string | null;
}

export interface MirrorStore {
  listSessions(workspacePath: string): Promise<LocalSession[]>;
  messagesAfter(sessionId: string, afterId: number, limit: number): Promise<LocalMessage[]>;
  hasSession(id: string): Promise<boolean>;
  insertSession(session: LocalSession): Promise<void>;
  /** Insert in order; answers the highest local message id of the session afterwards. */
  insertMessages(sessionId: string, rows: Array<Omit<LocalMessage, 'id' | 'session_id'>>): Promise<number>;
}

export interface RemoteEntry {
  key: string;
  type: string;
  payload: Record<string, unknown>;
}

export interface MirrorRemote {
  createSession(input: { client_ref: string; title: string; entity_refs: Array<{ type: string; id: string }> }): Promise<{ session_id: string }>;
  record(sessionId: string, entries: RemoteEntry[]): Promise<{ recorded: number; skipped: number }>;
  listMemberSessions(): Promise<Array<{ session_id: string; client_ref: string | null; entity_refs: Array<{ type?: string; id?: string }> }>>;
  /** Every transcript entry of the session, oldest first. */
  entries(sessionId: string): Promise<RemoteEntry[]>;
}

export interface MirrorState {
  /** Names this sandbox's message ids; a new sandbox gets a new one. */
  epoch?: string;
  sessions: Record<string, { remoteId: string; cursor: number; sessionStamp: string | null }>;
}

export const SESSION_ENTRY = 'alran.member.session.v1';
export const MESSAGE_ENTRY = 'alran.member.message.v1';
const BATCH_ROWS = 200;
const BATCH_CHARS = 600_000;
/** One message above this is cut: the Platform takes at most 1 MiB per request. */
const MAX_CONTENT_CHARS = 400_000;
const WORKSPACE_REF = 'alran.workspace';

const SESSION_FIELDS = [
  'file_path', 'provider', 'model', 'title', 'session_type', 'mode', 'agent_role', 'metadata', 'has_been_named',
  'is_archived', 'is_pinned', 'created_at', 'updated_at',
] as const;

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function cut(content: string): string {
  if (content.length <= MAX_CONTENT_CHARS) return content;
  return `${content.slice(0, MAX_CONTENT_CHARS)}\n[... ${content.length - MAX_CONTENT_CHARS} more characters not kept on the Platform]`;
}

export class SessionMirror {
  private state: MirrorState | null = null;

  constructor(private readonly options: {
    store: MirrorStore;
    remote: MirrorRemote;
    workspacePath: string;
    projectId: string;
    loadState: () => Promise<MirrorState>;
    saveState: (state: MirrorState) => Promise<void>;
  }) {}

  private async loaded(): Promise<MirrorState> {
    if (!this.state) {
      const state = await this.options.loadState();
      this.state = { epoch: state.epoch ?? randomUUID().replaceAll('-', '').slice(0, 12), sessions: { ...state.sessions } };
    }
    return this.state;
  }

  private sessionEntry(session: LocalSession): RemoteEntry {
    const payload: Record<string, unknown> = { id: session.id };
    for (const field of SESSION_FIELDS) {
      const value = session[field];
      payload[field] = field === 'created_at' || field === 'updated_at' ? iso(value) : value;
    }
    return { key: `s:${iso(session.updated_at)}`, type: SESSION_ENTRY, payload };
  }

  private messageEntry(epoch: string, message: LocalMessage): RemoteEntry {
    return {
      key: `m:${epoch}:${message.id}`,
      type: MESSAGE_ENTRY,
      payload: {
        created_at: iso(message.created_at),
        source: message.source,
        direction: message.direction,
        content: cut(message.content),
        metadata: message.metadata ?? null,
        hidden: Boolean(message.hidden),
        provider_message_id: message.provider_message_id ?? null,
        searchable_text: message.searchable_text === null ? null : cut(message.searchable_text),
        message_kind: message.message_kind ?? null,
      },
    };
  }

  /** Send what changed since the last pass. Failures are answered, not thrown: the next pass retries them. */
  async syncOnce(): Promise<{ sessions: number; messages: number; failures: string[] }> {
    const state = await this.loaded();
    const epoch = state.epoch as string;
    const failures: string[] = [];
    let sessions = 0;
    let messages = 0;
    for (const session of await this.options.store.listSessions(this.options.workspacePath)) {
      try {
        let known = state.sessions[session.id];
        if (!known) {
          const created = await this.options.remote.createSession({
            client_ref: session.id,
            title: (session.title || 'Session').slice(0, 200),
            entity_refs: [{ type: WORKSPACE_REF, id: this.options.workspacePath }, { type: 'project', id: this.options.projectId }],
          });
          known = { remoteId: created.session_id, cursor: 0, sessionStamp: null };
          state.sessions[session.id] = known;
          await this.options.saveState(state);
        }
        const stamp = iso(session.updated_at);
        if (known.sessionStamp !== stamp) {
          await this.options.remote.record(known.remoteId, [this.sessionEntry(session)]);
          known.sessionStamp = stamp;
          sessions += 1;
          await this.options.saveState(state);
        }
        for (;;) {
          const rows = await this.options.store.messagesAfter(session.id, known.cursor, BATCH_ROWS);
          if (rows.length === 0) break;
          const batch: RemoteEntry[] = [];
          let chars = 0;
          for (const row of rows) {
            const entry = this.messageEntry(epoch, row);
            const size = JSON.stringify(entry).length;
            if (batch.length > 0 && chars + size > BATCH_CHARS) break;
            batch.push(entry);
            chars += size;
          }
          await this.options.remote.record(known.remoteId, batch);
          known.cursor = rows[batch.length - 1].id;
          messages += batch.length;
          await this.options.saveState(state);
        }
      } catch (error) {
        failures.push(`${session.id}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return { sessions, messages, failures };
  }

  /** Write back every session of this workspace that the local database does not have. */
  async restore(): Promise<{ sessions: number; messages: number }> {
    const state = await this.loaded();
    let sessions = 0;
    let messages = 0;
    const remoteSessions = await this.options.remote.listMemberSessions();
    for (const remote of remoteSessions) {
      const localId = remote.client_ref;
      if (!localId) continue;
      const ours = remote.entity_refs.some((ref) => ref.type === WORKSPACE_REF && ref.id === this.options.workspacePath);
      if (!ours || (await this.options.store.hasSession(localId))) continue;
      const entries = await this.options.remote.entries(remote.session_id);
      const latest = entries.filter((entry) => entry.type === SESSION_ENTRY).at(-1);
      if (!latest) continue;
      const row = latest.payload as Record<string, unknown>;
      await this.options.store.insertSession({
        id: localId,
        workspace_id: this.options.workspacePath,
        file_path: (row.file_path as string | null) ?? null,
        provider: String(row.provider ?? 'alran-code'),
        model: (row.model as string | null) ?? null,
        title: String(row.title ?? 'Session'),
        session_type: (row.session_type as string | null) ?? 'session',
        mode: (row.mode as string | null) ?? 'agent',
        agent_role: (row.agent_role as string | null) ?? 'standard',
        metadata: row.metadata ?? '{}',
        has_been_named: Boolean(row.has_been_named),
        is_archived: Boolean(row.is_archived),
        is_pinned: Boolean(row.is_pinned),
        // Alran Code's own session lived in the old sandbox; the next prompt starts a new one.
        provider_session_id: null,
        created_at: String(row.created_at ?? new Date().toISOString()),
        updated_at: String(row.updated_at ?? new Date().toISOString()),
      });
      const rows = entries.filter((entry) => entry.type === MESSAGE_ENTRY).map((entry) => {
        const p = entry.payload as Record<string, unknown>;
        return {
          created_at: String(p.created_at),
          source: String(p.source),
          direction: p.direction === 'input' ? 'input' as const : 'output' as const,
          content: String(p.content ?? ''),
          metadata: p.metadata ?? null,
          hidden: Boolean(p.hidden),
          provider_message_id: (p.provider_message_id as string | null) ?? null,
          searchable_text: (p.searchable_text as string | null) ?? null,
          message_kind: (p.message_kind as string | null) ?? null,
        };
      });
      const cursor = rows.length > 0 ? await this.options.store.insertMessages(localId, rows) : 0;
      // Restored rows are already on the Platform: this sandbox starts sending after them.
      state.sessions[localId] = { remoteId: remote.session_id, cursor, sessionStamp: String(row.updated_at ?? '') };
      await this.options.saveState(state);
      sessions += 1;
      messages += rows.length;
    }
    return { sessions, messages };
  }
}
