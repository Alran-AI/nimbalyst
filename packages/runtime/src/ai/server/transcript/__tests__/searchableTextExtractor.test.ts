// @vitest-environment node
/**
 * Tests for searchableTextExtractor -- verifies that the per-row classifier
 * produces the same searchable text and kind the canonical parsers would
 * have for the equivalent row, so FTS on the raw table preserves search
 * behavior.
 */

import { describe, it, expect } from 'vitest';
import { extractSearchable } from '../searchableTextExtractor';

describe('searchableTextExtractor', () => {
  describe('hidden rows', () => {
    it('always returns meta + null for hidden rows', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: JSON.stringify({ prompt: 'hi' }),
        hidden: true,
      });
      expect(r).toEqual({ searchableText: null, messageKind: 'meta' });
    });
  });

  describe('Alran Code input', () => {
    it('extracts user prompt from { prompt }', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: JSON.stringify({ prompt: 'Hello world' }),
      });
      expect(r).toEqual({ searchableText: 'Hello world', messageKind: 'user' });
    });

    it('classifies [System: prompts as system with no searchable text', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: JSON.stringify({ prompt: '[System: status update]' }),
      });
      expect(r).toEqual({ searchableText: null, messageKind: 'system' });
    });

    it('classifies SYSTEM_REMINDER content as system', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: JSON.stringify({ prompt: '<SYSTEM_REMINDER>do X</SYSTEM_REMINDER>' }),
      });
      expect(r).toEqual({ searchableText: null, messageKind: 'system' });
    });

    it('classifies wakeup_resume prompts as system', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: JSON.stringify({ prompt: 'continue' }),
        metadata: { promptOrigin: 'wakeup_resume' },
      });
      expect(r).toEqual({ searchableText: null, messageKind: 'system' });
    });

    it('classifies tool_result blocks as tool', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: JSON.stringify({
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'ok' }] },
        }),
      });
      expect(r).toEqual({ searchableText: null, messageKind: 'tool' });
    });

    it('falls back to user for plain-text input', () => {
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'input',
        content: 'not json',
      });
      expect(r).toEqual({ searchableText: 'not json', messageKind: 'user' });
    });
  });

  describe('Alran Code output', () => {
    const update = (fields: Record<string, unknown>) => JSON.stringify({
      jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'mvs_1', update: fields },
    });
    const out = (content: string) => extractSearchable({ source: 'alran-code', direction: 'output', content });

    it('indexes the turn-final reply as assistant text', () => {
      const reply = JSON.stringify({
        type: 'item.completed',
        item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Done.' }] },
      });
      expect(out(reply)).toEqual({ searchableText: 'Done.', messageKind: 'assistant' });
    });

    it('files tool frames and host prompt rows under tool, without indexing their bodies', () => {
      expect(out(update({ sessionUpdate: 'tool_call', toolCallId: 'c', name: 'bash' }))).toEqual({ searchableText: null, messageKind: 'tool' });
      expect(out(update({ sessionUpdate: 'tool_call_update', toolCallId: 'c', status: 'completed', rawOutput: { content: [{ type: 'text', text: 'secret file body' }] } })))
        .toEqual({ searchableText: null, messageKind: 'tool' });
      expect(out(JSON.stringify({ type: 'alran_tool_use', id: 't', name: 'AskUserQuestion', input: {} })).messageKind).toBe('tool');
      expect(out(JSON.stringify({ type: 'alran_tool_result', tool_use_id: 't', result: 'Yes' })).messageKind).toBe('tool');
    });

    it('keeps streamed chunks and other updates as meta, since the reply row carries the text', () => {
      expect(out(update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Do' } }))).toEqual({ searchableText: null, messageKind: 'meta' });
      expect(out(update({ sessionUpdate: 'usage_update', used: 1, size: 2 })).messageKind).toBe('meta');
      expect(out(JSON.stringify({ type: 'session/prompt_result', response: { stopReason: 'end_turn' } })).messageKind).toBe('meta');
    });

    it('indexes an error row as system text and a plain-text row as assistant text', () => {
      expect(out(JSON.stringify({ type: 'error', error: 'stream disconnected' }))).toEqual({ searchableText: 'stream disconnected', messageKind: 'system' });
      expect(out('plain reply')).toEqual({ searchableText: 'plain reply', messageKind: 'assistant' });
    });
  });

  describe('other sources', () => {
    it('treats output content as assistant text by default', () => {
      const r = extractSearchable({ source: 'openai-realtime', direction: 'output', content: 'plain text reply' });
      expect(r).toEqual({ searchableText: 'plain text reply', messageKind: 'assistant' });
    });

    it('treats input content as user prompt by default', () => {
      const r = extractSearchable({ source: 'openai-realtime', direction: 'input', content: 'ask me anything' });
      expect(r).toEqual({ searchableText: 'ask me anything', messageKind: 'user' });
    });
  });

  describe('size cap', () => {
    it('truncates extremely long searchable text', () => {
      const big = 'a'.repeat(600_000);
      const r = extractSearchable({
        source: 'alran-code',
        direction: 'output',
        content: JSON.stringify({ type: 'item.completed', item: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: big }] } }),
      });
      expect(r.messageKind).toBe('assistant');
      expect(r.searchableText?.length).toBe(500_000);
    });
  });
});
