/**
 * End-to-end smoke against a local Ottili Platform (see scripts/local-platform.mjs).
 *
 *   ALRAN_PLATFORM_DIR=<ottili-platform checkout> OTTILI_PG_ADMIN_URL=<disposable postgres> \
 *   pnpm --filter @alran/web run smoke
 *
 * Needs the built app (`pnpm --filter @alran/web build`) and Playwright's Chromium.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  test: {
    root: here,
    include: ['*.e2e.ts'],
    environment: 'node',
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
