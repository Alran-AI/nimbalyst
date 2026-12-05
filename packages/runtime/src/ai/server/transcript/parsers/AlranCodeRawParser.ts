/**
 * Canonical-event parser for Alran Code (`source = 'alran-code'`).
 *
 * The provider persists Alran Code's ACP `session/update` envelopes verbatim
 * (with the tool name copied onto each `tool_call_update`, see
 * `enrichToolCallUpdate`), plus a Codex-shaped `item.completed` at the end of a
 * turn carrying the full assistant text. This parser runs the same record
 * mapper the live protocol uses and projects its `ProtocolEvent`s onto
 * canonical descriptors, so the two cannot drift.
 *
 * A second shape shares the source: the host's own `alran_tool_use` /
 * `alran_tool_result` rows, which carry durable interactive prompts
 * (ToolPermission, AskUserQuestion) into the transcript.
 */

import type { RawMessage } from '../TranscriptTransformer';
import type {
  IRawMessageParser,
  ParseContext,
  CanonicalEventDescriptor,
} from './IRawMessageParser';
import type { ProtocolEvent, ToolResult } from '../../protocols/ProtocolInterface';
import {
  mapAlranCodeAcpSessionUpdate,
  readAlranCodeACPUpdateEnvelope,
} from '../../protocols/headless/AlranCodeRecordMapper';

export type NonRenderingAlranCodeRecord = 'acpTextDelta' | 'acpReasoningDelta';

/**
 * REPORT which Alran Code records this parser renders as nothing. It is never
 * consulted by `parseOutput`; `rawMessagePrune.test.ts` proves the coupling by
 * running the real parser over each shape named here.
 */
export function classifyNonRenderingAlranCodeRecord(
  record: Record<string, unknown>,
): NonRenderingAlranCodeRecord | null {
  const acpUpdate = readAlranCodeACPUpdateEnvelope(record);
  if (acpUpdate?.sessionUpdate === 'agent_message_chunk') return 'acpTextDelta';
  if (acpUpdate?.sessionUpdate === 'agent_thought_chunk') return 'acpReasoningDelta';
  return null;
}

export class AlranCodeRawParser implements IRawMessageParser {

  async parseMessage(
    msg: RawMessage,
    context: ParseContext,
  ): Promise<CanonicalEventDescriptor[]> {
    if (msg.hidden) return [];
    return msg.direction === 'input'
      ? this.parseInput(msg)
      : this.parseOutput(msg, context);
  }

  private parseInput(msg: RawMessage): CanonicalEventDescriptor[] {
    const content = readPromptText(String(msg.content ?? '')).trim();
    if (!content) return [];

    if (
      msg.metadata?.promptType === 'system_reminder'
      || /<SYSTEM_REMINDER>[\s\S]*<\/SYSTEM_REMINDER>/.test(content)
    ) {
      return [{ type: 'system_message', text: content, systemType: 'status', createdAt: msg.createdAt }];
    }

    return [{
      type: 'user_message',
      text: content,
      mode: (msg.metadata?.mode as 'agent' | 'planning') ?? 'agent',
      createdAt: msg.createdAt,
    }];
  }

  private async parseOutput(
    msg: RawMessage,
    context: ParseContext,
  ): Promise<CanonicalEventDescriptor[]> {
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(msg.content) as Record<string, unknown>;
    } catch {
      const text = String(msg.content ?? '').trim();
      return text ? [{ type: 'assistant_message', text, createdAt: msg.createdAt }] : [];
    }

    // Alran's own interactive-prompt rows (ToolPermission, AskUserQuestion).
    // These are not agent output: the host writes them so a durable prompt
    // widget has a tool call to render from. Without this branch the
    // permission widget the member must answer never reaches the transcript.
    if (record.type === 'alran_tool_use') {
      return parseAlranToolUse(record, msg, context);
    }
    if (record.type === 'alran_tool_result') {
      return parseAlranToolResult(record);
    }

    const acpUpdate = readAlranCodeACPUpdateEnvelope(record);
    if (acpUpdate) {
      const descriptors: CanonicalEventDescriptor[] = [];
      for (const event of mapAlranCodeAcpSessionUpdate(acpUpdate, '')) {
        // A call is announced by its in-progress frame and again by its
        // terminal frame; only the first becomes a tool_call_started.
        const id = event.type === 'tool_call' ? event.toolCall?.id : undefined;
        if (id && (context.hasToolCall(id) || await context.findByProviderToolCallId(id))) continue;
        descriptors.push(...projectEvent(event, msg));
      }
      return descriptors;
    }

    // The turn-final assistant message, stored by the provider in the Codex
    // `item.completed` shape. Text deltas are deliberately not emitted
    // per-chunk: this one message carries the whole response.
    if (record.type === 'item.completed') {
      return parseItemCompleted(record.item, msg);
    }

    return [];
  }
}

/**
 * Contract mirrors `ClaudeCodeRawParser.parseAlranToolUse` and
 * `interactivePromptTranscript.ts`: `name` -> toolName, `input` -> arguments,
 * `id` -> providerToolCallId. The widget answers on `providerToolCallId`, so
 * that id must survive verbatim.
 */
async function parseAlranToolUse(
  record: Record<string, unknown>,
  msg: RawMessage,
  context: ParseContext,
): Promise<CanonicalEventDescriptor[]> {
  const id = typeof record.id === 'string' ? record.id : null;
  if (id) {
    if (context.hasToolCall(id)) return [];
    if (await context.findByProviderToolCallId(id)) return [];
  }

  const args = record.input;
  return [{
    type: 'tool_call_started',
    toolName: typeof record.name === 'string' ? record.name : 'unknown',
    toolDisplayName: typeof record.name === 'string' ? record.name : 'unknown',
    arguments: (args && typeof args === 'object' ? args : {}) as Record<string, unknown>,
    providerToolCallId: id,
    createdAt: msg.createdAt,
  }];
}

function parseAlranToolResult(
  record: Record<string, unknown>,
): CanonicalEventDescriptor[] {
  const id = typeof record.tool_use_id === 'string'
    ? record.tool_use_id
    : typeof record.id === 'string' ? record.id : null;
  if (!id) return [];

  const isError = record.is_error === true;
  return [{
    type: 'tool_call_completed',
    providerToolCallId: id,
    status: isError ? 'error' : 'completed',
    isError,
    result: typeof record.result === 'string' ? record.result : safeStringify(record.result),
  }];
}

function projectEvent(event: ProtocolEvent, msg: RawMessage): CanonicalEventDescriptor[] {
  switch (event.type) {
    case 'tool_call': {
      const call = event.toolCall;
      if (!call) return [];
      return [{
        type: 'tool_call_started',
        toolName: call.name,
        toolDisplayName: call.name,
        arguments: call.arguments ?? {},
        targetFilePath: readTargetFilePath(call.arguments),
        providerToolCallId: call.id ?? null,
        createdAt: msg.createdAt,
      }];
    }

    case 'tool_result': {
      const id = event.toolResult?.id;
      if (!id) return [];
      const result = event.toolResult?.result;
      const succeeded = typeof result === 'string' || (result as ToolResult | undefined)?.success !== false;
      return [{
        type: 'tool_call_completed',
        providerToolCallId: id,
        status: succeeded ? 'completed' : 'error',
        isError: !succeeded,
        result: typeof result === 'string' ? result : safeStringify(result),
        exitCode: typeof result === 'object' && result !== null
          ? (result as ToolResult).exit_code
          : undefined,
      }];
    }

    case 'error': {
      return event.error
        ? [{ type: 'system_message', text: event.error, systemType: 'error', createdAt: msg.createdAt }]
        : [];
    }

    // Text and reasoning deltas are covered by the turn-final `item.completed`;
    // emitting them here would duplicate the whole response.
    case 'text':
    case 'reasoning':
    case 'usage':
    case 'complete':
    case 'raw_event':
    default:
      return [];
  }
}

function parseItemCompleted(item: unknown, msg: RawMessage): CanonicalEventDescriptor[] {
  if (!item || typeof item !== 'object') return [];
  const record = item as Record<string, unknown>;
  if (record.type !== 'message' || record.role !== 'assistant') return [];
  if (!Array.isArray(record.content)) return [];

  const text = record.content
    .map((part) => {
      if (!part || typeof part !== 'object') return '';
      const p = part as Record<string, unknown>;
      return p.type === 'output_text' && typeof p.text === 'string' ? p.text : '';
    })
    .join('');

  return text ? [{ type: 'assistant_message', text, createdAt: msg.createdAt }] : [];
}

/**
 * The file a tool call targets, for the transcript's file-link affordance.
 *
 * Edit and Write use `file_path` (the mapper normalizes Write's `path`); other
 * tools may use `path` or `target_file`.
 */
function readTargetFilePath(args: Record<string, unknown> | undefined): string | null {
  for (const key of ['file_path', 'path', 'target_file'] as const) {
    const value = args?.[key];
    if (typeof value === 'string' && value) return value;
  }
  return null;
}

/**
 * An input row's prompt. The provider stores the prompt as plain text; host
 * paths that write the `{"prompt": ...}` envelope are read the same way, as
 * `searchableTextExtractor` does.
 */
function readPromptText(content: string): string {
  if (!content.startsWith('{')) return content;
  try {
    const parsed = JSON.parse(content) as { prompt?: unknown };
    return typeof parsed?.prompt === 'string' ? parsed.prompt : content;
  } catch {
    return content;
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}
