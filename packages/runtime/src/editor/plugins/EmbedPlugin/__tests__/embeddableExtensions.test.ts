// @vitest-environment node
import { afterEach, describe, expect, it } from 'vitest';

import {
  isEmbeddableUrl,
  setEmbeddableExtensions,
} from '../embeddableExtensions';

afterEach(() => {
  setEmbeddableExtensions([]);
});

describe('isEmbeddableUrl', () => {
  it('accepts a collaborative document reference only with a registered embedType hint', () => {
    setEmbeddableExtensions(['.mockup.html', '.calc.md']);

    expect(
      isEmbeddableUrl(
        'alran://doc/mockup-1?orgId=team-1',
        '.mockup.html',
      ),
    ).toBe(true);
    expect(
      isEmbeddableUrl('alran://doc/mockup-1?orgId=team-1'),
    ).toBe(false);
    expect(
      isEmbeddableUrl(
        'alran://doc/mockup-1?orgId=team-1',
        '.md',
      ),
    ).toBe(false);
    expect(
      isEmbeddableUrl('https://example.com/file.mockup.html', '.mockup.html'),
    ).toBe(false);
  });

  it('embeds a Personal page link like a shared one: only with a registered embedType hint', () => {
    setEmbeddableExtensions(['.excalidraw']);
    const personal = 'https://console.alran.dev/app/page/drawing-1';
    expect(isEmbeddableUrl(personal, '.excalidraw')).toBe(true);
    expect(isEmbeddableUrl(personal)).toBe(false);
    expect(isEmbeddableUrl(personal, '.md')).toBe(false);
    expect(isEmbeddableUrl('https://console.alran.dev/app/item/NIM-1', '.excalidraw')).toBe(false);
  });

  it('accepts a placed view with no registered types, and nothing else under view/', () => {
    expect(isEmbeddableUrl('alran://view/type/competitor')).toBe(true);
    expect(isEmbeddableUrl('alran://view/marks?kind=decided')).toBe(true);
    expect(isEmbeddableUrl('alran://view/abc')).toBe(false);
    expect(isEmbeddableUrl('alran://NIM-12')).toBe(false);
    // Console view links embed; every other https link stays a link.
    expect(isEmbeddableUrl('https://console.alran.dev/org/o/project/p/view/type/competitor')).toBe(true);
    expect(isEmbeddableUrl('https://console.alran.dev/app/view/marks')).toBe(true);
    expect(isEmbeddableUrl('https://console.alran.dev/org/o/project/p/document/doc-1')).toBe(false);
    expect(isEmbeddableUrl('https://example.com/view/type/competitor')).toBe(false);
  });
});
