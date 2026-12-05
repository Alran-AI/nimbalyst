/**
 * Alran host instances: one isolated main process per member, never shared.
 *
 * Each instance is `out/web-host/instance.cjs` started inside bubblewrap:
 *   - the system (`/usr`, `/etc`, DNS), Node and the Alran app build are read-only;
 *   - the member's own directory `<root>/members/<company>/<subject>` is the only writable
 *     location, mounted as the sandbox home `/home/alran` (instance state, working copies);
 *   - only the `/etc` files a shell, Node, git and TLS need are visible (`ETC_FILES`); user,
 *     group and hosts files are written for the sandbox, never the host's own;
 *   - it runs as the member's own unprivileged system uid (./memberDisk.mjs) inside a user
 *     namespace with no capabilities and no further user namespaces;
 *   - `/tmp` is private and size-limited, PID/IPC/UTS/network namespaces are private, the
 *     environment is cleared;
 *   - the network namespace has loopback only. The Platform and model calls go through the
 *     member's gate socket, everything else through the member's egress proxy socket
 *     (./egressProxy.mjs), which reaches public addresses only;
 *   - memory, CPU and process count are limited by a systemd scope per instance, disk by the
 *     member's own image (./memberDisk.mjs).
 * The web host reaches the instance only through a Unix socket inside the member's run directory.
 *
 * Company and subject ids are validated before they become path segments.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { chownSync, chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { ensureMemberDisk, ownTree, sandboxUid } from './memberDisk.mjs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const ID = /^[A-Za-z0-9_-]{1,128}$/;
export const SANDBOX_HOME = '/home/alran';
export const EGRESS_RELAY_PORT = 3128;

/** Host `/etc` entries a sandbox may read: no secrets, no host identity, no service config. */
export const ETC_FILES = [
  'ssl/certs', 'ssl/openssl.cnf', 'ca-certificates', 'ca-certificates.conf', 'alternatives', 'localtime', 'timezone',
  'ld.so.cache', 'ld.so.conf', 'ld.so.conf.d', 'nsswitch.conf', 'mime.types', 'bash.bashrc', 'profile',
  'profile.d', 'inputrc', 'terminfo', 'os-release', 'lsb-release', 'host.conf', 'gai.conf', 'services', 'protocols',
];

/** Default limits per instance; `ALRAN_HOST_LIMITS=none` (development only) turns them off. */
export const DEFAULT_LIMITS = { memoryMax: '4G', swapMax: '1G', cpuQuota: '200%', tasksMax: 1024, tmpMb: 1024, diskGb: 5 };

/**
 * Limits from the door's environment: `ALRAN_HOST_LIMITS=none` (development only) turns them off;
 * `ALRAN_HOST_MEMORY_MAX`, `ALRAN_HOST_CPU_QUOTA`, `ALRAN_HOST_TASKS_MAX`, `ALRAN_HOST_TMP_MB` and
 * `ALRAN_HOST_DISK_GB` (0 = no disk image) override single values.
 */
export function instanceLimits(env) {
  if (env.ALRAN_HOST_LIMITS === 'none') return null;
  const number = (value, fallback) => (value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : fallback);
  return {
    memoryMax: env.ALRAN_HOST_MEMORY_MAX || DEFAULT_LIMITS.memoryMax,
    swapMax: env.ALRAN_HOST_SWAP_MAX || DEFAULT_LIMITS.swapMax,
    cpuQuota: env.ALRAN_HOST_CPU_QUOTA || DEFAULT_LIMITS.cpuQuota,
    tasksMax: number(env.ALRAN_HOST_TASKS_MAX, DEFAULT_LIMITS.tasksMax),
    tmpMb: number(env.ALRAN_HOST_TMP_MB, DEFAULT_LIMITS.tmpMb),
    diskGb: number(env.ALRAN_HOST_DISK_GB, DEFAULT_LIMITS.diskGb),
  };
}

/** The systemd-run prefix that puts one instance into its own limited scope, or [] without limits. */
export function scopeArgs(unit, limits) {
  if (!limits) return [];
  return [
    '/usr/bin/systemd-run', '--scope', '--quiet', '--collect', `--unit=${unit}`,
    '-p', `MemoryMax=${limits.memoryMax}`, '-p', `MemorySwapMax=${limits.swapMax}`,
    '-p', `CPUQuota=${limits.cpuQuota}`, '-p', `TasksMax=${limits.tasksMax}`, '--',
  ];
}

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
export function createInstanceManager({ root, runDir = '/run/alran-host', appRoot, bwrap = '/usr/bin/bwrap', idleSeconds = 900, env = {}, platformGate = null, egressProxy = null, limits = DEFAULT_LIMITS, uidBase = 200000, log = () => {} }) {
  const instances = new Map(); // key -> { child, socket, ready: Promise<string> }
  const starting = new Map(); // key -> Promise<string> while an instance starts
  const entry = path.join(appRoot, 'packages/electron/out/web-host/instance.cjs');
  const nodeDir = path.dirname(path.dirname(process.execPath));

  function launchArgs({ memberDir, socketDir, etcDir, identity, uid, unit }) {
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
    if (egressProxy) {
      const proxy = `http://127.0.0.1:${EGRESS_RELAY_PORT}`;
      Object.assign(vars, {
        ALRAN_EGRESS_SOCKET: path.join(insideRun, 'egress.sock'),
        HTTP_PROXY: proxy, HTTPS_PROXY: proxy, http_proxy: proxy, https_proxy: proxy,
        NO_PROXY: '127.0.0.1,localhost,::1', no_proxy: '127.0.0.1,localhost,::1',
        // Node's own http, https and fetch honour the variables above only with this set.
        NODE_USE_ENV_PROXY: '1',
      });
    }
    const binds = ['--ro-bind', '/usr', '/usr', '--dir', '/etc'];
    for (const name of ETC_FILES) {
      const source = path.join('/etc', name);
      if (existsSync(source)) binds.push('--ro-bind', source, source);
    }
    for (const name of ['passwd', 'group', 'hosts', 'resolv.conf']) binds.push('--ro-bind', path.join(etcDir, name), `/etc/${name}`);
    for (const link of ['bin', 'lib', 'lib64', 'sbin']) if (existsSync(`/usr/${link}`)) binds.push('--symlink', `usr/${link}`, `/${link}`);
    const envArgs = ['--clearenv'];
    for (const [key, value] of Object.entries(vars)) envArgs.push('--setenv', key, String(value));
    // As root (production): own systemd scope with limits, then drop to the member's uid before
    // bwrap. Without root (development) bwrap already runs unprivileged as the caller.
    const isRoot = process.getuid?.() === 0;
    const scope = isRoot ? scopeArgs(unit, limits) : [];
    // `--pdeathsig`: if the web host dies, the sandbox dies with it (bwrap's own `--die-with-parent`
    // covers only its inner child).
    const dropToUid = isRoot ? ['/usr/bin/setpriv', `--reuid=${uid}`, `--regid=${uid}`, '--clear-groups', '--inh-caps=-all', '--bounding-set=-all', '--pdeathsig', 'SIGTERM'] : [];
    const tmp = limits ? ['--size', String(limits.tmpMb * 1024 * 1024), '--tmpfs', '/tmp'] : ['--tmpfs', '/tmp'];
    return {
      command: [...scope, ...dropToUid][0] ?? bwrap,
      args: [
        ...[...scope, ...dropToUid, bwrap].slice(1),
        '--die-with-parent', '--new-session', '--unshare-user', '--disable-userns', '--uid', '1000', '--gid', '1000',
        '--unshare-pid', '--unshare-ipc', '--unshare-uts', '--hostname', 'alran', '--unshare-net', '--unshare-cgroup', '--cap-drop', 'ALL',
        ...binds,
        '--ro-bind', nodeDir, nodeDir,
        '--ro-bind', appRoot, appRoot,
        '--bind', memberDir, SANDBOX_HOME,
        '--bind', socketDir, '/run/alran',
        ...tmp, '--proc', '/proc', '--dev', '/dev',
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
    const hash = createHash('sha256').update(key).digest('hex').slice(0, 20);
    const sandboxed = Boolean(bwrap);
    const uid = sandboxed ? sandboxUid(root, key, uidBase) : null;
    if (sandboxed && process.getuid?.() === 0) {
      // The unprivileged sandbox must reach its own directories: traverse-only above them.
      for (const dir of [root, path.join(root, 'members'), path.join(root, 'members', identity.companyId), runDir]) {
        mkdirSync(dir, { recursive: true, mode: 0o711 });
        chmodSync(dir, 0o711);
      }
      const disk = ensureMemberDisk({ root, companyId: identity.companyId, subjectId: identity.subjectId, memberDir, sizeGb: limits?.diskGb ?? 0, uid, log });
      if (!disk.limited) log(`[instance ${key}] no disk limit (needs root and a disk size)`);
      if (ownTree(memberDir, uid)) log(`[instance ${key}] member files handed to sandbox uid ${uid}`);
    } else if (sandboxed) {
      log(`[instance ${key}] the web host is not root: no resource limits, own uid or disk image for this sandbox`);
    }
    mkdirSync(path.join(memberDir, 'tmp'), { recursive: true, mode: 0o700 });
    const socketDir = path.join(runDir, hash);
    mkdirSync(socketDir, { recursive: true, mode: 0o700 });
    const socket = path.join(socketDir, 'host.sock');
    rmSync(socket, { force: true });
    // The member's Platform gate: calls from this instance go to the Platform as this member only.
    const member = { companyId: identity.companyId, subjectId: identity.subjectId };
    const gate = platformGate ? await platformGate.listen(path.join(socketDir, 'platform.sock'), member) : null;
    const egress = sandboxed && egressProxy ? await egressProxy.listen(path.join(socketDir, 'egress.sock'), member) : null;
    let etcDir = null;
    if (sandboxed) {
      if (process.getuid?.() === 0) {
        for (const name of ['platform.sock', 'egress.sock']) {
          const file = path.join(socketDir, name);
          if (existsSync(file)) chownSync(file, uid, uid);
        }
        chownSync(socketDir, uid, uid);
      }
      etcDir = path.join(runDir, `${hash}.etc`);
      mkdirSync(etcDir, { recursive: true, mode: 0o755 });
      writeFileSync(path.join(etcDir, 'passwd'), 'root:x:0:0:root:/root:/usr/sbin/nologin\nalran:x:1000:1000:Alran:/home/alran:/bin/bash\nnobody:x:65534:65534:nobody:/nonexistent:/usr/sbin/nologin\n', { mode: 0o644 });
      writeFileSync(path.join(etcDir, 'group'), 'root:x:0:\nalran:x:1000:\nnogroup:x:65534:\n', { mode: 0o644 });
      writeFileSync(path.join(etcDir, 'hosts'), '127.0.0.1 localhost alran\n::1 localhost ip6-localhost\n', { mode: 0o644 });
      // No resolver inside: names are resolved by the egress proxy.
      writeFileSync(path.join(etcDir, 'resolv.conf'), '# Alran sandbox: no DNS; HTTP(S) goes through the proxy.\n', { mode: 0o644 });
    }
    const unit = `alran-member-${hash}-${Date.now().toString(36)}`;
    const { command, args, env: childEnv } = launchArgs({ memberDir, socketDir, etcDir, uid, unit, identity: { subjectId: identity.subjectId, companyId: identity.companyId, displayName: identity.displayName ?? null } });
    const child = spawn(command, args, { env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    const prefix = `[instance ${key}]`;
    child.stdout.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim()) log(`${prefix} ${line}`); });
    child.stderr.on('data', (d) => { for (const line of String(d).split('\n')) if (line.trim()) log(`${prefix} ${line}`); });
    child.on('exit', (code, signal) => {
      log(`${prefix} exited (${code ?? signal})`);
      gate?.close();
      egress?.close();
      if (instances.get(key)?.child === child) instances.delete(key);
    });
    const ready = waitForSocket(socket, child);
    const entry = { child, socket, ready };
    instances.set(key, entry);
    return entry;
  }

  /**
   * Stop one instance cleanly: ask it over its host socket to quit (it shuts its database down),
   * and kill the sandbox only if it has not exited after `graceMs`.
   */
  function stop(entry, graceMs = 15_000) {
    const { child, socket } = entry;
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
    return new Promise((done) => {
      const timer = setTimeout(() => { child.kill('SIGKILL'); }, graceMs);
      child.once('exit', () => { clearTimeout(timer); done(); });
      const req = http.request({ socketPath: socket, method: 'POST', path: '/quit' }, (res) => res.resume());
      req.on('error', () => child.kill('SIGTERM'));
      req.end();
    });
  }

  async function closeAll() {
    const all = [...instances.values()];
    instances.clear();
    await Promise.all(all.map((entry) => stop(entry)));
  }

  return { ensure, stop, closeAll, instances };
}
