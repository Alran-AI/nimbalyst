// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { panelsVisibleInMode } from '../panelVisibility';

const panels = [
  { id: 'com.alran.git.git-log', extensionId: 'com.alran.git' },
  { id: 'com.alran.run.runs', extensionId: 'com.alran.run' },
];
const manifests = [
  { id: 'com.alran.git' },
  { id: 'com.alran.run', requiresDeveloperMode: true },
];

describe('panelsVisibleInMode', () => {
  it('hides panels of requiresDeveloperMode extensions while Developer Mode is off', () => {
    expect(panelsVisibleInMode(panels, manifests, false).map((p) => p.id)).toEqual(['com.alran.git.git-log']);
  });

  it('shows every panel while Developer Mode is on', () => {
    expect(panelsVisibleInMode(panels, manifests, true)).toHaveLength(2);
  });
});
