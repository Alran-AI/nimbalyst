/**
 * Controlled egress for one member's Alran host instance.
 *
 * The instance runs in its own network namespace with only loopback (see ./instances.mjs). Its
 * one way out is this HTTP proxy, served on a Unix socket in the member's run directory and
 * reached from inside through a loopback relay (src/web-host/egressRelay.ts). Every process in the
 * sandbox (the main process, Alran Code, terminals, npm, git) gets `HTTP(S)_PROXY` pointing at it.
 *
 *   - `CONNECT host:port` (TLS) and absolute-form `GET http://...` requests;
 *   - only the ports in `allowPorts` (80 and 443 by default);
 *   - the host name is resolved here and every address it resolves to must be public: loopback,
 *     private, carrier-grade NAT (Tailnet), link-local, multicast, reserved ranges and the host's
 *     own interface addresses are refused, so the sandbox cannot reach services of the server;
 *   - the connection goes to the checked address, never to a second lookup (no DNS rebinding).
 */
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import dns from 'node:dns/promises';
import { rmSync, chmodSync } from 'node:fs';

const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
];

function v4ToInt(ip) {
  return ip.split('.').reduce((acc, part) => (acc * 256) + Number(part), 0);
}

function v4Blocked(ip) {
  const value = v4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    const start = v4ToInt(base);
    return value >= start && value < start + size;
  });
}

/** Expand an IPv6 address to eight 16-bit groups, or null when it is malformed. */
function v6Groups(ip) {
  let address = ip.split('%')[0].toLowerCase();
  // A trailing dotted IPv4 part (::ffff:1.2.3.4) becomes its two hex groups.
  const v4 = address.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    if (net.isIP(v4[2]) !== 4) return null;
    const n = v4ToInt(v4[2]);
    address = `${v4[1]}${Math.floor(n / 65536).toString(16)}:${(n % 65536).toString(16)}`;
  }
  const halves = address.split('::');
  if (halves.length > 2) return null;
  const part = (text) => (text ? text.split(':') : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...tail];
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function v6Blocked(ip) {
  const g = v6Groups(ip);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible: judge the embedded IPv4 address.
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    return v4Blocked(`${g[6] >> 8}.${g[6] & 255}.${g[7] >> 8}.${g[7] & 255}`);
  }
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local (Tailnet uses fd7a:115c:a1e0::/48)
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2002) return true; // 6to4 can embed a private IPv4 address
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  return false;
}

/** Whether a sandbox may connect to this address. */
export function isPublicAddress(ip, ownAddresses = new Set()) {
  if (ownAddresses.has(ip)) return false;
  const family = net.isIP(ip);
  if (family === 4) return !v4Blocked(ip);
  if (family === 6) return !v6Blocked(ip);
  return false;
}

/** Every address of this host's interfaces: its public address must not be reachable either. */
export function hostAddresses() {
  const out = new Set();
  for (const list of Object.values(os.networkInterfaces())) for (const entry of list ?? []) out.add(entry.address.split('%')[0]);
  return out;
}

/** `host:port` of a CONNECT target, or null. */
export function parseAuthority(authority) {
  if (typeof authority !== 'string' || authority.length > 300) return null;
  const match = authority.match(/^\[([0-9a-fA-F:.]+)\]:(\d{1,5})$/) ?? authority.match(/^([A-Za-z0-9.-]+):(\d{1,5})$/);
  if (!match) return null;
  const port = Number(match[2]);
  if (!(port > 0 && port < 65536)) return null;
  return { host: match[1], port };
}

/**
 * @param {object} [options]
 * @param {number[]} [options.allowPorts]
 * @param {(host: string) => Promise<{ address: string, family: number }[]>} [options.resolve]
 * @param {() => Set<string>} [options.ownAddresses]
 * @param {(line: string) => void} [options.log]
 */
export function createEgressProxy({
  allowPorts = [80, 443],
  resolve = (host) => dns.lookup(host, { all: true, verbatim: true }),
  ownAddresses = hostAddresses,
  log = () => {},
} = {}) {
  const ports = new Set(allowPorts);

  /** The address to connect to, or a refusal reason. */
  async function check(host, port) {
    if (!ports.has(port)) return { refused: `port ${port} is not allowed` };
    let addresses;
    if (net.isIP(host)) addresses = [{ address: host }];
    else {
      try {
        addresses = await resolve(host);
      } catch {
        return { refused: `${host} does not resolve` };
      }
    }
    if (!addresses.length) return { refused: `${host} does not resolve` };
    const own = ownAddresses();
    const blocked = addresses.find((a) => !isPublicAddress(a.address, own));
    if (blocked) return { refused: `${host} resolves to a non-public address` };
    return { address: addresses[0].address };
  }

  async function listen(socketPath, member) {
    const tag = `[egress ${member.companyId}/${member.subjectId}]`;
    rmSync(socketPath, { force: true });
    const server = http.createServer(async (req, res) => {
      // Absolute-form plain HTTP request through the proxy.
      let target;
      try {
        target = new URL(req.url ?? '');
      } catch {
        res.writeHead(400).end('proxy requests must use an absolute http:// URL');
        return;
      }
      if (target.protocol !== 'http:') {
        res.writeHead(400).end('only http:// is proxied without CONNECT');
        return;
      }
      const port = Number(target.port || 80);
      const verdict = await check(target.hostname.replace(/^\[|\]$/g, ''), port);
      if (verdict.refused) {
        log(`${tag} refused ${target.hostname}:${port}: ${verdict.refused}`);
        res.writeHead(403, { 'content-type': 'text/plain' }).end(`Alran sandbox egress refused: ${verdict.refused}\n`);
        return;
      }
      const headers = { ...req.headers };
      delete headers['proxy-connection'];
      delete headers['proxy-authorization'];
      const upstream = http.request({
        host: verdict.address, port, method: req.method, path: `${target.pathname}${target.search}`, headers, setHost: false,
      }, (answer) => {
        res.writeHead(answer.statusCode ?? 502, answer.headers);
        answer.pipe(res);
      });
      upstream.on('error', (error) => {
        if (!res.headersSent) res.writeHead(502).end(`upstream failed: ${error.message}\n`);
        else res.destroy();
      });
      req.pipe(upstream);
    });
    server.on('connect', async (req, client, head) => {
      const authority = parseAuthority(req.url);
      if (!authority) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      const verdict = await check(authority.host, authority.port);
      if (verdict.refused) {
        log(`${tag} refused ${authority.host}:${authority.port}: ${verdict.refused}`);
        client.end(`HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\nAlran sandbox egress refused: ${verdict.refused}\n`);
        return;
      }
      const upstream = net.connect({ host: verdict.address, port: authority.port });
      upstream.setTimeout(30_000, () => upstream.destroy(new Error('connect timeout')));
      upstream.once('connect', () => {
        upstream.setTimeout(0);
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head?.length) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
      });
      upstream.on('error', () => {
        if (client.writable) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
      });
      client.on('error', () => upstream.destroy());
    });
    server.on('clientError', (_error, socket) => socket.destroy());
    await new Promise((done, fail) => {
      server.once('error', fail);
      server.listen(socketPath, () => { server.off('error', fail); done(); });
    });
    chmodSync(socketPath, 0o600);
    return {
      close: () => new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections?.();
        rmSync(socketPath, { force: true });
      }),
    };
  }

  return { check, listen };
}
