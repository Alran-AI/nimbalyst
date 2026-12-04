#!/usr/bin/env node
/**
 * Thin stdio MCP launcher for the memory engine.
 *
 * Configuration is supplied explicitly at launch (env or a JSON config file) —
 * the engine NEVER reads an API key from the ambient environment as an implicit
 * app credential. The host (or a standalone user) passes the key in deliberately.
 *
 * Env:
 *   ALRAN_MEMORY_ROOT          index/resolve root (default: cwd)
 *   ALRAN_MEMORY_DB            shadow-index path (default: <root>/.alran-memory/index.db)
 *   ALRAN_MEMORY_FACTS_DIR     facts dir, relative (default: alran-local/voice-memory)
 *   ALRAN_MEMORY_CONFIG        path to a JSON config file (overrides sources/factsDir/chunk)
 *   ALRAN_MEMORY_EMBEDDER      "sparse" | "openai" | "local" (default: sparse)
 *   ALRAN_MEMORY_OPENAI_KEY    explicit value for the openai embedder
 *   ALRAN_MEMORY_OPENAI_MODEL  default: text-embedding-3-small
 *   ALRAN_MEMORY_OPENAI_DIMS   default: 1536
 *   ALRAN_MEMORY_OPENAI_BASEURL  optional OpenAI-compatible base URL
 *   ALRAN_MEMORY_LOCAL_MODEL   default: Xenova/bge-small-en-v1.5
 *   ALRAN_BETTER_SQLITE3_NATIVE  optional native-binding path (ABI portability)
 */
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { MemoryEngine } from './engine.js';
import { createEmbedder, type EmbedderConfig } from './embedders/factory.js';
import { createMcpServer } from './mcp/server.js';
import { defaultSources } from './sources.js';
import type { EngineConfig } from './types.js';

const log = (msg: string) => process.stderr.write(`[memory-engine] ${msg}\n`);

function buildConfig(): EngineConfig {
  const root = path.resolve(process.env.ALRAN_MEMORY_ROOT || process.cwd());
  const factsDir = process.env.ALRAN_MEMORY_FACTS_DIR || 'alran-local/voice-memory';
  const dbPath = path.resolve(
    process.env.ALRAN_MEMORY_DB || path.join(root, '.alran-memory', 'index.db')
  );
  mkdirSync(path.dirname(dbPath), { recursive: true });

  let sources = defaultSources(factsDir, root);
  let chunk: EngineConfig['chunk'];
  const configFile = process.env.ALRAN_MEMORY_CONFIG;
  if (configFile) {
    try {
      const parsed = JSON.parse(readFileSync(configFile, 'utf8')) as Partial<EngineConfig>;
      if (parsed.sources) sources = parsed.sources;
      if (parsed.chunk) chunk = parsed.chunk;
    } catch (err) {
      log(`failed to read config file ${configFile}: ${(err as Error).message}`);
    }
  }

  return {
    root,
    dbPath,
    factsDir,
    sources,
    chunk,
    nativeBinding: process.env.ALRAN_BETTER_SQLITE3_NATIVE || undefined,
  };
}

function buildEmbedderConfig(): EmbedderConfig {
  // Keyword-only is the default, but an explicitly-set provider key is itself a
  // configuration choice: honour it rather than silently serving keyword-only.
  const defaultKind = process.env.ALRAN_MEMORY_OPENAI_KEY ? 'openai' : 'sparse';
  const kind = (process.env.ALRAN_MEMORY_EMBEDDER || defaultKind).toLowerCase();
  if (kind === 'sparse') {
    return { kind: 'sparse' };
  }
  if (kind === 'local') {
    return { kind: 'local', model: process.env.ALRAN_MEMORY_LOCAL_MODEL };
  }
  if (kind === 'openai') {
    const apiKey = process.env.ALRAN_MEMORY_OPENAI_KEY;
    const baseUrl = process.env.ALRAN_MEMORY_OPENAI_BASEURL;
    if (!apiKey || !baseUrl) {
      log('optional semantic matching is unavailable; using local keyword retrieval');
      return { kind: 'sparse' };
    }
    return {
      kind: 'openai',
      apiKey,
      model: process.env.ALRAN_MEMORY_OPENAI_MODEL,
      dims: process.env.ALRAN_MEMORY_OPENAI_DIMS
        ? Number(process.env.ALRAN_MEMORY_OPENAI_DIMS)
        : undefined,
      baseUrl,
    };
  }
  throw new Error(`Unknown embedder kind: ${kind}`);
}

async function main(): Promise<void> {
  const config = buildConfig();
  const embedderConfig = buildEmbedderConfig();
  log(`root=${config.root} db=${config.dbPath} embedder=${embedderConfig.kind}`);

  const embedder = await createEmbedder(embedderConfig);
  const engine = MemoryEngine.create(config, embedder);

  // Connect first so the server is responsive immediately; serve partial/empty
  // results until the initial index completes.
  const server = createMcpServer(engine);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  log('connected (stdio)');

  // Background initial index + live watch.
  void (async () => {
    try {
      const status = engine.status();
      if (status.embedderChanged) log('embedder changed — full re-index');
      const result = await engine.indexAll((p) => {
        if (p.phase === 'index' && p.done % 100 === 0) log(`indexing ${p.done}/${p.total}`);
      });
      log(`indexed ${result.indexed} chunk(s) across ${result.files} file(s)`);
      engine.startWatching();
      log('watching for changes');
    } catch (err) {
      log(`initial index failed: ${(err as Error).message}`);
    }
  })();

  const shutdown = async () => {
    log('shutting down');
    await engine.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  log(`fatal: ${(err as Error).message}`);
  process.exit(1);
});
