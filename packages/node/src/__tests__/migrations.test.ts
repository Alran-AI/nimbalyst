// @vitest-environment node
/**
 * The headless node derives its migration list from the schema directory's
 * filenames. The SQLite schema now ships colocated with this package
 * (`src/db/schemas`) — the node is its owner, so the directory itself is the
 * authoritative source the derivation must match: no `.sql` file may be
 * skipped and no version may be invented.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { deriveMigrations, resolveSchemaDir } from '../db/migrations.js';

describe('derived migration list', () => {
  it('matches every schema file exactly', () => {
    const schemaDir = resolveSchemaDir();

    const derived = deriveMigrations(schemaDir).map((m) => ({
      version: m.version,
      name: m.name,
      file: path.basename(m.sqlFile),
    }));

    const authoritative = fs
      .readdirSync(schemaDir)
      .filter((name) => name.endsWith('.sql'))
      .sort()
      .map((file) => {
        const match = /^(\d+)_([^_].*)\.sql$/.exec(file);
        return {
          version: Number(match![1]),
          name: match![2],
          file,
        };
      });

    expect(derived).toEqual(authoritative);
  });

  it('resolves the schema directory this package ships', () => {
    expect(resolveSchemaDir()).toMatch(/packages[/\\]node[/\\]src[/\\]db[/\\]schemas$/);
  });
});
