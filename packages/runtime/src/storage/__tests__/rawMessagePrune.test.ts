// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  classifyPrunableRawMessage,
  PRUNE_REASON_SUPERSESSION_PROOF,
  type PruneReason,
} from '../rawMessagePrune';
import {
  isTransientClaudeCodeFrame,
  CODEX_APP_SERVER_STATUS_EVENT_TYPES,
  CODEX_APP_SERVER_SUPERSEDED_DELTA_METHODS,
  CODEX_APP_SERVER_TRANSIENT_EVENT_TYPES,
} from '../nonRenderingFrames';
import { AlranCodeRawParser } from '../../ai/server/transcript/parsers/AlranCodeRawParser';
import type { ParseContext } from '../../ai/server/transcript/parsers/IRawMessageParser';
import type { RawMessage } from '../../ai/server/transcript/TranscriptTransformer';
import { shouldSyncMessageForSessionRoom } from '../../sync/syncContentTruncator';
import {
  mapAlranCodeAcpSessionUpdate,
  readAlranCodeACPUpdateEnvelope,
} from '../../ai/server/protocols/headless/AlranCodeRecordMapper';

const json = (o: unknown) => JSON.stringify(o);

const acpUpdate = (update: Record<string, unknown>) => ({
  jsonrpc: '2.0',
  method: 'session/update',
  params: { sessionId: 's', update },
});

describe('classifyPrunableRawMessage', () => {
  // The coupling test the prune lane's safety argument rests on: every shape it
  // may propose is run through the REAL parser, so teaching the parser to
  // render one of them turns this red in the same commit.
  it('prunes only Alran Code frames the real parser renders as nothing', async () => {
    const outputRow = (record: unknown) => ({ direction: 'output', content: json(record) }) as RawMessage;
    const context = { hasToolCall: () => false, findByProviderToolCallId: async () => null } as unknown as ParseContext;
    const decoded = (record: Record<string, unknown>) =>
      mapAlranCodeAcpSessionUpdate(readAlranCodeACPUpdateEnvelope(record)!, '').map((event) => event.type);

    // Last column: what the mapper decodes the frame into, so a misspelled
    // fixture cannot make "renders nothing" vacuous.
    const nonRendering: Array<[Record<string, unknown>, PruneReason | null, string[]]> = [
      [acpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'partial' } }), 'alranCodeTextDelta', ['text']],
      // Renders nothing, and is still never proposed: no other row stores the
      // agent's reasoning.
      [acpUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'partial' } }), null, ['reasoning']],
    ];

    for (const [record, reason, decodesTo] of nonRendering) {
      expect(decoded(record)).toEqual(decodesTo);
      expect(await new AlranCodeRawParser().parseMessage(outputRow(record), context)).toEqual([]);
      expect(classifyPrunableRawMessage(json(record), 'alran-code')).toBe(reason);
      if (reason !== null) expect(PRUNE_REASON_SUPERSESSION_PROOF.get(reason)).toBe('headlessTurnFinal');
    }

    const rendered = [
      { type: 'item.completed', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] } },
      acpUpdate({ sessionUpdate: 'tool_call_update', toolCallId: 'c', name: 'bash', status: 'completed', rawInput: { command: 'ls' }, rawOutput: {} }),
    ];
    for (const record of rendered) {
      expect(await new AlranCodeRawParser().parseMessage(outputRow(record), context)).not.toEqual([]);
      expect(classifyPrunableRawMessage(json(record), 'alran-code')).toBeNull();
    }
  });

  it('keeps everything it does not positively recognize', () => {
    const chunk = json(acpUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }));
    expect(classifyPrunableRawMessage(chunk, 'claude-code')).toBeNull();
    expect(classifyPrunableRawMessage(chunk, 'alran-code-legacy')).toBeNull();
    expect(classifyPrunableRawMessage('not json "sessionUpdate":"agent_message_chunk"', 'alran-code')).toBeNull();
    expect(classifyPrunableRawMessage('', 'alran-code')).toBeNull();
    expect(classifyPrunableRawMessage(json(acpUpdate({ sessionUpdate: 'usage_update', used: 1 })), 'alran-code')).toBeNull();
  });
});

describe('nonRenderingFrames is the single source of truth', () => {
  // These two gates kept private copies of the same set and drifted:
  // `thinking_tokens` was filtered on the wire and persisted to disk for months,
  // and `task_updated` was the reverse. Now that both import the shared set,
  // pin them together so the copies cannot come back.
  it('agrees between the storage write gate and the sync wire gate', () => {
    const subtypes = [
      'thinking_tokens', 'task_updated', 'hook_started', 'hook_response',
      'task_started', 'task_progress', 'task_notification',
    ];
    for (const subtype of subtypes) {
      const frame = { type: 'system', subtype };
      const content = json(frame);
      expect(isTransientClaudeCodeFrame(frame)).toBe(true);
      expect(shouldSyncMessageForSessionRoom('claude-code', null, content)).toBe(false);
    }
  });

  // Splitting the codex methods into "delta" and "status" was for the prune
  // lane's benefit only. The wire gate asks a different question -- what to put
  // on the wire, which is not destructive -- and must keep seeing every method
  // that renders nothing, or the deltas quietly start syncing again.
  it('keeps the whole codex set on the wire gate after the delta/status split', () => {
    const methods = [
      ...CODEX_APP_SERVER_SUPERSEDED_DELTA_METHODS,
      ...CODEX_APP_SERVER_STATUS_EVENT_TYPES,
    ];
    expect(methods.length).toBe(CODEX_APP_SERVER_TRANSIENT_EVENT_TYPES.size);
    for (const method of methods) {
      expect(CODEX_APP_SERVER_TRANSIENT_EVENT_TYPES.has(method)).toBe(true);
      expect(shouldSyncMessageForSessionRoom(
        'openai-codex',
        { transport: 'app-server', eventType: method },
        json({ method }),
      )).toBe(false);
    }
  });

  it('still lets frames the transcript renders through both gates', () => {
    for (const frame of [
      { type: 'system', subtype: 'permission_denied' },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
    ]) {
      expect(isTransientClaudeCodeFrame(frame)).toBe(false);
      expect(shouldSyncMessageForSessionRoom('claude-code', null, json(frame))).toBe(true);
    }
  });
});
