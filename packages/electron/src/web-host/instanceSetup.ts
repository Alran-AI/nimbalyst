/**
 * First module of the Alran host instance bundle: configure the `electron` replacement before the
 * main process (`src/main/bootstrap.ts`) evaluates. Every value comes from the web host that
 * started this instance for exactly one member; nothing is guessed.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import Module from 'node:module';
import { hostContext } from './electron/hostContext';
import electronReplacement from './electron';
import { BROWSER_CAPABILITIES } from '../web/capabilities';
import { configureAlranCodeForForwarder, startAiForwarder } from './aiForwarder';
import { startEgressRelay } from './egressRelay';

// What the browser host lacks, readable by the main process (src/main/utils/hostCapabilities.ts).
(globalThis as { ALRAN_HOST_CAPABILITIES?: unknown }).ALRAN_HOST_CAPABILITIES = BROWSER_CAPABILITIES;

// Main-process code that calls `require('electron')` at run time (not a static import the build
// aliases) must get the same replacement module, never the Electron npm package.
const moduleInternals = Module as unknown as { _load: (request: string, parent: unknown, isMain: boolean) => unknown };
const originalLoad = moduleInternals._load;
moduleInternals._load = function load(request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron' || request === 'electron/main' || request === 'electron/common') return electronReplacement;
  return originalLoad.call(this, request, parent, isMain);
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Alran host instance: ${name} is not set`);
  return value;
}

const identity = JSON.parse(required('ALRAN_HOST_IDENTITY')) as { subjectId: string; companyId: string; displayName: string | null };
if (!/^[A-Za-z0-9_-]{1,128}$/.test(identity.subjectId) || !/^[A-Za-z0-9_-]{1,128}$/.test(identity.companyId)) {
  throw new Error('Alran host instance: identity is malformed');
}

const userData = path.resolve(required('ALRAN_HOST_USER_DATA'));
const home = path.resolve(required('ALRAN_HOST_HOME'));
const temp = path.resolve(process.env.ALRAN_HOST_TEMP ?? path.join(userData, 'tmp'));
// Electron's well-known folders exist on a desktop; they exist in the sandbox home too.
for (const dir of [userData, home, temp, path.join(userData, 'logs'), ...['documents', 'downloads', 'desktop'].map((d) => path.join(home, d))]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });

hostContext.identity = identity;
hostContext.paths = { userData, home, temp, appPath: path.resolve(required('ALRAN_HOST_APP_PATH')) };

// The main process reads these; they point it at this member's own state.
process.env.ALRAN_USER_DATA_DIR = userData;
process.env.HOME = home;
process.env.TMPDIR = temp;
process.env.NODE_ENV = process.env.NODE_ENV ?? 'production';
// Agents are configured from Alran settings only (root CLAUDE.md); never inherit host keys.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.OPENAI_API_KEY;

// The sandbox has its own network namespace; its only way out is the web host's egress proxy.
// `HTTP(S)_PROXY` of this process and every child name the relay port (set by the web host).
if (process.env.ALRAN_EGRESS_SOCKET) {
  startEgressRelay(process.env.ALRAN_EGRESS_SOCKET).catch((error) =>
    console.error('[alran-host] egress relay did not start; the sandbox has no network', error));
}

// Alran Code's model calls go through the member's Platform gate (see ./aiForwarder). Its child is
// started on the first agent session, long after this resolves.
if (process.env.ALRAN_PLATFORM_SOCKET) {
  startAiForwarder(process.env.ALRAN_PLATFORM_SOCKET).then(
    (forwarder) => configureAlranCodeForForwarder(forwarder, identity, home),
    (error) => console.error('[alran-host] Alran Code model forwarder did not start', error),
  );
}
