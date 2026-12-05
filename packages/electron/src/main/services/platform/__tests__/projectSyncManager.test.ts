// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

const remote = vi.hoisted(() => ({ listCalls: 0 }));
vi.mock('../ottiliFiles', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../ottiliFiles')>();
  return {
    ...actual,
    listChanges: async () => {
      remote.listCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { changes: [], next_cursor: 0, has_more: false };
    },
  };
});
const bus = vi.hoisted(() => ({ subscriptions: 0 }));
vi.mock('../../../file/WorkspaceEventBus', () => ({
  subscribe: async () => { bus.subscriptions += 1; },
  unsubscribe: () => undefined,
}));

import { getProjectSyncStatus, locateSyncedFile, onProjectSyncStatus, startProjectSync, stopProjectSync } from '../projectSyncManager';

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'alran-sync-mgr-'));
  remote.listCalls = 0;
  bus.subscriptions = 0;
});
afterEach(async () => {
  await stopProjectSync(root);
  await fs.rm(root, { recursive: true, force: true });
});

describe('startProjectSync', () => {
  it('runs one sync per working copy when the project is resumed twice at once', async () => {
    const opened = { project: { project_id: 'proj_X' } as never, rootFolderId: 'fld_root', workingCopy: root };
    await Promise.all([
      startProjectSync(opened, 'owner', () => undefined),
      startProjectSync(opened, 'owner', () => undefined),
    ]);
    expect(remote.listCalls).toBe(1);
    expect(bus.subscriptions).toBe(1);
  });

  it('finds the Files id of a synced file by its path, and nothing outside the working copy', async () => {
    await fs.mkdir(path.join(root, '.alran-sync'), { recursive: true });
    await fs.writeFile(path.join(root, '.alran-sync', 'manifest.json'), JSON.stringify({
      cursor: 0, folders: { fld_root: '' }, files: { 'notes/plan.md': { fileId: 'fil_plan', version: 3, digest: 'sha256:c' } },
    }));
    await startProjectSync({ project: { project_id: 'proj_X' } as never, rootFolderId: 'fld_root', workingCopy: root }, 'owner', () => undefined);
    expect(locateSyncedFile(path.join(root, 'notes', 'plan.md'))).toEqual({ workspacePath: root, fileId: 'fil_plan' });
    expect(locateSyncedFile(path.join(root, 'notes', 'other.md'))).toBeNull();
    expect(locateSyncedFile(path.join(path.dirname(root), 'elsewhere.md'))).toBeNull();
  });

  it('announces a started project as synced once, and answers the same status on request', async () => {
    const seen: string[] = [];
    const off = onProjectSyncStatus((status) => { if (status.workspacePath === root) seen.push(status.state); });
    try {
      await startProjectSync({ project: { project_id: 'proj_X' } as never, rootFolderId: 'fld_root', workingCopy: root }, 'owner', () => undefined);
      expect(seen).toEqual(['synced']);
      expect(getProjectSyncStatus(root)).toEqual(expect.objectContaining({ projectId: 'proj_X', state: 'synced', pendingChanges: 0 }));
    } finally {
      off();
    }
  });
});
