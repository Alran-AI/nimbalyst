/**
 * Generative UI — document building.
 *
 * An assistant's `generative-ui` fenced block carries a self-contained HTML
 * document (or fragment) that the transcript renders inside a sandboxed
 * iframe (`GenerativeUiWidget`). The document is model-generated and is
 * therefore untrusted input.
 *
 * Security model (what actually blocks what):
 *
 * - The iframe runs with `sandbox="allow-scripts"` only: without
 *   `allow-same-origin` the widget has an opaque origin and cannot read the
 *   app's DOM, storage, or cookies; without `allow-top-navigation` and
 *   `allow-popups` it cannot navigate or pop up the surrounding app.
 * - The wrapper built here always places the app-owned CSP meta in OUR head,
 *   before any model content is parsed: the model's markup lives inside our
 *   `<body>`. A model-written `<!DOCTYPE>`, `<html>` or `<head>` tag parses
 *   harmlessly in body mode (the parser ignores the doctype, merges `<html>`
 *   attributes into ours, and ignores the `<head>` start tag — the model's
 *   `<style>` blocks still apply, because `<style>` works in the body). A
 *   CSP meta tag the model writes is likewise inert in the body: the parser
 *   only processes CSP meta elements inserted into the head. No regex ever
 *   searches the model content.
 * - The CSP blocks: all subresource fetches (`connect-src 'none'` — fetch,
 *   XHR, WebSocket, EventSource), external images/fonts/media
 *   (`img-src`/`font-src`/`media-src` are `data:` and `blob:` only), form
 *   submissions (`form-action 'none'`), embedded frames (`frame-src 'none'`),
 *   and `<base>`-based URL rewriting (`base-uri 'none'`).
 * - The CSP does NOT block, in the engines we test, the iframe navigating
 *   ITSELF to an external URL (e.g. a `location.href = "https://…"` in the
 *   model's script). The `navigate-to 'none'` directive is included, but as
 *   of Chromium 158 / Safari it is not implemented, so the engines ignore
 *   it (spec: unknown directives are skipped) — self-navigation defense is
 *   the widget's job, via the handshake below.
 * - Self-navigation defense (host side, all engines): `buildGenerativeUiSrcDoc`
 *   embeds a per-commit random `handshakeToken` in the bridge script, which
 *   sits in OUR head — BEFORE any model content — so it always runs, no
 *   matter what the model's markup does. The bridge posts that token to the
 *   host when the DOCUMENT'S OWN `load` event fires; the spec fires the
 *   nested document's load before the iframe element's `load` in the host,
 *   so the handshake always reaches the host first. `GenerativeUiWidget`
 *   allows exactly one `load` per srcdoc commit, and only a `load` that is
 *   preceded by the matching handshake. Everything else is a self-navigation
 *   and remounts the frame with our srcdoc:
 *     - a `location.href` during the very first parse destroys our document
 *       before its own load fires → the external page's load arrives without
 *       the handshake (verified in real Chromium: `contentWindow` identity
 *       survives cross-origin navigation, so it cannot be used instead);
 *     - a navigation inside our document's own load handler or later
 *       (click, timeout) produces a SECOND load, and only the first is
 *       allowed.
 *   After repeated attempts the widget is blocked. The token is 128-bit
 *   random, closure-scoped in the bridge, and unknown to the model, so model
 *   content cannot forge a handshake.
 */

/** Sandbox attribute for the widget iframe: scripts run, same-origin does not. */
export const GENERATIVE_UI_IFRAME_SANDBOX = 'allow-scripts';

/** `postMessage` type the height bridge sends to the host window. */
export const GENERATIVE_UI_HEIGHT_MESSAGE = 'alran-generative-ui-height';

/**
 * `postMessage` type the height bridge sends to the host window once at
 * document start, carrying the per-commit handshake token (see header).
 */
export const GENERATIVE_UI_HANDSHAKE_MESSAGE = 'alran-generative-ui-handshake';

/** App-owned CSP installed in the wrapper head (see above). */
export const GENERATIVE_UI_CSP =
  "default-src 'none'; " +
  "script-src 'unsafe-inline'; " +
  "style-src 'unsafe-inline'; " +
  "img-src data: blob:; " +
  "font-src data: blob:; " +
  "media-src data: blob:; " +
  "connect-src 'none'; " +
  // Unknown to engines without support; they ignore it as spec requires.
  "navigate-to 'none'; " +
  "base-uri 'none'; " +
  "form-action 'none'; " +
  "frame-src 'none'";

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${GENERATIVE_UI_CSP}">`;

/**
 * Height-reporting + handshake bridge, installed in our head (before the
 * model content) so it always runs before any model script. Posts the
 * handshake token when the document's own load event fires (which the spec
 * delivers before the host's iframe load event), and reports the rendered
 * document height so the iframe can size itself.
 */
function heightBridgeScript(handshakeToken: string | null): string {
  const message = JSON.stringify(GENERATIVE_UI_HEIGHT_MESSAGE);
  const handshake = handshakeToken
    ? 'var k=' + JSON.stringify(GENERATIVE_UI_HANDSHAKE_MESSAGE) + ';' +
      `var tok=${JSON.stringify(handshakeToken)};` +
      'function hs(){try{parent.postMessage({type:k,tok:tok},"*")}catch(e){}}' +
      'window.addEventListener("load",hs);'
    : '';
  return (
    '<script>(function(){"use strict";' +
    `var t=${message};` +
    handshake +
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

/**
 * Build the `srcDoc` for the widget iframe from raw model-generated HTML.
 *
 * Deterministic structure — the model content is never parsed or searched:
 * our `<!DOCTYPE html>` and `<head>` (CSP meta + base theme style) always
 * precede the model content, which is placed verbatim inside our `<body>`;
 * a fragment and a full document both work, because the HTML parser handles
 * a model-written `<!DOCTYPE>`/`<html>`/`<head>` in body mode as described
 * in the file header. A literal `</body>`/`</html>` in the middle of the
 * content would move following content out of the body (scripts still run,
 * elements are dropped) — the prompt contract requires one well-formed
 * document, so this stays a documented edge case rather than a search.
 */
export function buildGenerativeUiSrcDoc(
  raw: string,
  options?: { isDark?: boolean; handshakeToken?: string }
): string {
  const isDark = options?.isDark ?? false;
  const content = raw.trim();
  return (
    '<!DOCTYPE html><html><head>' +
    CSP_META +
    baseStyle(isDark) +
    heightBridgeScript(options?.handshakeToken ?? null) +
    '</head><body>' +
    content +
    '</body></html>'
  );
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
  if (/^\s*<(?:!doctype|html)\b/i.test(content)) return false;
  return /<(?:div|section|main|article|table|figure|form|ul|ol|nav|header|footer|canvas|svg|details)\b[\s\S]*<\/(?:div|section|main|article|table|figure|form|ul|ol|nav|header|footer|canvas|svg|details)\s*>/i.test(content);
}
