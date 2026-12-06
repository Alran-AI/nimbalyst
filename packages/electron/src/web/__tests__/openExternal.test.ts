import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../renderer/i18n';
import { offerWindow, openExternal, windowTabUrl } from '../electronBridge';

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren(); });

describe('openExternal', () => {
  it('opens the link without the noopener feature, which would make every open look blocked', () => {
    const tab = { opener: window } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(tab);
    expect(openExternal('https://example.com/a')).toBe(true);
    expect(open).toHaveBeenCalledWith('https://example.com/a', '_blank');
    expect(tab.opener).toBeNull();
  });

  it('reports a tab the browser really blocked', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    expect(() => openExternal('https://example.com/b')).toThrow('The browser blocked the new tab');
  });
});

describe('offerWindow', () => {
  it('opens a tab that renders the new main-process window', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    offerWindow(7, 'Project Manager');
    expect(open).toHaveBeenCalledWith(windowTabUrl(7), '_blank');
    expect(windowTabUrl(7)).toBe(`${location.origin}/?alran-window=7`);
    expect(document.querySelector('.alran-window-offer')).toBeNull();
  });

  it('offers the window in a bar when the browser blocks the tab, and the click opens it', () => {
    const open = vi.spyOn(window, 'open').mockReturnValueOnce(null).mockReturnValue({} as Window);
    offerWindow(9, 'Project Manager');
    const bar = document.querySelector('.alran-window-offer');
    expect(bar?.textContent).toContain('Project Manager opened in a new window.');
    (bar?.querySelector('button') as HTMLButtonElement).click();
    expect(open).toHaveBeenLastCalledWith(windowTabUrl(9), '_blank');
    expect(document.querySelector('.alran-window-offer')).toBeNull();
  });

  it('words the bar in the browser language', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    setLocale('de');
    try {
      offerWindow(11, 'Projektverwaltung');
      const bar = document.querySelector('.alran-window-offer');
      expect(bar?.textContent).toContain('Projektverwaltung wurde in einem neuen Fenster geöffnet.');
      expect([...(bar?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual(['Öffnen', 'Schließen']);
    } finally {
      setLocale('en');
    }
  });
});
