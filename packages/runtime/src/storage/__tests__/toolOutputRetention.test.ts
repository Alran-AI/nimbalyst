// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { tombstoneRawContent } from '../toolOutputRetention';
import { rawMessagesToCanonicalEvents } from '../../ai/server/transcript/projectRawMessages';
import type { RawMessage } from '../../ai/server/transcript/TranscriptTransformer';

const DATE = '2026-05-01T12:00:00.000Z';
const BIG_OUTPUT = 'stdout line\n'.repeat(5000);

function rawMessage(partial: Partial<RawMessage> & { content: string }): RawMessage {
  return {
    id: 1,
    sessionId: 'session-1',
    source: 'alran-code',
    direction: 'output',
    createdAt: new Date(DATE),
    ...partial,
  };
}

function update(fields: Record<string, unknown>): string {
  return JSON.stringify({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId: 'mvs_1', update: fields },
  });
}

/** The captured `bash` completion shape, with `output` as its stdout. */
function bashResultRow(output: string): string {
  return update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call-bash',
    name: 'bash',
    kind: 'execute',
    status: 'completed',
    rawInput: { command: 'npm test' },
    rawOutput: {
      content: [{ type: 'text', text: output }],
      details: {
        execution: { status: 'succeeded', reason: 'exited', exitCode: 0 },
        processOutput: { stdout: output, stderr: '', exitCode: 0 },
      },
    },
  });
}

describe('tombstoneRawContent', () => {
  it('shrinks an aged Alran Code command result and keeps what the tool card renders', () => {
    const before = bashResultRow(BIG_OUTPUT);
    const after = tombstoneRawContent(before, 'alran-code', DATE);

    expect(after).not.toBeNull();
    expect(after!.length).toBeLessThan(before.length / 10);
    expect(after).toContain('Output discarded to reclaim disk');
    expect(after).toContain('2026-05-01');
    const kept = JSON.parse(after!).params.update;
    expect(kept.toolCallId).toBe('call-bash');
    expect(kept.rawInput).toEqual({ command: 'npm test' });
    expect(kept.rawOutput.details.execution.exitCode).toBe(0);
  });

  it('is idempotent -- a second pass issues no write', () => {
    const once = tombstoneRawContent(bashResultRow(BIG_OUTPUT), 'alran-code', DATE);
    expect(tombstoneRawContent(once!, 'alran-code', DATE)).toBeNull();
  });

  it('leaves a write call untouched however large, because the diff renders from it', () => {
    const bigWrite = update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-write',
      name: 'write',
      status: 'in_progress',
      rawInput: { path: '/w/plan.md', content: 'plan line\n'.repeat(10_000) },
    });
    expect(tombstoneRawContent(bigWrite, 'alran-code', DATE)).toBeNull();
  });

  it('leaves small results alone rather than paying a write to save nothing', () => {
    expect(tombstoneRawContent(bashResultRow('ok'), 'alran-code', DATE)).toBeNull();
  });

  it('refuses to guess at an unrecognized source', () => {
    expect(tombstoneRawContent(bashResultRow(BIG_OUTPUT), 'some-new-agent', DATE)).toBeNull();
  });

  it('returns null on unparseable content instead of destroying it', () => {
    expect(tombstoneRawContent('not json at all', 'alran-code', DATE)).toBeNull();
  });
});

describe('alran_tool_result is never tombstoned (P1)', () => {
  it('preserves AskUserQuestion answers verbatim', () => {
    const answers = JSON.stringify({
      answers: {
        'Should the mobile navigation show desktops as a top-level grouping?': 'Top-level grouping (Recommended)',
        'For encryption key sharing between desktop and mobile, which approach?': 'QR handoff',
      },
    });
    const row = JSON.stringify({
      type: 'alran_tool_result',
      tool_use_id: 'toolu_016LgqbUPXPPRn58kvbKenYo',
      result: answers,
    });

    expect(tombstoneRawContent(row, 'alran-code', DATE)).toBeNull();
  });

  it('declines even a large payload, because the row cannot name its tool', () => {
    const row = JSON.stringify({
      type: 'alran_tool_result',
      tool_use_id: 'toolu_02',
      result: BIG_OUTPUT,
    });
    expect(tombstoneRawContent(row, 'alran-code', DATE)).toBeNull();
  });
});

describe('transcript projection after tombstoning', () => {
  it('still produces the same event shape, with a placeholder result', async () => {
    // Runs the REAL parser pipeline: if a tombstone stopped parsing as a tool
    // result, the tool card would vanish from the transcript rather than show
    // a discarded body.
    const call = update({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'call-bash',
      name: 'bash',
      status: 'in_progress',
      rawInput: { command: 'npm test' },
    });
    const original: RawMessage[] = [
      rawMessage({ id: 1, content: call }),
      rawMessage({ id: 2, content: bashResultRow(BIG_OUTPUT) }),
    ];
    const tombstoned: RawMessage[] = [
      rawMessage({ id: 1, content: call }),
      rawMessage({ id: 2, content: tombstoneRawContent(bashResultRow(BIG_OUTPUT), 'alran-code', DATE)! }),
    ];

    const before = await rawMessagesToCanonicalEvents(original, 'alran-code');
    const after = await rawMessagesToCanonicalEvents(tombstoned, 'alran-code');

    expect(before.length).toBeGreaterThan(0);
    expect(after.map((e) => e.eventType)).toEqual(before.map((e) => e.eventType));

    const beforeJson = JSON.stringify(before);
    const afterJson = JSON.stringify(after);
    expect(beforeJson).toContain('stdout line');
    expect(afterJson).not.toContain('stdout line');
    expect(afterJson).toContain('Output discarded to reclaim disk');
    // The tool name must survive so the card still says what ran.
    expect(afterJson).toContain('Bash');
  });
});
