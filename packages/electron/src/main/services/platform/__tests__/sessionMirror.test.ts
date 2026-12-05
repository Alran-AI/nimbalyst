// @vitest-environment node
import { describe, expect, it } from 'vitest';

import {
  SessionMirror,
  type LocalMessage,
  type LocalSession,
  type MirrorRemote,
  type MirrorState,
  type MirrorStore,
  type RemoteEntry,
} from '../sessionMirror';

const WORKSPACE = '/home/alran/projects/proj_ZR7BA4HR8N33EJARRKXX';

/** The local database of one sandbox: sessions and their messages, ids assigned on insert. */
class FakeStore implements MirrorStore {
  sessions = new Map<string, LocalSession>();
  messages: LocalMessage[] = [];
  private nextId = 1;

  addSession(id: string, patch: Partial<LocalSession> = {}): LocalSession {
    const session: LocalSession = {
      id, workspace_id: WORKSPACE, file_path: null, provider: 'alran-code', model: 'default', title: `Session ${id}`,
      session_type: 'session', mode: 'agent', agent_role: 'standard', metadata: '{}', has_been_named: true,
      is_archived: false, is_pinned: false, provider_session_id: 'mvs_local', created_at: '2026-12-05T10:00:00.000Z',
      updated_at: '2026-12-05T10:00:00.000Z', ...patch,
    };
    this.sessions.set(id, session);
    return session;
  }

  addMessage(sessionId: string, content: string, direction: 'input' | 'output' = 'output'): LocalMessage {
    const message: LocalMessage = {
      id: this.nextId++, session_id: sessionId, created_at: '2026-12-05T10:00:01.000Z', source: 'alran-code', direction,
      content, metadata: null, hidden: false, provider_message_id: null, searchable_text: content, message_kind: null,
    };
    this.messages.push(message);
    return message;
  }

  async listSessions(workspacePath: string) { return [...this.sessions.values()].filter((s) => s.workspace_id === workspacePath); }
  async messagesAfter(sessionId: string, afterId: number, limit: number) {
    return this.messages.filter((m) => m.session_id === sessionId && m.id > afterId).slice(0, limit);
  }
  async hasSession(id: string) { return this.sessions.has(id); }
  async insertSession(session: LocalSession) { this.sessions.set(session.id, { ...session }); }
  async insertMessages(sessionId: string, rows: Array<Omit<LocalMessage, 'id' | 'session_id'>>) {
    for (const row of rows) this.messages.push({ ...row, id: this.nextId++, session_id: sessionId });
    return this.messages.filter((m) => m.session_id === sessionId).reduce((max, m) => Math.max(max, m.id), 0);
  }
}

/** agent-governance as the mirror sees it: member sessions keyed by client_ref, entries keyed per session. */
class FakeRemote implements MirrorRemote {
  sessions = new Map<string, { session_id: string; client_ref: string; title: string; entity_refs: Array<{ type: string; id: string }>; entries: RemoteEntry[] }>();
  creates = 0;
  failNextRecord = false;

  async createSession(input: { client_ref: string; title: string; entity_refs: Array<{ type: string; id: string }> }) {
    this.creates += 1;
    const existing = [...this.sessions.values()].find((s) => s.client_ref === input.client_ref);
    if (existing) return { session_id: existing.session_id };
    const session = { session_id: `ses_${this.sessions.size + 1}`, ...input, entries: [] };
    this.sessions.set(session.session_id, session);
    return { session_id: session.session_id };
  }
  async record(sessionId: string, entries: RemoteEntry[]) {
    if (this.failNextRecord) { this.failNextRecord = false; throw new Error('the answer was lost'); }
    const session = this.sessions.get(sessionId)!;
    let recorded = 0;
    for (const entry of entries) {
      if (session.entries.some((e) => e.key === entry.key)) continue;
      session.entries.push(entry);
      recorded += 1;
    }
    return { recorded, skipped: entries.length - recorded };
  }
  async listMemberSessions() {
    return [...this.sessions.values()].map(({ session_id, client_ref, entity_refs }) => ({ session_id, client_ref, entity_refs }));
  }
  async entries(sessionId: string) { return [...this.sessions.get(sessionId)!.entries]; }
}

function mirrorOf(store: FakeStore, remote: FakeRemote, state: MirrorState = { sessions: {} }) {
  const saved: MirrorState[] = [];
  const mirror = new SessionMirror({
    store, remote, workspacePath: WORKSPACE, projectId: 'proj_ZR7BA4HR8N33EJARRKXX',
    loadState: async () => state, saveState: async (next) => { saved.push(structuredClone(next)); },
  });
  return { mirror, saved };
}

describe('SessionMirror', () => {
  it('records each local session once on the Platform, with its messages after it', async () => {
    const store = new FakeStore();
    const remote = new FakeRemote();
    store.addSession('local-1', { title: 'Fix the login' });
    store.addMessage('local-1', 'Antworte nur mit pong.', 'input');
    store.addMessage('local-1', 'pong');
    const { mirror } = mirrorOf(store, remote);

    await mirror.syncOnce();
    await mirror.syncOnce();

    const [session] = remote.sessions.values();
    expect(session.client_ref).toBe('local-1');
    expect(session.title).toBe('Fix the login');
    expect(session.entity_refs).toEqual([{ type: 'alran.workspace', id: WORKSPACE }, { type: 'project', id: 'proj_ZR7BA4HR8N33EJARRKXX' }]);
    expect(session.entries.filter((e) => e.type === 'alran.member.message.v1').map((e) => e.payload.content)).toEqual(['Antworte nur mit pong.', 'pong']);
    expect(session.entries.filter((e) => e.type === 'alran.member.session.v1')).toHaveLength(1);
    expect(remote.creates).toBe(1);
  });

  it('sends only what is new, and the session again when it changed', async () => {
    const store = new FakeStore();
    const remote = new FakeRemote();
    store.addSession('local-1');
    store.addMessage('local-1', 'one');
    const { mirror } = mirrorOf(store, remote);
    await mirror.syncOnce();
    store.addMessage('local-1', 'two');
    store.sessions.get('local-1')!.title = 'Renamed';
    store.sessions.get('local-1')!.updated_at = '2026-12-05T11:00:00.000Z';
    await mirror.syncOnce();

    const [session] = remote.sessions.values();
    expect(session.entries.filter((e) => e.type === 'alran.member.message.v1').map((e) => e.payload.content)).toEqual(['one', 'two']);
    expect(session.entries.filter((e) => e.type === 'alran.member.session.v1').map((e) => e.payload.title)).toEqual(['Session local-1', 'Renamed']);
  });

  it('sends a batch again after a lost answer without duplicating it', async () => {
    const store = new FakeStore();
    const remote = new FakeRemote();
    store.addSession('local-1');
    store.addMessage('local-1', 'one');
    const { mirror } = mirrorOf(store, remote);
    await mirror.syncOnce();
    store.addMessage('local-1', 'two');
    remote.failNextRecord = true;
    await expect(mirror.syncOnce()).resolves.toEqual(expect.objectContaining({ failures: [expect.stringContaining('the answer was lost')] }));
    await mirror.syncOnce();
    const [session] = remote.sessions.values();
    expect(session.entries.filter((e) => e.type === 'alran.member.message.v1').map((e) => e.payload.content)).toEqual(['one', 'two']);
  });

  it('leaves sessions of other workspaces alone', async () => {
    const store = new FakeStore();
    const remote = new FakeRemote();
    store.addSession('elsewhere', { workspace_id: '/home/alran/scratch' });
    const { mirror } = mirrorOf(store, remote);
    await mirror.syncOnce();
    expect(remote.sessions.size).toBe(0);
  });

  it('restores the history into a new sandbox, which then sends nothing twice', async () => {
    const remote = new FakeRemote();
    const first = new FakeStore();
    first.addSession('local-1', { title: 'Fix the login', is_archived: true });
    first.addMessage('local-1', 'Antworte nur mit pong.', 'input');
    first.addMessage('local-1', 'pong');
    await mirrorOf(first, remote).mirror.syncOnce();

    // A brand-new sandbox: empty database, empty mirror state.
    const fresh = new FakeStore();
    fresh.addMessage('unrelated', 'shifts the local ids');
    const { mirror } = mirrorOf(fresh, remote);
    const restored = await mirror.restore();
    expect(restored).toEqual({ sessions: 1, messages: 2 });

    const session = fresh.sessions.get('local-1')!;
    expect(session.title).toBe('Fix the login');
    expect(session.is_archived).toBe(true);
    expect(session.provider_session_id).toBeNull();
    expect(fresh.messages.filter((m) => m.session_id === 'local-1').map((m) => [m.direction, m.content])).toEqual([['input', 'Antworte nur mit pong.'], ['output', 'pong']]);

    await mirror.syncOnce();
    const [remoteSession] = remote.sessions.values();
    expect(remoteSession.entries.filter((e) => e.type === 'alran.member.message.v1')).toHaveLength(2);
    expect(await mirror.restore()).toEqual({ sessions: 0, messages: 0 });
  });

  it('restores only the sessions of this workspace', async () => {
    const remote = new FakeRemote();
    await remote.createSession({ client_ref: 'other', title: 'x', entity_refs: [{ type: 'alran.workspace', id: '/home/alran/projects/proj_OTHER0000000000000000' }] });
    const fresh = new FakeStore();
    expect(await mirrorOf(fresh, remote).mirror.restore()).toEqual({ sessions: 0, messages: 0 });
    expect(fresh.sessions.size).toBe(0);
  });
});
