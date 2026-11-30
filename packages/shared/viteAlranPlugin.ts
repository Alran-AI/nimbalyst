/**
 * Vite plugin for Alran monorepo
 * Based on Lexical's approach but simplified
 */
import { defineConfig, mergeConfig, type Plugin } from 'vite';
import { resolve } from 'path';

export default function viteAlranPlugin(): Plugin {
  return {
    name: 'vite-alran-plugin',
    enforce: 'pre',
    config(config, env) {
      const isDevMode = env.mode !== 'production';

      return mergeConfig(
        defineConfig({
          resolve: {
            alias: [
              {
                find: '@alran/runtime',
                replacement: isDevMode
                  ? resolve(__dirname, '../runtime/src/index.ts')
                  : resolve(__dirname, '../runtime/dist/index.js')
              },
              {
                find: /^@alran\/runtime\//,
                replacement: isDevMode
                  ? resolve(__dirname, '../runtime/src') + '/'
                  : resolve(__dirname, '../runtime/dist') + '/'
              }
            ]
          }
        }),
        config
      );
    }
  };
}
