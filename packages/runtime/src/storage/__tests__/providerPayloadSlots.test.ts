// @vitest-environment node
/**
 * The registry's contract is coverage: if a payload location exists in a real
 * Alran Code row, there is a slot for it, and nothing the tool card renders
 * from (arguments, diff blocks, exit status) is ever offered as one.
 */
import { describe, it, expect } from 'vitest';
import { providerPayloadSlots } from '../providerPayloadSlots';

const paths = (chunk: unknown, source: string) =>
  providerPayloadSlots(chunk, source).map((s) => s.path);

/** The shape of the captured `bash` completion, trimmed. */
function bashCompletion() {
  return {
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId: 's',
      update: {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'call-bash',
        name: 'bash',
        status: 'completed',
        rawInput: { command: 'wc -l notes.txt' },
        rawOutput: {
          content: [{ type: 'text', text: '1 notes.txt\n' }],
          details: {
            execution: { status: 'succeeded', reason: 'exited', exitCode: 0 },
            processOutput: { stdout: '1 notes.txt\n', stderr: '', exitCode: 0 },
          },
        },
      },
    },
  };
}

describe('providerPayloadSlots -- Alran Code', () => {
  it('finds command output but leaves the command and its exit status alone', () => {
    expect(paths(bashCompletion(), 'alran-code')).toEqual([
      'params.update.rawOutput.content[0].text',
      'params.update.rawOutput.details.processOutput.stdout',
      'params.update.rawOutput.details.processOutput.stderr',
    ]);
  });

  it('offers an edit\'s patch but never its arguments or diff blocks', () => {
    const edit = {
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 's',
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-edit',
          status: 'completed',
          rawInput: { file_path: '/w/a.txt', old_string: 'a', new_string: 'b' },
          rawOutput: { content: [{ type: 'text', text: 'Successfully replaced 1 block(s)' }], details: { patch: '--- a\n+++ b\n', firstChangedLine: 1 } },
          content: [{ type: 'diff', path: '/w/a.txt', oldText: 'a', newText: 'b' }],
        },
      },
    };
    expect(paths(edit, 'alran-code')).toEqual([
      'params.update.rawOutput.content[0].text',
      'params.update.rawOutput.details.patch',
    ]);
  });

  it('offers an image block as its own kind of slot, so policy stays with the caller', () => {
    const chunk = bashCompletion();
    (chunk.params.update.rawOutput.content as unknown[]) = [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ];
    const slots = providerPayloadSlots(chunk, 'alran-code');
    expect(slots[0]).toMatchObject({ kind: 'toolResultImage', path: 'params.update.rawOutput.content[0]' });
  });

  it('offers nothing for a row of another source', () => {
    expect(paths(bashCompletion(), 'openai-codex')).toEqual([]);
  });
});

describe('providerPayloadSlots -- Alran envelope', () => {
  it('surfaces alran_tool_result so a policy can decline it explicitly', () => {
    // The registry reports the slot; declining is the retention pass's call,
    // because this payload may be the user's own AskUserQuestion answers.
    const chunk = { type: 'alran_tool_result', tool_use_id: 't', result: '{"answers":{}}' };
    const slots = providerPayloadSlots(chunk, 'alran-code');

    expect(slots.map((s) => s.path)).toEqual(['result']);
    expect(slots[0].kind).toBe('alranToolResult');
  });

  it('offers no slot on a alran_tool_use call', () => {
    const chunk = { type: 'alran_tool_use', id: 't', name: 'AskUserQuestion', input: { questions: [] } };
    expect(paths(chunk, 'alran-code')).toEqual([]);
  });
});

describe('slots write through to the chunk', () => {
  it('set() replaces the value in place', () => {
    const chunk = bashCompletion();
    const slot = providerPayloadSlots(chunk, 'alran-code')[1];

    expect(slot.value).toBe('1 notes.txt\n');
    slot.set('small');
    expect(chunk.params.update.rawOutput.details.processOutput.stdout).toBe('small');
    expect(slot.value).toBe('small');
  });
});
