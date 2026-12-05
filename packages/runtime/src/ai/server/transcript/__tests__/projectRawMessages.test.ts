/**
 * Integration tests for projectRawMessagesToViewMessages -- the client-side
 * transcript projection used by mobile (iOS/Android) transcript bundles.
 *
 * Verifies that raw messages end up as properly projected TranscriptViewMessages
 * for both Claude Code and Codex providers, matching desktop rendering.
 */

import { describe, it, expect } from 'vitest';
import {
  projectRawMessagesToViewMessages,
  rawMessagesToCanonicalEvents,
} from '../projectRawMessages';
import type { RawMessage } from '../TranscriptTransformer';

const SESSION_ID = 'test-session';

function raw(overrides: Partial<RawMessage>): RawMessage {
  return {
    id: 1,
    sessionId: SESSION_ID,
    source: 'alran-code',
    direction: 'output',
    content: '',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    ...overrides,
  };
}

describe('projectRawMessagesToViewMessages', () => {
  it('returns empty array for no messages', async () => {
    const vms = await projectRawMessagesToViewMessages([], 'alran-code');
    expect(vms).toEqual([]);
  });

  describe('Alran Code', () => {
    it('projects a prompt, a completed tool call and the turn-final reply', async () => {
      const update = (id: number, fields: Record<string, unknown>) => raw({
        id,
        content: JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'mvs_1', update: fields } }),
      });
      const messages: RawMessage[] = [
        raw({ id: 1, direction: 'input', content: 'Count the lines' }),
        update(2, { sessionUpdate: 'tool_call', toolCallId: 'call-1', name: 'bash', kind: 'execute' }),
        update(3, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', name: 'bash', status: 'in_progress', rawInput: { command: 'wc -l notes.txt' } }),
        update(4, { sessionUpdate: 'tool_call_update', toolCallId: 'call-1', name: 'bash', status: 'completed', rawInput: { command: 'wc -l notes.txt' }, rawOutput: { content: [{ type: 'text', text: '1 notes.txt' }] } }),
        update(5, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'One line.' } }),
        raw({ id: 6, content: JSON.stringify({ type: 'item.completed', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'One line.' }] } }) }),
      ];

      const vms = await projectRawMessagesToViewMessages(messages, 'alran-code');

      expect(vms.map((vm) => vm.type)).toEqual(['user_message', 'tool_call', 'assistant_message']);
      expect(vms[0]).toMatchObject({ text: 'Count the lines' });
      expect(vms[1].toolCall).toMatchObject({ toolName: 'Bash', status: 'completed' });
      expect(vms[2]).toMatchObject({ text: 'One line.' });
    });
  });

  it('carries prompt provenance from the raw row onto user messages', async () => {
    const input = (id: number, metadata?: Record<string, unknown>) => raw({
      id, direction: 'input', content: JSON.stringify({ prompt: `p${id}` }), metadata,
    });
    const vms = await projectRawMessagesToViewMessages([
      input(1, { promptProvenance: { actor: 'human', origin: 'composer' } }),
      input(2, { promptProvenance: { actor: 'agent', origin: 'session-orchestration' } }),
      input(3, { promptOrigin: 'interactive-question' }),
      input(4),
    ], 'alran-code');
    expect(vms.map(vm => [vm.promptActor, vm.promptOrigin])).toEqual([
      ['human', undefined],
      ['agent', undefined],
      [undefined, 'interactive-question'],
      [undefined, undefined],
    ]);
  });

  it('rawMessagesToCanonicalEvents assigns sequential ids and sequences', async () => {
    const messages: RawMessage[] = [
      raw({ id: 1, direction: 'input', content: JSON.stringify({ prompt: 'first' }) }),
      raw({ id: 2, direction: 'input', content: JSON.stringify({ prompt: 'second' }) }),
    ];

    const events = await rawMessagesToCanonicalEvents(messages, 'alran-code');

    expect(events).toHaveLength(2);
    expect(events[0].id).toBe(1);
    expect(events[1].id).toBe(2);
    expect(events[0].sequence).toBeLessThan(events[1].sequence);
  });

});
