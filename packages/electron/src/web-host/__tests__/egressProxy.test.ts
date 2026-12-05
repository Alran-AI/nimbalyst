// @vitest-environment node
import { describe, expect, it, afterEach } from 'vitest';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
// @ts-expect-error plain ESM module of the web host
import { isPublicAddress, parseAuthority, createEgressProxy } from '../../../web-host/egressProxy.mjs';
// @ts-expect-error plain ESM module of the web host
import { instanceLimits, scopeArgs } from '../../../web-host/instances.mjs';
// @ts-expect-error plain ESM module of the web host
import { sandboxUid } from '../../../web-host/memberDisk.mjs';

describe('isPublicAddress', () => {
  it('refuses loopback, private, Tailnet, link-local and reserved IPv4', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '100.93.124.102', '169.254.169.254', '0.0.0.0', '224.0.0.1', '255.255.255.255']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });
  it('refuses IPv6 loopback, ULA (Tailnet), link-local and IPv4-mapped private addresses', () => {
    for (const ip of ['::1', '::', 'fd7a:115c:a1e0::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::1', 'ff02::1']) {
      expect(isPublicAddress(ip), ip).toBe(false);
    }
  });
  it('allows public addresses and refuses the host\'s own', () => {
    expect(isPublicAddress('140.82.112.3')).toBe(true);
    expect(isPublicAddress('2606:4700::6810:84e5')).toBe(true);
    expect(isPublicAddress('::ffff:140.82.112.3')).toBe(true);
    expect(isPublicAddress('140.82.112.3', new Set(['140.82.112.3']))).toBe(false);
  });
});

describe('parseAuthority', () => {
  it('parses host:port and [v6]:port, rejects everything else', () => {
    expect(parseAuthority('registry.npmjs.org:443')).toEqual({ host: 'registry.npmjs.org', port: 443 });
    expect(parseAuthority('[::1]:80')).toEqual({ host: '::1', port: 80 });
    expect(parseAuthority('example.com')).toBeNull();
    expect(parseAuthority('a b:443')).toBeNull();
    expect(parseAuthority('example.com:0')).toBeNull();
  });
});

describe('egress proxy', () => {
  let dir: string | null = null;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });

  async function connectThrough(socketPath: string, authority: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const client = net.connect(socketPath, () => client.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
      let data = '';
      client.on('data', (chunk) => { data += chunk; if (data.includes('\r\n\r\n')) { client.destroy(); resolve(data.split('\r\n')[0]); } });
      client.on('error', reject);
      client.on('close', () => resolve(data.split('\r\n')[0]));
    });
  }

  it('refuses names that resolve to the server, the Tailnet or private networks, and ports other than 80/443', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'egress-'));
    const refused: string[] = [];
    const names: Record<string, string> = { 'local.test': '127.0.0.1', 'tail.test': '100.93.124.102', 'lan.test': '192.168.0.10', 'mixed.test': '93.184.215.14' };
    const proxy = createEgressProxy({
      resolve: async (host: string) => (host === 'mixed.test' ? [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.1', family: 4 }] : [{ address: names[host], family: 4 }]),
      ownAddresses: () => new Set<string>(),
      log: (line: string) => refused.push(line),
    });
    const socketPath = path.join(dir, 'egress.sock');
    const server = await proxy.listen(socketPath, { companyId: 'co', subjectId: 'usr' });
    try {
      for (const target of ['local.test:443', 'tail.test:443', 'lan.test:80', 'mixed.test:443', '127.0.0.1:443', 'public.test:22']) {
        expect(await connectThrough(socketPath, target), target).toBe('HTTP/1.1 403 Forbidden');
      }
      expect(refused.length).toBe(6);
      expect(refused[0]).toContain('[egress co/usr] refused local.test:443');
    } finally {
      await server.close();
    }
  });

  it('decides by the resolved address it then connects to', async () => {
    const proxy = createEgressProxy({ resolve: async () => [{ address: '140.82.112.3', family: 4 }], ownAddresses: () => new Set<string>() });
    expect(await proxy.check('github.com', 443)).toEqual({ address: '140.82.112.3' });
    expect(await proxy.check('github.com', 8443)).toEqual({ refused: 'port 8443 is not allowed' });
  });
});

describe('instance limits', () => {
  it('reads overrides, turns off only on an explicit none, and builds a systemd scope', () => {
    expect(instanceLimits({ ALRAN_HOST_LIMITS: 'none' })).toBeNull();
    const limits = instanceLimits({ ALRAN_HOST_MEMORY_MAX: '2G', ALRAN_HOST_DISK_GB: '0' });
    expect(limits).toMatchObject({ memoryMax: '2G', diskGb: 0, tasksMax: 1024 });
    const args = scopeArgs('alran-member-x', limits);
    expect(args).toEqual(expect.arrayContaining(['--scope', '--unit=alran-member-x', 'MemoryMax=2G', 'TasksMax=1024']));
    expect(args.at(-1)).toBe('--');
    expect(scopeArgs('u', null)).toEqual([]);
  });
});

describe('sandbox uid', () => {
  it('gives every member its own uid once and keeps it', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'uids-'));
    try {
      const a = sandboxUid(path.join(root, 'data'), 'co/a', 300000);
      const b = sandboxUid(path.join(root, 'data'), 'co/b', 300000);
      expect([a, b]).toEqual([300000, 300001]);
      expect(sandboxUid(path.join(root, 'data'), 'co/a', 300000)).toBe(300000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
