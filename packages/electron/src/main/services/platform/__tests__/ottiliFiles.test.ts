// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ platformJson: vi.fn() }));
vi.mock('../platformClient', async () => {
  const actual = await vi.importActual<typeof import('../platformClient')>('../platformClient');
  return { ...actual, platformJson: h.platformJson };
});

import {
  EmptyFileNotStorable, FileTooLargeForInlineTransfer, MAX_INLINE_BYTES, VersionConflictError,
  downloadVersion, sha256Digest, uploadVersion,
} from '../ottiliFiles';
import { PlatformRequestError } from '../platformClient';

beforeEach(() => h.platformJson.mockReset());

describe('uploadVersion', () => {
  it('reserves with the base version, writes the bytes and completes with their digest, each with an idempotency key', async () => {
    h.platformJson
      .mockResolvedValueOnce({ session_id: 'upl_1' })
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ version: 4 });
    const bytes = Buffer.from('hello');
    expect(await uploadVersion('fil_1', bytes, 'text/plain', 3)).toEqual({ version: 4, digest: sha256Digest(bytes) });
    expect(h.platformJson.mock.calls.map((call) => [call[0], call[1], call[2]])).toEqual([
      ['POST', '/v2/files/fil_1/uploads', { media_type: 'text/plain', byte_size: 5, base_version: 3 }],
      ['PUT', '/v2/files/uploads/upl_1/bytes', { bytes_base64: bytes.toString('base64') }],
      ['POST', '/v2/files/uploads/upl_1/complete', { digest: sha256Digest(bytes) }],
    ]);
    for (const call of h.platformJson.mock.calls) expect(call[3]['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('turns a 409 version_conflict into a VersionConflictError', async () => {
    h.platformJson.mockRejectedValueOnce(new PlatformRequestError(409, 'conflict', 'POST /v2/files/fil_1/uploads -> HTTP 409 conflict: version_conflict'));
    await expect(uploadVersion('fil_1', Buffer.from('x'), 'text/plain', 1)).rejects.toBeInstanceOf(VersionConflictError);
  });

  it('refuses empty and oversized files before any request', async () => {
    await expect(uploadVersion('fil_1', Buffer.alloc(0), 'text/plain', 0)).rejects.toBeInstanceOf(EmptyFileNotStorable);
    await expect(uploadVersion('fil_1', Buffer.alloc(MAX_INLINE_BYTES + 1), 'text/plain', 0)).rejects.toBeInstanceOf(FileTooLargeForInlineTransfer);
    expect(h.platformJson).not.toHaveBeenCalled();
  });
});

describe('downloadVersion', () => {
  it('refuses bytes that do not match the answered digest', async () => {
    h.platformJson
      .mockResolvedValueOnce({ grant_id: 'grt_1' })
      .mockResolvedValueOnce({ version: 2, digest: sha256Digest(Buffer.from('other')), byte_size: 2, bytes_base64: Buffer.from('ok').toString('base64') });
    await expect(downloadVersion('fil_1')).rejects.toThrow(/does not match its digest/);
  });
});
