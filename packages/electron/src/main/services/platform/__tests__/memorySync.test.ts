// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { factText, syncMemoryOnce, textHash, type MemorySyncDeps, type MemorySyncState, type PlatformNote } from '../memorySync';

const fact = (text: string, created = '2026-12-06T10:00:00.000Z') => `---\npriority: 0\ncreated: "${created}"\n---\n\n${text}\n`;
const fileName = (text: string, day = '20261206') => `${day}-${text.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40)}-${textHash(text).slice(0, 8)}.md`;

/** The project's company memory on the Platform: add-only per text, forgetting allowed only for the creator. */
class Platform {
  notes = new Map<string, PlatformNote & { createdBy: string }>();
  next = 1;
  add(text: string, createdBy: string, day = '20261205') {
    const existing = [...this.notes.values()].find((note) => factText(note.markdown) === text);
    if (existing) return { note: existing, outcome: 'existing' };
    const note = { note_id: `mem_${String(this.next++).padStart(20, '0')}`, path: fileName(text, day), markdown: fact(text), createdBy };
    this.notes.set(note.note_id, note);
    return { note, outcome: 'created' };
  }
}

function member(platform: Platform, subject: string, files: Map<string, string>) {
  let state: MemorySyncState | null = null;
  const logs: string[] = [];
  const deps: MemorySyncDeps = {
    listLocal: async () => [...files].map(([name, markdown]) => ({ name, markdown })),
    writeLocal: async (name, markdown) => {
      if (files.has(name)) throw new Error('EEXIST');
      files.set(name, markdown);
    },
    listPlatform: async () => [...platform.notes.values()].map(({ note_id, path, markdown }) => ({ note_id, path, markdown })),
    importToPlatform: async (markdowns) => markdowns.map((markdown) => {
      const { note, outcome } = platform.add(factText(markdown), subject);
      return { note_id: note.note_id, path: note.path, outcome };
    }),
    forgetOnPlatform: async (noteId) => {
      if (platform.notes.get(noteId)?.createdBy !== subject) throw new Error('memory_permission_denied');
      platform.notes.delete(noteId);
    },
    loadState: async () => (state ? structuredClone(state) : null),
    saveState: async (next) => { state = structuredClone(next); },
    log: (message) => logs.push(message),
  };
  return { files, logs, sync: () => syncMemoryOnce(deps) };
}

describe('agent memory sync with the Platform', () => {
  it('sends local memories once and writes Platform memories as fact files', async () => {
    const platform = new Platform();
    platform.add('The staging database is reset every night.', 'usr_OWNER');
    const files = new Map([[fileName('Deploys go out on Tuesdays.'), fact('Deploys go out on Tuesdays.')]]);
    const alice = member(platform, 'usr_ALICE', files);

    expect(await alice.sync()).toEqual({ sent: 1, received: 1, forgotten: 0 });
    expect([...platform.notes.values()].map((note) => factText(note.markdown)).sort()).toEqual([
      'Deploys go out on Tuesdays.',
      'The staging database is reset every night.',
    ]);
    expect(files.get(fileName('The staging database is reset every night.', '20261205'))).toBe(fact('The staging database is reset every night.'));
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 0 });
  });

  it('matches a memory by its text, whatever its file name or date, so nothing is doubled', async () => {
    const platform = new Platform();
    platform.add('Use pnpm, not npm.', 'usr_OWNER', '20261101');
    const files = new Map([[fileName('Use pnpm, not npm.', '20261206'), fact('Use pnpm, not npm.', '2026-12-06T09:00:00.000Z')]]);
    const alice = member(platform, 'usr_ALICE', files);
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 0 });
    expect(files.size).toBe(1);
    expect(platform.notes.size).toBe(1);
  });

  it('forgets on the Platform a memory deleted here, and does not write it back', async () => {
    const platform = new Platform();
    const files = new Map([[fileName('Old fact.'), fact('Old fact.')]]);
    const alice = member(platform, 'usr_ALICE', files);
    await alice.sync();
    files.clear();
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 1 });
    expect(platform.notes.size).toBe(0);
    expect(files.size).toBe(0);
  });

  it('keeps another member memory on the Platform when it may not be forgotten, without asking again or writing it back', async () => {
    const platform = new Platform();
    platform.add('Owner fact.', 'usr_OWNER');
    const files = new Map<string, string>();
    const alice = member(platform, 'usr_ALICE', files);
    await alice.sync();
    files.clear();
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 0 });
    expect(alice.logs.filter((line) => line.includes('could not forget'))).toHaveLength(1);
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 0 });
    expect(alice.logs.filter((line) => line.includes('could not forget'))).toHaveLength(1);
    expect(files.size).toBe(0);
    expect(platform.notes.size).toBe(1);
  });

  it('keeps a memory forgotten on the Platform here and does not send it again', async () => {
    const platform = new Platform();
    const files = new Map([[fileName('Shared fact.'), fact('Shared fact.')]]);
    const alice = member(platform, 'usr_ALICE', files);
    await alice.sync();
    platform.notes.clear();
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 0 });
    expect(files.size).toBe(1);
    expect(platform.notes.size).toBe(0);
  });

  it('never writes a Platform memory outside the facts directory', async () => {
    const platform = new Platform();
    platform.notes.set('mem_X', { note_id: 'mem_X', path: '../escape.md', markdown: fact('Escape.'), createdBy: 'usr_OWNER' });
    const files = new Map<string, string>();
    const alice = member(platform, 'usr_ALICE', files);
    expect(await alice.sync()).toEqual({ sent: 0, received: 0, forgotten: 0 });
    expect(files.size).toBe(0);
  });
});
