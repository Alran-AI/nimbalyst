/**
 * Inside the member's sandbox (its own network namespace, loopback only): a loopback TCP port
 * that relays every connection to the web host's egress proxy on a Unix socket
 * (web-host/egressProxy.mjs). `HTTP_PROXY` and `HTTPS_PROXY` of every process in the sandbox name
 * this port; the proxy outside decides what may be reached.
 */
import net from 'node:net';

export const EGRESS_RELAY_PORT = 3128;

export function startEgressRelay(proxySocket: string, port = EGRESS_RELAY_PORT): Promise<net.Server> {
  const server = net.createServer((client) => {
    const upstream = net.connect(proxySocket);
    client.pipe(upstream);
    upstream.pipe(client);
    const end = () => { client.destroy(); upstream.destroy(); };
    client.on('error', end);
    upstream.on('error', end);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve(server);
    });
  });
}
