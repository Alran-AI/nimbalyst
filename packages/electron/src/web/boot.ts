/**
 * Browser entry of the Alran renderer: connect to the member's Alran host instance, run the real
 * preload against it, then start the real renderer (`src/renderer/index.tsx`).
 *
 * The host URL is same-origin: the web host authenticates the Platform session cookie on the
 * WebSocket upgrade and routes it to that member's own instance.
 */
import { connectHost, onHostState } from './electronBridge';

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
  try {
    await connectHost(`${scheme}//${location.host}/alran-host/ws`);
  } catch (error) {
    if (/unauthenticated|4401/.test(String(error))) {
      location.assign(`/alran-host/login?return_to=${encodeURIComponent(location.pathname + location.search)}`);
      return;
    }
    fatal('Alran could not start', error instanceof Error ? error.message : String(error));
    return;
  }
  onHostState((state, detail) => {
    if (state === 'closed') document.documentElement.setAttribute('data-alran-host', `closed: ${detail ?? ''}`);
  });
  await import('../preload/index.ts');
  await import('../renderer/index.tsx');
}

void start();
