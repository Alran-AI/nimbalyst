/**
 * Per-turn file-change overview ("This turn changed N files").
 *
 * Pure projection over the existing transcript view messages. Every entry is
 * derived from the tool call's own recorded data (arguments, fileDiffs,
 * changes/patch) — no diff is simulated and no statistic is invented. When a
 * tool call did not record enough data to count lines, the stats stay
 * `null` and the UI shows the file without numbers.
 */

import type { TranscriptViewMessage } from '../../../ai/server/types';
import { computeEditLineStats } from './activityAggregation';

export interface TurnFileChange {
  filePath: string;
  /** 'edit' | 'write' | 'delete' | 'create' | 'change' | 'bash' */
  operation: string;
  /** Added lines from real recorded data, or null when unknown. */
  added: number | null;
  /** Removed lines from real recorded data, or null when unknown. */
  removed: number | null;
  /** Original tool arguments; can be passed to DiffViewer as `edit`. */
  diffSource: unknown;
  /** Index of the most recent message that touched this file. */
  messageIndex: number;
  toolName: string;
}

interface ArgsLike {
  file_path?: unknown;
  filePath?: unknown;
  path?: unknown;
  command?: unknown;
  replacements?: unknown;
  content?: unknown;
}

const EDIT_TOOL_NAMES = new Set([
  'edit', 'write', 'multi_edit', 'multiedit', 'apply_patch', 'applypatch',
  'file_change', 'notebookedit', 'replace',
]);

function stripName(toolName: string): string {
  const match = toolName.trim().match(/^mcp__[^_]+(?:_[^_]+)*__(.+)$/);
  return (match ? match[1] : toolName.trim()).toLowerCase();
}

function argsOf(message: TranscriptViewMessage): ArgsLike {
  return (message.toolCall?.arguments ?? {}) as ArgsLike;
}

function pathOf(message: TranscriptViewMessage): string | undefined {
  const tool = message.toolCall;
  if (!tool) return undefined;
  if (tool.targetFilePath) return tool.targetFilePath;
  const args = argsOf(message);
  const raw = args.file_path ?? args.filePath ?? args.path;
  return typeof raw === 'string' && raw ? raw : undefined;
}

/** Count +/− lines from a real unified-style patch text. */
function patchLineStats(patch: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) added += 1;
    else if (line.startsWith('-')) removed += 1;
  }
  return { added, removed };
}

/**
 * Index of the message that starts the current turn (last non-optimistic
 * user message), or -1 when there is none (whole session).
 */
export function findCurrentTurnStart(messages: readonly TranscriptViewMessage[]): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].type === 'user_message' && !messages[i].optimistic) return i;
  }
  return -1;
}

/**
 * All files the current turn changed, in first-touched order, merged per
 * file (stats summed, most recent diff source kept).
 */
export function extractTurnFileChanges(messages: readonly TranscriptViewMessage[]): TurnFileChange[] {
  const turnStart = findCurrentTurnStart(messages);
  const byPath = new Map<string, TurnFileChange>();

  for (let i = Math.max(0, turnStart + 1); i < messages.length; i++) {
    const message = messages[i];
    if (message.type !== 'tool_call') continue;
    const tool = message.toolCall;
    if (!tool) continue;

    const name = stripName(tool.toolName);
    const args = argsOf(message);

    if (EDIT_TOOL_NAMES.has(name)) {
      const filePath = pathOf(message);
      if (!filePath) continue;
      const stats = computeEditLineStats(message);
      const isDelete = name === 'file_change' && Array.isArray(args.replacements)
        && (args.replacements as Array<{ op?: string }>).some(r => r?.op === 'delete');
      const existing = byPath.get(filePath);
      const change: TurnFileChange = {
        filePath,
        operation: isDelete ? 'delete' : name === 'write' ? 'write' : 'edit',
        added: stats?.added ?? null,
        removed: stats?.removed ?? null,
        diffSource: tool.arguments,
        messageIndex: i,
        toolName: tool.toolName,
      };
      if (existing) {
        existing.added = addedSum(existing.added, change.added);
        existing.removed = addedSum(existing.removed, change.removed);
        existing.diffSource = tool.arguments;
        existing.messageIndex = i;
        if (change.operation === 'delete') existing.operation = 'delete';
      } else {
        byPath.set(filePath, change);
      }
      continue;
    }

    // Codex/apply_patch style `changes: [{path, patch}]`
    if (Array.isArray((tool as { changes?: unknown }).changes)) {
      for (const entry of (tool as { changes: Array<{ path?: unknown; patch?: unknown }> }).changes) {
        if (!entry || typeof entry.path !== 'string') continue;
        const stats = typeof entry.patch === 'string' ? patchLineStats(entry.patch) : undefined;
        const existing = byPath.get(entry.path);
        if (existing) {
          if (stats) {
            existing.added = addedSum(existing.added, stats.added);
            existing.removed = addedSum(existing.removed, stats.removed);
          }
          existing.diffSource = tool.arguments;
          existing.messageIndex = i;
        } else {
          byPath.set(entry.path, {
            filePath: entry.path,
            operation: 'change',
            added: stats?.added ?? null,
            removed: stats?.removed ?? null,
            diffSource: { filePath: entry.path, replacements: undefined, content: undefined, old_string: undefined, new_string: undefined },
            messageIndex: i,
            toolName: tool.toolName,
          });
        }
      }
      continue;
    }

    // Bash results with recorded per-file diffs (real worker-computed stats)
    if (tool.fileDiffs && tool.fileDiffs.length > 0) {
      for (const diff of tool.fileDiffs) {
        if (!diff || typeof diff.filePath !== 'string') continue;
        const existing = byPath.get(diff.filePath);
        const stats = typeof diff.linesAdded === 'number' || typeof diff.linesRemoved === 'number'
          ? { added: diff.linesAdded ?? 0, removed: diff.linesRemoved ?? 0 }
          : undefined;
        if (existing) {
          if (stats) {
            existing.added = addedSum(existing.added, stats.added);
            existing.removed = addedSum(existing.removed, stats.removed);
          }
        } else {
          byPath.set(diff.filePath, {
            filePath: diff.filePath,
            operation: diff.operation || 'change',
            added: diff.linesAdded ?? null,
            removed: diff.linesRemoved ?? null,
            diffSource: {
              filePath: diff.filePath,
              replacements: diff.diffs?.map(d => ({ oldText: d.oldString, newText: d.newString })),
              content: diff.content,
            },
            messageIndex: i,
            toolName: tool.toolName,
          });
        }
      }
    }
  }

  return [...byPath.values()];
}

function addedSum(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

/** Totals for the overview header; null parts are simply omitted. */
export function sumTurnFileStats(changes: readonly TurnFileChange[]): {
  added: number | null;
  removed: number | null;
} {
  let added: number | null = null;
  let removed: number | null = null;
  for (const change of changes) {
    if (change.added !== null) added = (added ?? 0) + change.added;
    if (change.removed !== null) removed = (removed ?? 0) + change.removed;
  }
  return { added, removed };
}
