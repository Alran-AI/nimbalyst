/**
 * Keeps a Platform project's agent memory (the memory engine's fact files in `alran-local/voice-memory`) and the
 * project's company memory on the Platform (`/v2/agent-memory`, namespace = project id) the same, so other Ottili
 * agents recall what Alran agents learned in the project and the reverse.
 *
 * Both sides store the same Markdown fact files and are add-only per text, so a memory is identified by the SHA-256
 * of its text. Each pass:
 * - sends local memories the Platform does not have (import, idempotent per text);
 * - writes Platform memories this project does not have as fact files;
 * - forgets on the Platform a memory both sides had and that was deleted here (the Memory view, or another member's
 *   delete arriving through the Ottili Files sync of the project).
 *
 * A memory forgotten on the Platform is not deleted here: removing a member's files is not something a sync pass
 * decides. It stays local and is not sent again. The fact files themselves already travel between members with the
 * project's Ottili Files sync; this pass only connects them to the Platform's memory.
 */
import { createHash } from 'node:crypto';

/** The Platform's import limits (`services/agent-memory`): files per call and characters per memory. */
export const IMPORT_BATCH = 500;
export const MAX_TEXT_CHARS = 16384;

export interface LocalFact {
  /** File name inside the facts directory. */
  name: string;
  markdown: string;
}

export interface PlatformNote {
  note_id: string;
  path: string;
  markdown: string;
}

export interface MemorySyncState {
  /** Text hash -> Platform note id of every memory both sides had after a pass. */
  known: Record<string, string>;
  /** Text hashes the Platform refused to forget (another member's memory): not asked again while it keeps them. */
  refused?: Record<string, true>;
}

export interface MemorySyncDeps {
  listLocal(): Promise<LocalFact[]>;
  /** Creates a fact file; never overwrites one. */
  writeLocal(name: string, markdown: string): Promise<void>;
  listPlatform(): Promise<PlatformNote[]>;
  importToPlatform(markdowns: string[]): Promise<Array<{ note_id: string; path: string; outcome: string }>>;
  forgetOnPlatform(noteId: string): Promise<void>;
  loadState(): Promise<MemorySyncState | null>;
  saveState(state: MemorySyncState): Promise<void>;
  log(message: string): void;
}

export interface MemorySyncResult {
  sent: number;
  received: number;
  forgotten: number;
}

const FRONTMATTER = /^---\r?\n[\s\S]*?\r?\n---\r?\n?([\s\S]*)$/u;

/** The text of a fact file, read the way both the engine and the Platform read it. */
export function factText(markdown: string): string {
  const raw = markdown.replace(/^﻿/u, '');
  const match = FRONTMATTER.exec(raw);
  return (match ? match[1] : raw).trim();
}

export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** A Platform note path is a bare fact file name; anything else is not written to disk. */
function safeFileName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*\.md$/u.test(name);
}

export async function syncMemoryOnce(deps: MemorySyncDeps): Promise<MemorySyncResult> {
  const state: MemorySyncState = (await deps.loadState()) ?? { known: {} };
  const known = { ...state.known };
  const refused: Record<string, true> = { ...(state.refused ?? {}) };
  const result: MemorySyncResult = { sent: 0, received: 0, forgotten: 0 };

  const local = new Map<string, LocalFact>();
  const localNames = new Set<string>();
  for (const fact of await deps.listLocal()) {
    localNames.add(fact.name);
    const text = factText(fact.markdown);
    if (text) local.set(textHash(text), fact);
  }
  const remote = new Map<string, PlatformNote>();
  for (const note of await deps.listPlatform()) {
    const text = factText(note.markdown);
    if (text) remote.set(textHash(text), note);
  }

  const toSend: Array<{ hash: string; markdown: string }> = [];
  for (const [hash, fact] of local) {
    const note = remote.get(hash);
    if (note) { known[hash] = note.note_id; continue; }
    // Forgotten on the Platform after both sides had it: kept here, not sent again.
    if (known[hash]) continue;
    if (factText(fact.markdown).length > MAX_TEXT_CHARS) {
      deps.log(`memory ${fact.name} is longer than the Platform keeps (${MAX_TEXT_CHARS} characters); it stays local`);
      continue;
    }
    toSend.push({ hash, markdown: fact.markdown });
  }

  for (const [hash, note] of remote) {
    if (local.has(hash)) continue;
    const noteId = known[hash];
    if (noteId) {
      if (refused[hash]) continue;
      try {
        await deps.forgetOnPlatform(noteId);
        delete known[hash];
        result.forgotten += 1;
      } catch (error) {
        // Not this member's memory to forget (or the Platform refused): it stays on the Platform and is not written back.
        refused[hash] = true;
        deps.log(`could not forget ${note.path} on the Platform: ${error instanceof Error ? error.message : String(error)}`);
      }
      continue;
    }
    if (!safeFileName(note.path) || localNames.has(note.path)) {
      deps.log(`Platform memory ${note.note_id} has no usable file name here (${note.path}); skipped`);
      continue;
    }
    await deps.writeLocal(note.path, note.markdown);
    localNames.add(note.path);
    known[hash] = note.note_id;
    result.received += 1;
  }

  for (let start = 0; start < toSend.length; start += IMPORT_BATCH) {
    const batch = toSend.slice(start, start + IMPORT_BATCH);
    const items = await deps.importToPlatform(batch.map((entry) => entry.markdown));
    if (items.length !== batch.length) throw new Error(`the Platform answered ${items.length} memories for ${batch.length} sent`);
    batch.forEach((entry, index) => { known[entry.hash] = items[index].note_id; });
    result.sent += batch.length;
  }

  // Hashes neither side has any more are dropped, so the state does not grow without bound.
  for (const hash of Object.keys(known)) {
    if (!local.has(hash) && !remote.has(hash)) delete known[hash];
  }
  for (const hash of Object.keys(refused)) {
    if (!remote.has(hash) || local.has(hash)) delete refused[hash];
  }
  await deps.saveState({ known, refused });
  return result;
}
