// @vitest-environment node
/**
 * The Alran host instance forks the extension backend bootstrap for every built-in extension
 * backend. `PrivilegedExtensionHost` looks for it next to `instance.cjs`; if the host build emits it
 * under another name or into another directory, every backend (memory, run manager, crew, knowledge,
 * GitHub issues) fails to start in member instances.
 */
import path from 'path';
import { beforeAll, describe, expect, it } from 'vitest';
import { EXTENSION_BACKEND_BOOTSTRAP_FILE } from '../../main/extensions/extensionBackendBootstrapFile';

const electronRoot = path.resolve(__dirname, '../../..');

// The build configs are loaded at run time through a path, not a static import, so the package
// typecheck does not pull the Electron build config (checked by its own tooling) into the program.
let hostBackendConfig: any;
let HOST_OUT_DIR: string;
let hostConfig: any;
beforeAll(async () => {
  const backendModule = await import(path.join(electronRoot, 'vite.host-backend.config.ts'));
  hostBackendConfig = backendModule.default;
  HOST_OUT_DIR = backendModule.HOST_OUT_DIR;
  hostConfig = (await import(path.join(electronRoot, 'vite.host.config.ts'))).default;
});

describe('host extension backend bootstrap build', () => {
  it('emits the bootstrap as CommonJS under the name the extension host looks for, next to the instance bundle', () => {
    const build = hostBackendConfig.build;
    const output = build.rollupOptions.output;
    expect(output.entryFileNames).toBe(EXTENSION_BACKEND_BOOTSTRAP_FILE);
    expect(output.format).toBe('cjs');
    expect(build.rollupOptions.input.extensionBackendBootstrap).toBe(path.join(electronRoot, 'src/main/extensions/extensionBackendBootstrap.ts'));
    expect(build.outDir).toBe(HOST_OUT_DIR);
    expect(build.outDir).toBe(hostConfig.build.outDir);
    // The instance build empties the directory first; this build must not wipe the instance.
    expect(build.emptyOutDir).toBe(false);
  });

  it('keeps the bootstrap dynamic import of the extension entry and leaves Node built-ins external', () => {
    const { external, output } = hostBackendConfig.build.rollupOptions;
    expect(output.inlineDynamicImports).toBe(true);
    expect(external('node:fs')).toBe(true);
    expect(external('worker_threads')).toBe(true);
    expect(external('zod')).toBe(false);
  });

  it('runs the bootstrap build after the instance build', () => {
    const plugin = hostConfig.plugins.find((p: any) => p?.name === 'alran-host-backend-bootstrap');
    expect(typeof plugin?.closeBundle).toBe('function');
  });
});
