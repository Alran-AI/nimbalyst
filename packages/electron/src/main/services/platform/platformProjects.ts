/**
 * Platform projects as Alran projects.
 *
 * A project is a `/v2/projects` project of the member's company. Its files live in one Ottili
 * Files folder, recorded on the project as `metadata.alran.files_root_folder_id` (written with the
 * project revision, so two members binding at once cannot both win). The binding is checked
 * against Files every time the project opens: a folder the member cannot read, or one of another
 * company, is refused rather than trusted.
 *
 * The working copy is `<home>/projects/<project-id>`, inside the member's own sandbox.
 */
import * as path from 'node:path';
import { platformJson, PlatformRequestError } from './platformClient';
import { createFolder, deleteFolder, getFolder } from './ottiliFiles';
import { recordProjectName } from './projectDisplayName';

const PROJECT_ID = /^proj_[0-9ABCDEFGHJKMNPQRSTVWXYZ]{20}$/;

export interface PlatformProject {
  project_id: string;
  name: string;
  description: string;
  status: string;
  revision: number;
  metadata: Record<string, unknown>;
  updated_at: string;
}

export interface OpenedProject {
  project: PlatformProject;
  rootFolderId: string;
  workingCopy: string;
}

export async function listPlatformProjects(): Promise<PlatformProject[]> {
  const projects: PlatformProject[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page += 1) {
    const query = new URLSearchParams({ status: 'active', limit: '200', ...(cursor ? { cursor } : {}) });
    const answer = await platformJson<{ items: PlatformProject[]; next_cursor: string | null }>('GET', `/v2/projects?${query}`);
    projects.push(...answer.items);
    cursor = answer.next_cursor;
    if (!cursor) break;
  }
  return projects;
}

export function workingCopyPath(homeDir: string, projectId: string): string {
  if (!PROJECT_ID.test(projectId)) throw new Error(`Not a Platform project id: ${projectId}`);
  return path.join(homeDir, 'projects', projectId);
}

function boundFolder(project: PlatformProject): string | null {
  const alran = project.metadata?.alran;
  if (!alran || typeof alran !== 'object') return null;
  const id = (alran as Record<string, unknown>).files_root_folder_id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** Create the project's Files folder, named after the project; a taken name gets the project id. */
async function createRootFolder(project: PlatformProject): Promise<string> {
  const base = project.name.replace(/[\\/]/g, '-').slice(0, 180) || project.project_id;
  try {
    return (await createFolder(base, null)).folder_id;
  } catch (error) {
    if (error instanceof PlatformRequestError && error.status === 409) {
      return (await createFolder(`${base} (${project.project_id})`, null)).folder_id;
    }
    throw error;
  }
}

/**
 * Read the project, validate or create its Files folder, and answer where its working copy goes.
 */
export async function openPlatformProject(projectId: string, homeDir: string): Promise<OpenedProject> {
  const workingCopy = workingCopyPath(homeDir, projectId);
  let project = await platformJson<PlatformProject>('GET', `/v2/projects/${projectId}`);
  let rootFolderId = boundFolder(project);
  if (rootFolderId !== null) {
    // Throws for a folder that is gone, foreign, or not readable by this member.
    const folder = await getFolder(rootFolderId);
    if (folder.deleted_at !== null) throw new Error(`The Files folder of project ${project.name} was deleted`);
  } else {
    const created = await createRootFolder(project);
    try {
      project = await platformJson<PlatformProject>(
        'PATCH',
        `/v2/projects/${projectId}`,
        {
          revision: project.revision,
          metadata: { alran: { ...((project.metadata?.alran as object) ?? {}), files_root_folder_id: created } },
        },
        { 'idempotency-key': `alran-bind-${projectId}-${project.revision}` },
      );
      rootFolderId = created;
    } catch (error) {
      if (!(error instanceof PlatformRequestError) || (error.status !== 409 && error.status !== 412)) throw error;
      // Someone else bound the project first: use their folder and give back the empty one.
      project = await platformJson<PlatformProject>('GET', `/v2/projects/${projectId}`);
      rootFolderId = boundFolder(project);
      await deleteFolder(created).catch(() => undefined);
      if (rootFolderId === null) throw error;
      await getFolder(rootFolderId);
    }
  }
  recordProjectName(workingCopy, project.project_id, project.name);
  return { project, rootFolderId: rootFolderId as string, workingCopy };
}
