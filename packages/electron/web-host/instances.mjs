/**
 * Alran host instances: one isolated main process per member, never shared.
 *
 * Each instance is `out/web-host/instance.cjs` started inside bubblewrap:
 *   - the system (`/usr`, `/etc`, DNS), Node and the Alran app build are read-only;
 *   - the member's own directory `<root>/members/<company>/<subject>` is the only writable
 *     location, mounted as the sandbox home `/home/alran` (instance state, working copies);
 *   - `/tmp` is private, PID/IPC/UTS namespaces are private, the environment is cleared;
 *   - the network is shared (the instance talks to the Platform and the model endpoint).
 * The web host reaches the instance only through a Unix socket inside the member's directory.
 *
 * Company and subject ids are validated before they become path segments.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const SANDBOX_HOME = '/home/alran';

export function memberKey(companyId, subjectId) {
  if (!ID.test(String(companyId)) || !ID.test(String(subjectId))) throw new Error('invalid member identity');
  return `${companyId}/${subjectId}`;
}

/**
 * @param {object} options
 * @param {string} options.root          directory holding members/<company>/<subject>
 * @param {string} [options.runDir]      short directory for the instances' Unix sockets (paths are limited to 108 bytes)
 * @param {string} options.appRoot       repository root (read-only): node_modules and packages/electron/out
 * @param {string} [options.bwrap]       bubblewrap executable; `null` runs without a sandbox (tests only)
 * @param {number} [options.idleSeconds] instance shuts down this long after its last tab closed
 * @param {Record<string,string>} [options.env] extra environment for every instance
 * @param {(line: string) => void} [options.log]
 */
export function createInstanceManager({ root, runDir = '/run/alran-host', appRoot, bwrap = '/usr/bin/bwrap', idleSeconds = 900, env = {}, platformGate = null, log = () => {} }) {
  const instances = new Map(); // key -> { child, socket, ready: Promise<string> }
  const starting = new Map(); // key -> Promise<string> while an instance starts
  const entry = path.join(appRoot, 'packages/electron/out/web-host/instance.cjs');
  const nodeDir = path.dirname(path.dirname(process.execPath));

  function launchArgs({ memberDir, socketDir, identity }) {
    const inside = bwrap ? SANDBOX_HOME : memberDir;
    const insideRun = bwrap ? '/run/alran' : socketDir;
    const vars = {
      HOME: inside,
      PATH: `${path.dirname(process.execPath)}:/usr/local/bin:/usr/bin:/bin`,
      LANG: 'C.UTF-8',
      NODE_ENV: 'production',
      ALRAN_HOST_SOCKET: path.join(insideRun, 'host.sock'),
      ALRAN_HOST_USER_DATA: path.join(inside, '.alran-host'),
      ALRAN_HOST_HOME: inside,
      ALRAN_HOST_TEMP: bwrap ? '/tmp' : path.join(memberDir, 'tmp'),
      ALRAN_HOST_APP_PATH: path.join(appRoot, 'packages/electron'),
      ALRAN_HOST_IDLE_SECONDS: String(idleSeconds),
      ALRAN_HOST_IDENTITY: JSON.stringify(identity),
      ...(platformGate ? { ALRAN_PLATFORM_SOCKET: path.join(insideRun, 'platform.sock') } : {}),
      ...env,
    };
    if (!bwrap) return { command: process.execPath, args: [entry], env: { ...vars } };
    const binds = ['--ro-bind', '/usr', '/usr', '--ro-bind', '/etc', '/etc'];
    for (const dir of ['/run/systemd/resolve', '/run/resolvconf']) if (existsSync(dir)) binds.push('--ro-bind', dir, dir);
    for (const link of ['bin', 'lib', 'lib64', 'sbin']) if (existsSync(`/usr/${link}`)) binds.push('--symlink', `usr/${link}`, `/${link}`);
    const envArgs = ['--clearenv'];
    for (const [key, value] of Object.entries(vars)) envArgs.push('--setenv', key, String(value));
    return {
      command: bwrap,
      args: [
        '--die-with-parent', '--new-session', '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--share-net',
        ...binds,
        '--ro-bind', nodeDir, nodeDir,
        '--ro-bind', appRoot, appRoot,
        '--bind', memberDir, SANDBOX_HOME,
        '--bind', socketDir, '/run/alran',
        '--tmpfs', '/tmp', '--proc', '/proc', '--dev', '/dev',
        '--chdir', SANDBOX_HOME,
        ...envArgs,
        process.execPath, entry,
      ],
      env: {},
    };
  }

  async function waitForSocket(socket, child) {
    for (let i = 0; i < 600; i += 1) {
      if (child.exitCode !== null) throw new Error(`Alran host instance exited (${child.exitCode}) while starting`);
      if (existsSync(socket)) return socket;
      await sleep(100);
    }
    throw new Error('Alran host instance did not start within 60 s');
  }

  /** The Unix socket of the member's instance, starting it if needed. */
  function ensure(identity) {
    const key = memberKey(identity.companyId, identity.subjectId);
    const running = instances.get(key);
    if (running && running.child.exitCode === null) return running.ready;
    const pending = starting.get(key);
    if (pending) return pending;
    const ready = start(identity, key).then((r) => r.ready);
    starting.set(key, ready);
    ready.catch(() => instances.delete(key)).finally(() => starting.delete(key));
    return ready;
  }

  async function start(identity, key) {
    const memberDir = path.join(root, 'members', identity.companyId, identity.subjectId);
    mkdirSync(path.join(memberDir, 'tmp'), { recursive: true, mode: 0o700 });
    const socketDir = path.join(runDir, createHash('sha256').update(key).digest('hex').slice(0, 20));
    mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    const socket = path.join(socketDir, 'host.sock');
    rmSync(socket, { force: true });
    // The member's Platform gate: calls from this instance go to the Platform as this member only.
    const gate = platformGate
      ? await platformGate.listen(path.join(socketDir, 'platform.sock'), { companyId: identity.companyId, subjectId: identity.subjectId })
      : null;
    const { command, args, env: childEnv } = launchArgs({ memberDir, socketDir, identity: { subjectId: identity.subjectId, companyId: identity.companyId, displayName: identity.displayName ?? null } });
    const child = spawn(command, args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    const prefix = `[instance ${key}]`;
    child.stdout.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim()) log(`${prefix} ${line}`); });
    child.stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim()) log(`${prefix} ${line}`); });
    child.on('exit', (code, signal) => {
      log(`${prefix} exited (${code ?? signal})`);
      gate?.close();
      if (instances.get(key)?.child === child) instances.delete(key);
    });
    const ready = waitForSocket(socket, child);
    const entry = { child, socket, ready };
    instances.set(key, entry);
    return entry;
  }

  async function closeAll() {
    for (const { child } of instances.values()) child.kill('SIGTERM');
    instances.clear();
  }

  return { ensure, closeAll, instances };
}
