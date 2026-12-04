/**
 * Alran web app. Built against the prebuilt `@alran/collab-bundle` (the same artifact the wiki
 * browser app uses) for the collaborative document editor; React, Lexical and Yjs are supplied
 * once here (`dedupe`).
 *
 * Dev: `pnpm --filter @alran/web dev` proxies `/auth`, `/config.js` and `/v2` (incl. the collab
 * WebSocket) to the Alran web host (server/server.mjs) at ALRAN_WEB_HOST_URL, which holds the
 * Platform session and forwards to ALRAN_PLATFORM_URL.
 */
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import autoprefixer from 'autoprefixer';
import tailwindcss from 'tailwindcss';
import { defineConfig } from 'vite';

const here = path.dirname(fileURLToPath(import.meta.url));
const runtimeSource = path.resolve(here, '../runtime/src');
const collabBundleDist = path.resolve(here, '../collab-bundle/dist');
const webHost = process.env.ALRAN_WEB_HOST_URL ?? 'http://127.0.0.1:8080';

const hostSingletons = ['react', 'react-dom', 'lexical', '@lexical/react', '@lexical/yjs', 'y-protocols', 'yjs'];

function collabBundleContent(): string[] {
  let report: { chunks: Array<{ fileName: string; modules: Array<string | null> }> };
  try {
    report = JSON.parse(readFileSync(path.join(collabBundleDist, 'bundle-report.json'), 'utf8'));
  } catch {
    throw new Error(`No ${collabBundleDist}/bundle-report.json. Build @alran/collab-bundle first: pnpm --filter @alran/collab-bundle run build`);
  }
  return report.chunks
    .filter((chunk) => chunk.modules.some((id) => id?.startsWith('/packages/runtime/src/') || id?.startsWith('/packages/collab-client/src/') || id?.startsWith('/packages/collab-bundle/src/')))
    .map((chunk) => path.join(collabBundleDist, chunk.fileName));
}

const tokens = (prefix: string, names: string[]) => Object.fromEntries(names.map((n) => [n === 'DEFAULT' ? 'DEFAULT' : n, `var(--nim-${prefix}${n === 'DEFAULT' ? '' : `-${n}`})`]));

const tailwindConfig = {
  future: { hoverOnlyWhenSupported: true },
  content: [path.join(here, 'index.html'), path.join(here, 'src/**/*.{ts,tsx}'), ...collabBundleContent()],
  darkMode: ['variant', '&:is(.dark-theme *, [data-theme="dark"] *)'] as ['variant', string],
  theme: {
    extend: {
      colors: {
        nim: tokens('bg', ['DEFAULT', 'secondary', 'tertiary', 'hover', 'selected', 'active']),
        'nim-text': tokens('text', ['DEFAULT', 'muted', 'faint', 'disabled']),
        'nim-border': { DEFAULT: 'var(--nim-border)', focus: 'var(--nim-border-focus)' },
        'nim-primary': { DEFAULT: 'var(--nim-primary)', hover: 'var(--nim-primary-hover)' },
        'nim-success': 'var(--nim-success)',
        'nim-warning': 'var(--nim-warning)',
        'nim-error': 'var(--nim-error)',
        'nim-info': 'var(--nim-info)',
      },
      backgroundColor: {
        nim: 'var(--nim-bg)',
        'nim-secondary': 'var(--nim-bg-secondary)',
        'nim-tertiary': 'var(--nim-bg-tertiary)',
        'nim-hover': 'var(--nim-bg-hover)',
        'nim-selected': 'var(--nim-bg-selected)',
        'nim-active': 'var(--nim-bg-active)',
        'nim-primary': 'var(--nim-primary)',
        'nim-primary-hover': 'var(--nim-primary-hover)',
      },
      textColor: {
        nim: 'var(--nim-text)',
        'nim-muted': 'var(--nim-text-muted)',
        'nim-faint': 'var(--nim-text-faint)',
        'nim-disabled': 'var(--nim-text-disabled)',
        'nim-link': 'var(--nim-link)',
        'nim-primary': 'var(--nim-primary)',
        'nim-on-primary': 'var(--nim-on-primary)',
        'nim-success': 'var(--nim-success)',
        'nim-warning': 'var(--nim-warning)',
        'nim-error': 'var(--nim-error)',
      },
      borderColor: { nim: 'var(--nim-border)', 'nim-focus': 'var(--nim-border-focus)', 'nim-primary': 'var(--nim-primary)' },
    },
  },
};

export default defineConfig({
  root: here,
  base: '/',
  plugins: [react()],
  // The single backend setting, readable at build time as import.meta.env.ALRAN_PLATFORM_URL.
  envPrefix: ['ALRAN_PLATFORM_URL'],
  resolve: {
    dedupe: hostSingletons,
    alias: [{ find: /^@alran\/runtime-source\//, replacement: `${runtimeSource}/` }],
  },
  server: {
    fs: { allow: [here, runtimeSource, collabBundleDist] },
    proxy: {
      '/auth': { target: webHost, changeOrigin: false },
      '/config.js': { target: webHost, changeOrigin: false },
      '/v2': { target: webHost, changeOrigin: false, ws: true },
    },
  },
  optimizeDeps: { exclude: ['@alran/collab-bundle'] },
  css: { postcss: { plugins: [tailwindcss(tailwindConfig), autoprefixer()] } },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
    chunkSizeWarningLimit: 6000,
  },
});
