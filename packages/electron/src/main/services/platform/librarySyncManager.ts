/**
 * Runs `librarySync.ts` for the signed-in member: the Plugins and Skills enabled in their library on the Ottili
 * Platform (`/v2/alran/library?enabled=true`) are installed into the Alran Code of this instance with the `alran`
 * command. A pass runs when the instance starts, right after the member changes the library in Settings, and every
 * five minutes (a change made elsewhere, such as the Platform's own Alran view). A pass whose enabled set and outcome
 * did not change since the last successful one does not start `alran`.
 */
import { app } from 'electron';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isPlatformConnected, platformJson } from './platformClient';
import { syncLibraryOnce, type CliAnswer, type LibraryItemResult, type LibraryKind, type LibrarySyncState, type LibraryWanted } from './librarySync';
import { resolveAlranCodeExecutable } from '../ai/alranCodeProviderWiring';
import { getEnhancedPath } from '../shellEnvironment';
import type { PlatformLibrarySyncStatus } from '../../../shared/platformLibrary';

const PASS_MS = 5 * 60_000;
/** Installing a Plugin downloads it from the store; the store index alone can take most of a minute. */
const CLI_TIMEOUT_MS = 5 * 60_000;
/** The Platform keeps at most this many enabled items per member. */
const PAGE_LIMIT = 200;

export type LibrarySyncStatus = PlatformLibrarySyncStatus;

let status: LibrarySyncStatus = { state: 'idle', lastSyncedAt: null, failures: [], error: null, installed: { plugins: [], skills: [] } };
let timer: NodeJS.Timeout | null = null;
let running: Promise<void> | null = null;
let again = false;
let lastSignature: string | null = null;

function stateFile(): string {
  return path.join(app.getPath('userData'), 'platform-library-sync.json');
}

async function loadState(): Promise<LibrarySyncState | null> {
  try { return JSON.parse(await fs.readFile(stateFile(), 'utf8')) as LibrarySyncState; } catch { return null; }
}

async function saveState(state: LibrarySyncState): Promise<void> {
  await fs.mkdir(path.dirname(stateFile()), { recursive: true });
  await fs.writeFile(`${stateFile()}.tmp`, JSON.stringify(state), 'utf8');
  await fs.rename(`${stateFile()}.tmp`, stateFile());
}

async function enabledNames(kind: LibraryKind): Promise<string[]> {
  const answer = await platformJson<{ items: Array<{ name: string; enabled: boolean }> }>(
    'GET',
    `/v2/alran/library?kind=${kind}&enabled=true&limit=${PAGE_LIMIT}`,
  );
  return answer.items.filter((item) => item.enabled).map((item) => item.name);
}

export function runAlran(args: string[]): Promise<CliAnswer> {
  const command = resolveAlranCodeExecutable() ?? 'alran';
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { env: { ...process.env, PATH: getEnhancedPath() }, cwd: app.getPath('home'), timeout: CLI_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        let json: unknown = null;
        try { json = JSON.parse(stdout); } catch { /* not JSON */ }
        if (!error) { resolve({ ok: true, json, error: null }); return; }
        const detail = (String(stderr).trim() || String(stdout).trim() || error.message).slice(-1000);
        resolve({ ok: false, json, error: detail });
      },
    );
  });
}

async function pass(log: (message: string) => void): Promise<void> {
  let wanted: LibraryWanted;
  try {
    wanted = { plugins: await enabledNames('plugin'), skills: await enabledNames('skill') };
  } catch (error) {
    status = { ...status, state: 'error', error: `The library could not be read from the Ottili Platform: ${error instanceof Error ? error.message : String(error)}` };
    log(`library: ${status.error}`);
    return;
  }
  const signature = JSON.stringify({ plugins: [...wanted.plugins].sort(), skills: [...wanted.skills].sort() });
  if (signature === lastSignature && status.state === 'idle') return;
  status = { ...status, state: 'syncing', error: null };
  try {
    const { results, state } = await syncLibraryOnce(wanted, await loadState(), runAlran);
    await saveState(state);
    const failures = results.filter((result) => !result.ok);
    for (const result of results) {
      log(`library ${result.action} ${result.kind} ${result.name}: ${result.ok ? 'ok' : result.error}`);
    }
    status = { state: 'idle', lastSyncedAt: new Date().toISOString(), failures, error: null, installed: state.managed };
    lastSignature = failures.length === 0 ? signature : null;
  } catch (error) {
    status = { ...status, state: 'error', error: error instanceof Error ? error.message : String(error) };
    lastSignature = null;
    log(`library pass failed: ${status.error}`);
  }
}

/** Starts a pass now, or right after the one that is running. Resolves when the library is in step. */
export function syncLibraryNow(log: (message: string) => void): Promise<void> {
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    do {
      again = false;
      await pass(log);
    } while (again);
  })().finally(() => { running = null; });
  return running;
}

export function getLibrarySyncStatus(): LibrarySyncStatus {
  return status;
}

export function startLibrarySync(log: (message: string) => void): void {
  if (timer || !isPlatformConnected()) return;
  timer = setInterval(() => { void syncLibraryNow(log); }, PASS_MS);
  timer.unref?.();
  void syncLibraryNow(log);
}
