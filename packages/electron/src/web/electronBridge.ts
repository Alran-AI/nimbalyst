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
import { t } from '../renderer/i18n';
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
  if (frame.t === 'command') {
    void runCommand(frame.name, frame.payload).then(
      (value) => post({ t: 'command-result', id: frame.id, ok: true, value: encode(value) }),
      (error) => post({ t: 'command-result', id: frame.id, ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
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

/**
 * Open a link in a new tab. `window.open` with the `noopener` feature always answers null, even
 * when the tab opened, so the new tab is detached by hand and null means the browser blocked it.
 */
export function openExternal(url: string): boolean {
  const opened = window.open(url, '_blank');
  if (!opened) throw new Error('The browser blocked the new tab');
  try { opened.opener = null; } catch { /* a cross-origin tab is already detached */ }
  return true;
}

/** The address of a tab that renders main-process window `windowId` (see `src/web/boot.ts`). */
export function windowTabUrl(windowId: number): string {
  return `${location.origin}/?alran-window=${encodeURIComponent(String(windowId))}`;
}

/**
 * Open a tab for a window the main process opened. Without a user gesture the browser may block
 * it; then a bar offers the window, and a click (a gesture) opens it.
 */
export function offerWindow(windowId: number, title: string): boolean {
  const url = windowTabUrl(windowId);
  if (window.open(url, '_blank')) return true;
  const id = `alran-window-offer-${windowId}`;
  document.getElementById(id)?.remove();
  const bar = document.createElement('div');
  bar.id = id;
  bar.className = 'alran-window-offer';
  bar.setAttribute('role', 'status');
  bar.style.cssText = 'position:fixed;z-index:2147483647;top:12px;left:50%;transform:translateX(-50%);display:flex;gap:12px;align-items:center;padding:8px 12px;border-radius:8px;font:13px system-ui,sans-serif;background:var(--nim-bg-secondary,#f5f5f5);color:var(--nim-text,#111);border:1px solid var(--nim-border,#ddd);box-shadow:0 4px 16px rgba(0,0,0,.15)';
  const text = document.createElement('span');
  text.textContent = t('windowOffer.opened', { title });
  const open = document.createElement('button');
  open.type = 'button';
  open.textContent = t('windowOffer.open');
  open.onclick = () => { window.open(url, '_blank'); bar.remove(); };
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = t('windowOffer.dismiss');
  dismiss.onclick = () => bar.remove();
  bar.append(text, open, dismiss);
  document.body.append(bar);
  return true;
}

/**
 * What the main process asks of the browser (see `src/web-host/electron`): each command is
 * something Electron did natively and the browser does with its own API.
 */
async function runCommand(name: string, payload: unknown): Promise<unknown> {
  switch (name) {
    case 'open-external':
      return openExternal(String(payload));
    case 'title':
      document.title = String(payload);
      return true;
    case 'focus':
      window.focus();
      return true;
    case 'reload':
      location.reload();
      return true;
    case 'print':
      window.print();
      return true;
    case 'download': {
      const a = document.createElement('a');
      a.href = String(payload);
      a.download = '';
      a.click();
      return true;
    }
    case 'clipboard-write':
      await navigator.clipboard.writeText(String(payload));
      return true;
    case 'clipboard-read':
      return navigator.clipboard.readText();
    case 'clipboard-write-item': {
      const { type, data, base64 } = payload as { type: string; data: string; base64: boolean };
      const blob = base64
        ? new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type })
        : new Blob([data], { type });
      await navigator.clipboard.write([new ClipboardItem({ [type]: blob })]);
      return true;
    }
    case 'edit':
      return document.execCommand(String(payload));
    case 'attention':
      return true;
    case 'notification': {
      const { title, body, silent } = payload as { title: string; body: string; silent: boolean };
      if (!('Notification' in window)) throw new Error('This browser has no notifications');
      if (Notification.permission === 'default') await Notification.requestPermission();
      if (Notification.permission !== 'granted') throw new Error('Notifications are blocked for Alran in this browser');
      return new Promise((resolve) => {
        const n = new Notification(title, { body, silent });
        n.onclick = () => { window.focus(); resolve({ clicked: true }); };
        n.onclose = () => resolve({ clicked: false });
      });
    }
    case 'message-box': {
      const o = payload as { type?: string; title?: string; message?: string; detail?: string; buttons?: string[]; cancelId?: number; defaultId?: number };
      const text = [o.message, o.detail].filter(Boolean).join('\n\n');
      const buttons = o.buttons ?? ['OK'];
      if (buttons.length <= 1) {
        window.alert(text);
        return { response: 0 };
      }
      if (buttons.length === 2) {
        const cancel = o.cancelId ?? 1;
        const ok = cancel === 0 ? 1 : 0;
        return { response: window.confirm(`${text}\n\n[OK] = ${buttons[ok]}   [Cancel] = ${buttons[cancel]}`) ? ok : cancel };
      }
      const answer = window.prompt(`${text}\n\n${buttons.map((b, i) => `${i + 1}: ${b}`).join('\n')}`, String((o.defaultId ?? 0) + 1));
      const index = answer === null ? (o.cancelId ?? buttons.length - 1) : Number(answer) - 1;
      return { response: Number.isInteger(index) && index >= 0 && index < buttons.length ? index : (o.cancelId ?? buttons.length - 1) };
    }
    case 'window-opened': {
      const { windowId, title } = payload as { windowId: number; title?: string };
      return offerWindow(windowId, title ?? 'Alran');
    }
    case 'window-hidden':
    case 'window-closed':
      // The main process closed this tab's window (e.g. the Project Manager after a project
      // opened). Like Electron moving on to the next window, the tab takes the next free one.
      sessionStorage.removeItem('alran-host-window');
      setTimeout(() => location.reload(), 0);
      return true;
    default:
      throw new Error(`Unknown Alran host command '${name}'`);
  }
}

/** Report tab state (focus, size, colour scheme, activity) and the end of renderer start-up. */
export function reportLoaded() {
  post({ t: 'loaded' });
}
export function reportEnvironment(env: Omit<Extract<ClientFrame, { t: 'env' }>, 't'>) {
  post({ t: 'env', ...env });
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
