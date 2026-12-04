/**
 * Compact, expandable activity group row (Claude-Code-style transcript mode).
 *
 * One muted line summarises a group of consecutive same-category tool calls.
 * Expanding it reveals the original, fully detailed tool cards — the group
 * row is a pure presentation layer, collapsing/expanding never influences
 * execution.
 */

import React, { useEffect, useState } from 'react';
import type { ActivityGroup } from '../utils/activityAggregation';
import { MaterialSymbol } from '../../icons/MaterialSymbol';

const CATEGORY_ICONS: Record<ActivityGroup['category'], string> = {
  shell: 'terminal',
  read: 'insert_drive_file',
  edit: 'edit',
  search: 'manage_search',
  browser: 'language',
  background: 'rocket_launch',
  other: 'extension',
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const min = Math.floor(ms / 60_000);
  const sec = Math.round((ms % 60_000) / 1000);
  return sec > 0 ? `${min}m ${sec}s` : `${min}m`;
}

interface ActivityGroupRowProps {
  group: ActivityGroup;
  isExpanded: boolean;
  onToggle: (id: string) => void;
  /** Renders the original detailed tool cards for the group's entries. */
  renderEntries: (entries: ActivityGroup['entries']) => React.ReactNode;
}

/** Elapsed-seconds ticker while a group is still running. */
function useRunningElapsed(startedAt: number, isRunning: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isRunning) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isRunning]);
  if (!isRunning) return 0;
  return Math.max(0, Math.floor((now - startedAt) / 1000));
}

export const ActivityGroupRow = React.memo(function ActivityGroupRow({
  group,
  isExpanded,
  onToggle,
  renderEntries,
}: ActivityGroupRowProps) {
  const elapsed = useRunningElapsed(group.startedAt, group.isRunning);
  const showElapsed = group.isRunning && elapsed > 0;

  return (
    <div className="my-0.5">
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={() => onToggle(group.id)}
        className="group/activity flex w-full items-center gap-1.5 rounded px-2 py-0.5 text-left text-xs text-[var(--nim-text-muted)] hover:bg-[var(--nim-bg-secondary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nim-accent)]"
        title={isExpanded ? 'Collapse details' : 'Show details'}
      >
        <MaterialSymbol
          icon={CATEGORY_ICONS[group.category]}
          size={13}
          className="shrink-0 opacity-70"
        />
        <span
          className={
            group.hasError
              ? 'font-medium text-[var(--nim-error, var(--nim-text-danger))]'
              : undefined
          }
        >
          {group.label}
          {group.hasError ? ` · ${group.errorCount} failed` : ''}
        </span>
        {typeof group.added === 'number' || typeof group.removed === 'number' ? (
          <span className="shrink-0 font-mono tabular-nums">
            {typeof group.added === 'number' && group.added > 0 ? (
              <span className="text-[var(--nim-success, var(--nim-text-muted))]">+{group.added}</span>
            ) : null}
            {typeof group.removed === 'number' && group.removed > 0 ? (
              <span className="ml-1 text-[var(--nim-error, var(--nim-text-muted))]">−{group.removed}</span>
            ) : null}
          </span>
        ) : null}
        {group.preview ? (
          <span className="hidden max-w-[40%] truncate font-mono opacity-60 sm:inline" title={group.preview}>
            {group.preview}
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {showElapsed ? <span className="tabular-nums opacity-70">{elapsed}s</span> : null}
          {group.durationMs && !group.isRunning ? (
            <span className="tabular-nums opacity-60">{formatDuration(group.durationMs)}</span>
          ) : null}
          {group.hasError ? (
            <MaterialSymbol icon="error" size={13} className="text-[var(--nim-error, var(--nim-text-danger))]" />
          ) : group.isRunning ? (
            <MaterialSymbol icon="progress_activity" size={13} className="animate-spin" />
          ) : (
            <MaterialSymbol icon="check" size={13} className="opacity-50" />
          )}
          <MaterialSymbol
            icon={isExpanded ? 'expand_less' : 'chevron_right'}
            size={14}
            className="opacity-50 group-hover/activity:opacity-80"
          />
        </span>
      </button>
      {isExpanded ? (
        <div className="mt-0.5 space-y-1 pl-4 pr-1" role="region" aria-label={`${group.label} details`}>
          {renderEntries(group.entries)}
        </div>
      ) : null}
    </div>
  );
});
