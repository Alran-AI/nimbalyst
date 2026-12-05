/**
 * File history from Ottili Files: every stored version of a synced project file is a history entry, next to the
 * local snapshots. A version is named by its creation time, which is what the history dialog passes back to load it.
 *
 * Versions are read-only here: Ottili Files keeps them under its own retention, so they cannot be deleted from Alran.
 */
import type { Snapshot } from '../../HistoryManager';
import { downloadVersion, readFile, type FileVersionRecord } from './ottiliFiles';
import { locateSyncedFile } from './projectSyncManager';

export const FILES_VERSION_TYPE = 'ottili-files' as const;

export interface FilesHistoryDeps {
  locate(absPath: string): { fileId: string } | null;
  versions(fileId: string): Promise<FileVersionRecord[]>;
  download(fileId: string, version: number): Promise<{ bytes: Buffer }>;
}

const liveDeps: FilesHistoryDeps = {
  locate: locateSyncedFile,
  versions: async (fileId) => (await readFile(fileId)).versions,
  download: downloadVersion,
};

const stamp = (createdAt: string) => new Date(createdAt).toISOString();

/** The Files versions of a synced file as history entries, newest first; none for any other file. */
export async function listFilesVersions(absPath: string, deps: FilesHistoryDeps = liveDeps): Promise<Snapshot[]> {
  const located = deps.locate(absPath);
  if (!located) return [];
  const versions = await deps.versions(located.fileId);
  return versions
    .filter((v) => !v.quarantined_at)
    .map((v) => ({
      timestamp: stamp(v.created_at),
      type: FILES_VERSION_TYPE,
      size: v.byte_size,
      baseMarkdownHash: v.digest,
      metadata: { type: FILES_VERSION_TYPE, version: v.version, createdBy: v.created_by, fileId: located.fileId, readOnly: true },
    }))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp));
}

/** The text of the Files version created at `timestamp`, or null when that is not a Files version of this file. */
export async function loadFilesVersion(absPath: string, timestamp: string, deps: FilesHistoryDeps = liveDeps): Promise<string | null> {
  const located = deps.locate(absPath);
  if (!located) return null;
  const wanted = stamp(timestamp);
  const match = (await deps.versions(located.fileId)).find((v) => !v.quarantined_at && stamp(v.created_at) === wanted);
  if (!match) return null;
  return (await deps.download(located.fileId, match.version)).bytes.toString('utf8');
}

