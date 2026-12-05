/**
 * One project's working copy in the member's sandbox, kept in step with Ottili Files.
 *
 * Ottili Files is the only store (docs/alran/FILES-SYNC-DESIGN.md). The folder under
 * `/home/alran/projects/<project-id>` is a working copy: `pull` applies the project's change feed,
 * and `pushPath` / `removePath` / `movePath` send local changes as versions, deletes and moves.
 *
 * State lives in `.alran-sync/` inside the working copy and is never uploaded:
 *   manifest.json  the feed cursor, folder ids by path, and per file its id, version and digest
 *   base/<id>      the last synced text of small text files, the base of a three-way merge
 *   trash/         local files a remote delete removed, kept so nothing is lost silently
 *
 * Conflicts never overwrite. A local change that lost the race is merged three-way when it is text
 * and the two sides touched different lines; otherwise it is kept as `<name> (conflict <member>
 * <date>)<ext>` next to the remote version and uploaded as its own file.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  EmptyFileNotStorable,
  FileTooLargeForInlineTransfer,
  MAX_INLINE_BYTES,
  VersionConflictError,
  sha256Digest,
  type ChangeEntry,
  type ChangePage,
  type FileRecord,
  type FolderRecord,
} from './ottiliFiles';
import { threeWayMerge } from './threeWayMerge';

export interface RemoteFiles {
  listChanges(rootFolderId: string, after: number, limit?: number): Promise<ChangePage>;
  createFolder(name: string, parentFolderId: string | null): Promise<FolderRecord>;
  createFile(name: string, folderId: string): Promise<FileRecord>;
  uploadVersion(fileId: string, bytes: Buffer, mediaType: string, baseVersion: number): Promise<{ version: number; digest: string }>;
  downloadVersion(fileId: string, version?: number): Promise<{ bytes: Buffer; version: number; digest: string }>;
  renameFile(fileId: string, name: string): Promise<FileRecord>;
  moveFile(fileId: string, folderId: string): Promise<FileRecord>;
  deleteFile(fileId: string): Promise<void>;
}

/** How many unconfirmed upload digests a file remembers. */
const UNCONFIRMED_KEPT = 8;

export interface ManifestFile {
  fileId: string;
  version: number;
  digest: string | null;
  /** Too large to transfer inline: listed, not downloaded, and reported in the status. */
  remoteOnly?: boolean;
  /**
   * Digests of uploads sent but not confirmed (the answer was lost). A version with one of these
   * digests appearing in Files is this copy's own upload, not another member's change.
   */
  unconfirmed?: string[];
}

export interface Manifest {
  cursor: number;
  /** folder id -> path relative to the working copy ('' for the project root). */
  folders: Record<string, string>;
  /** relative path -> synced file. */
  files: Record<string, ManifestFile>;
}

export interface SyncNotice {
  kind: 'conflict-copy' | 'merged' | 'remote-only' | 'not-stored-empty' | 'kept-after-remote-delete';
  path: string;
  detail?: string;
}

export const SYNC_STATE_DIR = '.alran-sync';
const STATE_DIR = SYNC_STATE_DIR;
const BASE_TEXT_LIMIT = 1024 * 1024;
const DEFAULT_IGNORES = ['.alran-sync', '.git', 'node_modules', '.DS_Store', 'Thumbs.db', '.alran-worktrees'];

export function createEmptyManifest(rootFolderId: string): Manifest {
  return { cursor: 0, folders: { [rootFolderId]: '' }, files: {} };
}

/** True for a relative path the working copy never uploads. */
export function isIgnoredPath(relPath: string, extraPatterns: string[] = []): boolean {
  const segments = relPath.split('/');
  if (segments.some((segment) => DEFAULT_IGNORES.includes(segment))) return true;
  return extraPatterns.some((pattern) => {
    const clean = pattern.replace(/^\//, '').replace(/\/$/, '');
    if (!clean || clean.startsWith('#') || clean.startsWith('!')) return false;
    if (clean.includes('*')) {
      const re = new RegExp(`^${clean.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`);
      return segments.some((segment) => re.test(segment)) || re.test(relPath);
    }
    return segments.includes(clean) || relPath === clean || relPath.startsWith(`${clean}/`);
  });
}

export function conflictName(fileName: string, member: string, date: Date): string {
  const ext = path.extname(fileName);
  const stem = ext ? fileName.slice(0, -ext.length) : fileName;
  const day = date.toISOString().slice(0, 16).replace('T', ' ').replace(':', '-');
  return `${stem} (conflict ${member} ${day})${ext}`;
}

function looksLikeText(bytes: Buffer): boolean {
  return !bytes.subarray(0, 8000).includes(0);
}

function mediaTypeFor(relPath: string, bytes: Buffer): string {
  const ext = path.extname(relPath).toLowerCase();
  const known: Record<string, string> = {
    '.md': 'text/markdown', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.pdf': 'application/pdf', '.svg': 'image/svg+xml',
  };
  return known[ext] ?? (looksLikeText(bytes) ? 'text/plain' : 'application/octet-stream');
}

export class ProjectSync {
  private manifest: Manifest;
  private readonly notices: SyncNotice[] = [];
  private ignorePatterns: string[] = [];

  constructor(
    private readonly options: {
      root: string;
      rootFolderId: string;
      remote: RemoteFiles;
      memberLabel: string;
      now?: () => Date;
      log?: (message: string) => void;
    },
  ) {
    this.manifest = createEmptyManifest(options.rootFolderId);
  }

  get state(): Readonly<Manifest> { return this.manifest; }

  /** Notices since the last call: conflicts, merges and files kept local, for the member to see. */
  drainNotices(): SyncNotice[] { return this.notices.splice(0); }

  private abs(rel: string): string {
    const resolved = path.resolve(this.options.root, rel);
    if (resolved !== this.options.root && !resolved.startsWith(`${this.options.root}${path.sep}`)) {
      throw new Error(`Path escapes the working copy: ${rel}`);
    }
    return resolved;
  }

  private stateFile(...parts: string[]): string {
    return path.join(this.options.root, STATE_DIR, ...parts);
  }

  async load(): Promise<void> {
    await fs.mkdir(this.stateFile('base'), { recursive: true });
    try {
      const raw = JSON.parse(await fs.readFile(this.stateFile('manifest.json'), 'utf8')) as Partial<Manifest>;
      this.manifest = {
        cursor: typeof raw.cursor === 'number' ? raw.cursor : 0,
        folders: { [this.options.rootFolderId]: '', ...(raw.folders ?? {}) },
        files: raw.files ?? {},
      };
    } catch {
      this.manifest = createEmptyManifest(this.options.rootFolderId);
    }
    try {
      this.ignorePatterns = (await fs.readFile(this.abs('.gitignore'), 'utf8')).split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    } catch {
      this.ignorePatterns = [];
    }
  }

  isIgnored(relPath: string): boolean {
    return isIgnoredPath(relPath, this.ignorePatterns);
  }

  private async save(): Promise<void> {
    const target = this.stateFile('manifest.json');
    // A temp name of its own per write: two writers never rename each other's file away.
    const temp = `${target}.${process.pid}.${(this.saves += 1)}.tmp`;
    await fs.writeFile(temp, JSON.stringify(this.manifest));
    await fs.rename(temp, target);
  }
  private saves = 0;

  private async readLocal(rel: string): Promise<Buffer | null> {
    try {
      return await fs.readFile(this.abs(rel));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  private async writeLocal(rel: string, bytes: Buffer): Promise<void> {
    const target = this.abs(rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(`${target}.alran-sync-tmp`, bytes);
    await fs.rename(`${target}.alran-sync-tmp`, target);
  }

  private async keepBase(fileId: string, bytes: Buffer): Promise<void> {
    const target = this.stateFile('base', fileId);
    if (bytes.byteLength <= BASE_TEXT_LIMIT && looksLikeText(bytes)) await fs.writeFile(target, bytes);
    else await fs.rm(target, { force: true });
  }

  private async readBase(fileId: string): Promise<Buffer | null> {
    try { return await fs.readFile(this.stateFile('base', fileId)); } catch { return null; }
  }

  private pathOfFile(fileId: string): string | null {
    return Object.keys(this.manifest.files).find((rel) => this.manifest.files[rel].fileId === fileId) ?? null;
  }

  private folderIdOf(relDir: string): string | null {
    return Object.keys(this.manifest.folders).find((id) => this.manifest.folders[id] === relDir) ?? null;
  }

  /** Apply every remote change since the cursor. */
  async pull(): Promise<number> {
    let applied = 0;
    for (;;) {
      const page = await this.options.remote.listChanges(this.options.rootFolderId, this.manifest.cursor);
      for (const change of page.changes) {
        if (change.kind === 'folder') await this.applyFolder(change);
        else await this.applyFile(change);
        applied += 1;
      }
      this.manifest.cursor = page.next_cursor;
      await this.save();
      if (!page.has_more) return applied;
    }
  }

  private async applyFolder(change: Extract<ChangeEntry, { kind: 'folder' }>): Promise<void> {
    if (change.folder_id === this.options.rootFolderId) return;
    const previous = this.manifest.folders[change.folder_id];
    if (change.deleted || !change.in_scope) {
      if (previous !== undefined) {
        delete this.manifest.folders[change.folder_id];
        // Removed only when empty: files inside are reported (and kept or trashed) on their own.
        await fs.rmdir(this.abs(previous)).catch(() => undefined);
      }
      return;
    }
    const parent = change.parent_folder_id === null ? undefined : this.manifest.folders[change.parent_folder_id];
    if (parent === undefined) return;
    const rel = parent === '' ? change.name : `${parent}/${change.name}`;
    if (previous !== undefined && previous !== rel) {
      await fs.mkdir(path.dirname(this.abs(rel)), { recursive: true });
      await fs.rename(this.abs(previous), this.abs(rel)).catch(() => fs.mkdir(this.abs(rel), { recursive: true }));
      for (const [id, folderPath] of Object.entries(this.manifest.folders)) {
        if (folderPath.startsWith(`${previous}/`)) this.manifest.folders[id] = rel + folderPath.slice(previous.length);
      }
      for (const filePath of Object.keys(this.manifest.files)) {
        if (filePath.startsWith(`${previous}/`)) {
          this.manifest.files[rel + filePath.slice(previous.length)] = this.manifest.files[filePath];
          delete this.manifest.files[filePath];
        }
      }
    } else {
      await fs.mkdir(this.abs(rel), { recursive: true });
    }
    this.manifest.folders[change.folder_id] = rel;
  }

  private async applyFile(change: Extract<ChangeEntry, { kind: 'file' }>): Promise<void> {
    const known = this.pathOfFile(change.file_id);
    const entry = known === null ? null : this.manifest.files[known];
    const local = known === null ? null : await this.readLocal(known);
    const locallyChanged = known !== null && local !== null && entry !== null && sha256Digest(local) !== entry.digest;

    if (change.deleted || !change.in_scope) {
      if (known === null) return;
      delete this.manifest.files[known];
      if (locallyChanged) {
        // Edited here, removed there: the edit is kept and goes back up as a new file.
        this.notices.push({ kind: 'kept-after-remote-delete', path: known });
        return;
      }
      if (local !== null) {
        await fs.mkdir(this.stateFile('trash'), { recursive: true });
        await fs.rename(this.abs(known), this.stateFile('trash', `${change.file_id}-${path.basename(known)}`));
      }
      return;
    }

    const folder = change.folder_id === null ? undefined : this.manifest.folders[change.folder_id];
    if (folder === undefined) return;
    const rel = folder === '' ? change.name : `${folder}/${change.name}`;

    if (known !== null && known !== rel) {
      await fs.mkdir(path.dirname(this.abs(rel)), { recursive: true });
      if (local !== null) await fs.rename(this.abs(known), this.abs(rel));
      this.manifest.files[rel] = this.manifest.files[known];
      delete this.manifest.files[known];
    }
    const current = this.manifest.files[rel];
    if (change.current_version === null || change.digest === null) {
      if (!current) this.manifest.files[rel] = { fileId: change.file_id, version: 0, digest: null };
      return;
    }
    if (current && current.digest === change.digest) {
      current.version = change.current_version;
      return;
    }
    if (current?.unconfirmed?.includes(change.digest)) {
      // This copy's own upload whose answer was lost: adopt it; any newer local edit goes up next.
      await this.adoptOwnUpload(rel, current, change.current_version);
      return;
    }
    if ((change.byte_size ?? 0) > MAX_INLINE_BYTES) {
      this.manifest.files[rel] = { fileId: change.file_id, version: change.current_version, digest: change.digest, remoteOnly: true };
      this.notices.push({ kind: 'remote-only', path: rel, detail: `${change.byte_size} bytes` });
      return;
    }
    const localNow = await this.readLocal(rel);
    if (current && localNow !== null && sha256Digest(localNow) !== current.digest) {
      await this.resolveConflict(rel, current, localNow);
      return;
    }
    const remote = await this.options.remote.downloadVersion(change.file_id, change.current_version);
    await this.writeLocal(rel, remote.bytes);
    await this.keepBase(change.file_id, remote.bytes);
    this.manifest.files[rel] = { fileId: change.file_id, version: remote.version, digest: remote.digest };
  }

  /** Make sure every folder on `relDir` exists in Files, creating the missing ones. */
  private async ensureFolder(relDir: string): Promise<string> {
    if (relDir === '' || relDir === '.') return this.options.rootFolderId;
    const known = this.folderIdOf(relDir);
    if (known) return known;
    const parentId = await this.ensureFolder(path.posix.dirname(relDir) === '.' ? '' : path.posix.dirname(relDir));
    const created = await this.options.remote.createFolder(path.posix.basename(relDir), parentId);
    this.manifest.folders[created.folder_id] = relDir;
    return created.folder_id;
  }

  /** Send the local content of `rel` as the next version (or as a new file). */
  async pushPath(rel: string): Promise<void> {
    if (this.isIgnored(rel)) return;
    const bytes = await this.readLocal(rel);
    if (bytes === null) return;
    const digest = sha256Digest(bytes);
    let entry = this.manifest.files[rel];
    if (entry && entry.digest === digest) return;
    try {
      if (!entry) {
        const folderId = await this.ensureFolder(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel));
        const created = await this.options.remote.createFile(path.posix.basename(rel), folderId);
        entry = { fileId: created.file_id, version: 0, digest: null };
        this.manifest.files[rel] = entry;
      }
      entry = { ...entry, unconfirmed: [...(entry.unconfirmed ?? []), digest].slice(-UNCONFIRMED_KEPT) };
      this.manifest.files[rel] = entry;
      await this.save();
      const uploaded = await this.options.remote.uploadVersion(entry.fileId, bytes, mediaTypeFor(rel, bytes), entry.version);
      this.manifest.files[rel] = { fileId: entry.fileId, version: uploaded.version, digest: uploaded.digest };
      await this.keepBase(entry.fileId, bytes);
    } catch (error) {
      if (error instanceof VersionConflictError && entry) {
        if (await this.adoptOwnUpload(rel, entry)) {
          await this.pushPath(rel);
          return;
        }
        await this.resolveConflict(rel, entry, bytes);
      } else if (error instanceof EmptyFileNotStorable) {
        this.notices.push({ kind: 'not-stored-empty', path: rel });
      } else if (error instanceof FileTooLargeForInlineTransfer) {
        this.notices.push({ kind: 'remote-only', path: rel, detail: `${error.byteSize} bytes stay local; too large to upload inline` });
      } else {
        throw error;
      }
    } finally {
      await this.save();
    }
  }

  /**
   * If the current version in Files is one of this copy's unconfirmed uploads, take it as the
   * confirmed state (version, digest, merge base) and answer true. Nothing local is written.
   */
  private async adoptOwnUpload(rel: string, entry: ManifestFile, version?: number): Promise<boolean> {
    if (!entry.unconfirmed?.length) return false;
    const remote = await this.options.remote.downloadVersion(entry.fileId, version);
    if (!entry.unconfirmed.includes(remote.digest)) return false;
    this.manifest.files[rel] = { fileId: entry.fileId, version: remote.version, digest: remote.digest };
    await this.keepBase(entry.fileId, remote.bytes);
    return true;
  }

  private async resolveConflict(rel: string, entry: ManifestFile, localBytes: Buffer): Promise<void> {
    const remote = await this.options.remote.downloadVersion(entry.fileId);
    const base = await this.readBase(entry.fileId);
    if (base && looksLikeText(localBytes) && looksLikeText(remote.bytes)) {
      const merged = threeWayMerge(base.toString('utf8'), localBytes.toString('utf8'), remote.bytes.toString('utf8'));
      if (merged !== null) {
        const mergedBytes = Buffer.from(merged, 'utf8');
        await this.writeLocal(rel, mergedBytes);
        if (sha256Digest(mergedBytes) === remote.digest) {
          this.manifest.files[rel] = { fileId: entry.fileId, version: remote.version, digest: remote.digest };
          await this.keepBase(entry.fileId, mergedBytes);
        } else {
          const uploaded = await this.options.remote.uploadVersion(entry.fileId, mergedBytes, mediaTypeFor(rel, mergedBytes), remote.version);
          this.manifest.files[rel] = { fileId: entry.fileId, version: uploaded.version, digest: uploaded.digest };
          await this.keepBase(entry.fileId, mergedBytes);
        }
        this.notices.push({ kind: 'merged', path: rel });
        return;
      }
    }
    // No clean merge: the remote version stays current, the local content becomes its own file.
    const copy = path.posix.join(path.posix.dirname(rel) === '.' ? '' : path.posix.dirname(rel),
      conflictName(path.posix.basename(rel), this.options.memberLabel, (this.options.now ?? (() => new Date()))()));
    await this.writeLocal(copy, localBytes);
    await this.writeLocal(rel, remote.bytes);
    await this.keepBase(entry.fileId, remote.bytes);
    this.manifest.files[rel] = { fileId: entry.fileId, version: remote.version, digest: remote.digest };
    this.notices.push({ kind: 'conflict-copy', path: copy, detail: rel });
    await this.pushPath(copy);
  }

  /** The local file at `rel` is gone: delete it in Files (recoverable there through restore). */
  async removePath(rel: string): Promise<void> {
    const entry = this.manifest.files[rel];
    if (!entry || this.isIgnored(rel)) return;
    if (await this.readLocal(rel) !== null) return;
    await this.options.remote.deleteFile(entry.fileId);
    delete this.manifest.files[rel];
    await fs.rm(this.stateFile('base', entry.fileId), { force: true });
    await this.save();
  }

  /** `from` was renamed or moved to `to` locally: keep the file and its history in Files. */
  async movePath(from: string, to: string): Promise<void> {
    const entry = this.manifest.files[from];
    if (!entry) { await this.pushPath(to); return; }
    if (this.isIgnored(to)) { await this.removePath(from); return; }
    const fromDir = path.posix.dirname(from);
    const toDir = path.posix.dirname(to);
    if (fromDir !== toDir) await this.options.remote.moveFile(entry.fileId, await this.ensureFolder(toDir === '.' ? '' : toDir));
    if (path.posix.basename(from) !== path.posix.basename(to)) await this.options.remote.renameFile(entry.fileId, path.posix.basename(to));
    this.manifest.files[to] = entry;
    delete this.manifest.files[from];
    await this.save();
    await this.pushPath(to);
  }
}
