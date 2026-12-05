/**
 * The name a window shows for a project folder. A Platform project's working copy is named by its project id
 * (`<home>/projects/proj_...`), which means nothing to a member; opening it records the project's name next to the
 * sync state, and windows show that name. Any other folder shows its folder name.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';

const STATE_DIR = '.alran-sync';
const INFO_FILE = 'project.json';

export function recordProjectName(workingCopy: string, projectId: string, name: string): void {
  const dir = path.join(workingCopy, STATE_DIR);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, INFO_FILE);
  const temp = `${target}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify({ project_id: projectId, name }));
  renameSync(temp, target);
}

export function projectDisplayName(workspacePath: string): string {
  const folder = path.basename(workspacePath) || workspacePath;
  try {
    const info = JSON.parse(readFileSync(path.join(workspacePath, STATE_DIR, INFO_FILE), 'utf8')) as { project_id?: unknown; name?: unknown };
    if (info.project_id === folder && typeof info.name === 'string' && info.name.trim()) return info.name.trim();
  } catch {
    // No record: not a Platform project, or not opened through the Platform yet.
  }
  return folder;
}
