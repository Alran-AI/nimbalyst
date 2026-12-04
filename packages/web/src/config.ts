/**
 * The one place Alran learns where the Ottili Platform is.
 *
 * Resolution order (first hit wins):
 *   1. `window.__ALRAN_CONFIG__.platformUrl`, written by the deployment into `/config.js`
 *      (a static file next to index.html, so one build serves every environment);
 *   2. `ALRAN_PLATFORM_URL` at build time (exposed by vite.config.ts as `import.meta.env.ALRAN_PLATFORM_URL`);
 *   3. the page's own origin, which is the right answer when Alran is served behind the
 *      Platform's reverse proxy or by the Vite dev server's proxy.
 *
 * There is deliberately no other host in this package: every request, stream and socket is built
 * from `platformUrl`.
 */
export interface AlranConfig {
  /** https://platform.example (no trailing slash, no path). */
  platformUrl: string;
  /** wss:// form of `platformUrl`. */
  platformWsUrl: string;
  /** Agent template for new sessions. */
  defaultTemplateId: string;
}

declare global {
  interface Window {
    __ALRAN_CONFIG__?: Partial<{ platformUrl: string; defaultTemplateId: string }>;
  }
}

export function normalizePlatformUrl(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`ALRAN_PLATFORM_URL must be http(s), got ${url.protocol}`);
  }
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

export function toWebSocketUrl(httpUrl: string): string {
  return httpUrl.replace(/^http(s?):/, (_m, s: string) => `ws${s}:`);
}

export function resolveConfig(input: {
  injected?: Window['__ALRAN_CONFIG__'];
  buildTime?: string;
  origin: string;
}): AlranConfig {
  const raw = input.injected?.platformUrl || input.buildTime || input.origin;
  const platformUrl = normalizePlatformUrl(raw);
  return {
    platformUrl,
    platformWsUrl: toWebSocketUrl(platformUrl),
    defaultTemplateId: input.injected?.defaultTemplateId || 'alran.coding',
  };
}

let cached: AlranConfig | null = null;

export function getConfig(): AlranConfig {
  if (!cached) {
    cached = resolveConfig({
      injected: typeof window !== 'undefined' ? window.__ALRAN_CONFIG__ : undefined,
      buildTime: import.meta.env.ALRAN_PLATFORM_URL as string | undefined,
      origin: typeof location !== 'undefined' ? location.origin : 'http://localhost',
    });
  }
  return cached;
}
