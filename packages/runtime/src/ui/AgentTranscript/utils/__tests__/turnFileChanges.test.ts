// @vitest-environment node
/**
 * Per-turn file-change extraction: only real, recorded data may produce
 * entries and statistics.
 */

import { describe, expect, it } from 'vitest';
import type { TranscriptViewMessage } from '../../../../ai/server/transcript/TranscriptProjector';
import { extractTurnFileChanges, findCurrentTurnStart, sumTurnFileStats } from '../turnFileChanges';

let seq = 0;

function userMessage(text = 'go'): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq, sequence: seq, createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'user_message', text, subagentId: null,
  };
}

function assistantMessage(text = 'ok'): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq, sequence: seq, createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'assistant_message', text, subagentId: null,
  };
}

function editTool(path: string, oldString: string, newString: string): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq, sequence: seq, createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call', subagentId: null,
    toolCall: {
      toolName: 'Edit', toolDisplayName: 'Edit', status: 'completed', description: null,
      arguments: { file_path: path, old_string: oldString, new_string: newString },
      targetFilePath: path, mcpServer: null, mcpTool: null,
      providerToolCallId: `tc-${seq}`, progress: [], result: 'updated',
    },
  };
}

function writeTool(path: string, content: string): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq, sequence: seq, createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call', subagentId: null,
    toolCall: {
      toolName: 'Write', toolDisplayName: 'Write', status: 'completed', description: null,
      arguments: { file_path: path, content },
      targetFilePath: path, mcpServer: null, mcpTool: null,
      providerToolCallId: `tc-${seq}`, progress: [], result: 'written',
    },
  };
}

function bashWithFileDiffs(): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq, sequence: seq, createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call', subagentId: null,
    toolCall: {
      toolName: 'Bash', toolDisplayName: 'Bash', status: 'completed', description: null,
      arguments: { command: 'black .' },
      targetFilePath: null, mcpServer: null, mcpTool: null,
      providerToolCallId: `tc-${seq}`, progress: [], result: 'done',
      fileDiffs: [{
        filePath: '/repo/formatted.py',
        operation: 'bash',
        diffs: [{ oldString: 'x=1', newString: 'x = 1' }],
        linesAdded: 3,
        linesRemoved: 3,
      }],
    },
  };
}

describe('turnFileChanges', () => {
  it('extracts only files changed since the last user message', () => {
    const messages: TranscriptViewMessage[] = [
      userMessage('turn 1'),
      editTool('/repo/old.py', 'a', 'b'), // previous turn — must not appear
      userMessage('turn 2'),
      editTool('/repo/train.py', 'a\nb', 'a\nb\nc'), // +3 −2
      writeTool('/repo/new.py', '1\n2\n3'), // +3 −0
      bashWithFileDiffs(), // +3 −3
      assistantMessage('done'),
    ];

    expect(findCurrentTurnStart(messages)).toBe(2);
    const changes = extractTurnFileChanges(messages);
    expect(changes.map(c => c.filePath)).toEqual([
      '/repo/train.py',
      '/repo/new.py',
      '/repo/formatted.py',
    ]);
    const stats = sumTurnFileStats(changes);
    expect(stats).toEqual({ added: 9, removed: 5 });
    // diffSource is the real recorded tool arguments.
    const train = changes[0];
    expect(train.diffSource).toEqual({ file_path: '/repo/train.py', old_string: 'a\nb', new_string: 'a\nb\nc' });
  });

  it('merges repeated edits of the same file in one turn', () => {
    const messages: TranscriptViewMessage[] = [
      userMessage(),
      editTool('/repo/train.py', 'a', 'a\nb'), // +2 −1
      editTool('/repo/train.py', 'a\nb', 'a\nb\nc'), // +3 −2
    ];
    const changes = extractTurnFileChanges(messages);
    expect(changes).toHaveLength(1);
    expect(changes[0].added).toBe(5);
    expect(changes[0].removed).toBe(3);
  });

  it('returns no invented stats when the tool recorded nothing countable', () => {
    // Lazy-loaded diff: no old/new text on the arguments yet.
    seq += 1;
    const lazy: TranscriptViewMessage = {
      id: seq, sequence: seq, createdAt: new Date(1_784_000_000_000 + seq * 1000),
      type: 'tool_call', subagentId: null,
      toolCall: {
        toolName: 'Edit', toolDisplayName: 'Edit', status: 'completed', description: null,
        arguments: { file_path: '/repo/train.py' },
        targetFilePath: '/repo/train.py', mcpServer: null, mcpTool: null,
        providerToolCallId: `tc-${seq}`, progress: [], result: 'updated',
      },
    };
    const messages: TranscriptViewMessage[] = [userMessage(), lazy];
    const changes = extractTurnFileChanges(messages);
    expect(changes).toHaveLength(1);
    expect(changes[0].added).toBeNull();
    expect(changes[0].removed).toBeNull();
  });

  it('handles sessions without a user message (whole session)', () => {
    const messages: TranscriptViewMessage[] = [editTool('/repo/train.py', 'a', 'b')];
    expect(findCurrentTurnStart(messages)).toBe(-1);
    expect(extractTurnFileChanges(messages)).toHaveLength(1);
  });
});
