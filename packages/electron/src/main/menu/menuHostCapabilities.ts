import type { MenuItemConstructorOptions } from 'electron';
import type { BrowserCapability } from '../../web/capabilities';

/**
 * Application menu items that need a capability the browser host lacks, by menu item id. In the browser such an
 * item is hidden; the in-window menu bar drops hidden items and the separators they strand
 * (`menuBarSerialization.ts`). Everything else in the menu either works in the browser or falls back there.
 */
export const MENU_ITEM_CAPABILITIES: Readonly<Record<string, BrowserCapability>> = Object.freeze({
  'file-import-claude-code-sessions': 'externalSessionImport',
  'file-attach-folder': 'nativeFileDialogs',
  'file-quit': 'windowChrome',
  'view-toggle-full-screen': 'windowChrome',
  'window-team-quick-open': 'nimbalystCollab',
  'window-minimize': 'windowChrome',
  'window-bring-all-to-front': 'windowChrome',
  'developer-toggle-devtools': 'windowChrome',
  'developer-open-debug-log': 'desktopApps',
  'developer-open-main-log': 'desktopApps',
  'developer-open-user-data': 'desktopApps',
});

/** Hides, in place and through every submenu, the items whose capability `has` reports missing. */
export function hideItemsWithoutHostCapability(
  template: MenuItemConstructorOptions[],
  has: (capability: BrowserCapability) => boolean,
): MenuItemConstructorOptions[] {
  for (const item of template) {
    const capability = item.id ? MENU_ITEM_CAPABILITIES[item.id] : undefined;
    if (capability && !has(capability)) item.visible = false;
    if (Array.isArray(item.submenu)) hideItemsWithoutHostCapability(item.submenu, has);
  }
  return template;
}
