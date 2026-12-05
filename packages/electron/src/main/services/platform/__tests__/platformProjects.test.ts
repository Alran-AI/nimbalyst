// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ platformJson: vi.fn(), createFolder: vi.fn(), deleteFolder: vi.fn(), getFolder: vi.fn() }));
vi.mock('../platformClient', async () => {
  const actual = await vi.importActual<typeof import('../platformClient')>('../platformClient');
  return { ...actual, platformJson: h.platformJson };
});
vi.mock('../ottiliFiles', () => ({ createFolder: h.createFolder, deleteFolder: h.deleteFolder, getFolder: h.getFolder }));

import { openPlatformProject, workingCopyPath } from '../platformProjects';
import { PlatformRequestError } from '../platformClient';

const ID = 'proj_01ABCDEFGHJKMNPQRSTV';
const project = (metadata: Record<string, unknown> = {}, revision = 3) => ({
  project_id: ID, name: 'Website', description: '', status: 'active', revision, metadata, updated_at: '',
});

beforeEach(() => { for (const fn of Object.values(h)) fn.mockReset(); });

describe('openPlatformProject', () => {
  it('uses and checks an existing binding', async () => {
    h.platformJson.mockResolvedValueOnce(project({ alran: { files_root_folder_id: 'fld_1' } }));
    h.getFolder.mockResolvedValue({ folder_id: 'fld_1', deleted_at: null });
    const opened = await openPlatformProject(ID, '/home/alran');
    expect(opened).toMatchObject({ rootFolderId: 'fld_1', workingCopy: `/home/alran/projects/${ID}` });
    expect(h.createFolder).not.toHaveBeenCalled();
  });

  it('refuses a binding Files does not answer for this member', async () => {
    h.platformJson.mockResolvedValueOnce(project({ alran: { files_root_folder_id: 'fld_foreign' } }));
    h.getFolder.mockRejectedValue(new PlatformRequestError(404, 'not_found', 'folder_not_found'));
    await expect(openPlatformProject(ID, '/home/alran')).rejects.toThrow('folder_not_found');
  });

  it('creates and records the folder with the project revision, keeping other alran metadata', async () => {
    h.platformJson
      .mockResolvedValueOnce(project({ alran: { color: 'blue' } }))
      .mockResolvedValueOnce(project({ alran: { color: 'blue', files_root_folder_id: 'fld_new' } }, 4));
    h.createFolder.mockResolvedValue({ folder_id: 'fld_new' });
    const opened = await openPlatformProject(ID, '/home/alran');
    expect(opened.rootFolderId).toBe('fld_new');
    expect(h.createFolder).toHaveBeenCalledWith('Website', null);
    expect(h.platformJson).toHaveBeenLastCalledWith('PATCH', `/v2/projects/${ID}`,
      { revision: 3, metadata: { alran: { color: 'blue', files_root_folder_id: 'fld_new' } } }, expect.any(Object));
  });

  it('takes the binding another member wrote first and gives back its own empty folder', async () => {
    h.platformJson
      .mockResolvedValueOnce(project())
      .mockRejectedValueOnce(new PlatformRequestError(409, 'project_revision_conflict', 'conflict'))
      .mockResolvedValueOnce(project({ alran: { files_root_folder_id: 'fld_theirs' } }, 4));
    h.createFolder.mockResolvedValue({ folder_id: 'fld_mine' });
    h.deleteFolder.mockResolvedValue(undefined);
    h.getFolder.mockResolvedValue({ folder_id: 'fld_theirs', deleted_at: null });
    const opened = await openPlatformProject(ID, '/home/alran');
    expect(opened.rootFolderId).toBe('fld_theirs');
    expect(h.deleteFolder).toHaveBeenCalledWith('fld_mine');
  });
});

describe('workingCopyPath', () => {
  it('refuses anything but a project id, so no path can be smuggled in', () => {
    expect(() => workingCopyPath('/home/alran', '../etc')).toThrow(/Not a Platform project id/);
  });
});

describe('platformProjectIdOf', () => {
  it('recognizes only a working copy directly under <home>/projects', async () => {
    const { platformProjectIdOf } = await import('../resumeProjectSync');
    expect(platformProjectIdOf(`/home/alran/projects/${ID}`, '/home/alran')).toBe(ID);
    expect(platformProjectIdOf(`/home/alran/projects/${ID}/src`, '/home/alran')).toBeNull();
    expect(platformProjectIdOf('/home/alran/documents/Alran Tutorial', '/home/alran')).toBeNull();
    expect(platformProjectIdOf('/home/alran/projects/not-a-project', '/home/alran')).toBeNull();
  });
});
