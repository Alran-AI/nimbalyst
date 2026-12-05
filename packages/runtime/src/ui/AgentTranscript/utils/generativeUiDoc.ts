/**
 * Generative UI — document building.
 *
 * An assistant's `generative-ui` fenced block carries a self-contained HTML
 * document (inline CSS and JavaScript) that the transcript renders inside a
 * sandboxed iframe (`GenerativeUiWidget`). The document is model-generated
 * and therefore untrusted input: `buildGenerativeUiSrcDoc` never passes the
 * raw text to the iframe untouched. It strips any Content-Security-Policy the
 * model wrote, injects the app-owned CSP and a small height-reporting
 * bridge, and wraps fragments in a full document skeleton.
 *
 * The sandbox itself (`allow-scripts` without `allow-same-origin`) gives the
 * iframe an opaque origin, so nothing inside it can read the app's DOM,
 * storage, or cookies; the injected CSP additionally blocks every network
 * request, navigation, form submission, and nested frame.
 */

/** Sandbox attribute for the widget iframe: scripts run, same-origin does not. */
export const GENERATIVE_UI_IFRAME_SANDBOX = 'allow-scripts';

/** `postMessage` type the height bridge sends to the host window. */
export const GENERATIVE_UI_HEIGHT_MESSAGE = 'alran-generative-ui-height';

/** App-owned CSP injected into every generated document. */
export const GENERATIVE_UI_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; " +
  "img-src data: blob: http: https:; " +
  "font-src data: http: https:; " +
  "media-src data: http: https:; " +
  "connect-src 'none'; " +
  "base-uri 'none'; " +
  "form-action 'none'; " +
  "frame-src 'none'";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${GENERATIVE_UI_CSP}">`;

/** Matches a CSP meta tag written by the model; stripped before we inject ours. */
const UNTRUSTED_CSP_META_RE =
  /<meta\b[^>]*http-equiv\s*=\s*["']?content-security-policy["']?[^>]*>/gi;

const DOCUMENT_START_RE = /^\s*<(?:!doctype|html)\b/i;

const BLOCK_ELEMENT_RE =
  /<(?:div|section|main|article|table|figure|form|ul|ol|nav|header|footer|canvas|svg|details)\b[\s\S]*<\/(?:div|section|main|article|table|figure|form|ul|ol|nav|header|footer|canvas|svg|details)\s*>/i;

/**
 * Height-reporting bridge appended to every document. Posts the rendered
 * document height to the host window so the iframe can size itself.
 */
function heightBridgeScript(): string {
  const message = JSON.stringify(GENERATIVE_UI_HEIGHT_MESSAGE);
  return (
    '<script>(function(){"use strict";' +
    `var t=${message};` +
    'function r(){var h=Math.ceil(document.documentElement.scrollHeight);' +
    'try{parent.postMessage({type:t,height:h},"*")}catch(e){}}' +
    'document.addEventListener("DOMContentLoaded",r);' +
    'window.addEventListener("load",r);' +
    'if(window.ResizeObserver){new ResizeObserver(r).observe(document.documentElement);}' +
    'setTimeout(r,0);setTimeout(r,300);' +
    '})();</' +
    'script>'
  );
}

function baseStyle(isDark: boolean): string {
  // `color-scheme` makes the UA canvas, scrollbars, and form controls follow
  // the app theme; `prefers-color-scheme` inside the document matches it.
  return `<style>:root{color-scheme:${isDark ? 'dark' : 'light'}}html,body{margin:0;padding:0}</style>`;
}

function appendHeightBridge(doc: string): string {
  const bridge = heightBridgeScript();
  const bodyClose = doc.search(/<\/body\s*>/i);
  if (bodyClose !== -1) return doc.slice(0, bodyClose) + bridge + doc.slice(bodyClose);
  const htmlClose = doc.search(/<\/html\s*>/i);
  if (htmlClose !== -1) return doc.slice(0, htmlClose) + bridge + doc.slice(htmlClose);
  return doc + bridge;
}

/**
 * Build the `srcDoc` for the widget iframe from raw model-generated HTML.
 *
 * Accepts a full document (`<!DOCTYPE ...>`/`<html>` ...) or a fragment;
 * both are normalized to a complete document carrying the app-owned CSP,
 * base theme style, and height bridge.
 */
export function buildGenerativeUiSrcDoc(raw: string, options?: { isDark?: boolean }): string {
  const isDark = options?.isDark ?? false;
  const content = raw.trim().replace(UNTRUSTED_CSP_META_RE, '');
  const head = CSP_META + baseStyle(isDark);

  let doc: string;
  if (DOCUMENT_START_RE.test(content)) {
    doc = content;
    if (/<head[^>]*>/i.test(doc)) {
      doc = doc.replace(/<head[^>]*>/i, (match) => match + head);
    } else if (/<html[^>]*>/i.test(doc)) {
      doc = doc.replace(/<html[^>]*>/i, (match) => match + `<head>${head}</head>`);
    } else {
      // `<!DOCTYPE html>` with no <html> at all.
      doc = `<html><head>${head}</head><body>${doc}</body></html>`;
    }
  } else {
    doc = `<!DOCTYPE html><html><head>${head}</head><body>${content}</body></html>`;
  }
  return appendHeightBridge(doc);
}

/**
 * Whether the streamed block content is complete enough to render.
 *
 * - A document that contains `</html>` is complete.
 * - A document that was opened (`<html>`/`<!DOCTYPE>`) but never closed is
 *   still streaming and must not flash a broken page.
 * - A fragment (no `<html>` start) is complete once it contains at least one
 *   closed block-level element.
 */
export function isCompleteGenerativeUiDoc(raw: string): boolean {
  const content = raw.trim();
  if (!content) return false;
  if (/<\/html\s*>/i.test(content)) return true;
  if (DOCUMENT_START_RE.test(content)) return false;
  return BLOCK_ELEMENT_RE.test(content);
}
