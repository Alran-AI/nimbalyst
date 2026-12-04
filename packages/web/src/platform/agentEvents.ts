/**
 * Session events -> the transcript the page renders.
 *
 * Two vocabularies are read:
 *  1. What the Platform's ACP adapter records today (services/agent-runtime/adapter/src/events.mjs):
 *     `acp.tool_call {tool_call_id, name, kind}`, `acp.tool_call_update {tool_call_id, status}`,
 *     `acp.plan {entries: <count>}`, `acp.usage {used, size}` and once per turn
 *     `acp.turn_output {message_chars, thought_chars, chunks, message_digest}`. The adapter
 *     deliberately records no message text, so the answer itself cannot be shown yet.
 *  2. The content-bearing ACP `session/update` variants as the client needs them, one event per
 *     update with type `acp.<sessionUpdate>` and the update as payload: `acp.agent_message_chunk`,
 *     `acp.agent_thought_chunk`, `acp.user_message_chunk`, `acp.tool_call` / `acp.tool_call_update`
 *     with `rawInput`, `content` (incl. `diff`), `rawOutput`, `locations`, `acp.plan` with
 *     `entries[]`, `acp.usage_update` with `cost`, and `acp.request_permission`.
 *     Requested in Ottili-ONE/ottili-platform#120 (agent events carry no transcript content).
 *
 * Unknown types are kept in `unknownEvents` (counted, not rendered) so a new backend type is visible
 * in diagnostics instead of silently dropped.
 */
import type { AgentSessionEvent } from './agentSessions';

export type ToolStatus = 'pending' | 'in_progress' | 'completed' | 'failed';

export interface ToolDiff {
  path: string;
  oldText: string | null;
  newText: string;
}

export interface ToolCallItem {
  kind: 'tool';
  id: string;
  turnId: string | null;
  name: string;
  toolKind: string | null;
  title: string | null;
  status: ToolStatus;
  input?: unknown;
  output?: unknown;
  text?: string;
  diffs: ToolDiff[];
  locations: string[];
}

export type TranscriptItem =
  | { kind: 'user'; id: string; turnId: string | null; text: string }
  | { kind: 'assistant'; id: string; turnId: string | null; text: string }
  | { kind: 'thought'; id: string; turnId: string | null; text: string }
  | ToolCallItem
  | { kind: 'plan'; id: string; turnId: string | null; entries: Array<{ content: string; status: string }>; count: number }
  | { kind: 'permission'; id: string; turnId: string | null; requestId: string | null; toolCallId: string | null; title: string; options: Array<{ optionId: string; name: string; kind: string }>; decision: { outcome: string; optionId: string | null } | null }
  | { kind: 'error'; id: string; turnId: string | null; message: string }
  | { kind: 'turn-summary'; id: string; turnId: string | null; messageChars: number; thoughtChars: number; contentAvailable: boolean };

export interface TranscriptState {
  items: TranscriptItem[];
  lastSeq: number;
  usage: { used: number | null; size: number | null; cost: { amount: number; currency: string } | null };
  unknownEvents: Record<string, number>;
  /** Turn lifecycle from the `alran.session.turn.*` events: turn id -> queued|running|completed|failed|cancelled. */
  turnStates: Record<string, string>;
}

export const emptyTranscript = (): TranscriptState => ({
  items: [],
  lastSeq: 0,
  usage: { used: null, size: null, cost: null },
  unknownEvents: {},
  turnStates: {},
});

const TURN_EVENT = /^alran\.session\.turn\.(queued|started|completed|failed|cancelled)\.v1$/u;

/** The newest turn that has not ended, according to the event stream (survives a page reload). */
export function liveTurnId(state: TranscriptState): string | null {
  const open = Object.entries(state.turnStates).filter(([, s]) => s === 'queued' || s === 'running');
  return open.length > 0 ? open[open.length - 1][0] : null;
}

const KIND_TOOL_NAMES: Record<string, string> = {
  read: 'Read',
  edit: 'Edit',
  delete: 'Delete',
  move: 'Move',
  search: 'Search',
  execute: 'Bash',
  think: 'Think',
  fetch: 'WebFetch',
  switch_mode: 'SwitchMode',
};

/**
 * The tool name for a card. The desktop client matched `token.token` against the *title* before it
 * looked at `kind`, so a title like `README.md` became `mcp__README__md` (HARNESS-REQUIREMENTS.md
 * §10.1 item 2). Here: an explicit MCP `{server, tool}` input wins, then the ACP `kind`, then the
 * explicit name, then the title verbatim. A title is never parsed.
 */
export function deriveToolName(input: { name?: unknown; title?: unknown; kind?: unknown; rawInput?: unknown }): string {
  const raw = input.rawInput;
  if (raw && typeof raw === 'object') {
    const { server, tool } = raw as { server?: unknown; tool?: unknown };
    if (typeof server === 'string' && server && typeof tool === 'string' && tool) return `mcp__${server}__${tool}`;
  }
  if (typeof input.kind === 'string' && KIND_TOOL_NAMES[input.kind]) return KIND_TOOL_NAMES[input.kind];
  if (typeof input.name === 'string' && input.name.trim()) return input.name.trim();
  if (typeof input.title === 'string' && input.title.trim()) return input.title.trim();
  return 'Tool';
}

function normalizeStatus(value: unknown): ToolStatus | null {
  return value === 'pending' || value === 'in_progress' || value === 'completed' || value === 'failed' ? value : null;
}

function textOf(content: unknown): string {
  if (!content || typeof content !== 'object') return '';
  const block = content as { type?: string; text?: unknown; uri?: unknown };
  if (typeof block.text === 'string') return block.text;
  if (block.type === 'resource_link' && typeof block.uri === 'string') return block.uri;
  return '';
}

function readToolContent(item: ToolCallItem, content: unknown): void {
  if (!Array.isArray(content)) return;
  const texts: string[] = [];
  for (const entry of content) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { type?: string; content?: unknown; path?: unknown; oldText?: unknown; newText?: unknown };
    if (e.type === 'diff' && typeof e.path === 'string' && typeof e.newText === 'string') {
      const existing = item.diffs.findIndex((d) => d.path === e.path);
      const diff = { path: e.path, oldText: typeof e.oldText === 'string' ? e.oldText : null, newText: e.newText };
      if (existing >= 0) item.diffs[existing] = diff;
      else item.diffs.push(diff);
    } else if (e.type === 'content') {
      const t = textOf(e.content);
      if (t) texts.push(t);
    }
  }
  if (texts.length > 0) item.text = texts.join('\n');
}

function readLocations(item: ToolCallItem, locations: unknown): void {
  if (!Array.isArray(locations)) return;
  for (const loc of locations) {
    const p = loc && typeof loc === 'object' ? (loc as { path?: unknown }).path : null;
    if (typeof p === 'string' && !item.locations.includes(p)) item.locations.push(p);
  }
}

/** Append text to the trailing item of `kind` in the same turn, or start a new one. */
function appendChunk(state: TranscriptState, kind: 'assistant' | 'thought' | 'user', event: AgentSessionEvent, text: string): void {
  if (!text) return;
  const last = state.items[state.items.length - 1];
  if (last && last.kind === kind && last.turnId === event.turn_id) {
    last.text += text;
    return;
  }
  state.items.push({ kind, id: `${kind}-${event.seq}`, turnId: event.turn_id, text });
}

function findTool(state: TranscriptState, id: string): ToolCallItem | undefined {
  for (let i = state.items.length - 1; i >= 0; i--) {
    const item = state.items[i];
    if (item.kind === 'tool' && item.id === id) return item;
  }
  return undefined;
}

/** Pure reducer: returns a new state (items are copied shallowly where touched). */
export function applyEvent(previous: TranscriptState, event: AgentSessionEvent): TranscriptState {
  if (event.seq <= previous.lastSeq) return previous;
  const state: TranscriptState = {
    items: previous.items.map((item) => (item.kind === 'tool' ? { ...item, diffs: [...item.diffs], locations: [...item.locations] } : { ...item })) as TranscriptItem[],
    lastSeq: event.seq,
    usage: { ...previous.usage },
    unknownEvents: previous.unknownEvents,
    turnStates: previous.turnStates,
  };
  // History replayed by `session/load` is not new work; it is already in the transcript.
  if (event.replay) return state;
  const p = event.payload ?? {};
  const type = event.type.startsWith('agent.') ? event.type.slice('agent.'.length) : event.type;
  const lifecycle = TURN_EVENT.exec(type);
  if (lifecycle && event.turn_id) {
    const word = lifecycle[1] === 'started' ? 'running' : lifecycle[1];
    state.turnStates = { ...state.turnStates, [event.turn_id]: word };
    return state;
  }
  // Other session lifecycle (created, state changes, checkpoints) is not part of the conversation.
  if (type.startsWith('alran.session.')) return state;

  switch (type) {
    case 'acp.agent_message_chunk':
      appendChunk(state, 'assistant', event, textOf(p.content));
      break;
    case 'acp.agent_thought_chunk':
      appendChunk(state, 'thought', event, textOf(p.content));
      break;
    case 'acp.user_message_chunk': {
      // The runtime records the prompt it ran; it replaces the copy the page showed when sending.
      const optimistic = state.items.findIndex((item) => item.kind === 'user' && item.id === `prompt-${event.turn_id}`);
      if (optimistic >= 0) {
        state.items[optimistic] = { kind: 'user', id: `user-${event.seq}`, turnId: event.turn_id, text: textOf(p.content) };
        break;
      }
      appendChunk(state, 'user', event, textOf(p.content));
      break;
    }
    case 'acp.tool_call': {
      const id = String(p.toolCallId ?? p.tool_call_id ?? `tool-${event.seq}`);
      const existing = findTool(state, id);
      const item: ToolCallItem = existing ?? {
        kind: 'tool',
        id,
        turnId: event.turn_id,
        name: 'Tool',
        toolKind: null,
        title: null,
        status: 'pending',
        diffs: [],
        locations: [],
      };
      item.toolKind = typeof p.kind === 'string' ? p.kind : item.toolKind;
      item.title = typeof p.title === 'string' ? p.title : typeof p.name === 'string' ? p.name : item.title;
      item.name = deriveToolName({ name: p.name, title: p.title, kind: p.kind, rawInput: p.rawInput });
      item.status = normalizeStatus(p.status) ?? item.status;
      if (p.rawInput !== undefined) item.input = p.rawInput;
      readToolContent(item, p.content);
      readLocations(item, p.locations);
      if (!existing) state.items.push(item);
      break;
    }
    case 'acp.tool_call_update': {
      const id = String(p.toolCallId ?? p.tool_call_id ?? '');
      let item = findTool(state, id);
      if (!item) {
        item = { kind: 'tool', id: id || `tool-${event.seq}`, turnId: event.turn_id, name: deriveToolName({ kind: p.kind, title: p.title, rawInput: p.rawInput }), toolKind: (p.kind as string) ?? null, title: (p.title as string) ?? null, status: 'pending', diffs: [], locations: [] };
        state.items.push(item);
      }
      // Only `completed`/`failed` finish a card; `pending`/`in_progress` keep it running (the desktop
      // live path marked every update a success; HARNESS-REQUIREMENTS.md §10.1 item 8).
      item.status = normalizeStatus(p.status) ?? item.status;
      if (p.rawInput !== undefined) item.input = p.rawInput;
      if (p.rawOutput !== undefined) item.output = p.rawOutput;
      if (typeof p.title === 'string') item.title = p.title;
      readToolContent(item, p.content);
      readLocations(item, p.locations);
      break;
    }
    case 'acp.plan':
    case 'acp.plan_update': {
      const entries = Array.isArray(p.entries)
        ? (p.entries as Array<{ content?: unknown; status?: unknown }>).map((e) => ({ content: String(e?.content ?? ''), status: String(e?.status ?? 'pending') }))
        : [];
      const count = Array.isArray(p.entries) ? entries.length : typeof p.entries === 'number' ? p.entries : 0;
      const last = state.items[state.items.length - 1];
      const plan = { kind: 'plan' as const, id: `plan-${event.seq}`, turnId: event.turn_id, entries, count };
      if (last && last.kind === 'plan' && last.turnId === event.turn_id) state.items[state.items.length - 1] = plan;
      else state.items.push(plan);
      break;
    }
    case 'acp.usage':
    case 'acp.usage_update': {
      if (typeof p.used === 'number') state.usage.used = p.used;
      if (typeof p.size === 'number') state.usage.size = p.size;
      const cost = p.cost as { amount?: unknown; currency?: unknown } | undefined;
      if (cost && typeof cost.amount === 'number' && typeof cost.currency === 'string') {
        state.usage.cost = { amount: cost.amount, currency: cost.currency };
      }
      break;
    }
    case 'acp.request_permission': {
      const toolCall = (p.toolCall ?? {}) as { toolCallId?: unknown; title?: unknown };
      const options = Array.isArray(p.options)
        ? (p.options as Array<{ optionId?: unknown; name?: unknown; kind?: unknown }>).map((o) => ({ optionId: String(o.optionId ?? ''), name: String(o.name ?? o.optionId ?? ''), kind: String(o.kind ?? '') }))
        : [];
      state.items.push({
        kind: 'permission',
        id: `perm-${event.seq}`,
        turnId: event.turn_id,
        requestId: typeof p.requestId === 'string' ? p.requestId : null,
        toolCallId: typeof toolCall.toolCallId === 'string' ? toolCall.toolCallId : null,
        title: typeof toolCall.title === 'string' ? toolCall.title : 'Tool call',
        options,
        decision: null,
      });
      break;
    }
    case 'acp.permission_decision': {
      for (let i = state.items.length - 1; i >= 0; i--) {
        const item = state.items[i];
        if (item.kind === 'permission' && item.requestId === p.requestId) {
          state.items[i] = { ...item, decision: { outcome: String(p.outcome ?? 'selected'), optionId: typeof p.optionId === 'string' ? p.optionId : null } };
          break;
        }
      }
      break;
    }
    case 'acp.error':
      state.items.push({ kind: 'error', id: `error-${event.seq}`, turnId: event.turn_id, message: String(p.message ?? 'The agent failed.') });
      break;
    case 'acp.current_mode_update':
      break;
    case 'acp.turn_output': {
      const hasText = state.items.some((item) => item.turnId === event.turn_id && item.kind === 'assistant');
      state.items.push({
        kind: 'turn-summary',
        id: `summary-${event.seq}`,
        turnId: event.turn_id,
        messageChars: Number(p.message_chars ?? 0),
        thoughtChars: Number(p.thought_chars ?? 0),
        contentAvailable: hasText,
      });
      break;
    }
    default:
      state.unknownEvents = { ...state.unknownEvents, [type]: (state.unknownEvents[type] ?? 0) + 1 };
  }
  return state;
}

/** A prompt the user sent: shown immediately, before any event exists for it. */
export function withUserPrompt(state: TranscriptState, turnId: string | null, text: string): TranscriptState {
  return { ...state, items: [...state.items, { kind: 'user', id: `prompt-${turnId ?? Date.now()}`, turnId, text }] };
}
