/**
 * Ottili Files as the signed-in member: the calls the project working copy needs.
 *
 * Every call goes through the member's Platform gate (`platformClient.ts`), so company scope and
 * the file ACL are the Platform's decision, never this process's. Mutations carry an
 * `Idempotency-Key` (the Platform requires one), and a retried request reuses its key.
 *
 * Bytes travel base64 in JSON because that is what the Files surface accepts on the
 * session-authenticated path; `MAX_INLINE_BYTES` bounds a single request. Larger files are not
 * pretended to work: they are refused with `FileTooLargeForInlineTransfer` so the caller can keep
 * them local-only and say so.
 */
import { createHash, randomUUID } from 'node:crypto';
import { platformJson, PlatformRequestError } from './platformClient';

/** One request carries at most this many raw bytes (base64 grows it by a third). */
export const MAX_INLINE_BYTES = 32 * 1024 * 1024;

/** Files refuses a zero-byte reservation, so an empty file cannot be stored as a version. */
export class EmptyFileNotStorable extends Error {
  constructor(readonly fileId: string) {
    super(`Ottili Files cannot store an empty version of ${fileId}`);
    this.name = 'EmptyFileNotStorable';
  }
}

export class FileTooLargeForInlineTransfer extends Error {
  constructor(readonly byteSize: number) {
    super(`File of ${byteSize} bytes exceeds the ${MAX_INLINE_BYTES}-byte inline transfer limit`);
    this.name = 'FileTooLargeForInlineTransfer';
  }
}

/** The Platform refused an upload because the file moved on since `baseVersion`. */
export class VersionConflictError extends Error {
  constructor(readonly fileId: string, message: string) {
    super(message);
    this.name = 'VersionConflictError';
  }
}

export interface FolderRecord {
  folder_id: string;
  parent_folder_id: string | null;
  name: string;
  deleted_at: string | null;
  revision: string;
}

export interface FileRecord {
  file_id: string;
  folder_id: string | null;
  name: string;
  state: string;
  current_version: number | null;
  revision: string;
}

export type ChangeEntry =
  | {
      kind: 'folder';
      folder_id: string;
      parent_folder_id: string | null;
      name: string;
      deleted: boolean;
      in_scope: boolean;
      change_seq: number;
    }
  | {
      kind: 'file';
      file_id: string;
      folder_id: string | null;
      name: string;
      state: string;
      deleted: boolean;
      in_scope: boolean;
      current_version: number | null;
      digest: string | null;
      byte_size: number | null;
      change_seq: number;
    };

export interface ChangePage {
  changes: ChangeEntry[];
  next_cursor: number;
  has_more: boolean;
}

export function sha256Digest(bytes: Buffer): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

const enc = encodeURIComponent;
const mutation = () => ({ 'idempotency-key': randomUUID() });

export async function getFolder(folderId: string): Promise<FolderRecord> {
  return platformJson<FolderRecord>('GET', `/v2/files/folders/${enc(folderId)}`);
}

export async function createFolder(name: string, parentFolderId: string | null): Promise<FolderRecord> {
  return platformJson<FolderRecord>(
    'POST',
    '/v2/files/folders',
    parentFolderId === null ? { name } : { name, parent_folder_id: parentFolderId },
    mutation(),
  );
}

export async function updateFolder(folderId: string, patch: { name?: string; parent_folder_id?: string | null }): Promise<FolderRecord> {
  return platformJson<FolderRecord>('PATCH', `/v2/files/folders/${enc(folderId)}`, patch, mutation());
}

export async function deleteFolder(folderId: string): Promise<void> {
  await platformJson('DELETE', `/v2/files/folders/${enc(folderId)}`, undefined, mutation());
}

export async function listChanges(rootFolderId: string, after: number, limit = 500): Promise<ChangePage> {
  const query = new URLSearchParams({ root_folder_id: rootFolderId, after: String(after), limit: String(limit) });
  return platformJson<ChangePage>('GET', `/v2/files/changes?${query}`);
}

export interface FileVersionRecord {
  version: number;
  digest: string;
  byte_size: number;
  created_by: string | null;
  created_at: string;
  quarantined_at: string | null;
}

/** One file with every stored version (oldest first, as the Platform keeps them). */
export async function readFile(fileId: string): Promise<FileRecord & { versions: FileVersionRecord[] }> {
  return platformJson<FileRecord & { versions: FileVersionRecord[] }>('GET', `/v2/files/${enc(fileId)}`);
}

export async function createFile(name: string, folderId: string): Promise<FileRecord> {
  return platformJson<FileRecord>('POST', '/v2/files', { name, folder_id: folderId }, mutation());
}

export async function renameFile(fileId: string, name: string): Promise<FileRecord> {
  return platformJson<FileRecord>('POST', `/v2/files/${enc(fileId)}/rename`, { name }, mutation());
}

export async function moveFile(fileId: string, folderId: string): Promise<FileRecord> {
  return platformJson<FileRecord>('PUT', `/v2/files/${enc(fileId)}/folder`, { folder_id: folderId }, mutation());
}

export async function deleteFile(fileId: string): Promise<void> {
  await platformJson('DELETE', `/v2/files/${enc(fileId)}`, undefined, mutation());
}

/**
 * Store `bytes` as the next version of `fileId`, only if its current version is still
 * `baseVersion` (0 for a file with no version). Returns the new version number.
 */
export async function uploadVersion(
  fileId: string,
  bytes: Buffer,
  mediaType: string,
  baseVersion: number,
): Promise<{ version: number; digest: string }> {
  if (bytes.byteLength === 0) throw new EmptyFileNotStorable(fileId);
  if (bytes.byteLength > MAX_INLINE_BYTES) throw new FileTooLargeForInlineTransfer(bytes.byteLength);
  const digest = sha256Digest(bytes);
  try {
    const session = await platformJson<{ session_id: string }>(
      'POST',
      `/v2/files/${enc(fileId)}/uploads`,
      { media_type: mediaType, byte_size: bytes.byteLength, base_version: baseVersion },
      mutation(),
    );
    await platformJson(
      'PUT',
      `/v2/files/uploads/${enc(session.session_id)}/bytes`,
      { bytes_base64: bytes.toString('base64') },
      mutation(),
    );
    const completed = await platformJson<{ version: number }>(
      'POST',
      `/v2/files/uploads/${enc(session.session_id)}/complete`,
      { digest },
      mutation(),
    );
    return { version: completed.version, digest };
  } catch (error) {
    // The problem body names the reason in `code` or, for domain reasons, in `detail`.
    if (error instanceof PlatformRequestError && error.status === 409 && (error.code === 'version_conflict' || /version_conflict/.test(error.message))) {
      throw new VersionConflictError(fileId, error.message);
    }
    throw error;
  }
}

/** The bytes of one version (the current one when `version` is omitted), digest-checked. */
export async function downloadVersion(fileId: string, version?: number): Promise<{ bytes: Buffer; version: number; digest: string }> {
  const grant = await platformJson<{ grant_id: string }>(
    'POST',
    `/v2/files/${enc(fileId)}/download-grants`,
    version === undefined ? {} : { version },
    mutation(),
  );
  const read = await platformJson<{ version: number; digest: string; bytes_base64: string; byte_size: number }>(
    'POST',
    `/v2/files/download-grants/${enc(grant.grant_id)}/redeem`,
    {},
    mutation(),
  );
  const bytes = Buffer.from(read.bytes_base64, 'base64');
  if (bytes.byteLength !== read.byte_size || sha256Digest(bytes) !== read.digest) {
    throw new Error(`Download of ${fileId} v${read.version} does not match its digest`);
  }
  return { bytes, version: read.version, digest: read.digest };
}
