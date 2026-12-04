/**
 * Turn changes overview: a persistent, live-updating list of every file the
 * current turn changed, with real per-file diff statistics and an expandable
 * diff for each file (rendered from the tool call's own recorded data).
 *
 * The floating button sits at the bottom-right of the transcript; the panel
 * overlays the transcript on the right. Opening or closing the panel does not
 * affect the agent run — this is a pure read-only view over the transcript.
 */

import React, { useMemo, useState } from 'react';
import type { TurnFileChange } from '../utils/turnFileChanges';
import { sumTurnFileStats } from '../utils/turnFileChanges';
import { DiffViewer } from './DiffViewer';
import { MaterialSymbol } from '../../icons/MaterialSymbol';

const OPERATION_ICONS: Record<string, string> = {
  edit: 'edit',
  write: 'insert_drive_file',
  create: 'note_add',
  delete: 'delete',
  change: 'transform',
  bash: 'terminal',
};

function fileDisplayName(filePath: string): { name: string; dir: string } {
  const parts = filePath.split('/');
  const name = parts[parts.length - 1] || filePath;
  const dir = parts.length > 1 ? `${parts.slice(0, -1).join('/')}/` : '';
  return { name, dir };
}

const TurnChangesFileRow: React.FC<{
  change: TurnFileChange;
  onOpenFile?: (filePath: string) => void;
}> = ({ change, onOpenFile }) => {
  const [expanded, setExpanded] = useState(false);
  const { name, dir } = fileDisplayName(change.filePath);

  return (
    <div className="border-b border-[var(--nim-border)] last:border-b-0">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(v => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-[var(--nim-bg-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nim-accent)]"
        title={expanded ? 'Hide diff' : 'Show diff'}
      >
        <MaterialSymbol icon={OPERATION_ICONS[change.operation] ?? 'description'} size={14} className="shrink-0 text-[var(--nim-text-muted)]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-[var(--nim-text)]">{name}</span>
          {dir && <span className="block truncate text-[10px] text-[var(--nim-text-faint)]">{dir}</span>}
        </span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums">
          {change.added !== null && change.added > 0 && (
            <span className="text-[var(--nim-success)]">+{change.added}</span>
          )}
          {change.removed !== null && change.removed > 0 && (
            <span className="ml-1 text-[var(--nim-error)]">−{change.removed}</span>
          )}
        </span>
        <MaterialSymbol
          icon={expanded ? 'expand_less' : 'chevron_right'}
          size={14}
          className="shrink-0 text-[var(--nim-text-faint)]"
        />
      </button>
      {expanded && (
        <div className="px-3 pb-2">
          <DiffViewer
            edit={change.diffSource as Record<string, unknown>}
            filePath={change.filePath}
            maxHeight="16rem"
            onOpenFile={onOpenFile}
          />
        </div>
      )}
    </div>
  );
};

export interface TurnChangesPanelProps {
  changes: readonly TurnFileChange[];
  /** Whether the transcript is still processing the current turn. */
  isProcessing?: boolean;
  onOpenFile?: (filePath: string) => void;
}

/**
 * Floating button + overlay panel. `changes` is recomputed by the parent
 * whenever the transcript messages change, so the overview updates live.
 */
export const TurnChangesPanel: React.FC<TurnChangesPanelProps> = ({
  changes,
  isProcessing,
  onOpenFile,
}) => {
  const [open, setOpen] = useState(false);
  const totals = useMemo(() => sumTurnFileStats(changes), [changes]);
  const hasChanges = changes.length > 0;

  return (
    <>
      {/* Floating toggle (bottom-right, clear of the centred scroll button) */}
      <button
        type="button"
        aria-expanded={open}
        aria-label={open ? 'Close turn changes overview' : 'Show turn changes overview'}
        title={open ? 'Close turn changes' : 'Turn changes'}
        onClick={() => setOpen(v => !v)}
        className={`absolute bottom-3 right-3 z-20 flex items-center gap-1.5 rounded-full border border-[var(--nim-border)] bg-[var(--nim-bg-secondary)] px-3 py-1.5 text-xs shadow-sm transition-colors hover:bg-[var(--nim-bg-hover)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nim-accent)] ${hasChanges ? 'text-[var(--nim-text)]' : 'text-[var(--nim-text-faint)]'}`}
      >
        <MaterialSymbol icon="description" size={14} />
        <span>
          {isProcessing ? 'Changes so far' : 'Changes'}
          {hasChanges ? ` (${changes.length})` : ''}
        </span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Turn changes overview"
          className="absolute top-0 right-0 bottom-0 z-30 flex w-[min(22rem,90%)] flex-col border-l border-[var(--nim-border)] bg-[var(--nim-bg)] shadow-lg"
        >
          <div className="flex items-center gap-2 border-b border-[var(--nim-border)] bg-[var(--nim-bg-secondary)] p-3">
            <MaterialSymbol icon="history" size={16} className="text-[var(--nim-text-muted)]" />
            <span className="text-sm font-medium text-[var(--nim-text)]">This turn</span>
            {hasChanges && (
              <span className="font-mono text-[11px] tabular-nums text-[var(--nim-text-muted)]">
                {changes.length} file{changes.length !== 1 ? 's' : ''}
                {totals.added !== null && totals.added > 0 && (
                  <span className="text-[var(--nim-success)]"> +{totals.added}</span>
                )}
                {totals.removed !== null && totals.removed > 0 && (
                  <span className="text-[var(--nim-error)]"> −{totals.removed}</span>
                )}
              </span>
            )}
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close turn changes overview"
              className="ml-auto rounded p-1 text-[var(--nim-text-faint)] hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--nim-accent)]"
            >
              <MaterialSymbol icon="close" size={16} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">
            {hasChanges ? (
              changes.map(change => (
                <TurnChangesFileRow
                  key={change.filePath}
                  change={change}
                  onOpenFile={onOpenFile}
                />
              ))
            ) : (
              <div className="p-4 text-center text-xs text-[var(--nim-text-faint)]">
                No file changes in this turn yet.
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
