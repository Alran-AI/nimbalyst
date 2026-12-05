#!/usr/bin/env node
/**
 * A local Ottili Platform for Alran development and the end-to-end smoke.
 *
 * Boots the Platform's own gateway test world (ottili-platform `tests/spine/world.mjs`) with the
 * REAL services Alran uses, each on its own disposable PostgreSQL database:
 *   - agent-governance  (/v2/agent/*, SSE events)
 *   - agent-memory      (/v2/agent-memory/*)
 *   - alran-collab      (/v2/alran-collab/* and the collabv3 WebSocket relay)
 * plus Ottili Files and Projects, and serves the gateway on a fixed loopback port for the Alran
 * door (`web-host/server.mjs`, ALRAN_PLATFORM_URL). Development and live testing only.
 *
 * The agent runtime is either REAL (`--runtime sandbox`, the CLI default): the Platform's local
 * sandbox runtime (`services/agent-runtime/local`) runs `alran acp` in bubblewrap per session, with
 * the member's settings, enabled Plugins/Skills and memory context; or the stand-in below
 * (`--runtime stand-in`, the default for the e2e smoke, deterministic and offline).
 *
 * Settings and the Plugin/Skill Library come from `platform.alran-workspace` (`/v2/alran/*`).
 * `--persist <prefix>` keeps the databases under fixed names (and does not drop them on exit), so
 * sessions, transcripts, memory, settings and documents survive a restart.
 *
 * Historically the one simulated piece was the agent runtime: the Platform host does not wire an orchestrator yet
 * (Ottili-ONE/ottili-platform#110), so a turn would stay queued forever. This file plugs a stand-in
 * into the governance `runtime` port, the exact seam the orchestrator implements: on start it
 * completes the wake, and for each turn it begins the turn, appends session events the way the
 * in-sandbox ACP adapter does, and completes it. `--events adapter` emits only what the adapter
 * records today (no message text); `--events content` (default) also emits the content-bearing ACP
 * updates requested in Ottili-ONE/ottili-platform#120.
 *
 * No Platform code is changed; everything is imported from a checkout given by ALRAN_PLATFORM_DIR.
 *
 *   ALRAN_PLATFORM_DIR=/ottili/work/worktrees/ottili-platform/alran-agent-platform-20261204 \
 *   OTTILI_PG_ADMIN_URL=postgres://postgres:...@127.0.0.1:55471/postgres \
 *   node packages/electron/web-host/dev/local-platform.mjs --gateway-port 36933
 *
 * Accounts: alice / bob, password `correct-horse` (the test world's credential authority), both
 * owners of company "acme". The Alran door signs them in with ALRAN_DEV_PASSWORD_LOGIN.
 */
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';

export const PASSWORD = 'correct-horse';

function fromPlatform(platformDir, relative) {
  return import(pathToFileURL(path.join(platformDir, relative)).href);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** What the stand-in agent "says" for a prompt. */
function replyFor(prompt) {
  return `You said: ${prompt.trim()}. This answer was streamed by the local stand-in runtime.`;
}

function createStandInRuntime({ getGovernance, eventsMode, log }) {
  const cancelled = new Set();
  const running = new Set();

  async function runTurn(companyId, sessionId, turnId) {
    if (running.has(turnId)) return;
    running.add(turnId);
    const gov = getGovernance();
    const emit = (type, payload) => gov.appendEvent(companyId, sessionId, { type, turn_id: turnId, payload });
    try {
      await gov.beginTurn(companyId, sessionId, turnId);
      const prompt = await gov.turnTextForRuntime(companyId, sessionId, turnId);
      const reply = replyFor(prompt);
      const content = eventsMode === 'content';
      await emit('acp.tool_call', content
        ? { toolCallId: 'call_1', title: 'notes.md', kind: 'read', status: 'pending', rawInput: { path: 'notes.md' }, locations: [{ path: 'notes.md' }] }
        : { tool_call_id: 'call_1', name: 'notes.md', kind: 'read' });
      await sleep(150);
      await emit('acp.tool_call_update', content
        ? { toolCallId: 'call_1', status: 'completed', content: [{ type: 'diff', path: 'notes.md', oldText: 'old line', newText: 'new line' }] }
        : { tool_call_id: 'call_1', status: 'completed' });
      await emit('acp.plan', content ? { entries: [{ content: 'Read the prompt', status: 'completed' }, { content: 'Answer', status: 'in_progress' }] } : { entries: 2 });
      // Stream the answer in pieces so the page shows it arriving.
      const pieces = reply.match(/.{1,12}(\s|$)/g) ?? [reply];
      for (const piece of pieces) {
        if (cancelled.has(turnId)) break;
        if (content) await emit('acp.agent_message_chunk', { content: { type: 'text', text: piece } });
        await sleep(content ? 120 : 20);
      }
      await emit('acp.usage', { used: 1200 + prompt.length, size: 400000 });
      await emit('acp.turn_output', { message_chars: reply.length, thought_chars: 0, chunks: pieces.length, message_digest: 'sha256:local' });
      if (cancelled.has(turnId)) {
        log(`turn ${turnId} was cancelled while running`);
        return;
      }
      await gov.completeTurn(companyId, sessionId, turnId, {});
      log(`turn ${turnId} completed`);
    } catch (error) {
      log(`turn ${turnId} not run: ${error.code ?? ''} ${error.message}`);
    } finally {
      running.delete(turnId);
    }
  }

  async function drain(companyId, sessionId) {
    const gov = getGovernance();
    for (let i = 0; i < 20; i++) {
      const next = await gov.nextTurn(companyId, sessionId);
      if (!next || !next.dispatchable || running.has(next.turn_id)) return;
      await runTurn(companyId, sessionId, next.turn_id);
    }
  }

  return {
    calls: [],
    async start({ company_id: companyId, session_id: sessionId, generation }) {
      setTimeout(async () => {
        try {
          await getGovernance().completeWake(companyId, sessionId, { generation, harness_session_id: `local-${sessionId}` });
          await drain(companyId, sessionId);
        } catch (error) {
          log(`wake of ${sessionId} failed: ${error.message}`);
        }
      }, 50);
    },
    async turnReady({ company_id: companyId, session_id: sessionId }) {
      setTimeout(() => void drain(companyId, sessionId), 20);
    },
    async cancel(args) {
      if (args?.turn_id) cancelled.add(args.turn_id);
    },
    async stop() {},
    async remove() {},
    async autonomyChanged() {},
  };
}

export async function startLocalPlatform({
  platformDir = process.env.ALRAN_PLATFORM_DIR,
  adminUrl = process.env.OTTILI_PG_ADMIN_URL,
  gatewayPort = 0,
  eventsMode = 'content',
  runtimeMode = 'stand-in',
  persist = null,
  accounts = { alice: PASSWORD, bob: PASSWORD },
  runtimeRoot = null,
  alranHome = process.env.AGENT_RUNTIME_ALRAN_HOME ?? `${process.env.HOME ?? '/root'}/.alran-code`,
  credentialsFrom = process.env.AGENT_RUNTIME_LOCAL_CREDENTIALS ?? null,
  storeIndexUrl = process.env.ALRAN_STORE_INDEX_URL ?? 'https://ai.ottili.one/v1/store/index.json',
  log = (line) => console.log(`[local-platform] ${line}`),
} = {}) {
  if (!platformDir) throw new Error('ALRAN_PLATFORM_DIR (an ottili-platform checkout) is required');
  if (!adminUrl) throw new Error('OTTILI_PG_ADMIN_URL (a disposable PostgreSQL admin URL) is required');

  const { provisionDomainDatabase } = await fromPlatform(platformDir, 'packages/service-runtime/src/pg/provision-domain.mjs');
  const collab = await fromPlatform(platformDir, 'services/alran-collab/src/index.mjs');
  const memory = await fromPlatform(platformDir, 'services/agent-memory/src/index.mjs');
  const governance = await fromPlatform(platformDir, 'services/agent-governance/src/index.mjs');
  const { createPgRuntime, Pool } = await fromPlatform(platformDir, 'packages/service-runtime/src/pg/runtime.mjs');
  const spine = await fromPlatform(platformDir, 'tests/spine/world.mjs');
  const workspace = await fromPlatform(platformDir, 'services/alran-workspace/src/index.mjs');

  const suffix = randomBytes(4).toString('hex');
  const databases = [];
  const provision = async (name, migrations) => {
    const database = persist ? `${persist}_${name}` : `alran_web_${name}_${suffix}`;
    databases.push(database);
    return provisionDomainDatabase({ adminUrl, database, migrations });
  };

  const collabUrls = await provision('collab', collab.MIGRATIONS);
  const collabStore = collab.openCollabStore({ url: collabUrls.url, operatorUrl: collabUrls.operatorUrl });
  const collabService = new collab.CollabService(collabStore);

  const memoryUrls = await provision('memory', memory.MIGRATIONS);
  const memoryStore = memory.openMemoryStore({ url: memoryUrls.url, operatorUrl: memoryUrls.operatorUrl });
  const memoryService = new memory.MemoryService(memoryStore);

  const workspaceUrls = await provision('workspace', workspace.MIGRATIONS);
  const workspaceStore = workspace.openAlranWorkspaceStore({ url: workspaceUrls.url, operatorUrl: workspaceUrls.operatorUrl });
  const workspaceService = new workspace.AlranWorkspaceService(workspaceStore, {
    catalog: storeIndexUrl === 'off' ? null : workspace.createStoreCatalog({ url: storeIndexUrl, log }),
  });

  // Ottili Files through the host's own wiring (database + filesystem object store), so the Files
  // section and the agent's file uploads use the real service. Skipped when the wiring cannot load.
  let filesPort = null;
  let projectsPort = null;
  try {
    const { WIRING: PROJECTS } = await fromPlatform(platformDir, 'tooling/platform-host/wiring/projects.mjs');
    const { createIdFactory } = await fromPlatform(platformDir, 'packages/service-runtime/src/ids.mjs');
    const projectsDatabase = persist ? `${persist}_projects` : `alran_web_projects_${suffix}`;
    process.env.OTTILI_PROJECTS_DATABASE = projectsDatabase;
    databases.push(projectsDatabase);
    projectsPort = await PROJECTS.create({ clock: () => new Date(), ids: createIdFactory(), engine: { kind: 'postgres', adminUrl } });
  } catch (error) {
    log(`projects not wired: ${error.message}`);
  }
  try {
    const { WIRING: FILES } = await fromPlatform(platformDir, 'tooling/platform-host/wiring/files.mjs');
    const { createIdFactory } = await fromPlatform(platformDir, 'packages/service-runtime/src/ids.mjs');
    const filesDatabase = persist ? `${persist}_files` : `alran_web_files_${suffix}`;
    process.env.OTTILI_FILES_DATABASE = filesDatabase;
    databases.push(filesDatabase);
    const filesDir = path.join(runtimeRoot ?? path.join(process.env.TMPDIR ?? '/tmp', `alran-runtime-${persist ?? suffix}`), 'files');
    filesPort = await FILES.create({ clock: () => new Date(), ids: createIdFactory(), dataDir: filesDir, args: {}, engine: { kind: 'postgres', adminUrl } });
  } catch (error) {
    log(`files not wired: ${error.message}`);
  }

  const governanceUrls = await provision('governance', null);
  const owner = new Pool({ connectionString: governanceUrls.ownerUrl, max: 2 });
  await governance.applyMigrations(owner);
  const governanceRuntime = createPgRuntime({ url: governanceUrls.ownerUrl, applicationName: 'alran-web-local', poolMax: 4 });
  let governanceService = null;
  let runtimePort;
  if (runtimeMode === 'sandbox') {
    const { createLocalAgentRuntime } = await fromPlatform(platformDir, 'services/agent-runtime/local/src/local-runtime.mjs');
    const { createBubblewrapLauncher } = await fromPlatform(platformDir, 'services/agent-runtime/local/src/sandbox.mjs');
    const root = runtimeRoot ?? path.join(process.env.TMPDIR ?? '/tmp', `alran-runtime-${persist ?? suffix}`);
    runtimePort = createLocalAgentRuntime({
      governance: () => governanceService,
      root,
      launch: createBubblewrapLauncher({ alranHome, authDir: credentialsFrom ? path.join(credentialsFrom, 'auth') : null }),
      seedConfigFrom: credentialsFrom ? path.join(credentialsFrom, 'config.yaml') : null,
      seedStoreCacheFrom: credentialsFrom ? path.join(credentialsFrom, 'store', 'cache') : null,
      memory: memoryService,
      preferences: workspaceService,
      log: (line) => log(`runtime: ${line}`),
    });
    workspaceService.setHarness(runtimePort);
    log(`agent runtime: alran acp in bubblewrap, root ${root}${credentialsFrom ? `, credentials from ${credentialsFrom}` : ''}`);
  } else {
    runtimePort = createStandInRuntime({ getGovernance: () => governanceService, eventsMode, log });
  }
  governanceService = governance.createAgentGovernance({
    runtime: governanceRuntime,
    ports: governance.ports.defaultPorts({ runtime: runtimePort }),
    clock: () => new Date(),
  });

  // Real time: the test world's fixed clock (2026-08-30) would mint sessions that look expired.
  const realClock = Object.assign(() => new Date(), { advance: () => new Date(), set: () => {} });
  // The test world's deterministic ids keep the seeded company and members stable across restarts
  // (the persisted data is keyed by them), but they repeat after a few hundred, which a
  // long-running stack turns into UNIQUE violations on sign-in. So: deterministic while seeding,
  // random afterwards.
  const { createIdFactory: idFactory } = await fromPlatform(platformDir, 'packages/service-runtime/src/ids.mjs');
  let worldIdCount = 0;
  const worldIds = idFactory((length) => {
    worldIdCount += 1;
    if (worldIdCount > 200) return randomBytes(length);
    const bytes = Buffer.alloc(length);
    for (let i = 0; i < length; i += 1) bytes[i] = (worldIdCount * 7 + i * 13) % 251;
    return bytes;
  });
  const world = spine.createWorld({
    clock: realClock,
    ids: worldIds,
    credentials: spine.testCredentialAuthority(accounts),
    domains: {
      'alran-collab': collabService,
      'agent-memory': memoryService,
      'agent-governance': governanceService,
      'alran-workspace': workspaceService,
      ...(filesPort?.service ? { files: filesPort.service } : {}),
      ...(projectsPort?.service ? { projects: projectsPort.service } : {}),
    },
  });
  const companyId = await spine.seedCompany(world, { slug: 'acme' });
  const gateway = world.gateway.server();
  await new Promise((resolve) => gateway.listen(gatewayPort, '127.0.0.1', resolve));
  const gatewayUrl = `http://127.0.0.1:${gateway.address().port}`;

  // Sign each account in once so the test world knows its subject, then make it an owner of acme.
  const subjects = {};
  for (const [username, password] of Object.entries(accounts)) {
    const response = await fetch(`${gatewayUrl}/v2/auth/sessions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    if (!response.ok) throw new Error(`seed sign-in for ${username} failed: HTTP ${response.status} ${await response.text()}`);
    const subjectId = (await response.json()).data.session.subject_id;
    subjects[username] = subjectId;
    await spine.seedMember(world, companyId, subjectId, ['owner']);
  }

  log(`platform gateway ${gatewayUrl} (company acme = ${companyId}, runtime: ${runtimeMode}${persist ? `, databases ${persist}_*` : ''})`);

  async function close() {
    await runtimePort.close?.();
    collabService.syncHub?.closeAll?.();
    gateway.closeAllConnections?.();
    await new Promise((resolve) => gateway.close(resolve));
    await world.close?.();
    await collabStore.close?.();
    await memoryStore.close?.();
    await workspaceStore.close?.();
    await filesPort?.close?.();
    await projectsPort?.close?.();
    await governanceRuntime.close?.();
    await owner.end();
    if (persist) return;
    const admin = new Pool({ connectionString: adminUrl, max: 1 });
    try {
      for (const database of databases) await admin.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    } finally {
      await admin.end();
    }
  }

  return { gatewayUrl, companyId, subjects, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const arg = (name, fallback) => {
    const at = process.argv.indexOf(`--${name}`);
    return at > 0 ? process.argv[at + 1] : fallback;
  };
  // ALRAN_DEV_USERS="name:password,name2:password2" replaces the alice/bob test accounts.
  const accounts = process.env.ALRAN_DEV_USERS
    ? Object.fromEntries(process.env.ALRAN_DEV_USERS.split(',').map((pair) => pair.split(':')).filter(([u, p]) => u && p))
    : undefined;
  const platform = await startLocalPlatform({
    gatewayPort: Number(arg('gateway-port', '0')),
    eventsMode: arg('events', 'content'),
    runtimeMode: arg('runtime', 'sandbox'),
    persist: arg('persist', null),
    runtimeRoot: arg('runtime-root', null),
    ...(accounts ? { accounts } : {}),
  });
  const shutdown = async () => {
    await platform.close().catch((error) => console.error(error));
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
