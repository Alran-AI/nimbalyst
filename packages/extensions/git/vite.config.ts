import react from '@vitejs/plugin-react';
import { createExtensionConfig, mergeExtensionConfig } from '@alran/extension-sdk/vite';

const baseConfig = createExtensionConfig({
  entry: './src/index.tsx',
  plugins: [
    react({
      jsxRuntime: 'automatic',
      jsxImportSource: 'react',
    }),
  ],
  sourcemap: false,
});

export default mergeExtensionConfig(baseConfig, {});
