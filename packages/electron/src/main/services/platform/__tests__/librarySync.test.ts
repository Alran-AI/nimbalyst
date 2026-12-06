// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { syncLibraryOnce, type CliAnswer } from '../librarySync';

/** The `alran` command over one data directory, answering the JSON shapes Alran Code prints. */
function alran(initial: { plugins?: Array<{ name: string; origin?: string }>; skills?: Array<{ name: string; origin: string }> } = {}) {
  const plugins = new Map((initial.plugins ?? []).map((p) => [p.name, p]));
  const skills = new Map((initial.skills ?? []).map((s) => [s.name, s]));
  const calls: string[] = [];
  const failing = new Set<string>();
  const run = async (args: string[]): Promise<CliAnswer> => {
    calls.push(args.join(' '));
    const [command, verb, name] = args;
    if (failing.has(`${verb} ${name}`)) return { ok: false, json: null, error: `no ${name} in the store` };
    const store = command === 'plugin' ? plugins : skills;
    if (verb === 'list') {
      return command === 'plugin'
        ? { ok: true, json: { installed: [...plugins.values()].map((p) => ({ name: p.name, marketplaceName: p.origin ?? 'ottili' })), available: [] }, error: null }
        : { ok: true, json: { items: [...skills.values()] }, error: null };
    }
    if (verb === 'add') store.set(name, { name, origin: 'ottili' });
    if (verb === 'remove') store.delete(name);
    return { ok: true, json: { name, changed: true }, error: null };
  };
  return { plugins, skills, calls, failing, run };
}

describe('Plugin and Skill Library sync into Alran Code', () => {
  it('installs what is enabled in the library and removes it again once disabled', async () => {
    const cli = alran();
    const first = await syncLibraryOnce({ plugins: ['github-copilot-skills'], skills: ['pdf-construction'] }, null, cli.run);
    expect(first.results.map((r) => `${r.action} ${r.kind} ${r.name} ${r.ok}`)).toEqual([
      'install plugin github-copilot-skills true',
      'install skill pdf-construction true',
    ]);
    expect([...cli.plugins.keys()]).toEqual(['github-copilot-skills']);
    expect([...cli.skills.keys()]).toEqual(['pdf-construction']);

    const second = await syncLibraryOnce({ plugins: [], skills: [] }, first.state, cli.run);
    expect(second.results.map((r) => `${r.action} ${r.kind} ${r.name}`)).toEqual([
      'remove plugin github-copilot-skills',
      'remove skill pdf-construction',
    ]);
    expect(cli.plugins.size + cli.skills.size).toBe(0);
    expect(second.state.managed).toEqual({ plugins: [], skills: [] });
  });

  it('never removes Plugins or Skills the member installed with the alran command, or built-in ones', async () => {
    const cli = alran({ plugins: [{ name: 'own-plugin' }], skills: [{ name: 'my-skill', origin: 'local' }, { name: 'pdf', origin: 'built-in' }] });
    const result = await syncLibraryOnce({ plugins: [], skills: [] }, { managed: { plugins: [], skills: [] } }, cli.run);
    expect(result.results).toEqual([]);
    expect([...cli.plugins.keys()]).toEqual(['own-plugin']);
    expect([...cli.skills.keys()].sort()).toEqual(['my-skill', 'pdf']);
  });

  it('adopts an enabled item that is already installed, so disabling it later removes it', async () => {
    const cli = alran({ plugins: [{ name: 'own-plugin' }] });
    const adopted = await syncLibraryOnce({ plugins: ['own-plugin'], skills: [] }, null, cli.run);
    expect(adopted.results).toEqual([]);
    expect(adopted.state.managed.plugins).toEqual(['own-plugin']);
    await syncLibraryOnce({ plugins: [], skills: [] }, adopted.state, cli.run);
    expect(cli.plugins.size).toBe(0);
  });

  it('reports a failed install and tries it again on the next pass', async () => {
    const cli = alran();
    cli.failing.add('add missing-skill');
    const first = await syncLibraryOnce({ plugins: [], skills: ['missing-skill'] }, null, cli.run);
    expect(first.results).toEqual([{ kind: 'skill', name: 'missing-skill', action: 'install', ok: false, error: 'no missing-skill in the store' }]);
    expect(first.state.managed.skills).toEqual([]);
    cli.failing.clear();
    const second = await syncLibraryOnce({ plugins: [], skills: ['missing-skill'] }, first.state, cli.run);
    expect(second.results.map((r) => r.ok)).toEqual([true]);
    expect(second.state.managed.skills).toEqual(['missing-skill']);
  });

  it('changes nothing when alran cannot list what is installed', async () => {
    const cli = alran({ plugins: [{ name: 'a' }] });
    const run = async (args: string[]): Promise<CliAnswer> =>
      args[1] === 'list' ? { ok: false, json: null, error: 'store unreachable' } : cli.run(args);
    await expect(syncLibraryOnce({ plugins: [], skills: [] }, { managed: { plugins: ['a'], skills: [] } }, run)).rejects.toThrow('store unreachable');
    expect([...cli.plugins.keys()]).toEqual(['a']);
  });
});
