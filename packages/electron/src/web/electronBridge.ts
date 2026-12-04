/**
 * The `electron` module as the browser build of the preload sees it.
 *
 * `src/preload/index.ts` is compiled unchanged; its `ipcRenderer` calls go to the member's own
 * Alran host instance (the main-process services, one isolated instance per member in the
 * sandbox) over one WebSocket. Semantics follow Electron:
 *   - `invoke` resolves with the handler's value or rejects with its error, and rejects with
 *     Electron's own "No handler registered for '<channel>'" when the host has none;
 *   - `send` is fire-and-forget;
 *   - `on` handlers receive `(event, ...args)`;
 *   - `sendSync` answers only from the boot snapshot the host sent before the renderer started.
 *     Any other synchronous channel throws: a WebSocket cannot block.
 */
import { decode, encode, type BootSnapshot, type ClientFrame, type HostFrame } from './wire';

type Listener = (event: IpcRendererEvent, ...args: unknown[]) => void;
interface IpcRendererEvent { sender: typeof ipcRenderer; senderId: number; ports: never[] }

const listeners = new Map<string, Set<Listener>>();
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; channel: string }>();
let socket: WebSocket | null = null;
let boot: BootSnapshot | null = null;
let nextId = 1;
const outbox: string[] = [];
let maxListeners = 10;

export type HostState = 'connecting' | 'open' | 'closed';
const stateWatchers = new Set<(state: HostState, detail?: string) => void>();
function setState(state: HostState, detail?: string) {
  for (const watch of stateWatchers) watch(state, detail);
}
export function onHostState(watch: (state: HostState, detail?: string) => void): () => void {
  stateWatchers.add(watch);
  return () => stateWatchers.delete(watch);
}

function deliver(frame: HostFrame) {
  if (frame.t === 'result') {
    const call = pending.get(frame.id);
    if (!call) return;
    pending.delete(frame.id);
    if (frame.ok) call.resolve(decode(frame.value));
    else {
      const error = new Error(frame.error.message);
      error.name = frame.error.name;
      call.reject(error);
    }
    return;
  }
  if (frame.t === 'event') {
    const set = listeners.get(frame.channel);
    if (!set || set.size === 0) return;
    const args = (decode(frame.args) as unknown[]) ?? [];
    const event: IpcRendererEvent = { sender: ipcRenderer, senderId: 0, ports: [] };
    for (const listener of [...set]) {
      try {
        listener(event, ...args);
      } catch (error) {
        console.error(`[alran-web] listener for '${frame.channel}' threw`, error);
      }
    }
  }
}

function post(frame: ClientFrame) {
  const text = JSON.stringify(frame);
  if (socket && socket.readyState === WebSocket.OPEN) socket.send(text);
  else outbox.push(text);
}

/**
 * Open the host connection and wait for its hello (the boot snapshot). Called once by
 * `boot.ts` before the preload runs. Rejects when the host refuses or is unreachable.
 */
export function connectHost(url: string): Promise<BootSnapshot> {
  if (socket) throw new Error('connectHost called twice');
  setState('connecting');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    socket = ws;
    let greeted = false;
    ws.onmessage = (message) => {
      let frame: HostFrame;
      try {
        frame = JSON.parse(String(message.data)) as HostFrame;
      } catch {
        console.error('[alran-web] unreadable frame from host');
        return;
      }
      if (frame.t === 'hello') {
        greeted = true;
        boot = frame.boot;
        for (const text of outbox.splice(0)) ws.send(text);
        setState('open');
        resolve(frame.boot);
        return;
      }
      deliver(frame);
    };
    ws.onclose = (event) => {
      const detail = event.reason || `code ${event.code}`;
      setState('closed', detail);
      for (const [id, call] of pending) {
        pending.delete(id);
        call.reject(new Error(`Alran host connection closed (${detail}) before '${call.channel}' answered`));
      }
      if (!greeted) reject(new Error(`Alran host refused the connection: ${detail}`));
    };
    ws.onerror = () => {
      /* onclose follows with the reason */
    };
  });
}

export function bootSnapshot(): BootSnapshot {
  if (!boot) throw new Error('Alran host not connected');
  return boot;
}

export const ipcRenderer = {
  invoke(channel: string, ...args: unknown[]): Promise<unknown> {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      let encoded: unknown[];
      try {
        encoded = encode(args) as unknown[];
      } catch (error) {
        reject(error);
        return;
      }
      pending.set(id, { resolve, reject, channel });
      post({ t: 'invoke', id, channel, args: encoded });
    });
  },
  send(channel: string, ...args: unknown[]): void {
    post({ t: 'send', channel, args: encode(args) as unknown[] });
  },
  sendSync(channel: string, ..._args: unknown[]): unknown {
    const sync = boot?.sync ?? {};
    if (Object.prototype.hasOwnProperty.call(sync, channel)) return sync[channel];
    throw new Error(`'${channel}' is synchronous IPC, which the browser build cannot do`);
  },
  on(channel: string, listener: Listener) {
    let set = listeners.get(channel);
    if (!set) listeners.set(channel, (set = new Set()));
    set.add(listener);
    return ipcRenderer;
  },
  once(channel: string, listener: Listener) {
    const wrapped: Listener = (event, ...args) => {
      ipcRenderer.removeListener(channel, wrapped);
      listener(event, ...args);
    };
    return ipcRenderer.on(channel, wrapped);
  },
  removeListener(channel: string, listener: Listener) {
    listeners.get(channel)?.delete(listener);
    return ipcRenderer;
  },
  removeAllListeners(channel?: string) {
    if (channel) listeners.delete(channel);
    else listeners.clear();
    return ipcRenderer;
  },
  getMaxListeners: () => maxListeners,
  setMaxListeners(n: number) {
    maxListeners = n;
    return ipcRenderer;
  },
};

export const contextBridge = {
  exposeInMainWorld(key: string, api: unknown) {
    Object.defineProperty(window, key, { value: api, configurable: false, enumerable: true, writable: false });
  },
};

export const webUtils = {
  /** Browser files have no path on the member's machine; uploads go through the project's files API. */
  getPathForFile(_file: File): string {
    return '';
  },
};

export default { ipcRenderer, contextBridge, webUtils };
