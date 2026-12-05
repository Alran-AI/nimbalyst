// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { listFilesVersions, loadFilesVersion, type FilesHistoryDeps } from '../filesHistory';

const SYNCED = '/home/alran/projects/proj_X/notes/plan.md';

function deps(downloads: number[] = []): FilesHistoryDeps {
  return {
    locate: (absPath) => (absPath === SYNCED ? { fileId: 'fil_plan' } : null),
    versions: async () => [
      { version: 1, digest: 'sha256:a', byte_size: 5, created_by: 'usr_A', created_at: '2026-12-05T09:00:00Z', quarantined_at: null },
      { version: 2, digest: 'sha256:b', byte_size: 7, created_by: 'usr_B', created_at: '2026-12-05T10:00:00Z', quarantined_at: '2026-12-05T10:01:00Z' },
      { version: 3, digest: 'sha256:c', byte_size: 9, created_by: 'usr_A', created_at: '2026-12-05T11:00:00Z', quarantined_at: null },
    ],
    download: async (_fileId, version) => { downloads.push(version); return { bytes: Buffer.from(`content v${version}`) }; },
  };
}

describe('file history from Ottili Files', () => {
  it('lists the stored versions of a synced file newest first, without quarantined ones', async () => {
    const listed = await listFilesVersions(SYNCED, deps());
    expect(listed.map((s) => [s.type, s.metadata.version, s.timestamp])).toEqual([
      ['ottili-files', 3, '2026-12-05T11:00:00.000Z'],
      ['ottili-files', 1, '2026-12-05T09:00:00.000Z'],
    ]);
    expect(listed.every((s) => s.metadata.readOnly)).toBe(true);
  });

  it('lists nothing for a file outside a synced project', async () => {
    expect(await listFilesVersions('/home/alran/scratch/a.md', deps())).toEqual([]);
  });

  it('loads the version a listed entry names, and nothing for a local snapshot time', async () => {
    const downloads: number[] = [];
    const d = deps(downloads);
    const [newest] = await listFilesVersions(SYNCED, d);
    expect(await loadFilesVersion(SYNCED, newest.timestamp, d)).toBe('content v3');
    expect(await loadFilesVersion(SYNCED, '2026-12-05T10:30:00.000Z', d)).toBeNull();
    expect(await loadFilesVersion(SYNCED, '2026-12-05T10:00:00.000Z', d)).toBeNull();
    expect(downloads).toEqual([3]);
  });
});
