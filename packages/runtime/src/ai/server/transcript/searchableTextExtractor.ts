/**
 * searchableTextExtractor -- derives `searchable_text` and `message_kind` for
 * an `ai_agent_messages` row from its raw provider payload.
 *
 * Runs at insert time (in the AIProvider write path) and during the backfill
 * pass. Output mirrors what `TranscriptTransformer` would have emitted for the
 * same row at read time -- one searchable string per row, plus a stable
 * provider-agnostic classification.
 *
 * The extractor is deliberately simpler than the full canonical parsers: it
 * does not need cross-row state (tool ID maps, subagent tracking, parser-level
 * deduplication). For rows that produce multiple canonical events (e.g. an
 * assistant message containing both text and a tool_use), the extractor
 * collapses them to a single searchable string and a single kind, prioritizing
 * user > assistant > tool > system > meta.
 *
 * The kinds mean the same thing for every provider: `tool` is a tool call or
 * its output, `system` is a provider lifecycle or error frame, and `meta` is
 * only a row nothing renders. Retention and search select on this column, so
 * a provider that files tool output under `meta` hides it from both.
 *
 * See plan: `alran-local/plans/canonical-transcript-deprecation.md`.
 */

import { readAlranCodeACPUpdateEnvelope } from '../protocols/headless/AlranCodeRecordMapper';

export type MessageKind = 'user' | 'assistant' | 'tool' | 'system' | 'meta';

export interface ExtractedSearchable {
  searchableText: string | null;
  messageKind: MessageKind;
}

export interface ExtractorInput {
  source: string;
  direction: 'input' | 'output';
  content: string;
  metadata?: Record<string, unknown> | null;
  hidden?: boolean;
}

const SYSTEM_REMINDER_RE = /<SYSTEM_REMINDER>[\s\S]*<\/SYSTEM_REMINDER>/;

function isSystemReminder(text: string, metadata?: Record<string, unknown> | null): boolean {
  if (metadata && metadata.promptType === 'system_reminder') return true;
  return SYSTEM_REMINDER_RE.test(text);
}

function safeJsonParse(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch {
    return undefined;
  }
}

function nonEmpty(s: string | null | undefined): string | null {
  if (s == null) return null;
  const trimmed = String(s);
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Apply a hard cap on the searchable text the FTS index sees. 500KB matches
 * the legacy `logAgentMessage` `searchable` guard so a single pathological row
 * can't blow out the tsvector / FTS5 segment.
 */
const MAX_SEARCHABLE_LEN = 500_000;
function capLen(s: string | null): string | null {
  if (s == null) return null;
  return s.length > MAX_SEARCHABLE_LEN ? s.slice(0, MAX_SEARCHABLE_LEN) : s;
}

// ---------------------------------------------------------------------------
// Provider-specific extraction
// ---------------------------------------------------------------------------

function extractAgentInput(parsed: unknown, content: string, metadata?: Record<string, unknown> | null): ExtractedSearchable {
  if (parsed && typeof parsed === 'object' && 'prompt' in parsed) {
    const prompt = (parsed as { prompt?: unknown }).prompt;
    if (typeof prompt === 'string') {
      if (prompt.startsWith('[System:')) {
        return { searchableText: null, messageKind: 'system' };
      }
      if (isSystemReminder(prompt, metadata)) {
        return { searchableText: null, messageKind: 'system' };
      }
      if (metadata?.promptOrigin === 'wakeup_resume') {
        return { searchableText: null, messageKind: 'system' };
      }
      return { searchableText: nonEmpty(prompt), messageKind: 'user' };
    }
  }

  if (parsed && typeof parsed === 'object') {
    const p = parsed as { type?: unknown; message?: { content?: unknown } };
    if (p.type === 'user' && p.message) {
      const c = p.message.content;
      if (Array.isArray(c)) {
        // tool_result blocks
        const hasToolResult = c.some((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'tool_result');
        if (hasToolResult) {
          return { searchableText: null, messageKind: 'tool' };
        }
      } else if (typeof c === 'string') {
        if (isSystemReminder(c, metadata)) {
          return { searchableText: null, messageKind: 'system' };
        }
        return { searchableText: nonEmpty(c), messageKind: 'user' };
      }
    }
  }

  // Fallback: plain-text user prompt
  const trimmed = content.trim();
  if (trimmed.length === 0) return { searchableText: null, messageKind: 'meta' };
  if (isSystemReminder(content, metadata)) {
    return { searchableText: null, messageKind: 'system' };
  }
  return { searchableText: nonEmpty(content), messageKind: 'user' };
}

/**
 * Alran Code output rows, as `AlranCodeRawParser` renders them: the turn-final
 * `item.completed` carries the reply; ACP tool frames and the host's
 * `alran_tool_use` / `alran_tool_result` rows are tool cards; message and
 * thought chunks render nothing (the reply row carries the text).
 */
function extractAlranCodeOutput(parsed: unknown, content: string): ExtractedSearchable {
  if (parsed === undefined) {
    return { searchableText: nonEmpty(content), messageKind: 'assistant' };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { searchableText: null, messageKind: 'meta' };
  }
  const record = parsed as Record<string, unknown>;

  if (record.type === 'item.completed') {
    const item = record.item as { type?: unknown; role?: unknown; content?: unknown } | undefined;
    if (item?.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
      const text = item.content
        .map((part) => (part && typeof part === 'object' && (part as { type?: unknown }).type === 'output_text'
          ? String((part as { text?: unknown }).text ?? '')
          : ''))
        .join('');
      return { searchableText: nonEmpty(text), messageKind: text ? 'assistant' : 'meta' };
    }
    return { searchableText: null, messageKind: 'meta' };
  }

  if (record.type === 'alran_tool_use' || record.type === 'alran_tool_result') {
    return { searchableText: null, messageKind: 'tool' };
  }

  const update = readAlranCodeACPUpdateEnvelope(record);
  if (update) {
    const kind = update.sessionUpdate;
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      return { searchableText: null, messageKind: 'tool' };
    }
    return { searchableText: null, messageKind: 'meta' };
  }

  if (record.type === 'error') {
    const errText = typeof record.error === 'string' ? record.error : null;
    return { searchableText: nonEmpty(errText), messageKind: 'system' };
  }

  return { searchableText: null, messageKind: 'meta' };
}

function extractGenericOutput(content: string): ExtractedSearchable {
  // Rows from any other source: the content is typically plain text.
  const parsed = safeJsonParse(content);
  if (parsed && typeof parsed === 'object') {
    const p = parsed as { type?: unknown; content?: unknown; error?: unknown };
    if (p.type === 'error') {
      const errText = typeof p.error === 'string' ? p.error : null;
      return { searchableText: nonEmpty(errText), messageKind: 'system' };
    }
    if (typeof p.content === 'string') {
      return { searchableText: nonEmpty(p.content), messageKind: 'assistant' };
    }
  }
  const trimmed = content.trim();
  if (trimmed.length === 0) return { searchableText: null, messageKind: 'meta' };
  return { searchableText: nonEmpty(content), messageKind: 'assistant' };
}

function extractGenericInput(content: string, metadata?: Record<string, unknown> | null): ExtractedSearchable {
  const parsed = safeJsonParse(content);
  if (parsed && typeof parsed === 'object') {
    const p = parsed as { prompt?: unknown };
    if (typeof p.prompt === 'string') {
      if (isSystemReminder(p.prompt, metadata)) {
        return { searchableText: null, messageKind: 'system' };
      }
      return { searchableText: nonEmpty(p.prompt), messageKind: 'user' };
    }
  }
  const trimmed = content.trim();
  if (trimmed.length === 0) return { searchableText: null, messageKind: 'meta' };
  if (isSystemReminder(content, metadata)) {
    return { searchableText: null, messageKind: 'system' };
  }
  return { searchableText: nonEmpty(content), messageKind: 'user' };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** Agent providers whose *input* rows are the plain prompt text plus metadata. */
const AGENT_SOURCES = new Set(['alran-code']);

export function extractSearchable(input: ExtractorInput): ExtractedSearchable {
  if (input.hidden) {
    return { searchableText: null, messageKind: 'meta' };
  }

  const { source, direction, content, metadata } = input;

  if (direction === 'input') {
    if (AGENT_SOURCES.has(source)) {
      const parsed = safeJsonParse(content);
      const result = extractAgentInput(parsed, content, metadata);
      return { searchableText: capLen(result.searchableText), messageKind: result.messageKind };
    }
    const result = extractGenericInput(content, metadata);
    return { searchableText: capLen(result.searchableText), messageKind: result.messageKind };
  }

  // direction === 'output'
  if (AGENT_SOURCES.has(source)) {
    const parsed = safeJsonParse(content);
    const result = extractAlranCodeOutput(parsed, content);
    return { searchableText: capLen(result.searchableText), messageKind: result.messageKind };
  }
  const result = extractGenericOutput(content);
  return { searchableText: capLen(result.searchableText), messageKind: result.messageKind };
}
