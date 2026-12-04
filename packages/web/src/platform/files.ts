/**
 * Assets, uploads and shares on Ottili Files (`/v2/files/*`). Replaces the Nimbalyst collab asset
 * routes (`PUT/GET /api/collab/docs/{doc}/assets/{asset}`) and the encrypted share blobs
 * (`POST /share`). Small files go through the base64 byte route; the multipart S3 path
 * (`parts/grant`) is used by the Platform for large objects and is not needed by the editor.
 */
import type { PlatformHttp } from './http';

export interface PlatformFile {
  file_id: string;
  name: string;
  folder_id?: string | null;
  current_version?: number | null;
  media_type?: string | null;
  byte_size?: number | null;
  created_at?: string;
  deleted_at?: string | null;
}

/** How documents reference a stored file (resolved to a short-lived download URL on render). */
export const FILE_REFERENCE_PREFIX = 'alran-file:';
export const fileReference = (fileId: string) => `${FILE_REFERENCE_PREFIX}${fileId}`;
export function fileIdFromReference(src: string): string | null {
  if (!src.startsWith(FILE_REFERENCE_PREFIX)) return null;
  const id = src.slice(FILE_REFERENCE_PREFIX.length);
  return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : null;
}

export const MAX_INLINE_UPLOAD_BYTES = 25 * 1024 * 1024;

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) binary += String.fromCharCode(...bytes.subarray(i, i + step));
  return btoa(binary);
}

export class FilesClient {
  constructor(private readonly http: PlatformHttp) {}

  async list(folderId?: string): Promise<PlatformFile[]> {
    return (await this.http.get<{ files: PlatformFile[] }>('/v2/files', { query: { folder_id: folderId } })).files;
  }

  get(fileId: string) {
    return this.http.get<PlatformFile>(`/v2/files/${encodeURIComponent(fileId)}`);
  }

  remove(fileId: string) {
    return this.http.delete(`/v2/files/${encodeURIComponent(fileId)}`, { idempotencyKey: true });
  }

  /** create record -> reserve version -> write bytes -> complete (digest-checked). */
  async upload(input: { name: string; mediaType: string; bytes: Uint8Array; folderId?: string; subjectType?: string }): Promise<PlatformFile> {
    if (input.bytes.length === 0) throw new Error('Empty files cannot be uploaded');
    if (input.bytes.length > MAX_INLINE_UPLOAD_BYTES) {
      throw new Error(`Files larger than ${MAX_INLINE_UPLOAD_BYTES / 1024 / 1024} MB are not supported in the browser yet`);
    }
    const file = await this.http.post<PlatformFile>('/v2/files', { name: input.name.slice(0, 256), folder_id: input.folderId ?? null }, { idempotencyKey: true });
    const session = await this.http.post<{ session_id: string }>(
      `/v2/files/${encodeURIComponent(file.file_id)}/uploads`,
      { media_type: input.mediaType || 'application/octet-stream', byte_size: input.bytes.length, product_id: 'alran', ...(input.subjectType ? { subject_type: input.subjectType } : {}) },
      { idempotencyKey: true },
    );
    await this.http.put(`/v2/files/uploads/${encodeURIComponent(session.session_id)}/bytes`, { bytes_base64: bytesToBase64(input.bytes) }, { idempotencyKey: true });
    const done = await this.http.post<{ file: PlatformFile }>(
      `/v2/files/uploads/${encodeURIComponent(session.session_id)}/complete`,
      { digest: `sha256:${await sha256Hex(input.bytes)}` },
      { idempotencyKey: true },
    );
    return done.file;
  }

  /** A short-lived URL to fetch the bytes (used for editor images and share links). */
  async downloadUrl(fileId: string): Promise<{ url: string; expires_at: string }> {
    return this.http.post(`/v2/files/${encodeURIComponent(fileId)}/download-url`, {}, { idempotencyKey: true });
  }

  /** Share a file with a company member, a role or the whole company (Files ACL). */
  share(fileId: string, subject: { kind: 'actor' | 'company' | 'role'; id: string }, permissions: Array<'read' | 'download' | 'write'> = ['read', 'download']) {
    return this.http.post<PlatformFile>(`/v2/files/${encodeURIComponent(fileId)}/acl`, { subject, permissions }, { idempotencyKey: true });
  }
}
