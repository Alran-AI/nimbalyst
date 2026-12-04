/**
 * Activity aggregation for the compact transcript mode.
 *
 * Pure projection over existing `TranscriptViewMessage` rows. It never
 * mutates or replaces the original messages — every group only *references*
 * the tool messages it summarises (by index), so the full technical detail
 * stays available and the grouping stays reproducible across reloads: the
 * same canonical events project to the same messages, which group the same
 * way.
 *
 * Rules:
 * 1. Consecutive tool calls of the same category form one group.
 * 2. Interactive widget tools (permissions, plan mode, questions, commit
 *    proposals), subagents, and teammate tools are never grouped — they need
 *    to stay individually visible and actionable.
 * 3. Assistant messages (and user messages) already terminate a tool run in
 *    `computeTranscriptRowInfos`, so they act as natural group boundaries.
 * 4. Errors are surfaced on the group row itself; they are never buried.
 */

import type { TranscriptViewMessage } from '../../../ai/server/types';
import { isInteractiveWidgetTool } from '../../../ai/server/interactivePromptTools';

export type ActivityCategory =
  | 'shell'
  | 'read'
  | 'edit'
  | 'search'
  | 'browser'
  | 'background'
  | 'other';

export interface ActivityEntryRef {
  /** Index of the message in the array the rows were computed from. */
  index: number;
  message: TranscriptViewMessage;
}

export interface ActivityGroup {
  /** Stable across re-renders and reloads: category + first entry index. */
  id: string;
  category: ActivityCategory;
  /** Human-readable one-line label, e.g. "Ran 3 shell commands". */
  label: string;
  /** Optional short preview (first command / file name), may be undefined. */
  preview?: string;
  /** Real diff line stats for edit groups; undefined when no data is available. */
  added?: number;
  removed?: number;
  isRunning: boolean;
  hasError: boolean;
  errorCount: number;
  /** Sum of entry durations, only when every entry has one. */
  durationMs?: number;
  startedAt: number;
  endedAt?: number;
  entries: ActivityEntryRef[];
}

export type ActivityRow =
  | { kind: 'group'; group: ActivityGroup }
  | { kind: 'card'; entry: ActivityEntryRef };

const SHELL_TOOLS = new Set([
  'bash',
  'shell',
  'run',
  'run_command',
  'runcommand',
  'command_execution',
  'exec_command',
  'terminal',
  'execute_command',
]);

const READ_TOOLS = new Set(['read', 'read_file', 'readfile', 'readnotebook', 'view', 'cat_file']);

const EDIT_TOOLS = new Set([
  'edit',
  'write',
  'multi_edit',
  'multiedit',
  'apply_patch',
  'applypatch',
  'file_change',
  'notebookedit',
  'replace',
]);

const SEARCH_TOOLS = new Set([
  'grep',
  'glob',
  'search',
  'search_files',
  'searchfiles',
  'find_files',
  'findfiles',
  'ripgrep',
  'web_search',
  'websearch',
]);

const BROWSER_TOOLS = new Set([
  'browser',
  'browser_action',
  'navigate',
  'click',
  'type_text',
  'screenshot',
]);

const BACKGROUND_TOOLS = new Set(['task', 'task_spawn', 'task_wait', 'task_output', 'task_query']);

function stripName(toolName: string | null | undefined): string {
  if (!toolName) return '';
  const trimmed = toolName.trim();
  if (!trimmed) return '';
  // MCP tools arrive as mcp__<server>__<tool>; classify by the bare name.
  const match = trimmed.match(/^mcp__[^_]+(?:_[^_]+)*__(.+)$/);
  const bare = match ? match[1] : trimmed;
  return bare.toLowerCase();
}

/** Category for one tool call; `null` means "never group this entry". */
function categorize(message: TranscriptViewMessage): ActivityCategory | null {
  if (message.type === 'subagent') return null;
  if (message.type === 'interactive_prompt') return null;
  if (message.type !== 'tool_call') return null;
  const tool = message.toolCall;
  if (!tool) return null;
  if (isInteractiveWidgetTool(tool.toolName)) return null;

  const name = stripName(tool.toolName);
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (READ_TOOLS.has(name)) return 'read';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (BROWSER_TOOLS.has(name)) return 'browser';
  if (BACKGROUND_TOOLS.has(name)) return 'background';
  if (SEARCH_TOOLS.has(name)) return 'search';
  return 'other';
}

function countLines(text: unknown): number {
  if (typeof text !== 'string' || text === '') return 0;
  return text.split('\n').length;
}

function filePathOf(message: TranscriptViewMessage): string | undefined {
  const tool = message.toolCall;
  if (!tool) return undefined;
  if (tool.targetFilePath) return tool.targetFilePath;
  const args = tool.arguments ?? {};
  const raw = args.file_path ?? args.path ?? args.filePath;
  return typeof raw === 'string' && raw ? raw : undefined;
}

function baseName(path: string): string {
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

/**
 * Real +/− line stats for one edit tool call, derived only from data that is
 * actually present (fileDiffs or the tool arguments). Returns undefined when
 * no trustworthy data is available — the UI must not invent stats.
 */
export function computeEditLineStats(message: TranscriptViewMessage): {
  added: number;
  removed: number;
} | undefined {
  const tool = message.toolCall;
  if (!tool) return undefined;

  // Codex apply_patch and the diff worker record real per-file stats.
  const fileDiffs = tool.fileDiffs;
  if (fileDiffs && fileDiffs.length > 0) {
    let added = 0;
    let removed = 0;
    let haveAny = false;
    for (const diff of fileDiffs) {
      if (typeof diff.linesAdded === 'number') {
        added += diff.linesAdded;
        haveAny = true;
      }
      if (typeof diff.linesRemoved === 'number') {
        removed += diff.linesRemoved;
        haveAny = true;
      }
    }
    return haveAny ? { added, removed } : undefined;
  }

  const name = stripName(tool.toolName);
  const args = tool.arguments ?? {};

  if (name === 'file_change' || name === 'apply_patch' || name === 'applypatch') {
    const replacements = args.replacements;
    if (!Array.isArray(replacements)) return undefined;
    let added = 0;
    let removed = 0;
    let haveAny = false;
    for (const replacement of replacements) {
      if (!replacement || typeof replacement !== 'object') continue;
      const r = replacement as { op?: string; oldText?: unknown; newText?: unknown };
      if (r.op === 'create' || r.op === 'insert') {
        if (typeof r.newText === 'string') {
          added += countLines(r.newText);
          haveAny = true;
        }
      } else if (r.op === 'delete') {
        if (typeof r.oldText === 'string') {
          removed += countLines(r.oldText);
          haveAny = true;
        }
      } else if (r.op === 'update') {
        if (typeof r.newText === 'string') {
          added += countLines(r.newText);
          haveAny = true;
        }
        if (typeof r.oldText === 'string') {
          removed += countLines(r.oldText);
          haveAny = true;
        }
      }
    }
    return haveAny ? { added, removed } : undefined;
  }

  if (name === 'edit') {
    const { oldString, newString, old_string, new_string } = args as {
      oldString?: unknown; newString?: unknown; old_string?: unknown; new_string?: unknown;
    };
    const oldText = old_string ?? oldString;
    const newText = new_string ?? newString;
    if (typeof oldText !== 'string' && typeof newText !== 'string') return undefined;
    return { added: countLines(newText), removed: countLines(oldText) };
  }

  if (name === 'write' || name === 'notebookedit' || name === 'multi_edit' || name === 'multiedit') {
    const content = (args as { content?: unknown }).content;
    if (typeof content !== 'string') return undefined;
    return { added: countLines(content), removed: 0 };
  }

  return undefined;
}

function shellCommandOf(message: TranscriptViewMessage): string | undefined {
  const tool = message.toolCall;
  if (!tool) return undefined;
  const args = tool.arguments ?? {};
  const raw =
    (args as { command?: unknown }).command ??
    (Array.isArray((args as { commands?: unknown }).commands)
      ? ((args as { commands: string[] }).commands[0] ?? '')
      : undefined) ??
    tool.description;
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const oneLine = raw.replace(/\s+/g, ' ').trim();
  return oneLine.length > 80 ? `${oneLine.slice(0, 79)}…` : oneLine;
}

function truncatePreview(text: string, max = 60): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface GroupAccumulator {
  category: ActivityCategory;
  entries: ActivityEntryRef[];
}

function buildGroup(category: ActivityCategory, entries: ActivityEntryRef[]): ActivityGroup {
  const count = entries.length;
  const first = entries[0];
  const isRunning = entries.some(e => e.message.toolCall?.status === 'running');
  const errorCount = entries.filter(e => e.message.toolCall?.isError).length;

  let label: string;
  let preview: string | undefined;
  let added: number | undefined;
  let removed: number | undefined;

  switch (category) {
    case 'shell':
      label = isRunning
        ? count === 1
          ? 'Running shell command'
          : `Running ${count} shell commands`
        : count === 1
          ? 'Ran 1 shell command'
          : `Ran ${count} shell commands`;
      preview = shellCommandOf(first.message);
      break;
    case 'read':
      label = isRunning
        ? count === 1
          ? 'Reading file'
          : `Reading ${count} files`
        : count === 1
          ? 'Read 1 file'
          : `Read ${count} files`;
      preview = filePathOf(first.message) ? baseName(filePathOf(first.message)!) : undefined;
      break;
    case 'edit': {
      const files = new Set<string>();
      for (const entry of entries) {
        const path = filePathOf(entry.message);
        if (path) files.add(path);
      }
      let statsAdded = 0;
      let statsRemoved = 0;
      let haveStats = false;
      for (const entry of entries) {
        const stats = computeEditLineStats(entry.message);
        if (stats) {
          statsAdded += stats.added;
          statsRemoved += stats.removed;
          haveStats = true;
        }
      }
      if (haveStats) {
        added = statsAdded;
        removed = statsRemoved;
      }
      if (count === 1) {
        const path = filePathOf(first.message);
        label = path ? `Edited ${baseName(path)}` : 'Edited 1 file';
      } else {
        const fileCount = files.size > 0 ? files.size : count;
        label = fileCount === 1 ? 'Edited 1 file' : `Edited ${fileCount} files`;
      }
      preview = files.size === 1 ? baseName([...files][0]) : undefined;
      break;
    }
    case 'search':
      label = isRunning
        ? count === 1
          ? 'Searching'
          : `Searching (${count} in progress)`
        : count === 1
          ? 'Ran 1 search'
          : `Ran ${count} searches`;
      break;
    case 'browser':
      label = count === 1 ? 'Used browser' : `Used browser ${count} times`;
      break;
    case 'background':
      label = isRunning
        ? count === 1
          ? 'Started background task'
          : `Started ${count} background tasks`
        : count === 1
          ? 'Completed background task'
          : `Completed ${count} background tasks`;
      break;
    default: {
      const names = new Set(entries.map(e => e.message.toolCall?.toolDisplayName || e.message.toolCall?.toolName || '').filter(Boolean));
      if (count === 1) {
        const single = names.values().next().value;
        label = typeof single === 'string' && single ? single : 'Called 1 tool';
      } else {
        label = `Called ${count} tools`;
      }
      break;
    }
  }

  let durationMs: number | undefined;
  const durations = entries.map(e => e.message.toolCall?.durationMs);
  if (durations.every(d => typeof d === 'number')) {
    durationMs = durations.reduce((sum, d) => sum + (d as number), 0);
  }

  const startedAt = Math.min(...entries.map(e => e.message.createdAt.getTime()));
  const terminalTimes = entries
    .map(e => e.message.createdAt.getTime())
    .filter(t => !isNaN(t));
  const allDone = !isRunning;
  const endedAt = allDone && terminalTimes.length > 0 ? Math.max(...terminalTimes) : undefined;

  return {
    id: `${category}:${first.index}`,
    category,
    label,
    preview,
    added,
    removed,
    isRunning,
    hasError: errorCount > 0,
    errorCount,
    durationMs,
    startedAt,
    endedAt,
    entries,
  };
}

/**
 * Compute the compact activity rows for one tool run.
 *
 * Input: the tool messages of a run, each with its index in the *full*
 * message array (stable across reloads because projection order is stable).
 * Output preserves the original temporal order: groups and standalone cards
 * appear exactly where the underlying entries did.
 */
export function computeActivityRows(entries: ActivityEntryRef[]): ActivityRow[] {
  const rows: ActivityRow[] = [];
  let current: GroupAccumulator | null = null;

  const flush = () => {
    if (current) {
      rows.push({ kind: 'group', group: buildGroup(current.category, current.entries) });
      current = null;
    }
  };

  for (const entry of entries) {
    const category = categorize(entry.message);
    if (category === null) {
      flush();
      rows.push({ kind: 'card', entry });
      continue;
    }
    if (current && current.category === category) {
      current.entries.push(entry);
    } else {
      flush();
      current = { category, entries: [entry] };
    }
  }
  flush();

  return rows;
}
