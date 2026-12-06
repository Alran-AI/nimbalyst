// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';

import type { BrowserCapability } from '../../../web/capabilities';
import { BROWSER_CAPABILITIES } from '../../../web/capabilities';
import { hideItemsWithoutHostCapability } from '../menuHostCapabilities';

const browser = (capability: BrowserCapability) => BROWSER_CAPABILITIES[capability] !== false;

function menu(): MenuItemConstructorOptions[] {
  return [
    { label: 'File', submenu: [{ id: 'file-attach-folder', label: 'Attach Folder' }, { id: 'file-save', label: 'Save' }, { type: 'separator' }, { id: 'file-quit', label: 'Quit' }] },
    { label: 'Developer', submenu: [{ label: 'Logs', submenu: [{ id: 'developer-open-main-log', label: 'Open Main Log' }] }] },
  ];
}

const visible = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((item) => [
    ...(item.visible === false || item.type === 'separator' ? [] : [String(item.label)]),
    ...(Array.isArray(item.submenu) ? visible(item.submenu) : []),
  ]);

describe('application menu in the browser host', () => {
  it('hides the desktop-only items, including those in nested submenus, and keeps the rest', () => {
    expect(visible(hideItemsWithoutHostCapability(menu(), browser))).toEqual(['File', 'Save', 'Developer', 'Logs']);
  });

  it('changes nothing on the desktop, where every capability is present', () => {
    expect(visible(hideItemsWithoutHostCapability(menu(), () => true))).toEqual(['File', 'Attach Folder', 'Save', 'Quit', 'Developer', 'Logs', 'Open Main Log']);
  });

});
