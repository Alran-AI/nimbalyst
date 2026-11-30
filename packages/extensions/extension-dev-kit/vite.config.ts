import { defineConfig } from 'vite';
import { createExtensionConfig } from '@alran/extension-sdk/vite';

export default defineConfig(createExtensionConfig({
  entry: './src/index.ts',
}));
