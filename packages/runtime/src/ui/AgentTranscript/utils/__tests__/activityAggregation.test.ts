// @vitest-environment node
/**
 * Pure aggregation tests for the compact activity stream.
 * These cover grouping, labelling, real diff stats, error surfacing,
 * determinism across reloads, and large-event-count behaviour.
 */

import { describe, expect, it } from 'vitest';
import type { TranscriptViewMessage } from '../../../../ai/server/transcript/TranscriptProjector';
import { computeActivityRows, computeEditLineStats } from '../activityAggregation';

let seq = 0;

function toolMessage(
  toolName: string,
  args: Record<string, unknown>,
  overrides: Partial<{
    status: 'running' | 'completed' | 'error';
    isError?: boolean;
    result?: string;
    durationMs?: number;
    targetFilePath?: string | null;
    toolDisplayName?: string;
    fileDiffs?: TranscriptViewMessage['toolCall'] extends infer T ? (T extends { fileDiffs?: infer F } ? F : never) : never;
  }> = {},
): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'tool_call',
    subagentId: null,
    toolCall: {
      toolName,
      toolDisplayName: overrides.toolDisplayName ?? toolName,
      status: overrides.status ?? 'completed',
      description: null,
      arguments: args,
      targetFilePath: overrides.targetFilePath !== undefined
        ? overrides.targetFilePath
        : (typeof args.file_path === 'string' ? args.file_path : null),
      mcpServer: null,
      mcpTool: null,
      providerToolCallId: `tc-${seq}`,
      progress: [],
      result: overrides.result,
      isError: overrides.isError,
      durationMs: overrides.durationMs,
      fileDiffs: overrides.fileDiffs,
    },
  };
}

function assistantMessage(text: string): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'assistant_message',
    text,
    subagentId: null,
  };
}

function subagentMessage(agentId: string): TranscriptViewMessage {
  seq += 1;
  return {
    id: seq,
    sequence: seq,
    createdAt: new Date(1_784_000_000_000 + seq * 1000),
    type: 'subagent',
    subagent: {
      subagentId: agentId,
      agentType: 'worker',
      description: `task ${agentId}`,
      status: 'running',
      childEvents: [],
    } as never,
    subagentId: agentId,
  };
}

const cardsOf = (rows: ReturnType<typeof computeActivityRows>) =>
  rows.filter(r => r.kind === 'card');

describe('activityAggregation: grouping', () => {
  it('groups three shell commands into one "Ran 3 shell commands" group', () => {
    const entries = [
      toolMessage('Bash', { command: 'pytest -q' }),
      toolMessage('Bash', { command: 'pytest tests/test_train.py' }),
      toolMessage('Bash', { command: 'python train.py --epochs 2' }),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect(row.kind).toBe('group');
    if (row.kind !== 'group') throw new Error('unreachable');
    expect(row.group.label).toBe('Ran 3 shell commands');
    expect(row.group.preview).toBe('pytest -q');
    expect(row.group.isRunning).toBe(false);
    expect(row.group.hasError).toBe(false);
    expect(row.group.entries).toHaveLength(3);
  });

  it('shows a running shell command as "Running shell command"', () => {
    const entries = [toolMessage('Bash', { command: 'sleep 30' }, { status: 'running' })]
      .map((message, index) => ({ message, index }));
    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(1);
    if (rows[0].kind !== 'group') throw new Error('expected group');
    expect(rows[0].group.label).toBe('Running shell command');
    expect(rows[0].group.isRunning).toBe(true);
  });

  it('groups multiple file reads into "Read N files"', () => {
    const entries = [
      toolMessage('Read', { file_path: '/repo/a.py' }),
      toolMessage('Read', { file_path: '/repo/b.py' }),
      toolMessage('Read', { file_path: '/repo/c.py' }),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(1);
    if (rows[0].kind !== 'group') throw new Error('expected group');
    expect(rows[0].group.label).toBe('Read 3 files');
    expect(rows[0].group.preview).toBe('a.py');
  });

  it('groups multiple file edits into "Edited N files" with summed diff stats', () => {
    const entries = [
      // +3 −2
      toolMessage('Edit', { file_path: '/repo/train.py', old_string: 'a\nb', new_string: 'a\nb\nc' }),
      // +2 −1
      toolMessage('Edit', { file_path: '/repo/config.py', old_string: 'x', new_string: 'x\ny' }),
      // +4 −0 (write)
      toolMessage('Write', { file_path: '/repo/new.py', content: '1\n2\n3\n4' }),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(1);
    if (rows[0].kind !== 'group') throw new Error('expected group');
    expect(rows[0].group.label).toBe('Edited 3 files');
    expect(rows[0].group.added).toBe(9);
    expect(rows[0].group.removed).toBe(3);
  });

  it('labels a single edit after the file name', () => {
    const entries = [
      toolMessage('Edit', { file_path: '/repo/train.py', old_string: 'a', new_string: 'a\nb' }),
    ].map((message, index) => ({ message, index }));
    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(1);
    if (rows[0].kind !== 'group') throw new Error('expected group');
    expect(rows[0].group.label).toBe('Edited train.py');
  });

  it('keeps different tool categories in separate groups, in temporal order', () => {
    const entries = [
      toolMessage('Read', { file_path: '/repo/a.py' }),
      toolMessage('Read', { file_path: '/repo/b.py' }),
      toolMessage('Bash', { command: 'pytest -q' }),
      toolMessage('Bash', { command: 'pytest -q --lf' }),
      toolMessage('Edit', { file_path: '/repo/train.py', old_string: 'a', new_string: 'b' }),
      toolMessage('Edit', { file_path: '/repo/c.py', old_string: 'a', new_string: 'b' }),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows.map(r => (r.kind === 'group' ? r.group.label : 'card'))).toEqual([
      'Read 2 files',
      'Ran 2 shell commands',
      'Edited 2 files',
    ]);
  });

  it('never groups interactive widget tools or subagents (parallel tasks stay separate)', () => {
    const entries = [
      toolMessage('Bash', { command: 'pytest -q' }),
      toolMessage('ToolPermission', { tool_name: 'Bash' }),
      toolMessage('Bash', { command: 'pytest tests/' }),
      subagentMessage('agent-1'),
      subagentMessage('agent-2'),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(5);
    expect(rows.map(r => (r.kind === 'group' ? 'group' : 'card'))).toEqual([
      'group', 'card', 'group', 'card', 'card',
    ]);
    // The two background tasks remain their own entries.
    const cards = cardsOf(rows);
    expect(cards).toHaveLength(3);
  });

  it('surfaces failed commands on the group row', () => {
    const entries = [
      toolMessage('Bash', { command: 'ok' }, { result: 'done' }),
      toolMessage('Bash', { command: 'boom' }, { isError: true, result: 'exit 1' }),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows).toHaveLength(1);
    if (rows[0].kind !== 'group') throw new Error('expected group');
    expect(rows[0].group.hasError).toBe(true);
    expect(rows[0].group.errorCount).toBe(1);
    expect(rows[0].group.label).toBe('Ran 2 shell commands');
  });

  it('preserves the original temporal order of groups and cards', () => {
    const entries = [
      toolMessage('Read', { file_path: '/repo/a.py' }),
      toolMessage('Bash', { command: 'ls' }),
      toolMessage('Read', { file_path: '/repo/b.py' }),
    ].map((message, index) => ({ message, index }));

    const rows = computeActivityRows(entries);
    expect(rows.map(r => (r.kind === 'group' ? r.group.label : 'card'))).toEqual([
      'Read 1 file',
      'Ran 1 shell command',
      'Read 1 file',
    ]);
  });
});

describe('activityAggregation: diff stats come from real data only', () => {
  it('counts +/− lines from edit arguments', () => {
    const message = toolMessage('Edit', {
      file_path: '/repo/train.py',
      old_string: 'line1\nline2\nline3',
      new_string: 'line1\nline2\nnew1\nnew2\nnew3',
    });
    expect(computeEditLineStats(message)).toEqual({ added: 5, removed: 3 });
  });

  it('prefers worker-recorded fileDiffs over raw argument counting', () => {
    const message = toolMessage('Edit', {
      file_path: '/repo/train.py',
      old_string: 'a',
      new_string: 'a\nb\nc',
    }, {
      fileDiffs: [{
        filePath: '/repo/train.py',
        operation: 'edit',
        diffs: [],
        linesAdded: 2,
        linesRemoved: 1,
      }],
    });
    expect(computeEditLineStats(message)).toEqual({ added: 2, removed: 1 });
  });

  it('returns undefined (no invented stats) when no trustworthy data exists', () => {
    const message = toolMessage('Edit', { file_path: '/repo/train.py', note: 'lazy diff not loaded' });
    expect(computeEditLineStats(message)).toBeUndefined();

    const rows = computeActivityRows([
      { message, index: 0 },
    ]);
    if (rows[0].kind !== 'group') throw new Error('expected group');
    expect(rows[0].group.added).toBeUndefined();
    expect(rows[0].group.removed).toBeUndefined();
  });

  it('counts codex file_change replacements from real old/new text', () => {
    const message = toolMessage('file_change', {
      replacements: [
        { op: 'update', oldText: 'a\nb', newText: 'a\nb\nc' },
        { op: 'delete', oldText: 'x\ny' },
      ],
    });
    expect(computeEditLineStats(message)).toEqual({ added: 3, removed: 4 });
  });
});

describe('activityAggregation: reload determinism and scale', () => {
  function buildRun() {
    return [
      toolMessage('Bash', { command: 'pytest -q' }),
      toolMessage('Bash', { command: 'pytest -q --lf' }),
      toolMessage('Read', { file_path: '/repo/a.py' }),
      toolMessage('Edit', { file_path: '/repo/train.py', old_string: 'a\nb', new_string: 'a\nb\nc' }),
      assistantMessage('Fortschritt: alles erledigt'),
      toolMessage('Bash', { command: 'python train.py' }),
    ];
  }

  it('produces the same grouping when the same session is reloaded', () => {
    // Simulate two reloads of the same canonical events: fresh arrays,
    // same content. Group ids use indices into the message array, so the
    // grouping is reproducible by construction.
    const runA = buildRun();
    const runB = buildRun();

    const rowsA = computeActivityRows(runA.map((message, index) => ({ message, index })));
    const rowsB = computeActivityRows(runB.map((message, index) => ({ message, index })));

    const shape = (rows: typeof rowsA) => rows.map(r =>
      r.kind === 'group'
        ? { kind: 'group', id: r.group.id, label: r.group.label, added: r.group.added, removed: r.group.removed, entries: r.group.entries.length }
        : { kind: 'card', index: r.entry.index }
    );
    expect(shape(rowsB)).toEqual(shape(rowsA));
  });

  it('handles assistant-message boundaries: tools group within a run only', () => {
    // computeActivityRows is applied per tool run by the row renderer; the
    // assistant message in between is not part of the entries list. Verify
    // that a single run containing everything still orders correctly.
    const run = buildRun();
    const toolOnly = run.filter(m => m.type === 'tool_call');
    const rows = computeActivityRows(toolOnly.map((message, index) => ({ message, index })));
    // The assistant message does not break grouping in this pure function;
    // run splitting happens upstream. We only assert the labels here.
    expect(rows.map(r => (r.kind === 'group' ? r.group.label : 'card'))).toEqual([
      'Ran 2 shell commands',
      'Read 1 file',
      'Edited train.py',
      'Ran 1 shell command',
    ]);
  });

  it('stays fast with hundreds of tool events', () => {
    const messages: TranscriptViewMessage[] = [];
    for (let i = 0; i < 1000; i++) {
      messages.push(
        i % 3 === 0
          ? toolMessage('Bash', { command: `cmd-${i}` })
          : toolMessage('Read', { file_path: `/repo/f${i}.py` }),
      );
    }
    const entries = messages.map((message, index) => ({ message, index }));
    const start = Date.now();
    const rows = computeActivityRows(entries);
    const elapsed = Date.now() - start;
    // Pattern B,R,R repeated: 334 shell groups of 1 + 333 read groups of 2.
    expect(rows).toHaveLength(667);
    expect(elapsed).toBeLessThan(1000);
  });
});
