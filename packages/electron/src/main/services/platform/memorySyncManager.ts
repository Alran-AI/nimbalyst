/**
 * Runs `memorySync.ts` for every Platform project this instance has open: the project's fact files on one side, the
 * project's company memory on the Platform (`/v2/agent-memory`, namespace = project id) on the other.
 * The first pass runs when the project opens; later passes every 30 s. A failed pass is logged and retried by the next.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { platformJson } from './platformClient';
import type { OpenedProject } from './platformProjects';
import { SYNC_STATE_DIR } from './projectSync';
import { syncMemoryOnce, type MemorySyncDeps, type MemorySyncState, type PlatformNote } from './memorySync';

/** Where the memory engine keeps a project's fact files (`alran-memory` backend, `FACTS_DIR`). */
export const FACTS_DIR = path.join('alran-local', 'voice-memory');
const PASS_MS = 30_000;
const running = new Map<string, NodeJS.Timeout>();

/** Per member and project, next to the Files sync state (never synced itself). */
function stateFile(workingCopy: string): string {
  return path.join(workingCopy, SYNC_STATE_DIR, 'memory-sync.json');
}

async function writeAtomic(target: string, content: string, flag: 'w' | 'wx'): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  if (flag === 'wx') {
    await fs.writeFile(target, content, { encoding: 'utf8', flag: 'wx' });
    return;
  }
  await fs.writeFile(`${target}.tmp`, content, 'utf8');
  await fs.rename(`${target}.tmp`, target);
}

export function memorySyncDeps(projectId: string, workingCopy: string, log: (message: string) => void): MemorySyncDeps {
  const factsDir = path.join(workingCopy, FACTS_DIR);
  const namespace = encodeURIComponent(projectId);
  return {
    listLocal: async () => {
      let names: string[];
      try { names = await fs.readdir(factsDir); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
      const facts = [];
      for (const name of names.filter((entry) => entry.endsWith('.md'))) {
        try { facts.push({ name, markdown: await fs.readFile(path.join(factsDir, name), 'utf8') }); } catch { /* removed meanwhile */ }
      }
      return facts;
    },
    writeLocal: (name, markdown) => writeAtomic(path.join(factsDir, name), markdown, 'wx'),
    listPlatform: async () => {
      const notes: PlatformNote[] = [];
      let cursor: string | null = null;
      do {
        const query: string = `namespace=${namespace}&scope=company&limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
        const page: { items: PlatformNote[]; next_cursor: string | null } = await platformJson('GET', `/v2/agent-memory/notes?${query}`);
        notes.push(...page.items);
        cursor = page.next_cursor;
      } while (cursor);
      return notes;
    },
    importToPlatform: async (markdowns) => {
      const key = createHash('sha256').update(`${projectId}\n${markdowns.join('\n\u0000\n')}`).digest('hex').slice(0, 40);
      const answer = await platformJson<{ items: Array<{ note_id: string; path: string; outcome: string }> }>(
        'POST',
        '/v2/agent-memory/import',
        { scope: 'company', namespace: projectId, files: markdowns.map((markdown) => ({ markdown })) },
        { 'idempotency-key': `alran-memory-${key}` },
      );
      return answer.items;
    },
    forgetOnPlatform: async (noteId) => { await platformJson('DELETE', `/v2/agent-memory/notes/${encodeURIComponent(noteId)}`); },
    loadState: async () => {
      try { return JSON.parse(await fs.readFile(stateFile(workingCopy), 'utf8')) as MemorySyncState; } catch { return null; }
    },
    saveState: (state) => writeAtomic(stateFile(workingCopy), JSON.stringify(state), 'w'),
    log,
  };
}

export async function startMemorySync(opened: OpenedProject, log: (message: string) => void): Promise<void> {
  if (running.has(opened.workingCopy)) return;
  const deps = memorySyncDeps(opened.project.project_id, opened.workingCopy, log);
  let busy = false;
  const pass = async () => {
    if (busy) return;
    busy = true;
    try {
      const result = await syncMemoryOnce(deps);
      if (result.sent + result.received + result.forgotten > 0) {
        log(`memory: ${result.sent} sent to the Platform, ${result.received} received, ${result.forgotten} forgotten there`);
      }
    } catch (error) {
      log(`memory pass failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => { void pass(); }, PASS_MS);
  timer.unref?.();
  running.set(opened.workingCopy, timer);
  // The first pass does not hold up opening the project.
  void pass();
}
