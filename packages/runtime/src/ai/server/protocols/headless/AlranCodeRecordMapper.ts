import type { ProtocolEvent } from '../ProtocolInterface';

/**
 * Maps Alran Code's ACP `session/update` payloads (from `alran acp`) onto
 * protocol events. The live protocol adapter and transcript replay both use
 * this module, so there is one mapping authority for the wire vocabulary.
 *
 * Shapes observed against Alran Code 1.3.0 (fixture
 * `__tests__/fixtures/alranCodeAcp.captured.ndjson`):
 *
 * - `tool_call` carries `toolCallId`, `name`/`title` (`write`, `edit`, `bash`)
 *   and `kind`, but no `rawInput` yet.
 * - The arguments arrive on a later `tool_call_update` with
 *   `status: 'in_progress'`, and again on the terminal update
 *   (`status: 'completed' | 'failed'`) together with `rawOutput` and, for
 *   edits, `{type:'diff', path, oldText, newText}` content blocks.
 * - `tool_call_update` frames do not repeat the tool name. The protocol adapter
 *   copies `name` and `kind` from the opening `tool_call` into every update it
 *   persists, so replay can map a single row without carrying state.
 * - `usage_update` reports the current context fill (`used`) and the model's
 *   window (`size`).
 *
 * A tool call can be announced twice (in progress, then completed) because
 * either frame may be the first one with arguments. Consumers dedupe by
 * `toolCall.id`.
 */

export type ResolveAlranCodeFilePath = (workspacePath: string, filePath: string) => string;

/** Read the SessionUpdate out of a persisted JSON-RPC `session/update` envelope. */
export function readAlranCodeACPUpdateEnvelope(
  record: Record<string, unknown>,
): Record<string, unknown> | null {
  if (record.method !== 'session/update') return null;
  const params = asRecord(record.params);
  return asRecord(params?.update) ?? null;
}

export function mapAlranCodeAcpSessionUpdate(
  update: Record<string, unknown>,
  workspacePath: string,
  resolveFilePath?: ResolveAlranCodeFilePath,
): ProtocolEvent[] {
  switch (update.sessionUpdate) {
    case 'agent_message_chunk': {
      const text = readACPText(update.content);
      return text ? [{ type: 'text', content: text }] : [];
    }
    case 'agent_thought_chunk': {
      const text = readACPText(update.content);
      return text ? [{ type: 'reasoning', content: text }] : [];
    }
    case 'tool_call': {
      const call = buildToolCall(update, workspacePath, resolveFilePath);
      return call ? [call] : [];
    }
    case 'tool_call_update': {
      const status = asString(update.status);
      const events: ProtocolEvent[] = [];
      if (status === 'in_progress' || status === 'completed' || status === 'failed') {
        const call = buildToolCall(update, workspacePath, resolveFilePath);
        if (call) events.push(call);
      }
      if (status === 'completed' || status === 'failed') {
        events.push(buildToolResult(update, status));
      }
      return events;
    }
    case 'usage_update': {
      const used = finiteNumber(update.used);
      const size = finiteNumber(update.size);
      if (used === undefined) return [];
      return [{
        type: 'usage',
        contextFillTokens: used,
        ...(size !== undefined && size > 0 ? { contextWindow: size } : {}),
      }];
    }
    default:
      return [];
  }
}

/**
 * The host's tool vocabulary for an Alran Code tool. The transcript widgets
 * (diff view, file links, command output) are keyed on these names, so the
 * three tools whose argument shapes were captured are mapped; every other tool
 * keeps its own name and renders with the generic widget.
 */
export function alranCodeHostToolName(providerToolName: string): string {
  switch (providerToolName) {
    case 'write':
      return 'Write';
    case 'edit':
      return 'Edit';
    case 'bash':
      return 'Bash';
    default:
      return providerToolName;
  }
}

/** The native tool name: `name` when present, otherwise the ACP `title` or `kind`. */
export function readAlranCodeToolName(update: Record<string, unknown>): string | undefined {
  return asString(update.name) ?? asString(update.title) ?? asString(update.kind);
}

function buildToolCall(
  update: Record<string, unknown>,
  workspacePath: string,
  resolveFilePath?: ResolveAlranCodeFilePath,
): ProtocolEvent | null {
  const id = asString(update.toolCallId);
  const providerName = readAlranCodeToolName(update);
  const rawInput = asRecord(update.rawInput);
  if (!id || !providerName || !rawInput) return null;
  const name = alranCodeHostToolName(providerName);
  return {
    type: 'tool_call',
    toolCall: {
      id,
      name,
      arguments: normalizeArguments(name, rawInput, workspacePath, resolveFilePath),
    },
  };
}

function buildToolResult(update: Record<string, unknown>, status: 'completed' | 'failed'): ProtocolEvent {
  const rawOutput = asRecord(update.rawOutput);
  const changes = extractDiffChanges(update.content);
  const exitCode = finiteNumber(asRecord(asRecord(rawOutput?.details)?.execution)?.exitCode);
  const providerName = readAlranCodeToolName(update);
  const images = readImageBlocks(rawOutput, update.content);
  return {
    type: 'tool_result',
    toolResult: {
      id: asString(update.toolCallId),
      name: providerName ? alranCodeHostToolName(providerName) : 'unknown',
      result: {
        success: status === 'completed',
        status,
        output: readOutputText(rawOutput) ?? update.rawOutput ?? null,
        ...(exitCode !== undefined ? { exit_code: exitCode } : {}),
        ...(changes.length > 0 ? { changes } : {}),
        // MCP image results (capture_editor_screenshot and friends) keep their
        // blocks under `content`, where the screenshot widget and the
        // transcript gallery read them.
        ...(images.length > 0 ? { content: images } : {}),
      },
    },
  };
}

/**
 * `write` sends `{path, content}`; the host's Write widget and file-change
 * attribution read `file_path`. Relative paths are resolved against the
 * workspace when the live adapter supplies a resolver; replay keeps the
 * recorded (already absolute) path.
 */
function normalizeArguments(
  hostName: string,
  rawInput: Record<string, unknown>,
  workspacePath: string,
  resolveFilePath?: ResolveAlranCodeFilePath,
): Record<string, unknown> {
  const args = { ...rawInput };
  if (hostName === 'Write' && typeof args.path === 'string' && args.file_path === undefined) {
    args.file_path = args.path;
    delete args.path;
  }
  if (typeof args.file_path === 'string' && resolveFilePath && workspacePath) {
    args.file_path = resolveFilePath(workspacePath, args.file_path);
  }
  return args;
}

function extractDiffChanges(content: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(content)) return [];
  const changes: Array<Record<string, unknown>> = [];
  for (const block of content) {
    const entry = asRecord(block);
    if (entry?.type !== 'diff') continue;
    const filePath = asString(entry.path);
    if (!filePath) continue;
    changes.push({
      path: filePath,
      kind: 'update',
      beforeContent: entry.oldText ?? null,
      afterContent: entry.newText ?? null,
    });
  }
  return changes;
}

function readOutputText(rawOutput: Record<string, unknown> | undefined): string | undefined {
  if (!rawOutput || !Array.isArray(rawOutput.content)) return undefined;
  const text = rawOutput.content
    .map((part) => {
      const block = asRecord(part);
      return block?.type === 'text' && typeof block.text === 'string' ? block.text : '';
    })
    .join('');
  return text || undefined;
}

/**
 * Image blocks of a tool result: MCP blocks in `rawOutput.content`, and ACP
 * `{type: 'content', content: {type: 'image', data, mimeType}}` wrappers in the
 * update's `content`. Returned in the MCP shape.
 */
function readImageBlocks(rawOutput: Record<string, unknown> | undefined, content: unknown): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  const add = (block: Record<string, unknown> | undefined) => {
    if (block?.type !== 'image') return;
    const source = asRecord(block.source);
    const data = asString(source?.data) ?? asString(block.data);
    if (!data) return;
    const mediaType = asString(source?.media_type) ?? asString(block.mimeType) ?? 'image/png';
    blocks.push({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
  };
  if (Array.isArray(rawOutput?.content)) for (const part of rawOutput.content) add(asRecord(part));
  if (Array.isArray(content)) {
    for (const part of content) {
      const wrapper = asRecord(part);
      if (wrapper?.type === 'content') add(asRecord(wrapper.content));
    }
  }
  return blocks;
}

function readACPText(value: unknown): string {
  const content = asRecord(value);
  if (content?.type === 'text' && typeof content.text === 'string') return content.text;
  if (content?.type === 'resource_link' && typeof content.uri === 'string') return content.uri;
  return '';
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}
