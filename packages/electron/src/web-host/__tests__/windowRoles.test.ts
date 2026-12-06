// @vitest-environment node
import { describe, expect, it } from 'vitest';

import { isLandingWindowUrl, isTabWindowUrl } from '../windowRoles';

const base = 'https://host.example/index.html';

describe('window roles for browser tabs', () => {
  it('lands a fresh tab only on a project window or the Project Manager', () => {
    expect(isLandingWindowUrl(`${base}?theme=dark`)).toBe(true);
    expect(isLandingWindowUrl(`${base}?mode=workspace&workspacePath=%2Fw`)).toBe(true);
    expect(isLandingWindowUrl(`${base}?mode=workspace-manager`)).toBe(true);
    expect(isLandingWindowUrl(`${base}?mode=usage-report`)).toBe(false);
    expect(isLandingWindowUrl(`${base}?theme=dark&mode=developer-dashboard#x`)).toBe(false);
  });

  it('keeps secondary windows renderable by the tab opened for them, but never helper pages or background windows', () => {
    expect(isTabWindowUrl(`${base}?mode=usage-report`)).toBe(true);
    expect(isTabWindowUrl(`${base}?mode=offscreen`)).toBe(false);
    expect(isTabWindowUrl('https://host.example/about.html')).toBe(false);
    expect(isTabWindowUrl('')).toBe(false);
    expect(isLandingWindowUrl(`${base}?mode=hidden`)).toBe(false);
  });
});
