// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { projectDisplayName, recordProjectName } from '../projectDisplayName';

let home: string;
beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'alran-name-')); });
afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

describe('projectDisplayName', () => {
  it('shows the recorded Platform project name for its working copy', async () => {
    const workingCopy = path.join(home, 'projects', 'proj_ZR7BA4HR8N33EJARRKXX');
    expect(projectDisplayName(workingCopy)).toBe('proj_ZR7BA4HR8N33EJARRKXX');
    recordProjectName(workingCopy, 'proj_ZR7BA4HR8N33EJARRKXX', 'Website');
    expect(projectDisplayName(workingCopy)).toBe('Website');
    recordProjectName(workingCopy, 'proj_ZR7BA4HR8N33EJARRKXX', 'Website relaunch');
    expect(projectDisplayName(workingCopy)).toBe('Website relaunch');
  });

  it('ignores a record that belongs to another project, as in a copied folder', async () => {
    const copy = path.join(home, 'projects', 'copy-of-website');
    recordProjectName(copy, 'proj_ZR7BA4HR8N33EJARRKXX', 'Website');
    expect(projectDisplayName(copy)).toBe('copy-of-website');
  });
});
