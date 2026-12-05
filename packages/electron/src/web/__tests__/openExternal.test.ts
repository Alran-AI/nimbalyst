import { afterEach, describe, expect, it, vi } from 'vitest';
import { openExternal } from '../electronBridge';

afterEach(() => { vi.restoreAllMocks(); });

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
