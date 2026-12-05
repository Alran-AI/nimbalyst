/**
 * `BrowserWindow`, `WebContents` and `webContents` for the Alran host.
 *
 * A window is real state: bounds, title, focus, visibility and the URL the main process loaded
 * are kept and reported back. Its renderer is a browser tab bound through `attachTab`. Messages
 * sent before a tab is bound are queued and delivered on bind, as Electron delivers them once
 * the page has loaded.
 */
import { EventEmitter } from 'node:events';
import { hostContext, NotAvailableInBrowser, type TabLink } from './hostContext';

let nextWindowId = 1;
let nextContentsId = 1;
const windows = new Map<number, BrowserWindow>();
const contentsById = new Map<number, WebContents>();
let focusedId: number | null = null;

interface Bounds { x: number; y: number; width: number; height: number }

export class WebContents extends EventEmitter {
  readonly id = nextContentsId++;
  private tab: TabLink | null = null;
  private queue: Array<[string, unknown[]]> = [];
  private destroyed = false;
  private url = '';
  private title = 'Alran';
  private zoomFactor = 1;
  readonly session = { id: 'default' };
  readonly mainFrame = { url: '', routingId: 1, processId: 1 };
  readonly debugger = {
    attach: () => { throw new NotAvailableInBrowser('The Chromium debugger'); },
    isAttached: () => false,
    detach: () => {},
    sendCommand: async () => { throw new NotAvailableInBrowser('The Chromium debugger'); },
    on: () => {},
    removeAllListeners: () => {},
  };

  constructor(readonly owner: BrowserWindow | null) {
    super();
    this.setMaxListeners(100);
    contentsById.set(this.id, this);
  }

  /** @internal bind the browser tab that renders this window. */
  attach(tab: TabLink) {
    this.tab = tab;
    const queued = this.queue.splice(0);
    for (const [channel, args] of queued) tab.push(channel, args);
  }

  /** @internal the tab went away; messages queue until a tab binds again. */
  detach(tab: TabLink) {
    if (this.tab?.id === tab.id) this.tab = null;
  }

  get boundTab(): TabLink | null {
    return this.tab;
  }

  send(channel: string, ...args: unknown[]) {
    if (this.destroyed) throw new Error('Object has been destroyed');
    if (this.tab) this.tab.push(channel, args);
    else {
      this.queue.push([channel, args]);
      if (this.queue.length > 5000) this.queue.splice(0, this.queue.length - 5000);
    }
  }

  postMessage(channel: string, message: unknown) {
    this.send(channel, message);
  }

  isDestroyed() { return this.destroyed; }
  isCrashed() { return false; }
  isLoading() { return this.tab === null && this.url !== ''; }
  isLoadingMainFrame() { return this.isLoading(); }
  isWaitingForResponse() { return false; }
  getURL() { return this.url; }
  getTitle() { return this.title; }
  getOSProcessId() { return process.pid; }
  getProcessId() { return 1; }
  getType() { return 'window'; }
  isFocused() { return this.owner?.isFocused() ?? false; }
  isDevToolsOpened() { return false; }
  isDevToolsFocused() { return false; }
  openDevTools() {}
  closeDevTools() {}
  toggleDevTools() {}
  setZoomFactor(factor: number) { this.zoomFactor = factor; }
  getZoomFactor() { return this.zoomFactor; }
  setZoomLevel(_level: number) {}
  getZoomLevel() { return 0; }
  setVisualZoomLevelLimits() { return Promise.resolve(); }
  setWindowOpenHandler(_handler: unknown) {}
  setBackgroundThrottling(_allowed: boolean) {}
  setAudioMuted(_muted: boolean) {}
  setIgnoreMenuShortcuts(_ignore: boolean) {}
  focus() { this.owner?.focus(); }
  invalidate() {}
  reload() { this.tab?.command('reload', null); }
  reloadIgnoringCache() { this.reload(); }
  stop() {}
  undo() { this.tab?.command('edit', 'undo'); }
  redo() { this.tab?.command('edit', 'redo'); }
  cut() { this.tab?.command('edit', 'cut'); }
  copy() { this.tab?.command('edit', 'copy'); }
  paste() { this.tab?.command('edit', 'paste'); }
  selectAll() { this.tab?.command('edit', 'selectAll'); }
  insertText(_text: string) { return Promise.reject(new NotAvailableInBrowser('Inserting text from the host')); }
  executeJavaScript(_code: string) { return Promise.reject(new NotAvailableInBrowser('Running JavaScript in a window from the host')); }
  capturePage() { return Promise.reject(new NotAvailableInBrowser('Capturing a window from the host')); }
  printToPDF() { return Promise.reject(new NotAvailableInBrowser('Printing to PDF on the host')); }
  print() { this.tab?.command('print', null); }
  findInPage() { return 0; }
  stopFindInPage() {}
  sendInputEvent() { throw new NotAvailableInBrowser('Synthetic input events'); }
  beginFrameSubscription() { throw new NotAvailableInBrowser('Frame subscriptions'); }
  endFrameSubscription() {}
  downloadURL(url: string) { this.tab?.command('download', url); }

  async loadURL(url: string) {
    this.url = url;
    this.mainFrame.url = url;
    this.emit('did-start-loading');
    if (this.tab) setImmediate(() => this.finishLoad());
  }

  async loadFile(filePath: string, options?: { query?: Record<string, string>; hash?: string; search?: string }) {
    const query = options?.query ? `?${new URLSearchParams(options.query).toString()}` : options?.search ?? '';
    const hash = options?.hash ? `#${options.hash}` : '';
    return this.loadURL(`file://${filePath}${query}${hash}`);
  }

  /** @internal the tab finished booting the renderer. */
  finishLoad() {
    this.emit('dom-ready');
    this.emit('did-finish-load');
    this.emit('did-stop-loading');
    this.owner?.emit('ready-to-show');
  }

  /** @internal */
  setTitle(title: string) { this.title = title; }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emit('destroyed');
    contentsById.delete(this.id);
  }

  close() { this.owner?.close(); }
}

export class BrowserWindow extends EventEmitter {
  readonly id = nextWindowId++;
  readonly webContents: WebContents;
  private destroyed = false;
  private visible: boolean;
  private bounds: Bounds;
  private title: string;
  private minimized = false;
  private maximized = false;
  private fullScreen = false;
  private alwaysOnTop = false;
  private documentEdited = false;
  private representedFilename = '';
  private parent: BrowserWindow | null;
  private resizable: boolean;
  private closable = true;
  private background: string;
  private progress = -1;
  private opacity = 1;
  readonly options: Record<string, unknown>;

  constructor(options: Record<string, any> = {}) {
    super();
    this.setMaxListeners(100);
    this.options = options;
    this.webContents = new WebContents(this);
    const env = hostContext.browser;
    this.bounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width ?? env.width,
      height: options.height ?? env.height,
    };
    this.visible = options.show !== false;
    this.title = options.title ?? 'Alran';
    this.parent = options.parent ?? null;
    this.resizable = options.resizable !== false;
    this.background = options.backgroundColor ?? '#ffffff';
    windows.set(this.id, this);
    windowEvents.emit('created', this);
  }

  static getAllWindows(): BrowserWindow[] { return [...windows.values()].filter((w) => !w.destroyed); }
  static getFocusedWindow(): BrowserWindow | null {
    const w = focusedId === null ? undefined : windows.get(focusedId);
    return w && !w.destroyed ? w : null;
  }
  static fromWebContents(contents: { id: number } | null | undefined): BrowserWindow | null {
    if (!contents) return null;
    const c = contentsById.get(contents.id);
    return c?.owner && !c.owner.destroyed ? c.owner : null;
  }
  static fromId(id: number): BrowserWindow | null {
    const w = windows.get(id);
    return w && !w.destroyed ? w : null;
  }
  static fromBrowserView() { return null; }

  isDestroyed() { return this.destroyed; }
  isVisible() { return this.visible && !this.destroyed; }
  isFocused() { return focusedId === this.id; }
  isMinimized() { return this.minimized; }
  isMaximized() { return this.maximized; }
  isFullScreen() { return this.fullScreen; }
  isSimpleFullScreen() { return false; }
  isNormal() { return !this.minimized && !this.maximized && !this.fullScreen; }
  isAlwaysOnTop() { return this.alwaysOnTop; }
  isResizable() { return this.resizable; }
  isClosable() { return this.closable; }
  isModal() { return Boolean(this.options.modal); }
  isKiosk() { return false; }
  isDocumentEdited() { return this.documentEdited; }
  isMenuBarVisible() { return false; }
  isMenuBarAutoHide() { return true; }
  isEnabled() { return true; }
  isTabletMode() { return false; }

  show() { this.visible = true; this.emit('show'); this.focus(); }
  showInactive() { this.visible = true; this.emit('show'); }
  hide() {
    this.visible = false;
    this.emit('hide');
    // A hidden window has no tab; the tab moves on to the window now in front.
    this.webContents.boundTab?.command('window-hidden', { windowId: this.id });
  }
  focus() {
    if (focusedId !== this.id) {
      const previous = BrowserWindow.getFocusedWindow();
      focusedId = this.id;
      previous?.emit('blur');
      this.emit('focus');
      this.webContents.emit('focus');
    }
    this.webContents.boundTab?.command('focus', null);
  }
  blur() { if (focusedId === this.id) { focusedId = null; this.emit('blur'); } }
  /** @internal the tab reported a focus change. */
  setFocusedFromTab(focused: boolean) { if (focused) this.focus(); else this.blur(); }
  moveTop() {}
  minimize() { this.minimized = true; this.emit('minimize'); }
  restore() { this.minimized = false; this.emit('restore'); }
  maximize() { this.maximized = true; this.emit('maximize'); }
  unmaximize() { this.maximized = false; this.emit('unmaximize'); }
  setFullScreen(flag: boolean) { this.fullScreen = flag; this.emit(flag ? 'enter-full-screen' : 'leave-full-screen'); }
  setSimpleFullScreen(_flag: boolean) {}
  setKiosk(_flag: boolean) {}
  setAlwaysOnTop(flag: boolean) { this.alwaysOnTop = flag; }
  setResizable(flag: boolean) { this.resizable = flag; }
  setMovable(_flag: boolean) {}
  setMinimizable(_flag: boolean) {}
  setMaximizable(_flag: boolean) {}
  setClosable(flag: boolean) { this.closable = flag; }
  setFocusable(_flag: boolean) {}
  setSkipTaskbar(_flag: boolean) {}
  setHasShadow(_flag: boolean) {}
  setOpacity(opacity: number) { this.opacity = opacity; }
  getOpacity() { return this.opacity; }
  setEnabled(_flag: boolean) {}
  setVisibleOnAllWorkspaces(_flag: boolean) {}
  setIgnoreMouseEvents(_flag: boolean) {}
  setContentProtection(_flag: boolean) {}
  setMenu(_menu: unknown) {}
  removeMenu() {}
  setMenuBarVisibility(_visible: boolean) {}
  setAutoHideMenuBar(_hide: boolean) {}
  setIcon(_icon: unknown) {}
  setOverlayIcon() {}
  setThumbarButtons() { return false; }
  setTouchBar() {}
  setVibrancy() {}
  setBackgroundMaterial() {}
  setWindowButtonVisibility() {}
  setWindowButtonPosition() {}
  getWindowButtonPosition() { return null; }
  setTitleBarOverlay() {}
  setSheetOffset() {}
  setAspectRatio() {}
  setMinimumSize() {}
  setMaximumSize() {}
  getMinimumSize() { return [0, 0]; }
  getMaximumSize() { return [0, 0]; }
  flashFrame(_flag: boolean) { this.webContents.boundTab?.command('attention', null); }
  setProgressBar(progress: number) { this.progress = progress; }
  setBackgroundColor(color: string) { this.background = color; }
  getBackgroundColor() { return this.background; }
  setDocumentEdited(edited: boolean) { this.documentEdited = edited; }
  setRepresentedFilename(name: string) { this.representedFilename = name; }
  getRepresentedFilename() { return this.representedFilename; }
  setTitle(title: string) {
    this.title = title;
    this.webContents.setTitle(title);
    this.webContents.boundTab?.command('title', title);
  }
  getTitle() { return this.title; }
  getBounds(): Bounds { return { ...this.bounds }; }
  getContentBounds(): Bounds { return { ...this.bounds }; }
  getNormalBounds(): Bounds { return { ...this.bounds }; }
  setBounds(bounds: Partial<Bounds>) { this.bounds = { ...this.bounds, ...bounds }; this.emit('resize'); this.emit('move'); }
  setContentBounds(bounds: Partial<Bounds>) { this.setBounds(bounds); }
  getSize() { return [this.bounds.width, this.bounds.height]; }
  setSize(width: number, height: number) { this.setBounds({ width, height }); }
  getContentSize() { return this.getSize(); }
  setContentSize(width: number, height: number) { this.setSize(width, height); }
  getPosition() { return [this.bounds.x, this.bounds.y]; }
  setPosition(x: number, y: number) { this.setBounds({ x, y }); }
  center() {}
  /** @internal the tab's viewport changed. */
  setSizeFromTab(width: number, height: number) {
    this.bounds = { ...this.bounds, width, height };
    this.emit('resize');
    this.emit('resized');
  }
  getParentWindow() { return this.parent; }
  setParentWindow(parent: BrowserWindow | null) { this.parent = parent; }
  getChildWindows() { return BrowserWindow.getAllWindows().filter((w) => w.parent === this); }
  getNativeWindowHandle() { return Buffer.alloc(8); }
  getMediaSourceId() { return `window:${this.id}:0`; }
  addBrowserView() {}
  removeBrowserView() {}
  setBrowserView() {}
  getBrowserView() { return null; }
  getBrowserViews() { return []; }
  readonly contentView = {
    children: [] as unknown[],
    addChildView: (_view: unknown) => { throw new NotAvailableInBrowser('Embedded web views'); },
    removeChildView: (_view: unknown) => {},
  };
  capturePage() { return Promise.reject(new NotAvailableInBrowser('Capturing a window from the host')); }
  loadURL(url: string) { return this.webContents.loadURL(url); }
  loadFile(filePath: string, options?: Record<string, any>) { return this.webContents.loadFile(filePath, options); }
  reload() { this.webContents.reload(); }

  close() {
    if (this.destroyed) return;
    let prevented = false;
    const event = { preventDefault: () => { prevented = true; }, defaultPrevented: false, sender: this };
    this.emit('close', event);
    if (prevented) return;
    this.destroy();
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    const tab = this.webContents.boundTab;
    this.webContents.destroy();
    windows.delete(this.id);
    if (focusedId === this.id) focusedId = null;
    tab?.command('window-closed', { windowId: this.id });
    this.emit('closed');
    windowEvents.emit('closed', this);
  }
}

/** Host-internal window lifecycle notifications (window created / closed). */
export const windowEvents = new EventEmitter();

export const webContents = {
  getAllWebContents: () => [...contentsById.values()].filter((c) => !c.isDestroyed()),
  getFocusedWebContents: () => BrowserWindow.getFocusedWindow()?.webContents ?? null,
  fromId: (id: number) => contentsById.get(id) ?? null,
  fromFrame: () => null,
  fromDevToolsTargetId: () => null,
};

export class WebContentsView {
  constructor() { throw new NotAvailableInBrowser('Embedded web views'); }
}
export class BrowserView {
  constructor() { throw new NotAvailableInBrowser('Embedded web views'); }
}
