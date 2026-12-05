/**
 * Browser entry of the Alran renderer: connect to the member's Alran host instance, take over the
 * window the main process created for this tab, run the real preload against it, then start the
 * real renderer (`src/renderer/index.tsx`).
 *
 * The host URL is same-origin: the web host authenticates the Platform session cookie on the
 * WebSocket upgrade and routes it to that member's own instance.
 */
import { connectHost, onHostState, reportEnvironment, reportLoaded } from './electronBridge';

const WINDOW_KEY = 'alran-host-window';

function fatal(title: string, detail: string) {
  document.body.replaceChildren();
  const box = document.createElement('div');
  box.className = 'alran-web-fatal';
  box.style.cssText = 'font: 14px system-ui, sans-serif; max-width: 560px; margin: 15vh auto; padding: 24px; line-height: 1.5;';
  const h = document.createElement('h1');
  h.style.cssText = 'font-size: 18px; margin: 0 0 8px;';
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = detail;
  box.append(h, p);
  document.body.append(box);
}

async function start() {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const dark = window.matchMedia('(prefers-color-scheme: dark)');
  const hello = new URLSearchParams({
    prefersDark: dark.matches ? '1' : '0',
    width: String(window.innerWidth),
    height: String(window.innerHeight),
    dpr: String(window.devicePixelRatio || 1),
    locale: navigator.language || 'en-US',
  });
  // A tab opened for a given window (`?alran-window=<id>`, see offerWindow) renders that window.
  const requested = new URL(location.href).searchParams.get('alran-window');
  if (requested && /^\d+$/.test(requested)) {
    sessionStorage.setItem(WINDOW_KEY, requested);
    const clean = new URL(location.href);
    clean.searchParams.delete('alran-window');
    history.replaceState(null, '', clean.toString());
  }
  const previous = sessionStorage.getItem(WINDOW_KEY);
  if (previous) hello.set('window', previous);

  let boot;
  try {
    boot = await connectHost(`${scheme}//${location.host}/alran-host/ws?${hello.toString()}`);
  } catch (error) {
    if (/unauthenticated/.test(String(error))) {
      location.assign(`/alran-host/login?return_to=${encodeURIComponent(location.pathname)}`);
      return;
    }
    fatal('Alran could not start', error instanceof Error ? error.message : String(error));
    return;
  }

  // The renderer reads its window's parameters (workspace, mode) from the URL the main process
  // loaded, exactly as in Electron.
  sessionStorage.setItem(WINDOW_KEY, String(boot.window.id));
  try {
    const loaded = new URL(boot.window.url);
    history.replaceState(null, '', `${location.pathname}${loaded.search}${loaded.hash}`);
  } catch {
    /* the main process has not loaded a URL into this window */
  }
  (window as unknown as { ALRAN_WEB_CAPABILITIES: Record<string, boolean> }).ALRAN_WEB_CAPABILITIES = Object.freeze({ ...boot.capabilities });

  onHostState((state, detail) => {
    if (state === 'closed') document.documentElement.setAttribute('data-alran-host', `closed: ${detail ?? ''}`);
  });
  window.addEventListener('focus', () => reportEnvironment({ focused: true }));
  window.addEventListener('blur', () => reportEnvironment({ focused: false }));
  window.addEventListener('resize', () => reportEnvironment({ width: window.innerWidth, height: window.innerHeight }));
  dark.addEventListener('change', (e) => reportEnvironment({ prefersDark: e.matches }));
  let lastActivity = 0;
  const activity = () => {
    const now = Date.now();
    if (now - lastActivity > 30_000) {
      lastActivity = now;
      reportEnvironment({ active: true });
    }
  };
  window.addEventListener('pointerdown', activity, { passive: true });
  window.addEventListener('keydown', activity, { passive: true });

  await import('../preload/index.ts');
  await import('../renderer/index.tsx');
  reportLoaded();
  if (document.hasFocus()) reportEnvironment({ focused: true });
}

void start();
