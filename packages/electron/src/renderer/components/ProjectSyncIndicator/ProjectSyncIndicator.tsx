/**
 * The Ottili Files sync of a Platform project, in the file sidebar header: one icon for synced, syncing or failing,
 * and on click the recent conflicts and failures. Renders nothing for a folder that is not a synced Platform project.
 */
import React, { useEffect, useState } from 'react';
import { useAtomValue } from 'jotai';
import {
  FloatingPortal,
  flip,
  offset,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useInteractions,
  useRole,
} from '@floating-ui/react';
import { platformSyncStatusAtom, type PlatformSyncStatus } from '../../store/atoms/platformSync';
import { loadPlatformSyncStatus } from '../../store/listeners/platformSyncListeners';

const NOTICE_LABELS: Record<string, string> = {
  'conflict-copy': 'Conflict: your version was kept as a copy',
  merged: 'Merged with changes from Ottili Files',
  'remote-only': 'Kept in Ottili Files only (too large to download)',
  'not-stored-empty': 'Not stored: Ottili Files does not keep empty files',
  'kept-after-remote-delete': 'Kept here although it was deleted in Ottili Files',
};

export function describeSyncStatus(status: PlatformSyncStatus): { icon: string; label: string } {
  if (status.state === 'failing') return { icon: 'cloud_off', label: 'Sync with Ottili Files is failing' };
  if (status.state === 'syncing') {
    return { icon: 'cloud_sync', label: `Syncing ${status.pendingChanges} change${status.pendingChanges === 1 ? '' : 's'} with Ottili Files` };
  }
  return { icon: 'cloud_done', label: 'Synced with Ottili Files' };
}

const time = (iso: string) => new Date(iso).toLocaleTimeString();

export function ProjectSyncIndicator({ workspacePath }: { workspacePath: string }) {
  const status = useAtomValue(platformSyncStatusAtom(workspacePath));
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: 'bottom-start',
    middleware: [offset(6), flip({ padding: 8 }), shift({ padding: 8 })],
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([useClick(context), useDismiss(context), useRole(context, { role: 'dialog' })]);

  useEffect(() => {
    void loadPlatformSyncStatus(workspacePath);
  }, [workspacePath]);

  useEffect(() => {
    // Opening shows the newest state, including when the last step succeeded.
    if (open) void loadPlatformSyncStatus(workspacePath);
  }, [open, workspacePath]);

  if (!status) return null;
  const { icon, label } = describeSyncStatus(status);
  const notices = status.notices.slice(-8).reverse();
  const failures = status.failures.slice(-5).reverse();
  const tone = status.state === 'failing' ? 'text-[var(--nim-error)]' : 'text-[var(--nim-text-faint)]';

  return (
    <>
      <button
        ref={refs.setReference}
        data-testid="project-sync-indicator"
        data-sync-state={status.state}
        className={`project-sync-indicator workspace-action-button bg-transparent border-none p-1.5 cursor-pointer rounded flex items-center justify-center relative hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)] ${tone}`}
        title={label}
        aria-label={label}
        {...getReferenceProps()}
      >
        <span className="material-symbols-outlined" style={{ fontSize: '20px' }}>{icon}</span>
        {notices.length > 0 && status.state !== 'failing' && (
          <span className="project-sync-indicator-dot absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-[var(--nim-warning)]" />
        )}
      </button>
      {open && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            style={floatingStyles}
            className="project-sync-popover z-[10010] w-80 max-h-96 overflow-y-auto rounded-lg border border-nim bg-nim-secondary shadow-2xl p-3 text-xs select-text"
            {...getFloatingProps()}
          >
            <div className="font-medium text-[var(--nim-text)] mb-1">{label}</div>
            <div className="text-[var(--nim-text-muted)] mb-2">
              {status.trackedFiles} file{status.trackedFiles === 1 ? '' : 's'} tracked
              {status.lastSyncedAt ? ` · last synced ${time(status.lastSyncedAt)}` : ''}
            </div>
            {failures.length > 0 && (
              <div className="project-sync-failures mb-2">
                <div className="nim-section-label mb-1">Failures</div>
                {failures.map((failure) => (
                  <div key={`${failure.at}-${failure.message}`} className="text-[var(--nim-error)] mb-1 break-words">
                    {time(failure.at)} · {failure.message}
                  </div>
                ))}
              </div>
            )}
            {notices.length > 0 && (
              <div className="project-sync-notices">
                <div className="nim-section-label mb-1">Recent</div>
                {notices.map((notice, index) => (
                  <div key={`${notice.kind}-${notice.path}-${index}`} className="mb-1 break-words">
                    <span className="text-[var(--nim-text)]">{notice.path}</span>
                    <span className="text-[var(--nim-text-muted)]"> · {NOTICE_LABELS[notice.kind] ?? notice.kind}</span>
                  </div>
                ))}
              </div>
            )}
            {failures.length === 0 && notices.length === 0 && (
              <div className="text-[var(--nim-text-muted)]">Nothing to report.</div>
            )}
          </div>
        </FloatingPortal>
      )}
    </>
  );
}
