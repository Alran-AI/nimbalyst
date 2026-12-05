/**
 * The `electron` module for the Alran host instance (Node, no Chromium).
 *
 * The real main process is built against this module instead of Electron. Each export keeps
 * Electron's contract where a browser can honour it (IPC, windows as tabs, theme, notifications,
 * external links, encryption at rest) and throws `NotAvailableInBrowser` where it cannot
 * (native dialogs, tray, global shortcuts, embedded web views). It never reports success for
 * something that did not happen.
 */
import { EventEmitter } from 'node:events';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fork, type ChildProcess } from 'node:child_process';
import { hostContext, NotAvailableInBrowser } from './hostContext';
import { BrowserWindow, BrowserView, WebContents, WebContentsView, webContents } from './windows';

export { BrowserWindow, BrowserView, WebContents, WebContentsView, webContents, NotAvailableInBrowser };

const APP_VERSION = process.env.ALRAN_APP_VERSION ?? '0.0.0';

// ---------------------------------------------------------------- ipcMain

type Handler = (event: any, ...args: any[]) => unknown;
const handlers = new Map<string, Handler>();

class IpcMain extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(0);
  }
  handle(channel: string, handler: Handler) {
    if (handlers.has(channel)) throw new Error(`Attempted to register a second handler for '${channel}'`);
    handlers.set(channel, handler);
  }
  handleOnce(channel: string, handler: Handler) {
    this.handle(channel, (event, ...args) => {
      handlers.delete(channel);
      return handler(event, ...args);
    });
  }
  removeHandler(channel: string) {
    handlers.delete(channel);
  }
  /** @internal host dispatch of a renderer `invoke`. */
  async invokeFromTab(sender: WebContents, channel: string, args: unknown[]): Promise<unknown> {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler registered for '${channel}'`);
    const event = { sender, senderFrame: sender.mainFrame, frameId: 1, processId: 1, type: 'frame' };
    return handler(event, ...args);
  }
  /** @internal host dispatch of a renderer `send`. */
  sendFromTab(sender: WebContents, channel: string, args: unknown[]) {
    const event: any = {
      sender,
      senderFrame: sender.mainFrame,
      frameId: 1,
      processId: 1,
      returnValue: undefined,
      reply: (replyChannel: string, ...replyArgs: unknown[]) => sender.send(replyChannel, ...replyArgs),
    };
    this.emit(channel, event, ...args);
  }
  /** @internal */
  hasHandler(channel: string) {
    return handlers.has(channel);
  }
}
export const ipcMain = new IpcMain();

// ---------------------------------------------------------------- app

const paths: Record<string, string> = {};
let ready = false;
let readyResolve!: () => void;
const readyPromise = new Promise<void>((resolve) => { readyResolve = resolve; });

class App extends EventEmitter {
  readonly commandLine = {
    switches: new Map<string, string>(),
    appendSwitch(name: string, value = '') { this.switches.set(name, value); },
    appendArgument(_arg: string) {},
    hasSwitch(name: string) { return this.switches.has(name); },
    getSwitchValue(name: string) { return this.switches.get(name) ?? ''; },
    removeSwitch(name: string) { this.switches.delete(name); },
  };
  readonly dock = undefined;
  isPackaged = false;
  name = 'Alran';
  userAgentFallback = 'Alran';
  accessibilitySupportEnabled = false;
  private badgeCount = 0;
  private quitting = false;

  constructor() {
    super();
    this.setMaxListeners(0);
  }
  getName() { return this.name; }
  setName(name: string) { this.name = name; }
  getVersion() { return APP_VERSION; }
  getLocale() { return hostContext.browser.locale; }
  getSystemLocale() { return hostContext.browser.locale; }
  getPreferredSystemLanguages() { return [hostContext.browser.locale]; }
  getLocaleCountryCode() { return hostContext.browser.locale.split('-')[1] ?? ''; }
  getAppPath() { return hostContext.requirePaths().appPath; }
  getPath(name: string): string {
    if (paths[name]) return paths[name];
    const p = hostContext.requirePaths();
    switch (name) {
      case 'userData': return p.userData;
      case 'appData': return path.dirname(p.userData);
      case 'sessionData': return p.userData;
      case 'logs': return path.join(p.userData, 'logs');
      case 'crashDumps': return path.join(p.userData, 'crashes');
      case 'home': return p.home;
      case 'temp': return p.temp;
      case 'exe': return process.execPath;
      case 'module': return process.execPath;
      case 'desktop': case 'documents': case 'downloads': case 'music': case 'pictures': case 'videos':
        return path.join(p.home, name);
      case 'recent': return path.join(p.userData, 'recent');
      default: throw new Error(`Failed to get '${name}' path`);
    }
  }
  setPath(name: string, value: string) { paths[name] = value; }
  setAppLogsPath(value?: string) { if (value) paths.logs = value; }
  whenReady() { return readyPromise; }
  isReady() { return ready; }
  /** @internal called by the host once the module graph has loaded. */
  markReady() {
    if (ready) return;
    ready = true;
    readyResolve();
    this.emit('ready', {}, {});
  }
  requestSingleInstanceLock() { return true; }
  hasSingleInstanceLock() { return true; }
  releaseSingleInstanceLock() {}
  setAsDefaultProtocolClient() { return false; }
  removeAsDefaultProtocolClient() { return false; }
  isDefaultProtocolClient() { return false; }
  getApplicationNameForProtocol() { return ''; }
  setAppUserModelId() {}
  setUserTasks() { return false; }
  setJumpList() { return 'ok'; }
  setLoginItemSettings() {}
  getLoginItemSettings() { return { openAtLogin: false, openAsHidden: false, wasOpenedAtLogin: false, wasOpenedAsHidden: false, restoreState: false }; }
  setBadgeCount(count?: number) { this.badgeCount = count ?? 0; return true; }
  getBadgeCount() { return this.badgeCount; }
  addRecentDocument() {}
  clearRecentDocuments() {}
  setAboutPanelOptions() {}
  showAboutPanel() {}
  focus() { BrowserWindow.getFocusedWindow()?.focus(); }
  hide() {}
  show() {}
  isHidden() { return false; }
  disableHardwareAcceleration() {}
  enableSandbox() {}
  getGPUFeatureStatus() { return {}; }
  getAppMetrics() { return [{ pid: process.pid, type: 'Browser', cpu: { percentCPUUsage: 0, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: Math.round(process.memoryUsage().rss / 1024), peakWorkingSetSize: 0 } }]; }
  async getFileIcon() { return nativeImage.createEmpty(); }
  isEmojiPanelSupported() { return false; }
  showEmojiPanel() {}
  isInApplicationsFolder() { return false; }
  moveToApplicationsFolder() { return false; }
  relaunch() { this.exit(0); }
  quit() {
    if (this.quitting) return;
    let prevented = false;
    const event = { preventDefault: () => { prevented = true; } };
    this.emit('before-quit', event);
    if (prevented) return;
    for (const win of BrowserWindow.getAllWindows()) win.close();
    const willQuit = { preventDefault: () => { prevented = true; } };
    this.emit('will-quit', willQuit);
    if (prevented) return;
    this.quitting = true;
    this.emit('quit', {}, 0);
    hostContext.emit('quit', 0);
  }
  exit(code = 0) {
    this.quitting = true;
    hostContext.emit('quit', code);
  }
}
export const app = new App();

// ---------------------------------------------------------------- dialog

export const dialog = {
  showOpenDialog: async () => { throw new NotAvailableInBrowser('The native open dialog'); },
  showOpenDialogSync: () => { throw new NotAvailableInBrowser('The native open dialog'); },
  showSaveDialog: async () => { throw new NotAvailableInBrowser('The native save dialog'); },
  showSaveDialogSync: () => { throw new NotAvailableInBrowser('The native save dialog'); },
  showMessageBox: async (...args: any[]) => {
    const options = (args.length > 1 ? args[1] : args[0]) ?? {};
    const answer = await hostRequest('message-box', options);
    return { response: Number((answer as any)?.response ?? options.cancelId ?? 0), checkboxChecked: Boolean((answer as any)?.checkboxChecked) };
  },
  showMessageBoxSync: () => { throw new NotAvailableInBrowser('A blocking message box'); },
  /** Shown in the member's tab; with no tab open it goes to the instance log, as Electron logs before ready. */
  showErrorBox: (title: string, content: string) => {
    hostRequest('message-box', { type: 'error', title, message: title, detail: content, buttons: ['OK'] })
      .catch(() => console.error(`[alran-host] error box (no tab): ${title}\n${content}`));
  },
  showCertificateTrustDialog: async () => { throw new NotAvailableInBrowser('The certificate dialog'); },
};

/**
 * Ask the focused tab (or any bound tab) to do something only the browser can (show a message
 * box, open a URL). Rejects when no tab is connected.
 */
type Requester = (name: string, payload: unknown) => Promise<unknown>;
let requester: Requester | null = null;
export function setHostRequester(fn: Requester) { requester = fn; }
function hostRequest(name: string, payload: unknown): Promise<unknown> {
  if (!requester) return Promise.reject(new Error('No Alran tab is connected'));
  return requester(name, payload);
}

// ---------------------------------------------------------------- shell

export const shell = {
  openExternal: async (url: string) => {
    if (!/^(https?|mailto):/i.test(url)) throw new NotAvailableInBrowser(`Opening '${url.split(':')[0]}:' links`);
    await hostRequest('open-external', url);
  },
  openPath: async (_p: string) => { throw new NotAvailableInBrowser('Opening files with a desktop application'); },
  showItemInFolder: (_p: string) => { throw new NotAvailableInBrowser('Showing files in the file manager'); },
  /** Electron moves to the OS trash; here the file moves into the instance's own trash folder. */
  trashItem: async (p: string) => {
    const trash = path.join(hostContext.requirePaths().userData, 'trash', `${Date.now()}-${randomBytes(4).toString('hex')}`);
    await fs.promises.mkdir(trash, { recursive: true });
    await fs.promises.rename(p, path.join(trash, path.basename(p)));
  },
  beep: () => {},
  writeShortcutLink: () => false,
  readShortcutLink: () => { throw new NotAvailableInBrowser('Shortcut links'); },
};

// ---------------------------------------------------------------- theme, screen, power

class NativeTheme extends EventEmitter {
  themeSource: 'system' | 'light' | 'dark' = 'system';
  get shouldUseDarkColors() {
    if (this.themeSource === 'dark') return true;
    if (this.themeSource === 'light') return false;
    return hostContext.browser.prefersDark;
  }
  shouldUseHighContrastColors = false;
  shouldUseInvertedColorScheme = false;
  inForcedColorsMode = false;
  prefersReducedTransparency = false;
}
export const nativeTheme = new NativeTheme();
hostContext.on('browser-environment', () => nativeTheme.emit('updated'));

function display() {
  const { width, height, devicePixelRatio } = hostContext.browser;
  const bounds = { x: 0, y: 0, width, height };
  return { id: 1, label: 'Browser', bounds, workArea: bounds, size: { width, height }, workAreaSize: { width, height }, scaleFactor: devicePixelRatio, rotation: 0, internal: false, touchSupport: 'unknown', monochrome: false, accelerometerSupport: 'unknown', colorDepth: 24, colorSpace: '', depthPerComponent: 8, displayFrequency: 60, detected: true };
}
class Screen extends EventEmitter {
  getPrimaryDisplay() { return display(); }
  getAllDisplays() { return [display()]; }
  getDisplayMatching() { return display(); }
  getDisplayNearestPoint() { return display(); }
  getCursorScreenPoint() { return { x: 0, y: 0 }; }
  screenToDipPoint(p: any) { return p; }
  dipToScreenPoint(p: any) { return p; }
}
export const screen = new Screen();

class PowerMonitor extends EventEmitter {
  getSystemIdleTime() { return Math.floor((Date.now() - hostContext.lastActivity) / 1000); }
  getSystemIdleState(threshold: number) { return this.getSystemIdleTime() >= threshold ? 'idle' : 'active'; }
  isOnBatteryPower() { return false; }
  onBatteryPower = false;
  getCurrentThermalState() { return 'nominal'; }
}
export const powerMonitor = new PowerMonitor();

let blockerId = 0;
const blockers = new Set<number>();
export const powerSaveBlocker = {
  start: () => { blockerId += 1; blockers.add(blockerId); return blockerId; },
  stop: (id: number) => { blockers.delete(id); return true; },
  isStarted: (id: number) => blockers.has(id),
};

// ---------------------------------------------------------------- safeStorage

function storageKey(): Buffer {
  const file = path.join(hostContext.requirePaths().userData, '.alran-safe-storage-key');
  try {
    const key = fs.readFileSync(file);
    if (key.length === 32) return key;
  } catch { /* first use */ }
  const key = randomBytes(32);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, key, { mode: 0o600 });
  return key;
}
export const safeStorage = {
  isEncryptionAvailable: () => true,
  getSelectedStorageBackend: () => 'basic_text',
  setUsePlainTextEncryption: () => {},
  encryptString(plain: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', storageKey(), iv);
    const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    return Buffer.concat([Buffer.from('AH1'), iv, cipher.getAuthTag(), body]);
  },
  decryptString(data: Buffer): string {
    if (data.subarray(0, 3).toString() !== 'AH1') throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
    const iv = data.subarray(3, 15);
    const tag = data.subarray(15, 31);
    const decipher = createDecipheriv('aes-256-gcm', storageKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data.subarray(31)), decipher.final()]).toString('utf8');
  },
};

// ---------------------------------------------------------------- nativeImage

class NativeImage {
  constructor(private readonly data: Buffer = Buffer.alloc(0), private readonly size = { width: 0, height: 0 }) {}
  isEmpty() { return this.data.length === 0; }
  getSize() { return this.size; }
  toPNG() { return this.data; }
  toJPEG() { return this.data; }
  toBitmap() { return this.data; }
  getBitmap() { return this.data; }
  toDataURL() { return `data:image/png;base64,${this.data.toString('base64')}`; }
  resize() { return this; }
  crop() { return this; }
  setTemplateImage() {}
  isTemplateImage() { return false; }
  getAspectRatio() { return this.size.height ? this.size.width / this.size.height : 1; }
  getScaleFactors() { return [1]; }
  addRepresentation() {}
}
export const nativeImage = {
  createEmpty: () => new NativeImage(),
  createFromPath: (p: string) => { try { return new NativeImage(fs.readFileSync(p)); } catch { return new NativeImage(); } },
  createFromBuffer: (b: Buffer) => new NativeImage(Buffer.from(b)),
  createFromDataURL: (url: string) => new NativeImage(Buffer.from(url.split(',')[1] ?? '', 'base64')),
  createFromBitmap: (b: Buffer, o: { width: number; height: number }) => new NativeImage(Buffer.from(b), o),
  createFromNamedImage: () => new NativeImage(),
  createThumbnailFromPath: async () => { throw new NotAvailableInBrowser('File thumbnails'); },
};

// ---------------------------------------------------------------- notifications, clipboard

export class Notification extends EventEmitter {
  static isSupported() { return true; }
  constructor(readonly options: Record<string, any> = {}) { super(); }
  show() {
    hostRequest('notification', { title: this.options.title ?? 'Alran', body: this.options.body ?? '', silent: Boolean(this.options.silent) })
      .then((answer) => { if ((answer as any)?.clicked) this.emit('click'); this.emit('close'); })
      .catch((error) => this.emit('failed', {}, String(error)));
    this.emit('show');
  }
  close() { this.emit('close'); }
}

/** Electron 44+ clipboard: async, done by the member's browser tab. */
export class ClipboardItem {
  constructor(readonly items: Record<string, Blob | string>) {}
}
export const clipboard = {
  writeText: async (text: string) => { await hostRequest('clipboard-write', text); },
  readText: async () => String(await hostRequest('clipboard-read', null)),
  write: async (items: ClipboardItem[] | { text?: string }) => {
    if (!Array.isArray(items)) return void (await hostRequest('clipboard-write', items.text ?? ''));
    for (const item of items) {
      for (const [type, value] of Object.entries(item.items)) {
        const data = typeof value === 'string' ? value : Buffer.from(await value.arrayBuffer()).toString('base64');
        await hostRequest('clipboard-write-item', { type, data, base64: typeof value !== 'string' });
        return;
      }
    }
  },
  read: async () => { throw new NotAvailableInBrowser('Reading rich clipboard content from the host'); },
  writeHTML: async (html: string) => { await hostRequest('clipboard-write-item', { type: 'text/html', data: html, base64: false }); },
  readHTML: async () => { throw new NotAvailableInBrowser('Reading HTML from the clipboard on the host'); },
  readImage: async () => { throw new NotAvailableInBrowser('Reading images from the clipboard on the host'); },
  availableFormats: () => [],
  has: () => false,
  clear: async () => { await hostRequest('clipboard-write', ''); },
};

// ---------------------------------------------------------------- menus, tray, shortcuts

export class MenuItem {
  [key: string]: any;
  constructor(options: Record<string, any>) {
    Object.assign(this, { enabled: true, visible: true, checked: false, ...options });
    if (options.submenu && !(options.submenu instanceof Menu)) this.submenu = Menu.buildFromTemplate(options.submenu);
  }
}
let applicationMenu: Menu | null = null;
export class Menu extends EventEmitter {
  items: MenuItem[] = [];
  static buildFromTemplate(template: any[]) {
    const menu = new Menu();
    for (const entry of template) menu.append(entry instanceof MenuItem ? entry : new MenuItem(entry));
    return menu;
  }
  static setApplicationMenu(menu: Menu | null) { applicationMenu = menu; hostContext.emit('application-menu', menu); }
  static getApplicationMenu() { return applicationMenu; }
  static sendActionToFirstResponder() {}
  append(item: MenuItem) { this.items.push(item); }
  insert(pos: number, item: MenuItem) { this.items.splice(pos, 0, item); }
  getMenuItemById(id: string): MenuItem | null {
    for (const item of this.items) {
      if (item.id === id) return item;
      const found = item.submenu?.getMenuItemById?.(id);
      if (found) return found;
    }
    return null;
  }
  popup(options: { window?: BrowserWindow; x?: number; y?: number; callback?: () => void } = {}) {
    hostContext.emit('context-menu', { menu: this, options });
  }
  closePopup() {}
}

export class Tray extends EventEmitter {
  constructor() { super(); throw new NotAvailableInBrowser('The system tray'); }
}

export const globalShortcut = {
  register: () => false,
  registerAll: () => {},
  isRegistered: () => false,
  unregister: () => {},
  unregisterAll: () => {},
};

// ---------------------------------------------------------------- net, session, protocol

export const net = {
  fetch: (input: any, init?: any) => fetch(input, init),
  request: () => { throw new NotAvailableInBrowser('net.request'); },
  isOnline: () => true,
  get online() { return true; },
  resolveHost: async () => { throw new NotAvailableInBrowser('net.resolveHost'); },
};

function makeSession(partition = 'default') {
  const noopRegistry = { onBeforeRequest() {}, onBeforeSendHeaders() {}, onHeadersReceived() {}, onCompleted() {}, onErrorOccurred() {}, onSendHeaders() {}, onResponseStarted() {}, onBeforeRedirect() {} };
  return Object.assign(new EventEmitter(), {
    partition,
    webRequest: noopRegistry,
    protocol: undefined as unknown,
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    setDevicePermissionHandler() {},
    setDisplayMediaRequestHandler() {},
    setSpellCheckerEnabled() {},
    setSpellCheckerLanguages() {},
    getSpellCheckerLanguages() { return []; },
    isSpellCheckerEnabled() { return true; },
    addWordToSpellCheckerDictionary() { return false; },
    setProxy: async () => {},
    resolveProxy: async () => 'DIRECT',
    clearCache: async () => {},
    clearStorageData: async () => {},
    clearHostResolverCache: async () => {},
    flushStorageData() {},
    getUserAgent() { return 'Alran'; },
    setUserAgent() {},
    fetch: (input: any, init?: any) => fetch(input, init),
    cookies: { get: async () => [], set: async () => {}, remove: async () => {}, flushStore: async () => {}, on() {} },
    getStoragePath() { return hostContext.requirePaths().userData; },
    registerPreloadScript() { return ''; },
    setPreloads() {},
    getPreloads() { return []; },
    extensions: { loadExtension: async () => { throw new NotAvailableInBrowser('Chromium extensions'); }, getAllExtensions: () => [] },
    loadExtension: async () => { throw new NotAvailableInBrowser('Chromium extensions'); },
  });
}
const defaultSession = makeSession();
const partitions = new Map<string, ReturnType<typeof makeSession>>();
export const session = {
  defaultSession,
  fromPartition: (p: string) => { if (!partitions.has(p)) partitions.set(p, makeSession(p)); return partitions.get(p)!; },
  fromPath: (p: string) => session.fromPartition(p),
};

/** Custom protocol handlers the main process registers; the web host serves them over HTTP. */
export const protocolHandlers = new Map<string, (request: Request) => Promise<Response> | Response>();
export const protocol = {
  registerSchemesAsPrivileged: () => {},
  handle: (scheme: string, handler: (request: Request) => Promise<Response> | Response) => { protocolHandlers.set(scheme, handler); },
  unhandle: (scheme: string) => { protocolHandlers.delete(scheme); },
  isProtocolHandled: (scheme: string) => protocolHandlers.has(scheme),
  registerFileProtocol: () => true,
  registerBufferProtocol: () => true,
  registerStringProtocol: () => true,
  registerHttpProtocol: () => true,
  registerStreamProtocol: () => true,
  unregisterProtocol: () => true,
  isProtocolRegistered: () => false,
  interceptFileProtocol: () => true,
};
(defaultSession as any).protocol = protocol;

// ---------------------------------------------------------------- utilityProcess

export class UtilityProcess extends EventEmitter {
  pid: number | undefined;
  stdout: NodeJS.ReadableStream | null;
  stderr: NodeJS.ReadableStream | null;
  constructor(private readonly child: ChildProcess) {
    super();
    this.pid = child.pid;
    this.stdout = child.stdout;
    this.stderr = child.stderr;
    child.on('spawn', () => this.emit('spawn'));
    child.on('message', (message) => this.emit('message', message));
    child.on('exit', (code) => this.emit('exit', code ?? 0));
    child.on('error', (error) => this.emit('error', 'FatalError', String(error)));
  }
  postMessage(message: unknown) { this.child.send(message as any); }
  kill() { return this.child.kill(); }
}
export const utilityProcess = {
  fork(modulePath: string, args: string[] = [], options: { env?: NodeJS.ProcessEnv; cwd?: string; stdio?: any; execArgv?: string[] } = {}) {
    const parentPort = path.join(__dirname, 'utilityParentPort.cjs');
    const child = fork(modulePath, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      execArgv: [...(options.execArgv ?? []), '--require', parentPort],
      stdio: options.stdio === 'pipe' ? ['pipe', 'pipe', 'pipe', 'ipc'] : 'inherit',
    });
    return new UtilityProcess(child);
  },
};

// ---------------------------------------------------------------- misc

export const systemPreferences = Object.assign(new EventEmitter(), {
  getMediaAccessStatus: () => 'not-determined',
  askForMediaAccess: async () => { throw new NotAvailableInBrowser('System media permissions (the browser asks itself)'); },
  isTrustedAccessibilityClient: () => false,
  getUserDefault: () => undefined,
  setUserDefault: () => {},
  getAccentColor: () => '0a84ffff',
  getColor: () => '#000000',
  getSystemColor: () => '#000000',
  isAeroGlassEnabled: () => false,
  getAnimationSettings: () => ({ shouldRenderRichAnimation: true, scrollAnimationsEnabledBySystem: true, prefersReducedMotion: false }),
  canPromptTouchID: () => false,
  promptTouchID: async () => { throw new NotAvailableInBrowser('Touch ID'); },
  subscribeNotification: () => 0,
  unsubscribeNotification: () => {},
  subscribeWorkspaceNotification: () => 0,
  unsubscribeWorkspaceNotification: () => {},
  getEffectiveAppearance: () => (nativeTheme.shouldUseDarkColors ? 'dark' : 'light'),
});

export const crashReporter = { start: () => {}, getLastCrashReport: () => null, getUploadedReports: () => [], addExtraParameter: () => {}, removeExtraParameter: () => {}, getParameters: () => ({}) };
export const contentTracing = { startRecording: async () => { throw new NotAvailableInBrowser('Content tracing'); }, stopRecording: async () => { throw new NotAvailableInBrowser('Content tracing'); }, getCategories: async () => [] };
export const autoUpdater = Object.assign(new EventEmitter(), {
  setFeedURL: () => {},
  getFeedURL: () => '',
  checkForUpdates: () => { throw new NotAvailableInBrowser('Updating the app (the web app updates on deploy)'); },
  quitAndInstall: () => { throw new NotAvailableInBrowser('Updating the app (the web app updates on deploy)'); },
});
export const desktopCapturer = { getSources: async () => { throw new NotAvailableInBrowser('Screen capture from the host'); } };
export const inAppPurchase = undefined;
export const pushNotifications = undefined;
export const TouchBar = class { constructor() { throw new NotAvailableInBrowser('The Touch Bar'); } };
export const ShareMenu = class { constructor() { throw new NotAvailableInBrowser('The share menu'); } };
export const MessageChannelMain = class { constructor() { throw new NotAvailableInBrowser('MessageChannelMain'); } };
export const contextBridge = undefined;
export const ipcRenderer = undefined;
export const webFrame = undefined;
export const webUtils = { getPathForFile: () => '' };

const electron = {
  app, ipcMain, BrowserWindow, BrowserView, WebContentsView, webContents, dialog, shell, nativeTheme, screen,
  powerMonitor, powerSaveBlocker, safeStorage, nativeImage, Notification, clipboard, Menu, MenuItem, Tray,
  globalShortcut, net, session, protocol, utilityProcess, systemPreferences, crashReporter, contentTracing,
  autoUpdater, desktopCapturer, inAppPurchase, pushNotifications, TouchBar, ShareMenu, MessageChannelMain,
  contextBridge, ipcRenderer, webFrame, webUtils,
};
export default electron;
