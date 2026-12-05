import { describe, it, expect, beforeEach } from 'vitest';
import { TranscriptTransformer } from '../TranscriptTransformer';
import { TranscriptProjector } from '../TranscriptProjector';
import type { IRawMessageStore, RawMessage, ISessionMetadataStore } from '../TranscriptTransformer';
import type { ITranscriptEventStore, TranscriptEvent } from '../types';

// ---------------------------------------------------------------------------
// Mock stores
// ---------------------------------------------------------------------------

function createMockTranscriptStore(): ITranscriptEventStore & { getAll(): TranscriptEvent[] } {
  const events: TranscriptEvent[] = [];
  let nextId = 1;
  const sequenceCounters = new Map<string, number>();

  return {
    getAll: () => [...events],

    async insertEvent(event) {
      const id = nextId++;
      const full: TranscriptEvent = { ...event, id };
      events.push(full);
      const seq = sequenceCounters.get(event.sessionId) ?? 0;
      sequenceCounters.set(event.sessionId, Math.max(seq, event.sequence + 1));
      return full;
    },

    async updateEventPayload(id, payload) {
      const event = events.find((e) => e.id === id);
      if (event) {
        event.payload = payload;
      }
    },

    async mergeEventPayload(id, partialPayload) {
      const event = events.find((e) => e.id === id);
      if (event) {
        event.payload = { ...event.payload, ...partialPayload };
      }
    },

    async updateEventText(id, searchableText) {
      const event = events.find((e) => e.id === id);
      if (event) {
        event.searchableText = searchableText;
      }
    },

    async getSessionEvents(sessionId, options) {
      let result = events
        .filter((e) => e.sessionId === sessionId)
        .sort((a, b) => a.sequence - b.sequence);
      if (options?.eventTypes) {
        result = result.filter((e) => options.eventTypes!.includes(e.eventType));
      }
      const offset = options?.offset ?? 0;
      const limit = options?.limit ?? result.length;
      return result.slice(offset, offset + limit);
    },

    async getNextSequence(sessionId) {
      return sequenceCounters.get(sessionId) ?? 0;
    },

    async findByProviderToolCallId(providerToolCallId, sessionId) {
      return (
        events.find(
          (e) => e.providerToolCallId === providerToolCallId && e.sessionId === sessionId,
        ) ?? null
      );
    },

    async findActiveToolCallByRawProviderId(rawProviderToolCallId, sessionId) {
      const synthPrefix = `nimtc|${encodeURIComponent(rawProviderToolCallId)}|`;
      for (let i = events.length - 1; i >= 0; i--) {
        const event = events[i];
        if (event.sessionId !== sessionId) continue;
        if (event.eventType !== 'tool_call') continue;
        const ptcid = event.providerToolCallId ?? '';
        const matches = ptcid === rawProviderToolCallId || ptcid.startsWith(synthPrefix);
        if (!matches) continue;
        const status = (event.payload as Record<string, unknown> | undefined)?.status;
        if (status === 'running' || status === 'pending' || status == null) {
          return event;
        }
      }
      return null;
    },

    async getEventById(id) {
      return events.find((e) => e.id === id) ?? null;
    },

    async getChildEvents(parentEventId) {
      return events
        .filter((e) => e.parentEventId === parentEventId)
        .sort((a, b) => a.sequence - b.sequence);
    },

    async getSubagentEvents(subagentId, sessionId) {
      return events
        .filter((e) => e.subagentId === subagentId && e.sessionId === sessionId)
        .sort((a, b) => a.sequence - b.sequence);
    },

    async getMultiSessionEvents(sessionIds, options) {
      let result = events
        .filter((e) => sessionIds.includes(e.sessionId))
        .sort((a, b) => a.sequence - b.sequence);
      if (options?.eventTypes) {
        result = result.filter((e) => options.eventTypes!.includes(e.eventType));
      }
      return result;
    },

    async searchSessions(query, options) {
      let result = events.filter(
        (e) => e.searchable && e.searchableText?.toLowerCase().includes(query.toLowerCase()),
      );
      if (options?.sessionIds) {
        result = result.filter((e) => options.sessionIds!.includes(e.sessionId));
      }
      const limit = options?.limit ?? 100;
      return result.slice(0, limit).map((e) => ({ event: e, sessionId: e.sessionId }));
    },

    async getTailEvents(sessionId, count, options) {
      let result = events
        .filter((e) => e.sessionId === sessionId)
        .sort((a, b) => a.sequence - b.sequence);
      if (options?.excludeEventTypes) {
        result = result.filter((e) => !options.excludeEventTypes!.includes(e.eventType));
      }
      return result.slice(-count);
    },

    async deleteSessionEvents(sessionId) {
      const toRemove = events.filter((e) => e.sessionId === sessionId);
      for (const e of toRemove) {
        events.splice(events.indexOf(e), 1);
      }
      sequenceCounters.delete(sessionId);
    },
  };
}

function createMockRawStore(messages: RawMessage[] = []): IRawMessageStore {
  return {
    async getMessages(sessionId, afterId) {
      return messages
        .filter((m) => m.sessionId === sessionId && (afterId == null || m.id > afterId))
        .sort((a, b) => a.id - b.id);
    },
  };
}

type TransformStatusEntry = {
  transformVersion: number | null;
  lastRawMessageId: number | null;
  lastTransformedAt: Date | null;
  transformStatus: 'pending' | 'complete' | 'error' | null;
};

function createMockMetadataStore(): ISessionMetadataStore & {
  getStatus(sessionId: string): TransformStatusEntry;
} {
  const statuses = new Map<string, TransformStatusEntry>();

  return {
    getStatus(sessionId) {
      return (
        statuses.get(sessionId) ?? {
          transformVersion: null,
          lastRawMessageId: null,
          lastTransformedAt: null,
          transformStatus: null,
        }
      );
    },

    async getTransformStatus(sessionId) {
      return (
        statuses.get(sessionId) ?? {
          transformVersion: null,
          lastRawMessageId: null,
          lastTransformedAt: null,
          transformStatus: null,
        }
      );
    },

    async updateTransformStatus(sessionId, update) {
      statuses.set(sessionId, update);
    },
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeRawMessage(overrides: Partial<RawMessage> & { id: number; sessionId: string }): RawMessage {
  return {
    source: 'alran-code',
    direction: 'input',
    content: '',
    createdAt: new Date('2024-01-01T00:00:00Z'),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('TranscriptTransformer', () => {
  const SESSION_ID = 'test-session-1';
  const PROVIDER = 'alran-code';

  let transcriptStore: ReturnType<typeof createMockTranscriptStore>;
  let metadataStore: ReturnType<typeof createMockMetadataStore>;

  beforeEach(() => {
    transcriptStore = createMockTranscriptStore();
    metadataStore = createMockMetadataStore();
  });

  describe('ensureTransformed', () => {
    it('skips when already complete at current version', async () => {
      const rawStore = createMockRawStore([]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      // Pre-set status as complete
      await metadataStore.updateTransformStatus(SESSION_ID, {
        transformVersion: TranscriptTransformer.CURRENT_VERSION,
        lastRawMessageId: 10,
        lastTransformedAt: new Date(),
        transformStatus: 'complete',
      });

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(false);
      expect(transcriptStore.getAll()).toHaveLength(0);
    });

    it('processes live-write sessions (version >= LIVE_WRITE_VERSION) via transformer', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Hello world',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      // Pre-set version to LIVE_WRITE_VERSION (legacy adapter sessions)
      // These are now processed normally by the transformer
      await metadataStore.updateTransformStatus(SESSION_ID, {
        transformVersion: TranscriptTransformer.LIVE_WRITE_VERSION,
        lastRawMessageId: 0,
        lastTransformedAt: new Date(),
        transformStatus: 'complete',
      });

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(true);
      // Raw messages ARE now transformed -- transformer handles all sessions
      expect(transcriptStore.getAll().length).toBeGreaterThan(0);
    });

    it('transforms from beginning when status is null', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Hello world',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(true);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events.length).toBeGreaterThan(0);
      expect(events[0].eventType).toBe('user_message');
      expect(events[0].searchableText).toBe('Hello world');

      const status = metadataStore.getStatus(SESSION_ID);
      expect(status.transformStatus).toBe('complete');
      expect(status.transformVersion).toBe(TranscriptTransformer.CURRENT_VERSION);
    });

    it('resumes from lastRawMessageId when pending', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'First message',
        }),
        makeRawMessage({
          id: 2,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Second message',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      // Pre-set as pending with message 1 already processed
      await metadataStore.updateTransformStatus(SESSION_ID, {
        transformVersion: TranscriptTransformer.CURRENT_VERSION,
        lastRawMessageId: 1,
        lastTransformedAt: new Date(),
        transformStatus: 'pending',
      });

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(true);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      // Should only have message 2 (resumed after id 1)
      expect(events).toHaveLength(1);
      expect(events[0].searchableText).toBe('Second message');

      const status = metadataStore.getStatus(SESSION_ID);
      expect(status.transformStatus).toBe('complete');
      expect(status.lastRawMessageId).toBe(2);
    });

    it('re-transforms when version is outdated', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Hello',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      // Pre-set as complete but at an older version
      await metadataStore.updateTransformStatus(SESSION_ID, {
        transformVersion: 0, // older than CURRENT_VERSION
        lastRawMessageId: 1,
        lastTransformedAt: new Date(),
        transformStatus: 'complete',
      });

      // Pre-insert a stale canonical event (should be deleted on re-transform)
      await transcriptStore.insertEvent({
        sessionId: SESSION_ID,
        sequence: 0,
        createdAt: new Date(),
        eventType: 'user_message',
        searchableText: 'stale',
        payload: { mode: 'agent', inputType: 'user' },
        parentEventId: null,
        searchable: true,
        subagentId: null,
        provider: PROVIDER,
        providerToolCallId: null,
      });

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(true);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      // Stale event should have been deleted and replaced with fresh transform
      expect(events).toHaveLength(1);
      expect(events[0].searchableText).toBe('Hello');
    });

    it('handles empty sessions gracefully', async () => {
      const rawStore = createMockRawStore([]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(true);

      const status = metadataStore.getStatus(SESSION_ID);
      expect(status.transformStatus).toBe('complete');
    });

    it('retries after error status', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Retry me',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      // Pre-set as error
      await metadataStore.updateTransformStatus(SESSION_ID, {
        transformVersion: TranscriptTransformer.CURRENT_VERSION,
        lastRawMessageId: 0,
        lastTransformedAt: new Date(),
        transformStatus: 'error',
      });

      const result = await transformer.ensureTransformed(SESSION_ID, PROVIDER);
      expect(result).toBe(true);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1);
      expect(events[0].searchableText).toBe('Retry me');
    });
  });

  describe('message transformation', () => {
    it('transforms plain text user messages', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'What is TypeScript?',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1);
      expect(events[0].eventType).toBe('user_message');
      expect(events[0].searchableText).toBe('What is TypeScript?');
      expect(events[0].searchable).toBe(true);
    });

    it('transforms {prompt} envelope user messages', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: JSON.stringify({ prompt: 'Fix the bug' }),
          metadata: { mode: 'agent' },
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1);
      expect(events[0].eventType).toBe('user_message');
      expect(events[0].searchableText).toBe('Fix the bug');
    });

    // Regression: the live incremental processing path keeps a watermark
    // across processNewMessages calls. Session cb82f2eb / 68a60f57: the
    // alran_tool_use is processed in one batch, the
    // git_commit_proposal_response (source=alran) arrives later in a
    // subsequent batch. The widget reads toolCall.result, so the second batch
    // must update the existing tool_call event to status=completed.
    it('skips hidden messages', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Visible message',
        }),
        makeRawMessage({
          id: 2,
          sessionId: SESSION_ID,
          direction: 'input',
          content: 'Hidden message',
          hidden: true,
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1);
      expect(events[0].searchableText).toBe('Visible message');
    });

    it('transforms alran_tool_use and alran_tool_result', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'output',
          content: JSON.stringify({
            type: 'alran_tool_use',
            id: 'nim-tool-1',
            name: 'AskUserQuestion',
            input: { question: 'Do you approve?' },
          }),
        }),
        makeRawMessage({
          id: 2,
          sessionId: SESSION_ID,
          direction: 'output',
          content: JSON.stringify({
            type: 'alran_tool_result',
            tool_use_id: 'nim-tool-1',
            result: 'Yes',
          }),
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1); // tool_use + result update
      expect(events[0].eventType).toBe('tool_call');
      const payload = events[0].payload as any;
      expect(payload.toolName).toBe('AskUserQuestion');
      expect(payload.status).toBe('completed');
      expect(payload.result).toBe('Yes');
    });

    it('handles non-JSON output as plain assistant text', async () => {
      const rawStore = createMockRawStore([
        makeRawMessage({
          id: 1,
          sessionId: SESSION_ID,
          direction: 'output',
          content: 'Just a plain text response',
        }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1);
      expect(events[0].eventType).toBe('assistant_message');
      expect(events[0].searchableText).toBe('Just a plain text response');
    });
  });

  describe('incremental transformation', () => {
    it('advances high-water mark correctly', async () => {
      const rawMessages = [
        makeRawMessage({ id: 1, sessionId: SESSION_ID, direction: 'input', content: 'First' }),
        makeRawMessage({ id: 2, sessionId: SESSION_ID, direction: 'input', content: 'Second' }),
        makeRawMessage({ id: 3, sessionId: SESSION_ID, direction: 'input', content: 'Third' }),
      ];
      const rawStore = createMockRawStore(rawMessages);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const status = metadataStore.getStatus(SESSION_ID);
      expect(status.lastRawMessageId).toBe(3);
      expect(status.transformStatus).toBe('complete');

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(3);
    });
  });

  describe('Alran Code rows', () => {
    const acpRow = (id: number, update: Record<string, unknown>) => makeRawMessage({
      id,
      sessionId: SESSION_ID,
      direction: 'output',
      content: JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'mvs_1', update } }),
    });
    const reply = (id: number, text: string) => makeRawMessage({
      id,
      sessionId: SESSION_ID,
      direction: 'output',
      content: JSON.stringify({
        type: 'item.completed',
        item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
      }),
    });

    it('renders the turn-final reply once and ignores the streamed chunks', async () => {
      const rawStore = createMockRawStore([
        acpRow(1, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Do' } }),
        acpRow(2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ne.' } }),
        reply(3, 'Done.'),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events.map((event) => [event.eventType, event.searchableText])).toEqual([['assistant_message', 'Done.']]);
    });

    it('completes a tool call whose result arrives in a later batch', async () => {
      const messages = [
        acpRow(1, { sessionUpdate: 'tool_call', toolCallId: 'call-1', name: 'bash', kind: 'execute' }),
        acpRow(2, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', name: 'bash', status: 'in_progress', rawInput: { command: 'ls' } }),
      ];
      const rawStore = createMockRawStore(messages);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);
      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      messages.push(acpRow(3, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-1',
        name: 'bash',
        status: 'completed',
        rawInput: { command: 'ls' },
        rawOutput: { content: [{ type: 'text', text: 'notes.txt\n' }], details: { execution: { exitCode: 0 } } },
      }));
      await transformer.processNewMessages(SESSION_ID, PROVIDER);

      const events = await transcriptStore.getSessionEvents(SESSION_ID);
      expect(events).toHaveLength(1);
      const payload = events[0].payload as Record<string, unknown>;
      expect(events[0].eventType).toBe('tool_call');
      expect(payload.toolName).toBe('Bash');
      expect(payload.status).toBe('completed');
      expect(JSON.stringify(payload.result)).toContain('notes.txt');
    });

    it('marks a failed tool call as an error', async () => {
      const rawStore = createMockRawStore([
        acpRow(1, { sessionUpdate: 'tool_call_update', toolCallId: 'call-2', name: 'bash', status: 'failed', rawInput: { command: 'curl x' }, rawOutput: { content: [{ type: 'text', text: 'Permission denied' }] } }),
      ]);
      const transformer = new TranscriptTransformer(rawStore, transcriptStore, metadataStore);

      await transformer.ensureTransformed(SESSION_ID, PROVIDER);

      const [event] = await transcriptStore.getSessionEvents(SESSION_ID);
      expect((event.payload as Record<string, unknown>).status).toBe('error');
    });
  });

  describe('error handling', () => {
    it('marks session as error when transformation fails', async () => {
      // Create a raw store that throws on getMessages (called before per-message loop)
      const failingRawStore: IRawMessageStore = {
        async getMessages() {
          throw new Error('DB read failed');
        },
      };

      const transformer = new TranscriptTransformer(failingRawStore, transcriptStore, metadataStore);

      await expect(transformer.ensureTransformed(SESSION_ID, PROVIDER)).rejects.toThrow(
        'DB read failed',
      );

      const status = metadataStore.getStatus(SESSION_ID);
      expect(status.transformStatus).toBe('error');
    });
  });
});
