/**
 * Build of the extension backend bootstrap for the Alran host instance. The privileged extension
 * host forks this file for every built-in extension backend (memory engine, crew runtime,
 * knowledge curator, run manager, GitHub issues importer) and looks for it next to the instance
 * bundle. It has to be its own bundle because the instance build inlines all dynamic imports
 * into one file. `vite.host.config.ts` runs this build after its own.
 */
import { resolve } from 'path';
import { builtinModules } from 'module';
import { writeFileSync } from 'fs';
import { defineConfig, type UserConfig } from 'vite';
import electronConfig from './electron.vite.config';
import { EXTENSION_BACKEND_BOOTSTRAP_FILE } from './src/main/extensions/extensionBackendBootstrapFile';

const main = (electronConfig as { main: UserConfig }).main;
const aliases = Array.isArray(main.resolve?.alias) ? main.resolve!.alias : [];

export const HOST_OUT_DIR = resolve(__dirname, 'out/web-host');

export default defineConfig({
  define: main.define,
  resolve: {
    ...main.resolve,
    alias: aliases,
    conditions: ['node', 'import', 'module', 'default'],
    mainFields: ['module', 'jsnext:main', 'jsnext', 'main'],
  },
  ssr: { noExternal: true },
  plugins: [
    {
      name: 'alran-host-backend-commonjs',
      // The repository root is an ES module package; this keeps the `.js` bundle CommonJS.
      writeBundle() {
        writeFileSync(resolve(HOST_OUT_DIR, 'package.json'), `${JSON.stringify({ type: 'commonjs' })}\n`);
      },
    },
  ],
  build: {
    ssr: true,
    target: 'node22',
    outDir: HOST_OUT_DIR,
    emptyOutDir: false,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      input: { extensionBackendBootstrap: resolve(__dirname, 'src/main/extensions/extensionBackendBootstrap.ts') },
      external: (id: string) => id.startsWith('node:') || builtinModules.includes(id),
      output: { format: 'cjs', entryFileNames: EXTENSION_BACKEND_BOOTSTRAP_FILE, inlineDynamicImports: true },
    },
  },
});
