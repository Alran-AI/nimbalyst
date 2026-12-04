// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { resolveConfig } from '../../config';
import { PlatformApiError, PlatformHttp, buildUrl, unwrapEnvelope } from '../http';
import { SseParser } from '../sse';
import { AgentSessionsClient, autonomyForPermissionMode, createSessionBody, eventFromFrameData } from '../agentSessions';
import { AgentMemoryClient } from '../memory';
import { FilesClient, fileIdFromReference, fileReference, sha256Hex, sha256HexSync } from '../files';
import { CollabRoomsClient, collabSocketUrl, documentIdFromRoom, newDocumentId, roomIds, titleFromDocumentId } from '../collab';
import { isReadOnlyMember } from '../auth';
import { AlranWorkspaceClient } from '../alranWorkspace';

type Call = { url: string; init: RequestInit };

function envelope(data: unknown) {
  return { schema_version: 'ottili.envelope/v1', data, meta: { request_id: 'req_1' } };
}

function fakeFetch(responder: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(url), init: init ?? {} };
    calls.push(call);
    return responder(call);
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function client(responder: (call: Call) => Response | Promise<Response>, creds = { sessionId: 'ses_1', companyId: 'cmp_1' }) {
  const f = fakeFetch(responder);
  const http = new PlatformHttp({ baseUrl: 'https://platform.test', credentials: () => creds, fetch: f.fetch, newIdempotencyKey: () => 'idem-1' });
  return { http, calls: f.calls };
}

const headers = (call: Call) => call.init.headers as Record<string, string>;
const body = (call: Call) => JSON.parse(String(call.init.body));

describe('config', () => {
  it('prefers the deployment config, then the build-time ALRAN_PLATFORM_URL, then the page origin', () => {
    expect(resolveConfig({ injected: { platformUrl: 'https://a.test/' }, buildTime: 'https://b.test', origin: 'https://c.test' }).platformUrl).toBe('https://a.test');
    expect(resolveConfig({ buildTime: 'https://b.test', origin: 'https://c.test' }).platformUrl).toBe('https://b.test');
    const fromOrigin = resolveConfig({ origin: 'http://127.0.0.1:5173' });
    expect(fromOrigin.platformWsUrl).toBe('ws://127.0.0.1:5173');
    expect(() => resolveConfig({ origin: 'ftp://x' })).toThrow(/http/);
  });
});

describe('PlatformHttp', () => {
  it('unwraps the v2 envelope and sends session, company and idempotency headers', async () => {
    const { http, calls } = client(() => json(200, envelope({ ok: true })));
    await expect(http.post('/v2/x', { a: 1 }, { idempotencyKey: true })).resolves.toEqual({ ok: true });
    expect(headers(calls[0])['x-ottili-session']).toBe('ses_1');
    expect(headers(calls[0])['x-ottili-company']).toBe('cmp_1');
    expect(headers(calls[0])['idempotency-key']).toBe('idem-1');
    expect(calls[0].init.credentials).toBe('include');
  });

  it('omits the company for company-less routes and every credential for anonymous ones', async () => {
    const { http, calls } = client(() => json(200, envelope({})));
    await http.get('/v2/companies', { noCompany: true });
    await http.post('/auth/dev-login', {}, { anonymous: true });
    expect(headers(calls[0])['x-ottili-company']).toBeUndefined();
    expect(headers(calls[0])['x-ottili-session']).toBe('ses_1');
    expect(headers(calls[1])['x-ottili-session']).toBeUndefined();
  });

  it('turns an ottili.problem/v1 document into a PlatformApiError', async () => {
    const { http } = client(() => json(422, { schema_version: 'ottili.problem/v1', code: 'validation_failed', title: 'Bad', detail: 'title too long', status: 422, request_id: 'req_9', retryable: false }));
    const error = await http.get('/v2/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlatformApiError);
    expect(error).toMatchObject({ status: 422, code: 'validation_failed', message: 'title too long', requestId: 'req_9', retryable: false });
  });

  it('retries once after a successful renewal on 401', async () => {
    let n = 0;
    const f = fakeFetch(() => (n++ === 0 ? json(401, { code: 'unauthenticated' }) : json(200, envelope({ fine: 1 }))));
    const onUnauthorized = vi.fn(async () => true);
    const http = new PlatformHttp({ baseUrl: 'https://p.test', credentials: () => ({ sessionId: 's', companyId: null }), fetch: f.fetch, onUnauthorized });
    await expect(http.get('/v2/y')).resolves.toEqual({ fine: 1 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(f.calls).toHaveLength(2);
  });

  it('keeps a configured base path and drops undefined query values', () => {
    expect(buildUrl('https://h.test/platform', '/v2/a', { x: 1, y: undefined, z: null })).toBe('https://h.test/platform/v2/a?x=1');
    expect(unwrapEnvelope({ plain: true })).toEqual({ plain: true });
  });
});

describe('SseParser', () => {
  it('assembles frames across chunk boundaries, joins data lines and ignores comments', () => {
    const p = new SseParser();
    expect(p.push(': keepalive\nid: 4\nevent: agent.acp.usage\ndata: {"a":')).toEqual([]);
    const frames = p.push('1}\ndata: x\r\n\r\nid: 5\ndata: y\n\n');
    expect(frames).toEqual([
      { id: '4', event: 'agent.acp.usage', data: '{"a":1}\nx', retry: null },
      { id: '5', event: null, data: 'y', retry: null },
    ]);
  });
});

describe('AgentSessionsClient', () => {
  it('creates sessions on /v2/agent/sessions with autonomy and toolset (allowedTools)', async () => {
    const { http, calls } = client(() => json(201, envelope({ session: { session_id: 'as_1', state: 'cold' } })));
    const agent = new AgentSessionsClient(http);
    await agent.create({ templateId: 'alran.coding', title: 'T', permissionMode: 'auto', allowedTools: ['Read', 'Read', 'Edit'] });
    expect(calls[0].url).toBe('https://platform.test/v2/agent/sessions');
    expect(body(calls[0])).toEqual({ template_id: 'alran.coding', title: 'T', autonomy: 'T2', toolset: ['Read', 'Edit'], workspace_type: 'scratch' });
    expect(headers(calls[0])['idempotency-key']).toBe('idem-1');
  });

  it('maps every permission mode, including auto', () => {
    expect(['ask', 'auto', 'allow-all', 'bypass-all'].map((m) => autonomyForPermissionMode(m as never))).toEqual(['T1', 'T2', 'T3', 'T4']);
    expect(createSessionBody({ templateId: 't', git: { url: 'https://g/x.git' } })).toEqual({ template_id: 't', workspace_type: 'git', workspace_git: { url: 'https://g/x.git' } });
  });

  it('posts turns and cancels the running turn (the stop button reaches the backend)', async () => {
    const { http, calls } = client((call) =>
      call.url.endsWith('/cancel') ? json(200, envelope({ turn: { turn_id: 't1', state: 'cancelled' } })) : json(202, envelope({ turn: { turn_id: 't1', state: 'queued' }, wake: {} })),
    );
    const agent = new AgentSessionsClient(http);
    const turn = await agent.postTurn('as 1', 'hello');
    expect(turn).toMatchObject({ turn_id: 't1', state: 'queued' });
    expect(calls[0].url).toBe('https://platform.test/v2/agent/sessions/as%201/turns');
    expect(body(calls[0])).toEqual({ content: 'hello' });
    await expect(agent.cancelTurn('as 1', 't1')).resolves.toMatchObject({ state: 'cancelled' });
    expect(calls[1].init.method).toBe('POST');
    expect(calls[1].url).toBe('https://platform.test/v2/agent/sessions/as%201/turns/t1/cancel');
  });

  it('reads SSE frames whose data is the envelope and resumes with Last-Event-ID after the stream ends', async () => {
    const frame = (seq: number, type: string, payload: unknown) =>
      `id: ${seq}\nevent: agent.${type}\ndata: ${JSON.stringify(envelope({ event_id: String(seq), seq, type, turn_id: 't1', payload, replay: false }))}\n\n`;
    const controller = new AbortController();
    let connection = 0;
    const { http, calls } = client(() => {
      connection += 1;
      const text = connection === 1 ? frame(1, 'acp.tool_call', { tool_call_id: 'c1', name: 'x', kind: 'read' }) + frame(2, 'acp.usage', { used: 5, size: 10 }) : frame(2, 'acp.usage', {}) + frame(3, 'acp.turn_output', { message_chars: 3 });
      if (connection === 2) queueMicrotask(() => setTimeout(() => controller.abort(), 5));
      return new Response(text, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const seen: number[] = [];
    const last = await new AgentSessionsClient(http).stream('as_1', { signal: controller.signal, reconnectDelayMs: 1, onEvent: (e) => seen.push(e.seq) });
    expect(seen).toEqual([1, 2, 3]);
    expect(last).toBe(3);
    expect(headers(calls[0]).accept).toBe('text/event-stream');
    expect(headers(calls[0])['last-event-id']).toBeUndefined();
    expect(headers(calls[1])['last-event-id']).toBe('2');
    expect(calls[1].url).toContain('after=2');
  });

  it('stops streaming on 404 instead of retrying forever', async () => {
    const { http, calls } = client(() => json(404, { code: 'not_found', title: 'No such session' }));
    const statuses: string[] = [];
    await new AgentSessionsClient(http).stream('gone', { reconnectDelayMs: 1, onEvent: () => {}, onStatus: (s) => statuses.push(s) });
    expect(calls).toHaveLength(1);
    expect(statuses).toEqual(['connecting', 'closed']);
  });

  it('accepts both an enveloped and a bare event in frame data', () => {
    expect(eventFromFrameData(JSON.stringify(envelope({ seq: 7, type: 'acp.plan', payload: {} })))).toMatchObject({ seq: 7, event_id: '7' });
    expect(eventFromFrameData('{"seq":1,"type":"x"}')).toMatchObject({ seq: 1, payload: {} });
    expect(eventFromFrameData('not json')).toBeNull();
  });
});

describe('AgentMemoryClient', () => {
  it('maps remember/recall/topFacts/forget/import onto /v2/agent-memory', async () => {
    const { http, calls } = client(() => json(200, envelope({ items: [], note_id: 'n1', forgotten: true })));
    const memory = new AgentMemoryClient(http);
    await memory.remember({ text: 'likes tea', scope: 'company', sessionId: 'as_1' });
    await memory.recall({ query: 'tea' });
    await memory.topFacts(5);
    await memory.forget('n/1');
    await memory.importFiles([{ markdown: '---\ncategory: x\n---\nhi' }], { scope: 'user' });
    expect(calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /v2/agent-memory/notes',
      'POST /v2/agent-memory/recall',
      'POST /v2/agent-memory/recall',
      'DELETE /v2/agent-memory/notes/n%2F1',
      'POST /v2/agent-memory/import',
    ]);
    expect(body(calls[0])).toEqual({ text: 'likes tea', scope: 'company', session_id: 'as_1' });
    expect(body(calls[2])).toEqual({ limit: 5 });
  });
});

describe('FilesClient', () => {
  it('uploads through create -> reserve -> bytes -> complete with a sha256 digest', async () => {
    const { http, calls } = client((call) => {
      const path = new URL(call.url).pathname;
      if (path === '/v2/files') return json(201, envelope({ file_id: 'f1', name: 'a.txt' }));
      if (path.endsWith('/uploads')) return json(201, envelope({ session_id: 'up1' }));
      if (path.endsWith('/bytes')) return json(200, envelope({ session_id: 'up1', byte_size: 3, digest: 'x' }));
      return json(200, envelope({ version: 1, replayed: false, file: { file_id: 'f1', name: 'a.txt' } }));
    });
    const bytes = new TextEncoder().encode('abc');
    const file = await new FilesClient(http).upload({ name: 'a.txt', mediaType: 'text/plain', bytes });
    expect(file.file_id).toBe('f1');
    expect(calls.map((c) => `${c.init.method} ${new URL(c.url).pathname}`)).toEqual([
      'POST /v2/files',
      'POST /v2/files/f1/uploads',
      'PUT /v2/files/uploads/up1/bytes',
      'POST /v2/files/uploads/up1/complete',
    ]);
    expect(body(calls[1])).toMatchObject({ media_type: 'text/plain', byte_size: 3, product_id: 'alran' });
    expect(body(calls[2])).toEqual({ bytes_base64: 'YWJj' });
    expect(body(calls[3])).toEqual({ digest: `sha256:${await sha256Hex(bytes)}` });
    expect(await sha256Hex(bytes)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(calls.every((c) => headers(c)['idempotency-key'])).toBe(true);
  });

  it('round-trips document file references and rejects foreign ones', () => {
    expect(fileIdFromReference(fileReference('fil_ABC'))).toBe('fil_ABC');
    expect(fileIdFromReference('https://evil.test/x')).toBeNull();
    expect(fileIdFromReference('alran-file:../x')).toBeNull();
  });
});

describe('collab', () => {
  it('builds collabv3 room ids from Platform company and user ids', () => {
    expect(roomIds.document('cmp_1', 'notes-1a2b3c4d')).toBe('org:cmp_1:doc:notes-1a2b3c4d');
    expect(roomIds.personalIndex('cmp_1', 'usr_2')).toBe('org:cmp_1:user:usr_2:index');
    expect(roomIds.personalSession('cmp_1', 'usr_2', 's3')).toBe('org:cmp_1:user:usr_2:session:s3');
    expect(() => roomIds.document('cmp:1', 'x')).toThrow(/company id/);
  });

  it('builds the Platform socket URL and refuses room kinds the Platform does not serve', () => {
    expect(collabSocketUrl('wss://p.test', 'org:c:doc:d', 'ses 1')).toBe('wss://p.test/v2/alran-collab/sync/org:c:doc:d?token=ses%201');
    expect(() => collabSocketUrl('wss://p.test', 'org:c:team', 't')).toThrow(/not served/);
    expect(() => collabSocketUrl('wss://p.test', 'org:c:tracker:p', 't')).toThrow(/not served/);
  });

  it('lists only this company\'s document rooms and creates rooms with the hub\'s subject key', async () => {
    const room = (subject_key: string, deleted_at: string | null = null) => ({ room_id: `room-${subject_key}`, subject_key, updated_at: '2026-12-04T10:00:00Z', created_by: 'u', deleted_at });
    const { http, calls } = client((call) =>
      call.init.method === 'POST'
        ? json(201, envelope(room(body(call).subject_key)))
        : json(200, envelope({ items: [room('org:cmp_1:doc:plan-0a0b0c0d'), room('org:other:doc:x'), room('org:cmp_1:doc:gone-11111111', '2026-01-01')], next_cursor: null })),
    );
    const rooms = new CollabRoomsClient(http);
    const docs = await rooms.listDocuments('cmp_1');
    expect(docs.map((d) => [d.documentId, d.title])).toEqual([['plan-0a0b0c0d', 'Plan']]);
    expect(new URL(calls[0].url).searchParams.get('scope')).toBe('document');
    const created = await rooms.createDocument('cmp_1', 'Meeting Notes!');
    expect(created.documentId).toMatch(/^meeting-notes-[0-9a-f]{8}$/);
    expect(body(calls[1])).toEqual({ scope: 'document', subject_key: `org:cmp_1:doc:${created.documentId}` });
  });

  it('derives ids and titles', () => {
    expect(newDocumentId('')).toMatch(/^untitled-[0-9a-f]{8}$/);
    expect(titleFromDocumentId('q3-roadmap-deadbeef')).toBe('Q3 roadmap');
    expect(documentIdFromRoom('org:c:doc:x', 'c')).toBe('x');
    expect(documentIdFromRoom('org:c:user:u:index', 'c')).toBeNull();
  });
});

describe('roles', () => {
  it('treats viewer/guest/auditor-only members as read-only', () => {
    expect(isReadOnlyMember({ roles: ['viewer'] })).toBe(true);
    expect(isReadOnlyMember({ roles: ['viewer', 'employee'] })).toBe(false);
    expect(isReadOnlyMember({ roles: [] })).toBe(false);
  });
});

describe('AlranWorkspaceClient (/v2/alran)', () => {
  it('writes settings with the revision read, searches the library and answers permissions', async () => {
    const { http, calls } = client(() => json(200, envelope({ ok: true })));
    const ws = new AlranWorkspaceClient(http);
    await ws.saveSettings({ theme: 'dark' }, 3);
    await ws.library({ kind: 'skill', q: 'pdf', enabled: true, offset: 40, limit: 40 });
    await ws.setEnabled('plugin', 'git-helpers', true);
    await ws.setEnabled('plugin', 'git-helpers', false);
    await ws.answerPermission('ses_9', 'req 1', { optionId: 'allow' });
    await ws.answerPermission('ses_9', 'req2', { cancelled: true });
    expect(calls[0].init.method).toBe('PUT');
    expect(body(calls[0])).toEqual({ settings: { theme: 'dark' }, revision: 3 });
    expect(headers(calls[0])['x-ottili-company']).toBe('cmp_1');
    const search = new URL(calls[1].url);
    expect(search.pathname).toBe('/v2/alran/library');
    expect(Object.fromEntries(search.searchParams)).toEqual({ kind: 'skill', q: 'pdf', enabled: 'true', offset: '40', limit: '40' });
    expect([calls[2].init.method, new URL(calls[2].url).pathname]).toEqual(['PUT', '/v2/alran/library/plugin/git-helpers']);
    expect(calls[3].init.method).toBe('DELETE');
    expect(new URL(calls[4].url).pathname).toBe('/v2/alran/sessions/ses_9/permissions/req%201');
    expect(body(calls[4])).toEqual({ option_id: 'allow' });
    expect(body(calls[5])).toEqual({ outcome: 'cancelled' });
  });
});

describe('sha256HexSync (plain-http pages have no crypto.subtle)', () => {
  it('matches WebCrypto for empty, short and multi-block input', async () => {
    const big = new Uint8Array(1000).map((_, i) => (i * 31) % 256);
    for (const bytes of [new Uint8Array(0), new TextEncoder().encode('abc'), new Uint8Array(64).fill(7), big]) {
      expect(sha256HexSync(bytes)).toBe(await sha256Hex(bytes));
    }
    expect(sha256HexSync(new TextEncoder().encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
