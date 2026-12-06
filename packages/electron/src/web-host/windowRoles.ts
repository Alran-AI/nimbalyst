/**
 * Which of the main process's windows a browser tab may show, decided from the window's URL.
 *
 * A tab that names no window lands on a project window or the Project Manager. Secondary windows
 * (AI Usage Report, Developer Dashboard, Database Browser, ...) are shown only by the tab opened
 * for them, so one left over after its tab closed never takes over a fresh tab.
 */

const HELPER_PAGE = /island\.html|about\.html|animation-video\.html/;
const BACKGROUND_MODES = new Set(['offscreen', 'headless', 'hidden']);
const LANDING_MODES = new Set(['workspace', 'workspace-manager']);

function modeOf(url: string): string | null {
  const query = url.indexOf('?');
  if (query < 0) return null;
  const hash = url.indexOf('#', query);
  return new URLSearchParams(url.slice(query + 1, hash < 0 ? undefined : hash)).get('mode');
}

/** Windows a tab can render: created by the main process from the renderer entry, not helpers. */
export function isTabWindowUrl(url: string): boolean {
  if (!url) return false;
  if (HELPER_PAGE.test(url)) return false;
  const mode = modeOf(url);
  return !(mode && BACKGROUND_MODES.has(mode));
}

/** A tab window a tab that asks for no particular window may land on: a project or the Project Manager. */
export function isLandingWindowUrl(url: string): boolean {
  if (!isTabWindowUrl(url)) return false;
  const mode = modeOf(url);
  return mode === null || LANDING_MODES.has(mode);
}
