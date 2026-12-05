// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { ProjectSync, conflictName, isIgnoredPath, type RemoteFiles } from '../projectSync';
import { ProjectSyncQueue, type QueueTimers } from '../projectSyncQueue';
import { EmptyFileNotStorable, VersionConflictError, sha256Digest, type ChangeEntry } from '../ottiliFiles';

/** Ottili Files in memory: folders, versioned files, a commit-ordered change feed and the precondition. */
class FakeFiles implements RemoteFiles {
  seq = 0;
  ids = 0;
  folders = new Map<string, { parent: string | null; name: string; deleted: boolean; seq: number }>();
  files = new Map<string, { folder: string; name: string; deleted: boolean; versions: Buffer[]; seq: number }>();
  constructor(readonly root: string) {
    this.folders.set(root, { parent: null, name: 'project', deleted: false, seq: ++this.seq });
  }
  private stamp<T extends { seq: number }>(row: T): T { row.seq = ++this.seq; return row; }
  async listChanges(_root: string, after: number) {
    const changes: ChangeEntry[] = [];
    for (const [id, f] of this.folders) if (f.seq > after) changes.push({ kind: 'folder', folder_id: id, parent_folder_id: f.parent, name: f.name, deleted: f.deleted, in_scope: true, change_seq: f.seq });
    for (const [id, f] of this.files) {
      if (f.seq <= after) continue;
      const head = f.versions.at(-1);
      changes.push({ kind: 'file', file_id: id, folder_id: f.folder, name: f.name, state: f.deleted ? 'deleted' : 'available', deleted: f.deleted, in_scope: true,
        current_version: head ? f.versions.length : null, digest: head ? sha256Digest(head) : null, byte_size: head?.byteLength ?? null, change_seq: f.seq });
    }
    changes.sort((a, b) => a.change_seq - b.change_seq);
    return { changes, next_cursor: changes.at(-1)?.change_seq ?? after, has_more: false };
  }
  async createFolder(name: string, parent: string | null) {
    const id = `fld_${++this.ids}`;
    this.folders.set(id, this.stamp({ parent, name, deleted: false, seq: 0 }));
    return { folder_id: id, parent_folder_id: parent, name, deleted_at: null, revision: 'r' };
  }
  async createFile(name: string, folder: string) {
    const id = `fil_${++this.ids}`;
    this.files.set(id, this.stamp({ folder, name, deleted: false, versions: [], seq: 0 }));
    return { file_id: id, folder_id: folder, name, state: 'draft', current_version: null, revision: 'r' };
  }
  /** The next upload is stored, but its answer never reaches the client (a dropped connection). */
  loseNextAnswer = false;
  async uploadVersion(fileId: string, bytes: Buffer, _type: string, base: number) {
    const file = this.files.get(fileId)!;
    if (this.loseNextAnswer && file.versions.length === base) {
      this.loseNextAnswer = false;
      file.versions.push(Buffer.from(bytes));
      this.stamp(file);
      throw new Error('socket hang up');
    }
    if (file.versions.length !== base && sha256Digest(file.versions.at(-1) ?? Buffer.alloc(0)) !== sha256Digest(bytes)) {
      throw new VersionConflictError(fileId, 'version_conflict');
    }
    if (file.versions.length === base) { file.versions.push(Buffer.from(bytes)); this.stamp(file); }
    return { version: file.versions.length, digest: sha256Digest(bytes) };
  }
  async downloadVersion(fileId: string, version?: number) {
    const file = this.files.get(fileId)!;
    const v = version ?? file.versions.length;
    const bytes = file.versions[v - 1];
    return { bytes, version: v, digest: sha256Digest(bytes) };
  }
  async renameFile(fileId: string, name: string) { const f = this.stamp(Object.assign(this.files.get(fileId)!, { name })); return { file_id: fileId, folder_id: f.folder, name, state: 'available', current_version: f.versions.length, revision: 'r' }; }
  async moveFile(fileId: string, folder: string) { const f = this.stamp(Object.assign(this.files.get(fileId)!, { folder })); return { file_id: fileId, folder_id: folder, name: f.name, state: 'available', current_version: f.versions.length, revision: 'r' }; }
  async deleteFile(fileId: string) { this.stamp(Object.assign(this.files.get(fileId)!, { deleted: true })); }
  /** Another member writes a version directly. */
  write(fileId: string, text: string) { const f = this.files.get(fileId)!; f.versions.push(Buffer.from(text)); this.stamp(f); }
  byName(name: string) { return [...this.files.entries()].find(([, f]) => f.name === name && !f.deleted); }
}

let root: string;
let remote: FakeFiles;
const NOW = new Date('2026-12-05T10:30:00.000Z');
const sync = () => new ProjectSync({ root, rootFolderId: 'fld_root', remote, memberLabel: 'owner', now: () => NOW });
const read = (rel: string) => fs.readFile(path.join(root, rel), 'utf8');
const write = async (rel: string, text: string) => { await fs.mkdir(path.dirname(path.join(root, rel)), { recursive: true }); await fs.writeFile(path.join(root, rel), text); };

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'alran-sync-'));
  remote = new FakeFiles('fld_root');
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('ProjectSync', () => {
  it('uploads a new local file with its folders, then pulls a change made elsewhere', async () => {
    const s = sync();
    await s.load();
    await write('src/main.ts', 'export {}\n');
    await s.pushPath('src/main.ts');
    const [fileId, file] = remote.byName('main.ts')!;
    expect(remote.folders.get(file.folder)?.name).toBe('src');
    expect(file.versions.map(String)).toEqual(['export {}\n']);

    await s.pull();
    remote.write(fileId, 'export const x = 1;\n');
    await s.pull();
    expect(await read('src/main.ts')).toBe('export const x = 1;\n');
    expect(s.state.files['src/main.ts']).toMatchObject({ fileId, version: 2 });
  });

  it('a fresh working copy is built from Files and resumes from its saved cursor', async () => {
    const folder = await remote.createFolder('docs', 'fld_root');
    const file = await remote.createFile('a.md', folder.folder_id);
    remote.write(file.file_id, '# A\n');
    const first = sync();
    await first.load();
    await first.pull();
    expect(await read('docs/a.md')).toBe('# A\n');

    const reopened = sync();
    await reopened.load();
    expect(reopened.state.cursor).toBe(first.state.cursor);
    expect(await reopened.pull()).toBe(0);
  });

  it('merges a text file both sides changed on different lines', async () => {
    const s = sync();
    await s.load();
    await write('notes.md', 'one\ntwo\nthree\n');
    await s.pushPath('notes.md');
    const [fileId] = remote.byName('notes.md')!;
    remote.write(fileId, 'one\ntwo\nTHREE\n');
    await write('notes.md', 'ONE\ntwo\nthree\n');
    await s.pushPath('notes.md');
    expect(await read('notes.md')).toBe('ONE\ntwo\nTHREE\n');
    expect(String(remote.files.get(fileId)!.versions.at(-1))).toBe('ONE\ntwo\nTHREE\n');
    expect(s.drainNotices()).toEqual([{ kind: 'merged', path: 'notes.md' }]);
  });

  it('keeps an unmergeable local change as a conflict copy and never overwrites the remote version', async () => {
    const s = sync();
    await s.load();
    await write('plan.md', 'draft\n');
    await s.pushPath('plan.md');
    const [fileId] = remote.byName('plan.md')!;
    remote.write(fileId, 'theirs\n');
    await write('plan.md', 'mine\n');
    await s.pushPath('plan.md');

    const copy = conflictName('plan.md', 'owner', NOW);
    expect(await read('plan.md')).toBe('theirs\n');
    expect(await read(copy)).toBe('mine\n');
    expect(String(remote.files.get(fileId)!.versions.at(-1))).toBe('theirs\n');
    expect(String(remote.byName(copy)![1].versions[0])).toBe('mine\n');
    expect(s.drainNotices()[0]).toMatchObject({ kind: 'conflict-copy', path: copy, detail: 'plan.md' });
  });

  it('recognises its own stored upload whose answer was lost, instead of treating it as a conflict', async () => {
    const s = sync();
    await s.load();
    await write('leckeier.md', 'line one\n');
    await s.pushPath('leckeier.md');
    const [fileId] = remote.byName('leckeier.md')!;

    remote.loseNextAnswer = true;
    await write('leckeier.md', 'line one\nline two\n');
    await expect(s.pushPath('leckeier.md')).rejects.toThrow('socket hang up');

    // The poll sees the stored version before the member types again: nothing is rewritten.
    await s.pull();
    expect(await read('leckeier.md')).toBe('line one\nline two\n');

    // The member keeps typing: the next save is just the next version.
    await write('leckeier.md', 'line one\nline two changed\nline three\n');
    await s.pushPath('leckeier.md');
    expect(await read('leckeier.md')).toBe('line one\nline two changed\nline three\n');
    expect(remote.files.get(fileId)!.versions.map(String)).toEqual([
      'line one\n', 'line one\nline two\n', 'line one\nline two changed\nline three\n',
    ]);
    expect(remote.byName(conflictName('leckeier.md', 'owner', NOW))).toBeUndefined();
    expect(s.drainNotices()).toEqual([]);
  });

  it('recognises its own lost upload when the member typed again before the next poll', async () => {
    const s = sync();
    await s.load();
    await write('a.md', 'x\n');
    await s.pushPath('a.md');
    const [fileId] = remote.byName('a.md')!;
    remote.loseNextAnswer = true;
    await write('a.md', 'x\ny\n');
    await expect(s.pushPath('a.md')).rejects.toThrow('socket hang up');
    await write('a.md', 'X\ny\nz\n');
    await s.pushPath('a.md');
    await s.pull();
    expect(await read('a.md')).toBe('X\ny\nz\n');
    expect(remote.files.get(fileId)!.versions.map(String)).toEqual(['x\n', 'x\ny\n', 'X\ny\nz\n']);
    expect(s.drainNotices()).toEqual([]);
  });

  it('sends a rename as a rename, keeping the file id and its versions', async () => {
    const s = sync();
    await s.load();
    await write('a.txt', 'same\n');
    await s.pushPath('a.txt');
    const [fileId] = remote.byName('a.txt')!;
    await fs.mkdir(path.join(root, 'moved'));
    await fs.rename(path.join(root, 'a.txt'), path.join(root, 'moved/b.txt'));
    await s.movePath('a.txt', 'moved/b.txt');
    const file = remote.files.get(fileId)!;
    expect(file.name).toBe('b.txt');
    expect(remote.folders.get(file.folder)?.name).toBe('moved');
    expect(file.versions).toHaveLength(1);
  });

  it('a remote delete moves an unchanged local file to the trash, and keeps a locally edited one', async () => {
    const s = sync();
    await s.load();
    await write('keep.md', 'v1\n');
    await write('drop.md', 'v1\n');
    await s.pushPath('keep.md');
    await s.pushPath('drop.md');
    await s.pull();
    await remote.deleteFile(remote.byName('keep.md')![0]);
    await remote.deleteFile(remote.byName('drop.md')![0]);
    await write('keep.md', 'edited\n');
    await s.pull();
    await expect(read('drop.md')).rejects.toThrow();
    expect((await fs.readdir(path.join(root, '.alran-sync/trash'))).some((name) => name.endsWith('drop.md'))).toBe(true);
    expect(await read('keep.md')).toBe('edited\n');
    expect(s.drainNotices()).toContainEqual({ kind: 'kept-after-remote-delete', path: 'keep.md' });
  });

  it('never uploads ignored paths, and reports an empty file instead of pretending it is stored', async () => {
    const s = sync();
    await write('.gitignore', 'dist/\n*.log\n');
    await s.load();
    await write('node_modules/x/index.js', 'x');
    await write('dist/app.js', 'x');
    await write('debug.log', 'x');
    for (const rel of ['node_modules/x/index.js', 'dist/app.js', 'debug.log']) await s.pushPath(rel);
    expect(remote.files.size).toBe(0);

    await write('empty.txt', '');
    // As the real client: Files refuses a zero-byte reservation.
    const realUpload = remote.uploadVersion.bind(remote);
    remote.uploadVersion = async (id, bytes, type, base) => {
      if (bytes.byteLength === 0) throw new EmptyFileNotStorable(id);
      return realUpload(id, bytes, type, base);
    };
    await s.pushPath('empty.txt');
    expect(s.drainNotices()).toEqual([{ kind: 'not-stored-empty', path: 'empty.txt' }]);
  });

  it('refuses a path that leaves the working copy', async () => {
    const s = sync();
    await s.load();
    await expect(s.pushPath('../outside.txt')).rejects.toThrow(/escapes the working copy/);
  });
});

describe('isIgnoredPath', () => {
  it('ignores the sync state, VCS and dependency folders by default', () => {
    expect(isIgnoredPath('.alran-sync/manifest.json')).toBe(true);
    expect(isIgnoredPath('.git/HEAD')).toBe(true);
    expect(isIgnoredPath('a/node_modules/b.js')).toBe(true);
    expect(isIgnoredPath('src/index.ts')).toBe(false);
  });
});

/** Timers the test fires by hand. */
function manualTimers() {
  let next = 0;
  const delays: number[] = [];
  const timeouts = new Map<number, () => void>();
  const intervals = new Map<number, () => void>();
  const timers: QueueTimers = {
    setTimeout: (fn, ms) => { const id = ++next; timeouts.set(id, fn); delays.push(ms); return id; },
    clearTimeout: (id) => { timeouts.delete(id as number); },
    setInterval: (fn) => { const id = ++next; intervals.set(id, fn); return id; },
    clearInterval: (id) => { intervals.delete(id as number); },
  };
  const fireAll = () => { const due = [...timeouts.values()]; timeouts.clear(); for (const fn of due) fn(); };
  const tick = () => { for (const fn of intervals.values()) fn(); };
  return { timers, fireAll, tick, delays, pendingTimeouts: () => timeouts.size };
}

describe('ProjectSyncQueue', () => {
  it('debounces saves into one version per quiet period', async () => {
    const s = sync();
    await s.load();
    const clock = manualTimers();
    const queue = new ProjectSyncQueue(s, root, { timers: clock.timers });
    for (const text of ['a', 'ab', 'abc']) {
      await write('draft.md', text);
      queue.onChanged(path.join(root, 'draft.md'));
    }
    expect(clock.pendingTimeouts()).toBe(1);
    clock.fireAll();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await queue.idle();
    expect(remote.byName('draft.md')![1].versions.map(String)).toEqual(['abc']);
  });

  it('waits 5 s of quiet, but uploads a file saved without pause at least once a minute', async () => {
    const s = sync();
    await s.load();
    const clock = manualTimers();
    let now = 0;
    const queue = new ProjectSyncQueue(s, root, { timers: clock.timers, now: () => now });
    await write('long.md', 'a');
    queue.onChanged(path.join(root, 'long.md'));
    now = 57_000;
    queue.onChanged(path.join(root, 'long.md'));
    now = 61_000;
    queue.onChanged(path.join(root, 'long.md'));
    expect(clock.delays).toEqual([5000, 3000, 0]);
  });

  it('sends an unlink plus an add of the same bytes as a move', async () => {
    const s = sync();
    await s.load();
    await write('old.md', 'content\n');
    await s.pushPath('old.md');
    const [fileId] = remote.byName('old.md')!;
    const clock = manualTimers();
    const queue = new ProjectSyncQueue(s, root, { timers: clock.timers });
    await fs.rename(path.join(root, 'old.md'), path.join(root, 'new.md'));
    queue.onRemoved(path.join(root, 'old.md'));
    queue.onChanged(path.join(root, 'new.md'));
    clock.fireAll();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await queue.idle();
    const file = remote.files.get(fileId)!;
    expect(file.name).toBe('new.md');
    expect(file.deleted).toBe(false);
    expect(s.state.files['new.md']?.fileId).toBe(fileId);
  });

  it('ignores the sync state folder and paths outside the working copy, and records failures', async () => {
    const s = sync();
    await s.load();
    const clock = manualTimers();
    const queue = new ProjectSyncQueue(s, root, { timers: clock.timers });
    queue.onChanged(path.join(root, '.alran-sync/manifest.json'));
    queue.onChanged(path.join(root, '..', 'elsewhere.txt'));
    expect(clock.pendingTimeouts()).toBe(0);

    remote.listChanges = async () => { throw new Error('gateway down'); };
    queue.startPolling();
    clock.tick();
    await queue.idle();
    expect(queue.drainFailures().map((f) => f.message)).toEqual(['pull: gateway down']);
    queue.stop();
  });

  it('reports pending changes, a failing newest step and its recovery, and tells a listener each time', async () => {
    const s = sync();
    await s.load();
    const clock = manualTimers();
    let notified = 0;
    const queue = new ProjectSyncQueue(s, root, { timers: clock.timers, onActivity: () => { notified += 1; } });
    expect(queue.activity()).toEqual({ pending: 0, running: 0, lastSyncedAt: null, failing: false });

    await write('a.md', 'one');
    queue.onChanged(path.join(root, 'a.md'));
    queue.onChanged(path.join(root, 'a.md'));
    expect(queue.activity().pending).toBe(1);
    expect(notified).toBe(1);

    const listChanges = remote.listChanges;
    remote.listChanges = async () => { throw new Error('gateway down'); };
    await queue.pull();
    expect(queue.activity().failing).toBe(true);

    remote.listChanges = listChanges;
    await queue.pull();
    const after = queue.activity();
    expect(after.failing).toBe(false);
    expect(after.lastSyncedAt).not.toBeNull();
    expect(after.running).toBe(0);
    expect(notified).toBeGreaterThanOrEqual(5);
    queue.stop();
  });
});
