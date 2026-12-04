/**
 * The parts of the library a browser can load: no `node:fs`. The browser app
 * (`@alran/wiki-web`) imports this, never the package root.
 */
export { searchDocs, type SearchDoc } from './search.js';
export { STATIC_SITE_FORMAT, STATIC_SITE_DATA_DIR, ALRAN_MARK_SVG, ALRAN_SITE_URL } from './staticSite.js';
export type { StaticSiteManifest, StaticSiteLink, StaticSiteConfig } from './staticSite.js';
