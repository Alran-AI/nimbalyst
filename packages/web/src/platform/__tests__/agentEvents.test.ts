// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { applyEvent, deriveToolName, emptyTranscript, liveTurnId, withUserPrompt, type TranscriptState } from '../agentEvents';
import type { AgentSessionEvent } from '../agentSessions';
import { unifiedDiff } from '../diff';

let seq = 0;
function ev(type: string, payload: Record<string, unknown>, extra: Partial<AgentSessionEvent> = {}): AgentSessionEvent {
  seq += 1;
  return { event_id: String(seq), seq, type, payload, turn_id: 't1', ...extra };
}

function run(events: AgentSessionEvent[], start: TranscriptState = emptyTranscript()): TranscriptState {
  return events.reduce(applyEvent, start);
}

describe('agent events -> transcript (what the Platform adapter records today)', () => {
  it('renders tool cards, plan count, usage and a turn summary that says the text is missing', () => {
    const state = run([
      ev('acp.tool_call', { tool_call_id: 'c1', name: 'README.md', kind: 'read' }),
      ev('acp.tool_call_update', { tool_call_id: 'c1', status: 'in_progress' }),
      ev('acp.plan', { entries: 3 }),
      ev('acp.usage', { used: 1200, size: 400000 }),
      ev('acp.tool_call_update', { tool_call_id: 'c1', status: 'completed' }),
      ev('acp.turn_output', { message_chars: 42, thought_chars: 0, chunks: 3 }),
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(['tool', 'plan', 'turn-summary']);
    const tool = state.items[0];
    // `kind: read` wins over the title; the desktop client turned `README.md` into `mcp__README__md`.
    expect(tool).toMatchObject({ kind: 'tool', name: 'Read', title: 'README.md', status: 'completed' });
    expect(state.items[1]).toMatchObject({ count: 3, entries: [] });
    expect(state.usage).toMatchObject({ used: 1200, size: 400000 });
    expect(state.items[2]).toMatchObject({ messageChars: 42, contentAvailable: false });
  });

  it('keeps a tool card running on pending/in_progress updates', () => {
    const state = run([ev('acp.tool_call', { toolCallId: 'c2', kind: 'edit', title: 'Edit a.ts' }), ev('acp.tool_call_update', { toolCallId: 'c2', status: 'in_progress' })]);
    expect(state.items[0]).toMatchObject({ status: 'in_progress' });
  });
});

describe('agent events -> transcript (content-bearing ACP updates, ottili-platform#120)', () => {
  it('streams assistant text and thoughts per turn, with diffs, outputs and locations on tools', () => {
    const state = run([
      ev('acp.agent_thought_chunk', { content: { type: 'text', text: 'Thinking ' } }),
      ev('acp.agent_thought_chunk', { content: { type: 'text', text: 'more' } }),
      ev('acp.agent_message_chunk', { content: { type: 'text', text: 'Hello' } }),
      ev('acp.agent_message_chunk', { content: { type: 'text', text: ' world' } }),
      ev('acp.tool_call', { toolCallId: 'c3', title: 'docs.search', kind: 'other', rawInput: { server: 'docs', tool: 'search', arguments: { q: 'x' } }, locations: [{ path: '/w/a.md' }] }),
      ev('acp.tool_call_update', { toolCallId: 'c3', status: 'completed', rawOutput: { hits: 1 }, content: [{ type: 'diff', path: '/w/a.md', oldText: 'a', newText: 'b' }, { type: 'content', content: { type: 'text', text: 'done' } }] }),
      ev('acp.plan', { entries: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'pending' }] }),
      ev('acp.usage_update', { used: 10, size: 20, cost: { amount: 0.02, currency: 'EUR' } }),
      ev('acp.request_permission', { toolCall: { toolCallId: 'c4', title: 'Run tests' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }),
      ev('acp.turn_output', { message_chars: 11 }),
    ]);
    expect(state.items.map((i) => i.kind)).toEqual(['thought', 'assistant', 'tool', 'plan', 'permission', 'turn-summary']);
    expect(state.items[0]).toMatchObject({ text: 'Thinking more' });
    expect(state.items[1]).toMatchObject({ text: 'Hello world' });
    expect(state.items[2]).toMatchObject({
      name: 'mcp__docs__search',
      status: 'completed',
      output: { hits: 1 },
      text: 'done',
      diffs: [{ path: '/w/a.md', oldText: 'a', newText: 'b' }],
      locations: ['/w/a.md'],
    });
    expect(state.items[3]).toMatchObject({ entries: [{ content: 'Step 1', status: 'completed' }, { content: 'Step 2', status: 'pending' }] });
    expect(state.usage.cost).toEqual({ amount: 0.02, currency: 'EUR' });
    expect(state.items[4]).toMatchObject({ toolCallId: 'c4', title: 'Run tests', options: [{ optionId: 'allow' }] });
    expect(state.items[5]).toMatchObject({ contentAvailable: true });
  });

  it('starts a new assistant message for a new turn and accepts the SSE `agent.` prefix', () => {
    const state = run([
      ev('agent.acp.agent_message_chunk', { content: { type: 'text', text: 'one' } }, { turn_id: 'a' }),
      ev('acp.agent_message_chunk', { content: { type: 'text', text: 'two' } }, { turn_id: 'b' }),
    ]);
    expect(state.items.map((i) => (i.kind === 'assistant' ? i.text : ''))).toEqual(['one', 'two']);
  });
});

describe('agent events -> transcript (ordering and robustness)', () => {
  it('ignores duplicates and replays, and counts unknown types', () => {
    const first = ev('acp.agent_message_chunk', { content: { type: 'text', text: 'x' } });
    let state = applyEvent(emptyTranscript(), first);
    expect(applyEvent(state, first)).toBe(state);
    state = applyEvent(state, ev('acp.agent_message_chunk', { content: { type: 'text', text: 'old' } }, { replay: true }));
    state = applyEvent(state, ev('something.new', {}));
    expect(state.items).toHaveLength(1);
    expect(state.unknownEvents).toEqual({ 'something.new': 1 });
  });

  it('does not mutate the previous state', () => {
    const before = run([ev('acp.tool_call', { toolCallId: 'k', kind: 'read' })]);
    const snapshot = JSON.stringify(before);
    applyEvent(before, ev('acp.tool_call_update', { toolCallId: 'k', status: 'failed' }));
    expect(JSON.stringify(before)).toBe(snapshot);
  });

  it('shows the user prompt immediately', () => {
    expect(withUserPrompt(emptyTranscript(), 't9', 'hi').items[0]).toMatchObject({ kind: 'user', text: 'hi', turnId: 't9' });
  });
});

describe('agent events -> transcript (local runtime: prompts, permissions, lifecycle)', () => {
  it('replaces the optimistic prompt with the one the runtime recorded, and keeps history prompts on reload', () => {
    const shown = withUserPrompt(emptyTranscript(), 't9', 'draft text');
    const live = run([ev('acp.user_message_chunk', { content: { type: 'text', text: 'draft text' } }, { turn_id: 't9' })], shown);
    expect(live.items.filter((i) => i.kind === 'user')).toHaveLength(1);
    const reloaded = run([ev('acp.user_message_chunk', { content: { type: 'text', text: 'from history' } }, { turn_id: 't8' })]);
    expect(reloaded.items[0]).toMatchObject({ kind: 'user', text: 'from history' });
  });

  it('carries the request id of a permission request and marks it answered by the decision event', () => {
    const asked = run([
      ev('acp.request_permission', { requestId: 'r1', toolCall: { toolCallId: 'c1', title: 'rm -rf build' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }),
    ]);
    expect(asked.items[0]).toMatchObject({ kind: 'permission', requestId: 'r1', decision: null });
    const answered = run([ev('acp.permission_decision', { requestId: 'r1', outcome: 'selected', optionId: 'allow' })], asked);
    expect(answered.items[0]).toMatchObject({ decision: { outcome: 'selected', optionId: 'allow' } });
  });

  it('tracks turn lifecycle from the session events without rendering it, and shows runtime errors', () => {
    const state = run([
      ev('alran.session.state_changed.v1', { to: 'warming' }, { turn_id: null }),
      ev('alran.session.turn.queued.v1', {}, { turn_id: 'tA' }),
      ev('alran.session.turn.started.v1', {}, { turn_id: 'tA' }),
    ]);
    expect(state.items).toHaveLength(0);
    expect(state.unknownEvents).toEqual({});
    expect(liveTurnId(state)).toBe('tA');
    const done = run([ev('acp.error', { message: 'upstream 401' }, { turn_id: 'tA' }), ev('alran.session.turn.failed.v1', {}, { turn_id: 'tA' })], state);
    expect(liveTurnId(done)).toBeNull();
    expect(done.items[0]).toMatchObject({ kind: 'error', message: 'upstream 401' });
  });
});

describe('deriveToolName', () => {
  it('never parses a title into an MCP name', () => {
    expect(deriveToolName({ title: 'package.json' })).toBe('package.json');
    expect(deriveToolName({ title: 'x', kind: 'execute' })).toBe('Bash');
    expect(deriveToolName({ rawInput: { server: 's', tool: 't' }, kind: 'read' })).toBe('mcp__s__t');
    expect(deriveToolName({})).toBe('Tool');
  });
});

describe('unifiedDiff', () => {
  it('marks removed and added lines', () => {
    expect(unifiedDiff('a\nb\nc', 'a\nB\nc')).toBe('  a\n- b\n+ B\n  c');
  });
});
