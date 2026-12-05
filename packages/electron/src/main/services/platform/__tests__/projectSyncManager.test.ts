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

import { startProjectSync, stopProjectSync } from '../projectSyncManager';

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
});
