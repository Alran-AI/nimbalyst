/**
 * Platform projects in the Project Manager: list the company's projects, open one as a working
 * copy synced with Ottili Files, and report that copy's sync status.
 */
import { app } from 'electron';
import { safeHandle } from '../utils/ipcRegistry';
import { logger } from '../utils/logger';
import { isPlatformConnected } from '../services/platform/platformClient';
import { getPlatformMember } from '../services/platform/PlatformAccount';
import { listPlatformProjects, openPlatformProject } from '../services/platform/platformProjects';
import { getProjectSyncStatus, startProjectSync } from '../services/platform/projectSyncManager';
import { startSessionMirror } from '../services/platform/sessionMirrorManager';
import { openWorkspaceWindow } from '../window/WorkspaceManagerWindow';

function failure(error: unknown) {
  return { success: false as const, error: error instanceof Error ? error.message : String(error) };
}

export function registerPlatformProjectsHandlers(): void {
  safeHandle('platform-projects:list', async () => {
    if (!isPlatformConnected()) return { success: true as const, available: false, projects: [] };
    try {
      const projects = await listPlatformProjects();
      return {
        success: true as const,
        available: true,
        projects: projects.map((project) => ({
          projectId: project.project_id,
          name: project.name,
          description: project.description,
          updatedAt: project.updated_at,
        })),
      };
    } catch (error) {
      logger.main.warn('[PlatformProjects] list failed', error);
      return failure(error);
    }
  });

  safeHandle('platform-projects:open', async (_event, projectId: string) => {
    try {
      if (typeof projectId !== 'string' || projectId.length === 0) throw new Error('platform-projects:open requires projectId');
      if (!isPlatformConnected()) throw new Error('The Ottili Platform is not connected to this Alran instance');
      const opened = await openPlatformProject(projectId, app.getPath('home'));
      const member = getPlatformMember();
      await startProjectSync(opened, member?.displayName ?? member?.subjectId ?? 'member', (message) =>
        logger.main.warn(`[ProjectSync ${projectId}] ${message}`));
      // The agent sessions recorded on the Platform are back before the window lists them.
      await startSessionMirror(opened, (message) => logger.main.info(`[Sessions ${projectId}] ${message}`));
      await openWorkspaceWindow(opened.workingCopy);
      return { success: true as const, workspacePath: opened.workingCopy };
    } catch (error) {
      logger.main.warn('[PlatformProjects] open failed', error);
      return failure(error);
    }
  });

  safeHandle('platform-projects:sync-status', async (_event, workspacePath: string) => {
    if (typeof workspacePath !== 'string' || workspacePath.length === 0) throw new Error('platform-projects:sync-status requires workspacePath');
    return getProjectSyncStatus(workspacePath);
  });
}
