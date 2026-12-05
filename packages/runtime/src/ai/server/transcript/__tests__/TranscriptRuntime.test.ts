// @vitest-environment node
/**
 * Tests for TranscriptRuntime -- the in-memory canonical event runtime
 * that replaces the persisted ai_transcript_events table.
 *
 * Phase 3 of canonical-transcript-deprecation. Where the legacy
 * TranscriptMigrationService tested lazy-migration watermark semantics, the
 * runtime owns the watermark internally and rebuilds canonical events on
 * cache miss. Tests target the new contract: cache-on-first-use,
 * incremental processNewMessages, MRU eviction.
 */

import { describe, it, expect } from 'vitest';
import { TranscriptRuntime } from '../TranscriptRuntime';
import { InMemoryTranscriptEventStore } from '../InMemoryTranscriptEventStore';
import { RAW_MESSAGE_PAGE_SIZE, type IRawMessageStore, type RawMessage } from '../TranscriptTransformer';

function makeRawStore(messages: RawMessage[]): IRawMessageStore {
  // Hold the live array so tests that push after construction see new rows.
  return {
    async getMessages(sessionId: string, afterId?: number): Promise<RawMessage[]> {
      const after = afterId ?? 0;
      return messages.filter((m) => m.sessionId === sessionId && m.id > after);
    },
  };
}

function userInput(id: number, sessionId: string, text: string, createdAt = new Date('2026-01-01')): RawMessage {
  return {
    id,
    sessionId,
    source: 'alran-code',
    direction: 'input',
    content: JSON.stringify({ prompt: text }),
    createdAt,
  };
}

/** An Alran Code ACP tool update row, as the provider persists it. */
function acpToolRow(id: number, sessionId: string, toolCallId: string, status: 'in_progress' | 'completed', output = 'ok', createdAt = new Date('2026-01-01')): RawMessage {
  return {
    id,
    sessionId,
    source: 'alran-code',
    direction: 'output',
    createdAt,
    content: JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'mvs_1',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId,
          name: 'x',
          status,
          rawInput: {},
          ...(status === 'completed' ? { rawOutput: { content: [{ type: 'text', text: output }] } } : {}),
        },
      },
    }),
  };
}

/** The provider's turn-final assistant row. */
function acpReply(id: number, sessionId: string, text: string, createdAt = new Date(id)): RawMessage {
  return {
    id,
    sessionId,
    source: 'alran-code',
    direction: 'output',
    createdAt,
    content: JSON.stringify({
      type: 'item.completed',
      item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    }),
  };
}

describe('TranscriptRuntime', () => {
  it('builds canonical events on first access for an unseen session', async () => {
    const raw = makeRawStore([userInput(1, 's1', 'hello world')]);
    const runtime = new TranscriptRuntime(raw);
    const events = await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(events.length).toBe(1);
    expect(events[0].eventType).toBe('user_message');
    expect(events[0].searchableText).toBe('hello world');
  });

  it('reports needsTransformation = true only for sessions not yet cached', async () => {
    const raw = makeRawStore([userInput(1, 's1', 'hi')]);
    const runtime = new TranscriptRuntime(raw);
    expect(await runtime.needsTransformation('s1')).toBe(true);
    await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(await runtime.needsTransformation('s1')).toBe(false);
  });

  it('forceReparseSession evicts the cache so the next read rebuilds', async () => {
    const raw = makeRawStore([userInput(1, 's1', 'first')]);
    const runtime = new TranscriptRuntime(raw);
    await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(await runtime.needsTransformation('s1')).toBe(false);

    await runtime.forceReparseSession('s1', 'alran-code');
    expect(await runtime.needsTransformation('s1')).toBe(true);
  });

  it('processNewMessages picks up newly written raw messages without rebuilding the prior batch', async () => {
    const messages = [userInput(1, 's1', 'first message')];
    const raw = makeRawStore(messages);
    const runtime = new TranscriptRuntime(raw);

    const initial = await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(initial.length).toBe(1);

    messages.push(userInput(2, 's1', 'second message'));

    const newEvents = await runtime.processNewMessages('s1', 'alran-code');
    expect(newEvents.length).toBe(1);
    expect(newEvents[0].searchableText).toBe('second message');

    const all = await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(all.map((e) => e.searchableText)).toEqual(['first message', 'second message']);
  });

  it('carries one store generation through callbacks, snapshots, projection and tool updates', async () => {
    const messages: RawMessage[] = [acpToolRow(1, 's1', 'tool', 'in_progress')];
    const runtime = new TranscriptRuntime(makeRawStore(messages));
    const notifications: Array<{ id: number; transcriptGeneration?: number }> = [];
    runtime.setOnEventWritten((event) => notifications.push(event));
    const initial = await runtime.getCanonicalEvents('s1', 'alran-code');
    const generation = initial[0].transcriptGeneration;
    expect(generation).toEqual(expect.any(Number));
    expect(notifications[0]).toBe(initial[0]);
    expect((await runtime.getViewMessages('s1', 'alran-code'))[0].transcriptGeneration).toBe(
      generation,
    );
    messages.push(acpToolRow(2, 's1', 'tool', 'completed', 'done'));
    await runtime.processNewMessages('s1', 'alran-code');
    const completed = await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(completed).toHaveLength(1);
    expect(completed[0].payload.status).toBe('completed');
    expect(completed[0].transcriptGeneration).toBe(generation);
    expect(notifications.every((event) => event.transcriptGeneration === generation)).toBe(true);
    await runtime.forceReparseSession('s1', 'alran-code');
    const rebuilt = await runtime.getCanonicalEvents('s1', 'alran-code');
    expect(rebuilt[0].transcriptGeneration).toBeGreaterThan(generation!);
  });

  it('MRU eviction discards the least recently used session when the cap is reached', async () => {
    const sessions = ['s1', 's2', 's3'];
    const raw = makeRawStore(sessions.map((sid, i) => userInput(i + 1, sid, `prompt ${sid}`)));
    const runtime = new TranscriptRuntime(raw, { cacheCap: 2 });

    await runtime.getCanonicalEvents('s1', 'alran-code'); // MRU: [s1]
    await runtime.getCanonicalEvents('s2', 'alran-code'); // MRU: [s1, s2]
    expect(await runtime.needsTransformation('s1')).toBe(false);
    expect(await runtime.needsTransformation('s2')).toBe(false);

    await runtime.getCanonicalEvents('s3', 'alran-code'); // MRU: [s2, s3], s1 evicted
    expect(await runtime.needsTransformation('s1')).toBe(true);
    expect(await runtime.needsTransformation('s2')).toBe(false);
    expect(await runtime.needsTransformation('s3')).toBe(false);
  });

  // GitHub #1581: tool-call lookups scanned every staged event, so rebuilding a
  // large session on load was quadratic and froze the main process.
  it('rebuilds a large session in linear time', async () => {
    const messages: RawMessage[] = [];
    const toolCalls = 12_000;
    for (let i = 0; i < toolCalls; i++) {
      messages.push(acpToolRow(messages.length + 1, 's1', `exec-${i}`, 'in_progress'));
      messages.push(acpToolRow(messages.length + 1, 's1', `exec-${i}`, 'completed'));
    }
    const runtime = new TranscriptRuntime(makeRawStore(messages));

    const start = performance.now();
    const events = await runtime.getCanonicalEvents('s1', 'alran-code');
    const elapsed = performance.now() - start;

    expect(events).toHaveLength(toolCalls);
    expect(events.every((e) => e.payload.status === 'completed')).toBe(true);
    expect(elapsed).toBeLessThan(2000);
  });

  // The SQLite worker rejects any single response over 256 MB. Reading a whole
  // raw log in one query left a 57k-row session stuck on "Session not found".
  describe('paged raw-log reads', () => {
    const prompts = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => `prompt ${from + i}`);

    function guardedStore(messages: RawMessage[], failReadAfterId?: { id: number | null }) {
      const reads: number[] = [];
      const store: IRawMessageStore = {
        async getMessages(sessionId, afterId, limit) {
          if (failReadAfterId && afterId === failReadAfterId.id) {
            failReadAfterId.id = null;
            throw new Error('database closed');
          }
          const rows = messages.filter((m) => m.sessionId === sessionId && m.id > (afterId ?? 0)).slice(0, limit);
          // Stand-in for the worker's response size guard.
          if (rows.length > RAW_MESSAGE_PAGE_SIZE) throw new Error('Query result is too large to return');
          reads.push(rows.length);
          return rows;
        },
      };
      return { store, reads };
    }

    it('rebuilds and processes new messages one bounded page at a time', async () => {
      const total = RAW_MESSAGE_PAGE_SIZE * 2 + 7;
      const messages = prompts(1, total).map((text, i) => userInput(i + 1, 's1', text));
      const { store, reads } = guardedStore(messages);
      const runtime = new TranscriptRuntime(store);

      const events = await runtime.getCanonicalEvents('s1', 'alran-code');
      expect(events.map((e) => e.searchableText)).toEqual(prompts(1, total));
      expect(reads).toEqual([RAW_MESSAGE_PAGE_SIZE, RAW_MESSAGE_PAGE_SIZE, 7]);

      const added = RAW_MESSAGE_PAGE_SIZE + 3;
      prompts(total + 1, added).forEach((text, i) => messages.push(userInput(total + i + 1, 's1', text)));
      const newEvents = await runtime.processNewMessages('s1', 'alran-code');
      expect(newEvents.map((e) => e.searchableText)).toEqual(prompts(total + 1, added));
      expect(await runtime.processNewMessages('s1', 'alran-code')).toEqual([]);
    });

    it('resumes after the last finished page when a later page read fails', async () => {
      const messages = [userInput(1, 's1', 'prompt 1')];
      const failure = { id: null as number | null };
      const { store } = guardedStore(messages, failure);
      const runtime = new TranscriptRuntime(store);
      await runtime.getCanonicalEvents('s1', 'alran-code');

      const added = RAW_MESSAGE_PAGE_SIZE + 5;
      prompts(2, added).forEach((text, i) => messages.push(userInput(i + 2, 's1', text)));
      failure.id = 1 + RAW_MESSAGE_PAGE_SIZE;
      await expect(runtime.processNewMessages('s1', 'alran-code')).rejects.toThrow('database closed');

      const rest = await runtime.processNewMessages('s1', 'alran-code');
      expect(rest.map((e) => e.searchableText)).toEqual(prompts(2 + RAW_MESSAGE_PAGE_SIZE, 5));
      const all = await runtime.getCanonicalEvents('s1', 'alran-code');
      expect(all.map((e) => e.searchableText)).toEqual(prompts(1, 1 + added));
    });

    // A tool call whose start is on one page and whose result is on the next
    // must still end up as one completed card, on a rebuild and when the rows
    // arrive as new messages.
    it('completes tool calls whose result is on the next page', async () => {
      const messages: RawMessage[] = [];
      const calls = Math.ceil(RAW_MESSAGE_PAGE_SIZE * 0.6);
      // Every start first, then every result, so later results land on page 2.
      for (let i = 0; i < calls; i++) messages.push(acpToolRow(messages.length + 1, 's1', `exec-${i}`, 'in_progress'));
      for (let i = 0; i < calls; i++) messages.push(acpToolRow(messages.length + 1, 's1', `exec-${i}`, 'completed', `ok ${i}`));

      const { store, reads } = guardedStore(messages);
      const rebuilt = await new TranscriptRuntime(store).getCanonicalEvents('s1', 'alran-code');
      expect(reads.length).toBeGreaterThan(1);
      expect(rebuilt).toHaveLength(calls);
      expect(rebuilt.every((e) => e.payload.status === 'completed')).toBe(true);

      const live: RawMessage[] = [];
      const runtime = new TranscriptRuntime(guardedStore(live).store);
      await runtime.getCanonicalEvents('s1', 'alran-code');
      live.push(...messages);
      await runtime.processNewMessages('s1', 'alran-code');
      const streamed = await runtime.getCanonicalEvents('s1', 'alran-code');
      expect(streamed).toHaveLength(calls);
      expect(streamed.every((e) => e.payload.status === 'completed')).toBe(true);
    });
  });

  // GitHub #919: a session evicted while its own rebuild was paging got a new
  // store for the remaining pages. The rebuild split across two generations and
  // the cache kept only the tail: 602 of 1,101 messages, starting at "Reply 500".
  describe('eviction while a rebuild is paging', () => {
    const prompt = (id: number, sessionId: string, text: string): RawMessage => ({
      id, sessionId, source: 'alran-code', direction: 'input', content: text, createdAt: new Date(0),
    });

    /**
     * Session A holds a prompt and 1,100 items (three raw pages); every other
     * session holds one prompt. `hooks.midRebuild` runs once, inside the read
     * of A's second page.
     */
    function setup(cacheCap: number, others: string[]) {
      const raw: RawMessage[] = [
        prompt(1, 'A', 'Long request'),
        ...Array.from({ length: 1100 }, (_, i) => (i % 2 === 0
          ? acpReply(i + 2, 'A', `Reply ${i}`)
          : acpToolRow(i + 2, 'A', `tool-${i}`, 'completed', 'ok', new Date(i + 2)))),
        ...others.map((sid, i) => prompt(5000 + i, sid, `Prompt ${sid}`)),
      ];
      const hooks: { midRebuild: (() => Promise<unknown> | void) | null } = { midRebuild: null };
      const runtime = new TranscriptRuntime({
        async getMessages(sessionId, afterId = 0, limit) {
          if (sessionId === 'A' && afterId >= RAW_MESSAGE_PAGE_SIZE && hooks.midRebuild) {
            const hook = hooks.midRebuild;
            hooks.midRebuild = null;
            await hook();
          }
          const rows = raw.filter((r) => r.sessionId === sessionId && r.id > afterId);
          return limit === undefined ? rows : rows.slice(0, limit);
        },
      }, { cacheCap });
      const generationsWritten = new Map<number, number>();
      runtime.setOnEventWritten((e) => {
        if (e.sessionId === 'A') generationsWritten.set(e.transcriptGeneration!, (generationsWritten.get(e.transcriptGeneration!) ?? 0) + 1);
      });
      const appendToA = () => raw.push(acpReply(1200, 'A', 'Newest', new Date(5000)));
      const cached = async (sessionIds: string[]) => {
        const out: string[] = [];
        for (const sid of sessionIds) if (!(await runtime.needsTransformation(sid))) out.push(sid);
        return out;
      };
      return { runtime, hooks, generationsWritten, appendToA, cached };
    }

    it('keeps the rebuild in one generation when another session is touched mid-rebuild', async () => {
      const { runtime, hooks, generationsWritten, appendToA } = setup(1, ['B', 'C']);
      const complete = (await runtime.getViewMessages('A', 'alran-code')).length;
      expect(complete).toBe(1101);
      await runtime.getCanonicalEvents('B', 'alran-code'); // evicts A
      generationsWritten.clear();
      hooks.midRebuild = () => runtime.getCanonicalEvents('C', 'alran-code');
      appendToA();

      await runtime.processNewMessages('A', 'alran-code');
      const after = await runtime.getViewMessages('A', 'alran-code');

      expect(after).toHaveLength(complete + 1);
      expect(after[0]).toMatchObject({ type: 'user_message', text: 'Long request' });
      expect(after.at(-1)?.text).toBe('Newest');
      expect([...generationsWritten.keys()]).toHaveLength(1);
      expect(new Set(after.map((m) => m.transcriptGeneration))).toEqual(new Set(generationsWritten.keys()));
    });

    it('evicts down to the cap once the rebuild finishes', async () => {
      const { runtime, hooks, appendToA, cached } = setup(1, ['B', 'C', 'D']);
      const all = ['A', 'B', 'C', 'D'];
      await runtime.getViewMessages('A', 'alran-code');
      await runtime.getCanonicalEvents('B', 'alran-code'); // evicts A
      let cachedMidRebuild: string[] = [];
      let cEvents = 0;
      hooks.midRebuild = async () => {
        cEvents = (await runtime.getCanonicalEvents('C', 'alran-code')).length;
        cachedMidRebuild = await cached(all);
      };
      appendToA();

      await runtime.processNewMessages('A', 'alran-code');

      // C was read in full, then evicted once idle; A stayed although older.
      expect(cEvents).toBe(1);
      expect(cachedMidRebuild).toEqual(['A']);
      expect(await cached(all)).toEqual(['A']);
      // A is evictable again now that its rebuild finished.
      await runtime.getCanonicalEvents('D', 'alran-code');
      expect(await cached(all)).toEqual(['D']);
      expect(await runtime.getViewMessages('A', 'alran-code')).toHaveLength(1102);
      expect(await cached(all)).toEqual(['A']);
    });

    it('waits for a running rebuild before a forced reparse evicts the session', async () => {
      const { runtime, hooks, generationsWritten, appendToA } = setup(1, ['B']);
      await runtime.getViewMessages('A', 'alran-code');
      await runtime.getCanonicalEvents('B', 'alran-code'); // evicts A
      generationsWritten.clear();
      let reparse: Promise<boolean> | null = null;
      hooks.midRebuild = () => { reparse = runtime.forceReparseSession('A', 'alran-code'); };
      appendToA();

      await runtime.processNewMessages('A', 'alran-code');
      expect([...generationsWritten.keys()]).toHaveLength(1);
      const [rebuildGeneration] = generationsWritten.keys();
      expect(await reparse).toBe(true);
      expect(await runtime.needsTransformation('A')).toBe(true);

      const reparsed = await runtime.getViewMessages('A', 'alran-code');
      expect(reparsed).toHaveLength(1102);
      expect(reparsed[0]).toMatchObject({ type: 'user_message', text: 'Long request' });
      expect(reparsed[0].transcriptGeneration).toBeGreaterThan(rebuildGeneration);
    });

    it('releases a session whose call failed, so a forced reparse and the next read still run', async () => {
      const { runtime, hooks, appendToA, cached } = setup(1, ['B']);
      await runtime.getViewMessages('A', 'alran-code');
      await runtime.getCanonicalEvents('B', 'alran-code'); // evicts A
      hooks.midRebuild = () => { throw new Error('database closed'); };
      appendToA();

      await expect(runtime.processNewMessages('A', 'alran-code')).rejects.toThrow('database closed');
      await runtime.forceReparseSession('A', 'alran-code');
      expect(await cached(['A', 'B'])).toEqual([]);
      expect(await runtime.getViewMessages('A', 'alran-code')).toHaveLength(1102);
    });

    // Same window after the build: each read evicted the other session between
    // its build and its read, so both returned no events.
    it('reads each session in full when two are built at once past the cap', async () => {
      const { runtime } = setup(1, ['B', 'C']);
      const [b, c] = await Promise.all([
        runtime.getCanonicalEvents('B', 'alran-code'),
        runtime.getCanonicalEvents('C', 'alran-code'),
      ]);
      expect(b.map((e) => e.searchableText)).toEqual(['Prompt B']);
      expect(c.map((e) => e.searchableText)).toEqual(['Prompt C']);
    });
  });
});

describe('InMemoryTranscriptEventStore tool-call lookups', () => {
  const toolCall = (sessionId: string, providerToolCallId: string, status: string, sequence: number) => ({
    sessionId,
    sequence,
    createdAt: new Date('2026-01-01'),
    eventType: 'tool_call' as const,
    searchableText: null,
    payload: { toolName: 'x', status },
    parentEventId: null,
    searchable: false,
    subagentId: null,
    provider: 'alran-code',
    providerToolCallId,
  });

  it('matches raw and synthetic ids per session, preferring the latest active call', async () => {
    const store = new InMemoryTranscriptEventStore();
    const done = await store.insertEvent(toolCall('s1', 'raw|1', 'completed', 0));
    const synth = await store.insertEvent(toolCall('s1', `nimtc|${encodeURIComponent('raw|1')}|9`, 'running', 1));
    await store.insertEvent(toolCall('s2', 'raw|1', 'running', 0));

    expect((await store.findByProviderToolCallId('raw|1', 's1'))?.id).toBe(done.id);
    expect((await store.findActiveToolCallByRawProviderId('raw|1', 's1'))?.id).toBe(synth.id);

    await store.mergeEventPayload(synth.id, { status: 'completed' });
    expect(await store.findActiveToolCallByRawProviderId('raw|1', 's1')).toBeNull();

    await store.deleteSessionEvents('s1');
    expect(await store.getEventById(done.id)).toBeNull();
    expect((await store.findByProviderToolCallId('raw|1', 's2'))?.sessionId).toBe('s2');
  });
});
