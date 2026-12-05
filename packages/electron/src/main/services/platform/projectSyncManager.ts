/**
 * Runs the working-copy sync of every Platform project this instance has open.
 *
 * Opening a project builds (or resumes) its working copy from Ottili Files before the window opens,
 * then follows local changes through the shared workspace watcher and remote changes through the
 * change feed. Status (conflicts, files kept local, failures) is kept per project for the UI.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as ottiliFiles from './ottiliFiles';
import { ProjectSync, type SyncNotice } from './projectSync';
import { ProjectSyncQueue } from './projectSyncQueue';
import type { OpenedProject } from './platformProjects';
import * as workspaceEventBus from '../../file/WorkspaceEventBus';

export type ProjectSyncState = 'synced' | 'syncing' | 'failing';

export interface ProjectSyncStatus {
  projectId: string;
  workspacePath: string;
  /** syncing: changes wait or run; failing: the newest step failed (see `failures`); synced otherwise. */
  state: ProjectSyncState;
  pendingChanges: number;
  lastSyncedAt: string | null;
  cursor: number;
  trackedFiles: number;
  notices: SyncNotice[];
  failures: Array<{ at: string; message: string }>;
}

interface Running {
  projectId: string;
  sync: ProjectSync;
  queue: ProjectSyncQueue;
  notices: SyncNotice[];
  failures: Array<{ at: string; message: string }>;
}

const SUBSCRIBER = 'alran-ottili-files-sync';
const statusListeners = new Set<(status: ProjectSyncStatus) => void>();
/** The last summary sent per working copy: a poll that changes nothing sends nothing. */
const lastSent = new Map<string, string>();

/** Called with a project's status whenever its state, pending changes, notices or failures change. */
export function onProjectSyncStatus(listener: (status: ProjectSyncStatus) => void): () => void {
  statusListeners.add(listener);
  return () => { statusListeners.delete(listener); };
}

function announce(workspacePath: string): void {
  if (statusListeners.size === 0) return;
  const status = getProjectSyncStatus(workspacePath);
  if (!status) return;
  const summary = `${status.state}|${status.pendingChanges}|${status.notices.length}|${status.failures.at(-1)?.at ?? ''}`;
  if (lastSent.get(workspacePath) === summary) return;
  lastSent.set(workspacePath, summary);
  for (const listener of statusListeners) {
    try { listener(status); } catch { /* a status listener never breaks the sync */ }
  }
}
const running = new Map<string, Running>();
/** Starts in progress: a second start of the same working copy waits for the first. */
const starting = new Map<string, Promise<void>>();

export function startProjectSync(
  opened: OpenedProject,
  memberLabel: string,
  log: (message: string) => void,
): Promise<void> {
  if (running.has(opened.workingCopy)) return Promise.resolve();
  const pending = starting.get(opened.workingCopy);
  if (pending) return pending;
  const start = startOnce(opened, memberLabel, log).finally(() => starting.delete(opened.workingCopy));
  starting.set(opened.workingCopy, start);
  return start;
}

async function startOnce(
  opened: OpenedProject,
  memberLabel: string,
  log: (message: string) => void,
): Promise<void> {
  await fs.mkdir(opened.workingCopy, { recursive: true });
  const sync = new ProjectSync({
    root: opened.workingCopy,
    rootFolderId: opened.rootFolderId,
    remote: ottiliFiles,
    memberLabel,
    log,
  });
  await sync.load();
  // The first pull decides what the window opens on, so it runs (and may fail) before the window.
  await sync.pull();
  const queue = new ProjectSyncQueue(sync, opened.workingCopy, { log, onActivity: () => announce(opened.workingCopy) });
  const state: Running = { projectId: opened.project.project_id, sync, queue, notices: sync.drainNotices(), failures: [] };
  running.set(opened.workingCopy, state);
  await workspaceEventBus.subscribe(opened.workingCopy, SUBSCRIBER, {
    onAdd: (filePath) => queue.onChanged(filePath),
    onChange: (filePath) => queue.onChanged(filePath),
    onUnlink: (filePath) => queue.onRemoved(filePath),
  });
  queue.startPolling();
  announce(opened.workingCopy);
}

export async function stopProjectSync(workspacePath: string): Promise<void> {
  const state = running.get(workspacePath);
  if (!state) return;
  running.delete(workspacePath);
  lastSent.delete(workspacePath);
  workspaceEventBus.unsubscribe(workspacePath, SUBSCRIBER);
  state.queue.stop();
  await state.queue.idle();
}

export function getProjectSyncStatus(workspacePath: string): ProjectSyncStatus | null {
  const state = running.get(workspacePath);
  if (!state) return null;
  state.notices.push(...state.sync.drainNotices());
  state.failures.push(...state.queue.drainFailures().map((failure) => ({ at: failure.at.toISOString(), message: failure.message })));
  // Bounded: the newest 200 of each are enough to show and to act on.
  state.notices.splice(0, Math.max(0, state.notices.length - 200));
  state.failures.splice(0, Math.max(0, state.failures.length - 200));
  const activity = state.queue.activity();
  return {
    projectId: state.projectId,
    workspacePath,
    state: activity.failing ? 'failing' : activity.pending + activity.running > 0 ? 'syncing' : 'synced',
    pendingChanges: activity.pending + activity.running,
    lastSyncedAt: activity.lastSyncedAt ? activity.lastSyncedAt.toISOString() : null,
    cursor: state.sync.state.cursor,
    trackedFiles: Object.keys(state.sync.state.files).length,
    notices: [...state.notices],
    failures: [...state.failures],
  };
}

export function isPlatformProjectWorkspace(workspacePath: string): boolean {
  return running.has(workspacePath);
}

/** The Ottili Files id of a synced file, by its absolute path in an open project's working copy. */
export function locateSyncedFile(absPath: string): { workspacePath: string; fileId: string } | null {
  for (const [workspacePath, state] of running) {
    const rel = path.relative(workspacePath, absPath);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue;
    const entry = state.sync.state.files[rel.split(path.sep).join('/')];
    return entry && entry.fileId ? { workspacePath, fileId: entry.fileId } : null;
  }
  return null;
}
