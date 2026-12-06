/**
 * The Alran host instance: the real main process of one member, without Electron.
 *
 * Started by the web host (`server.ts`) inside that member's sandbox. It evaluates
 * `src/main/bootstrap.ts` against the `electron` replacement in `./electron`, then serves the
 * member's browser tabs over a WebSocket on a Unix socket only the web host can reach. Each tab
 * renders one main-process window; IPC frames go to the real `ipcMain` handlers.
 */
import './instanceSetup';
import '../main/bootstrap';
import * as fs from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { WebSocketServer, type WebSocket } from 'ws';
import { app, ipcMain, setHostRequester } from './electron';
import { hostContext, type TabLink } from './electron/hostContext';
import { BrowserWindow, windowEvents } from './electron/windows';
import { decode, encode, type BootSnapshot, type ClientFrame, type HostFrame } from '../web/wire';
import { BROWSER_CAPABILITIES } from '../web/capabilities';
import { createWorkspaceManagerWindow } from '../main/window/WorkspaceManagerWindow';
import { getSessionStateManager } from '@alran/runtime/ai/server/SessionStateManager';
import { createIdleGuard } from './idleGuard';
import { isLandingWindowUrl, isTabWindowUrl } from './windowRoles';
import { getPlatformAccountState } from '../main/services/platform/PlatformAccount';

const INSTANCE_ID = randomBytes(8).toString('hex');
const socketPath = process.env.ALRAN_HOST_SOCKET;
if (!socketPath) throw new Error('Alran host instance: ALRAN_HOST_SOCKET is not set');
const idleSeconds = Number(process.env.ALRAN_HOST_IDLE_SECONDS ?? 900);
const MAX_FRAME = 64 * 1024 * 1024;

interface Tab extends TabLink {
  socket: WebSocket;
  window: BrowserWindow | null;
  pendingCommands: Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>;
}
const tabs = new Map<string, Tab>();
/** True once the main process opened its first window (its start-up is done). */
let mainStarted = false;
windowEvents.once('created', () => { mainStarted = true; });
let nextCommand = 1;

function sendFrame(socket: WebSocket, frame: HostFrame) {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(frame));
}

function commandTab(tab: Tab, name: string, payload: unknown): Promise<unknown> {
  const id = nextCommand++;
  return new Promise((resolve, reject) => {
    tab.pendingCommands.set(id, { resolve, reject });
    sendFrame(tab.socket, { t: 'command', id, name, payload: encode(payload) });
  });
}

/** Commands from the `electron` replacement go to the focused tab, else the most recent one. */
setHostRequester((name, payload) => {
  const focused = BrowserWindow.getFocusedWindow();
  const all = [...tabs.values()];
  const tab = all.find((t) => t.window && t.window === focused) ?? all.at(-1);
  if (!tab) return Promise.reject(new Error('No Alran tab is connected'));
  return commandTab(tab, name, payload);
});

function isTabWindow(win: BrowserWindow): boolean {
  return isTabWindowUrl(win.webContents.getURL());
}

function isLandingWindow(win: BrowserWindow): boolean {
  return isLandingWindowUrl(win.webContents.getURL());
}

/** Created hidden and shown once its content is ready, which in the browser needs a tab. */
function awaitsShow(win: BrowserWindow): boolean {
  return win.listenerCount('ready-to-show') > 0;
}

async function windowForTab(requested: string | null): Promise<BrowserWindow> {
  if (requested) {
    const win = BrowserWindow.fromId(Number(requested));
    if (win && !win.webContents.boundTab && isTabWindow(win) && (win.isVisible() || awaitsShow(win))) return win;
  }
  // A tab that names no window lands on a project or the Project Manager; secondary windows are
  // shown only by the tab opened for them (see windowRoles.ts).
  // At start-up the main process opens its windows (restored projects or the Project Manager)
  // once it has registered its handlers; wait for one instead of racing it.
  for (let i = 0; i < 600; i += 1) {
    const free = BrowserWindow.getAllWindows().filter((w) => !w.webContents.boundTab && isLandingWindow(w));
    const visible = free.filter((w) => w.isVisible());
    if (visible.length > 0) return BrowserWindow.getFocusedWindow() && visible.includes(BrowserWindow.getFocusedWindow()!) ? BrowserWindow.getFocusedWindow()! : visible.at(-1)!;
    // A hidden window is taken only when nothing visible appears (it may be about to show).
    if (free.length > 0 && i >= 30) return free.at(-1)!;
    if (mainStarted && i >= 30) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  // Nothing free: open the Project Manager, as Electron does when no window is left.
  createWorkspaceManagerWindow();
  for (let i = 0; i < 100; i += 1) {
    const created = BrowserWindow.getAllWindows().find((w) => !w.webContents.boundTab && isLandingWindow(w));
    if (created) return created;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('The Project Manager window did not open');
}

/**
 * A window the main process opened later (the Project Manager from "Open Project...", a second
 * project) has no tab yet. Electron would show it; the browser is asked to open a tab for it.
 */
export function shouldOfferWindow(win: BrowserWindow, connectedTabs: number): boolean {
  return connectedTabs > 0 && !win.isDestroyed() && (win.isVisible() || awaitsShow(win)) && !win.webContents.boundTab && isTabWindow(win);
}

windowEvents.on('created', (win: BrowserWindow) => {
  if (!mainStarted) return;
  const offer = () => {
    if (!shouldOfferWindow(win, tabs.size)) return;
    const focused = BrowserWindow.getFocusedWindow();
    const all = [...tabs.values()];
    const tab = all.find((t) => t.window && t.window === focused && t.window !== win) ?? all.find((t) => t.window !== win);
    if (!tab) return;
    commandTab(tab, 'window-opened', { windowId: win.id, title: win.getTitle() }).catch((error) =>
      console.error('[alran-host] offering a window to the browser failed', error));
  };
  // The tab that asked may bind it itself (a reload); only an unclaimed window is offered.
  setTimeout(offer, 1500);
});

/** Values of the preload's synchronous channels, from the main process's own handlers. */
function syncSnapshot(win: BrowserWindow): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const channel of ['get-theme-sync', 'get-resolved-theme-sync', 'get-theme-background-color-sync']) {
    const event: any = { sender: win.webContents, returnValue: undefined, reply: () => {} };
    if (ipcMain.listenerCount(channel) === 0) continue;
    try {
      ipcMain.emit(channel, event);
    } catch (error) {
      console.error(`[alran-host] ${channel} failed`, error);
      continue;
    }
    if (event.returnValue !== undefined) out[channel] = event.returnValue;
  }
  return out;
}

async function handleFrame(tab: Tab, frame: ClientFrame) {
  hostContext.lastActivity = Date.now();
  const win = tab.window;
  if (!win || win.isDestroyed()) return;
  switch (frame.t) {
    case 'invoke': {
      try {
        const value = await ipcMain.invokeFromTab(win.webContents, frame.channel, decode(frame.args) as unknown[]);
        sendFrame(tab.socket, { t: 'result', id: frame.id, ok: true, value: encode(value) });
      } catch (error) {
        const e = error instanceof Error ? error : new Error(String(error));
        // Electron forwards only the message, prefixed like this.
        sendFrame(tab.socket, { t: 'result', id: frame.id, ok: false, error: { name: e.name, message: `Error invoking remote method '${frame.channel}': ${e.name === 'Error' ? '' : `${e.name}: `}${e.message}` } });
      }
      return;
    }
    case 'send':
      ipcMain.sendFromTab(win.webContents, frame.channel, decode(frame.args) as unknown[]);
      return;
    case 'loaded':
      win.webContents.finishLoad();
      return;
    case 'env': {
      if (frame.focused !== undefined) win.setFocusedFromTab(frame.focused);
      if (frame.width && frame.height) {
        hostContext.browser = { ...hostContext.browser, width: frame.width, height: frame.height };
        win.setSizeFromTab(frame.width, frame.height);
      }
      if (frame.prefersDark !== undefined) {
        hostContext.browser = { ...hostContext.browser, prefersDark: frame.prefersDark };
        hostContext.emit('browser-environment');
      }
      return;
    }
    case 'command-result': {
      const call = tab.pendingCommands.get(frame.id);
      if (!call) return;
      tab.pendingCommands.delete(frame.id);
      if (frame.ok) call.resolve(decode(frame.value));
      else call.reject(new Error(frame.error ?? 'The browser refused'));
      return;
    }
  }
}

async function acceptTab(socket: WebSocket, params: URLSearchParams) {
  const num = (name: string, fallback: number) => {
    const v = Number(params.get(name));
    return Number.isFinite(v) && v > 0 && v < 100_000 ? v : fallback;
  };
  const locale = params.get('locale') ?? 'en-US';
  hostContext.browser = {
    prefersDark: params.get('prefersDark') === '1',
    width: num('width', 1440),
    height: num('height', 900),
    devicePixelRatio: num('dpr', 1),
    locale: /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(locale) ? locale : 'en-US',
  };
  hostContext.emit('browser-environment');

  const tab: Tab = {
    id: randomBytes(8).toString('hex'),
    socket,
    window: null,
    pendingCommands: new Map(),
    push: (channel, args) => sendFrame(socket, { t: 'event', channel, args: encode(args) as unknown[] }),
    command: (name, payload) => { void commandTab(tab, name, payload).catch(() => {}); },
  };
  const queue: ClientFrame[] = [];
  let ready = false;
  socket.on('message', (data, isBinary) => {
    if (isBinary) return socket.close(1003, 'binary frames are not accepted');
    let frame: ClientFrame;
    try {
      frame = JSON.parse(String(data)) as ClientFrame;
    } catch {
      return socket.close(1007, 'unreadable frame');
    }
    if (!frame || typeof frame !== 'object' || typeof (frame as { t?: unknown }).t !== 'string') return socket.close(1007, 'malformed frame');
    if ((frame.t === 'invoke' || frame.t === 'send') && (typeof frame.channel !== 'string' || frame.channel.length > 200 || !Array.isArray(frame.args))) {
      return socket.close(1007, 'malformed frame');
    }
    if (!ready) queue.push(frame);
    else void handleFrame(tab, frame);
  });
  socket.on('close', () => {
    tabs.delete(tab.id);
    if (tab.window && !tab.window.isDestroyed()) tab.window.webContents.detach(tab);
    for (const call of tab.pendingCommands.values()) call.reject(new Error('The tab closed'));
    scheduleIdle();
  });

  await app.whenReady();
  const win = await windowForTab(params.get('window'));
  tab.window = win;
  tabs.set(tab.id, tab);
  win.webContents.attach(tab);
  const identity = hostContext.identity!;
  const boot: BootSnapshot = {
    sync: syncSnapshot(win),
    capabilities: { ...BROWSER_CAPABILITIES },
    user: identity,
    window: { id: win.id, url: win.webContents.getURL() },
  };
  sendFrame(socket, { t: 'hello', instance: INSTANCE_ID, boot });
  ready = true;
  for (const frame of queue.splice(0)) void handleFrame(tab, frame);
}

const idleGuard = createIdleGuard({
  idleMs: idleSeconds * 1000,
  openTabs: () => tabs.size,
  busyReason: () => {
    const running = getSessionStateManager().getRunningSessionIds().length;
    return running > 0 ? `${running} agent session(s) running` : null;
  },
  onIdle: () => app.quit(),
  log: (line) => console.log(line),
});
function scheduleIdle() {
  idleGuard.schedule();
}

hostContext.on('quit', (code: number) => {
  console.log(`[alran-host] instance quitting (${code})`);
  server.close();
  httpServer.close();
  setTimeout(() => process.exit(code), 500);
});

try { fs.unlinkSync(socketPath); } catch { /* not there */ }
// Only the web host can reach this socket (mode 0600). `POST /quit` is its clean stop: the app runs
// its quit handlers (database shutdown) instead of being killed with its sandbox.
const httpServer = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/quit') {
    res.writeHead(202).end();
    console.log('[alran-host] stop requested by the web host');
    app.quit();
    return;
  }
  res.writeHead(404).end();
});
process.once('SIGTERM', () => app.quit());
process.once('SIGINT', () => app.quit());
const server = new WebSocketServer({ server: httpServer, path: '/tab', maxPayload: MAX_FRAME });
httpServer.listen(socketPath, () => fs.chmodSync(socketPath, 0o600));
server.on('connection', (socket, request) => {
  const params = new URL(request.url ?? '/', 'http://instance').searchParams;
  acceptTab(socket, params).catch((error) => {
    console.error('[alran-host] tab refused', error);
    socket.close(1011, String(error instanceof Error ? error.message : error).slice(0, 120));
  });
});

setImmediate(() => {
  app.markReady();
  scheduleIdle();
  console.log(`[alran-host] instance ${INSTANCE_ID} ready for ${hostContext.identity?.subjectId} on ${socketPath}`);
  // Read the member's profile once, so tracker authorship and settings show the member's name.
  getPlatformAccountState().then((state) => {
    if (state.profileError) console.warn(`[alran-host] Ottili profile not read: ${state.profileError}`);
    else console.log(`[alran-host] Ottili profile read (name ${state.profile?.displayName ? 'set' : 'not set'})`);
  });
});
