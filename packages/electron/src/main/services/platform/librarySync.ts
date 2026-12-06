/**
 * Installs the member's Plugin and Skill Library choices (enabled on the Ottili Platform, `/v2/alran/library`) into
 * the Alran Code that runs in this instance, the way the Platform's own runtime does for its sandboxes
 * (`services/agent-runtime/local`, `syncLibrary`): `alran plugin|skills list`, then `add` what is enabled and missing
 * and `remove` what was disabled.
 *
 * Only what this sync installed or adopted is ever removed: Plugins and Skills the member added themselves with the
 * `alran` command, and built-in ones, stay untouched unless they are enabled in the library first.
 */

export type LibraryKind = 'plugin' | 'skill';

export interface LibraryWanted {
  plugins: string[];
  skills: string[];
}

/** The answer of one `alran <args> --json` call. */
export interface CliAnswer {
  ok: boolean;
  json: unknown;
  error: string | null;
}

export interface LibrarySyncState {
  /** Names this sync installed or adopted, per kind; the only ones it may remove. */
  managed: { plugins: string[]; skills: string[] };
}

export interface LibraryItemResult {
  kind: LibraryKind;
  name: string;
  action: 'install' | 'remove';
  ok: boolean;
  error: string | null;
}

export interface LibrarySyncResult {
  results: LibraryItemResult[];
  state: LibrarySyncState;
}

type Run = (args: string[]) => Promise<CliAnswer>;

function installedNames(answer: CliAnswer, listKey: 'installed' | 'items', what: string): Set<string> {
  if (!answer.ok) throw new Error(`alran could not list the installed ${what}: ${answer.error ?? 'no answer'}`);
  const list = (answer.json as Record<string, unknown> | null)?.[listKey];
  if (!Array.isArray(list)) throw new Error(`alran answered the ${what} list without "${listKey}"`);
  const names = new Set<string>();
  for (const entry of list as Array<Record<string, unknown>>) {
    const origin = entry.origin ?? entry.marketplaceName;
    if (origin === 'built-in') continue;
    if (typeof entry.name === 'string' && entry.name) names.add(entry.name);
  }
  return names;
}

async function syncKind(
  kind: LibraryKind,
  wanted: string[],
  managed: string[],
  installed: Set<string>,
  run: Run,
  results: LibraryItemResult[],
): Promise<string[]> {
  const command = kind === 'plugin' ? 'plugin' : 'skills';
  const want = new Set(wanted);
  const nextManaged = new Set<string>();
  for (const name of [...want].sort()) {
    if (installed.has(name)) { nextManaged.add(name); continue; }
    const answer = await run(kind === 'plugin' ? [command, 'add', name, '--yes', '--json'] : [command, 'add', name, '--json']);
    results.push({ kind, name, action: 'install', ok: answer.ok, error: answer.ok ? null : answer.error });
    if (answer.ok) nextManaged.add(name);
  }
  for (const name of [...new Set(managed)].sort()) {
    if (want.has(name)) continue;
    if (!installed.has(name)) continue;
    const answer = await run([command, 'remove', name, '--json']);
    results.push({ kind, name, action: 'remove', ok: answer.ok, error: answer.ok ? null : answer.error });
    // Still installed after a failed remove: kept as managed so the next pass tries again.
    if (!answer.ok) nextManaged.add(name);
  }
  return [...nextManaged].sort();
}

export async function syncLibraryOnce(wanted: LibraryWanted, state: LibrarySyncState | null, run: Run): Promise<LibrarySyncResult> {
  const managed = state?.managed ?? { plugins: [], skills: [] };
  const results: LibraryItemResult[] = [];
  const plugins = installedNames(await run(['plugin', 'list', '--json']), 'installed', 'Plugins');
  const nextPlugins = await syncKind('plugin', wanted.plugins, managed.plugins, plugins, run, results);
  const skills = installedNames(await run(['skills', 'list', '--installed', '--json']), 'items', 'Skills');
  const nextSkills = await syncKind('skill', wanted.skills, managed.skills, skills, run, results);
  return { results, state: { managed: { plugins: nextPlugins, skills: nextSkills } } };
}
