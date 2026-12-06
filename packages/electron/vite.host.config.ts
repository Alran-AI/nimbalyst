/**
 * Build of the Alran host instance: the real main process (`src/main/bootstrap.ts`, entered
 * through `src/web-host/instance.ts`) for Node, with `electron` resolved to the replacement in
 * `src/web-host/electron`. Same aliases and transforms as the Electron main build.
 */
import { resolve } from 'path';
import { builtinModules } from 'module';
import { copyFileSync } from 'fs';
import { defineConfig, type UserConfig } from 'vite';
import electronConfig from './electron.vite.config';

const main = (electronConfig as { main: UserConfig }).main;
const aliases = Array.isArray(main.resolve?.alias) ? main.resolve!.alias : [];
const externals = new Set(['node-pty', 'bufferutil', 'utf-8-validate', 'better-sqlite3', '@electric-sql/pglite', 'onnxruntime-node', 'sharp', '@vscode/ripgrep', 'fsevents', '@react-email/render']);

export default defineConfig({
  ...main,
  define: { ...main.define, 'process.env.ALRAN_WEB_HOST': JSON.stringify('true') },
  // The graph guard and the main-chunk policies are Electron packaging rules; keep the transforms.
  plugins: [
    ...(main.plugins ?? []).filter((p: any) => p && !['guard-main-bundle-graph'].includes(p.name)),
    {
      name: 'alran-host-parent-port',
      writeBundle(options: { dir?: string }) {
        copyFileSync(resolve(__dirname, 'src/web-host/electron/utilityParentPort.cjs'), resolve(options.dir ?? resolve(__dirname, 'out/web-host'), 'utilityParentPort.cjs'));
      },
    },
    {
      name: 'alran-host-backend-bootstrap',
      // Extension backends fork this second bundle; see vite.host-backend.config.ts.
      async closeBundle() {
        const { build } = await import('vite');
        await build({ configFile: resolve(__dirname, 'vite.host-backend.config.ts'), logLevel: 'warn' });
      },
    },
  ],
  resolve: {
    ...main.resolve,
    alias: [{ find: /^electron$/, replacement: resolve(__dirname, 'src/web-host/electron/index.ts') }, ...aliases],
    conditions: ['node', 'import', 'module', 'default'],
    mainFields: ['module', 'jsnext:main', 'jsnext', 'main'],
  },
  ssr: { noExternal: true, external: [...externals] },
  build: {
    ...main.build,
    ssr: true,
    target: 'node22',
    outDir: resolve(__dirname, 'out/web-host'),
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      input: { instance: resolve(__dirname, 'src/web-host/instance.ts') },
      external: (id: string) => externals.has(id) || [...externals].some((e) => id.startsWith(`${e}/`)) || id.startsWith('node:') || builtinModules.includes(id),
      output: { format: 'cjs', entryFileNames: '[name].cjs', chunkFileNames: 'chunks/[name]-[hash].cjs', inlineDynamicImports: true },
    },
  },
});
