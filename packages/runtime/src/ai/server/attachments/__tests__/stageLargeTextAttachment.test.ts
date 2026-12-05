import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';
import { AttachmentProcessor } from '../AttachmentProcessor';
import { stagedAttachmentRegistry } from '../stagedAttachmentRegistry';

const fixtures: string[] = [];

afterEach(async () => {
  stagedAttachmentRegistry.resetForTests();
  await Promise.all(fixtures.splice(0).map((fixture) => fs.rm(fixture, { recursive: true, force: true })));
});

describe('shared large-text attachment staging', () => {
  it('stages a large text attachment under the session-scoped root with the shared filename shape', async () => {
    const fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'large-attachment-'));
    fixtures.push(fixture);
    const stagingRoot = path.join(fixture, 'staging');
    const sourcePath = path.join(fixture, 'source.txt');
    const content = 'x'.repeat(11_000);
    await fs.writeFile(sourcePath, content, 'utf-8');

    const [processed] = await new AttachmentProcessor({
      stagingRoot,
      stagingMode: 'workspace',
      sessionId: 'session-a',
    }).processAttachments([{
      id: 'attachment-a',
      filename: 'source.txt',
      filepath: sourcePath,
      mimeType: 'text/plain',
      size: content.length,
      type: 'document',
    }], { largeTextThreshold: 10_000 });

    const stagedPath = processed.tmpPath!;
    expect(path.dirname(stagedPath)).toBe(path.join(stagingRoot, 'large', 'session-a'));
    expect(path.basename(stagedPath)).toMatch(/^alran-attachment-\d+-[a-f0-9]{16}-source\.txt$/);
    await expect(fs.readFile(stagedPath, 'utf-8')).resolves.toBe(content);
    expect(stagedAttachmentRegistry.find('session-a', stagedPath)).toMatchObject({ mode: 'workspace' });
  });
});
