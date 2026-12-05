/**
 * Browser build of the Alran renderer.
 *
 * The renderer, its HTML shell and the real preload (`src/preload/index.ts`) are built unchanged
 * from the Electron renderer config. Two things differ:
 *   - `electron` resolves to `src/web/electronBridge.ts`, so the preload's `ipcRenderer` talks to
 *     the member's own Alran host instance over a WebSocket instead of Electron IPC;
 *   - the HTML shell boots `src/web/boot.ts`, which connects to that host, installs the preload,
 *     then loads `src/renderer/index.tsx`.
 */
import { resolve } from 'path';
import { defineConfig, type Plugin, type UserConfig } from 'vite';
import electronConfig from './electron.vite.config';

const base = (electronConfig as { renderer: UserConfig }).renderer;
const webDir = resolve(__dirname, 'src/web');

function bootInsteadOfRendererEntry(): Plugin {
  return {
    name: 'alran-web-boot-entry',
    enforce: 'pre',
    transformIndexHtml: {
      // Must run before Vite bundles the page's module scripts.
      order: 'pre',
      handler(html) {
      const entry = '<script type="module" src="./index.tsx"></script>';
      if (html.includes('web/boot.ts') || !html.includes('index.tsx')) {
        if (/src="[^"]*index\.tsx"/.test(html)) throw new Error('renderer index.html loads index.tsx alongside the web boot');
        return html;
      }
      if (!html.includes(entry)) throw new Error('renderer index.html no longer has the ./index.tsx entry the web boot replaces');
      return html.replace(entry, '<script type="module" src="../web/boot.ts"></script>');
      },
    },
  };
}

const aliases = Array.isArray(base.resolve?.alias) ? base.resolve!.alias : [];

export default defineConfig({
  ...base,
  root: resolve(__dirname, 'src/renderer'),
  base: '/',
  envDir: __dirname,
  define: {
    ...base.define,
    'process.env.ALRAN_WEB': JSON.stringify('true'),
    'process.env.PLAYWRIGHT': JSON.stringify(''),
    'process.env.ALRAN_USER_DATA_DIR': JSON.stringify(''),
  },
  plugins: [bootInsteadOfRendererEntry(), ...(base.plugins ?? [])],
  resolve: {
    ...base.resolve,
    alias: [{ find: /^electron$/, replacement: resolve(webDir, 'electronBridge.ts') }, ...aliases],
  },
  server: {
    ...base.server,
    port: Number(process.env.VITE_PORT ?? 5280),
    fs: { ...base.server?.fs, allow: [...(base.server?.fs?.allow ?? []), webDir] },
  },
  build: {
    ...base.build,
    outDir: resolve(__dirname, 'out/web'),
    emptyOutDir: true,
    rollupOptions: {
      ...base.build?.rollupOptions,
      input: { index: resolve(__dirname, 'src/renderer/index.html') },
    },
  },
});
