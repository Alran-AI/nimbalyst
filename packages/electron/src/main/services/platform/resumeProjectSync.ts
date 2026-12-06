/**
 * Start the Ottili Files sync for a project window the app restored on its own (after an instance
 * restart), not only for one opened from the Project Manager. A working copy without its sync
 * would let edits pile up locally that Files never sees.
 */
import * as path from 'node:path';
import { isPlatformConnected } from './platformClient';
import { getPlatformMember } from './PlatformAccount';
import { openPlatformProject } from './platformProjects';
import { isPlatformProjectWorkspace, startProjectSync } from './projectSyncManager';
import { startSessionMirror } from './sessionMirrorManager';
import { startMemorySync } from './memorySyncManager';

const PROJECT_ID = /^proj_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{20}$/;

/** The Platform project id when `workspacePath` is a working copy under `<home>/projects`. */
export function platformProjectIdOf(workspacePath: string, homeDir: string): string | null {
  const resolved = path.resolve(workspacePath);
  if (path.dirname(resolved) !== path.join(homeDir, 'projects')) return null;
  const id = path.basename(resolved);
  return PROJECT_ID.test(id) ? id : null;
}

export async function resumeProjectSync(workspacePath: string, homeDir: string, log: (message: string) => void): Promise<boolean> {
  const projectId = platformProjectIdOf(workspacePath, homeDir);
  if (projectId === null || !isPlatformConnected() || isPlatformProjectWorkspace(path.resolve(workspacePath))) return false;
  const opened = await openPlatformProject(projectId, homeDir);
  const member = getPlatformMember();
  await startProjectSync(opened, member?.displayName ?? member?.subjectId ?? 'member', log);
  await startSessionMirror(opened, log);
  await startMemorySync(opened, log);
  return true;
}
