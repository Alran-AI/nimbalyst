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
  state?: string;
  versions?: Array<{ version: number; byte_size?: number; media_type?: string; scan?: { state?: string } }>;
}

/** Media type and size come from the current version on the Platform's file record. */
export function currentVersionOf(file: PlatformFile): { mediaType: string | null; byteSize: number | null; scan: string | null } {
  const version = file.versions?.find((v) => v.version === file.current_version) ?? file.versions?.at(-1);
  return {
    mediaType: file.media_type ?? version?.media_type ?? null,
    byteSize: typeof file.byte_size === 'number' ? file.byte_size : typeof version?.byte_size === 'number' ? version.byte_size : null,
    scan: version?.scan?.state ?? null,
  };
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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 in plain JavaScript, for pages served over plain http (no `crypto.subtle` outside a secure context). */
export function sha256HexSync(bytes: Uint8Array): string {
  const bitLength = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < padded.length; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map((x) => x.toString(16).padStart(8, '0')).join('');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return sha256HexSync(bytes);
  const digest = await subtle.digest('SHA-256', bytes as BufferSource);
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
