// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  GENERATIVE_UI_CSP,
  GENERATIVE_UI_HEIGHT_MESSAGE,
  buildGenerativeUiSrcDoc,
  isCompleteGenerativeUiDoc
} from '../generativeUiDoc';

const FULL_DOC = `<!DOCTYPE html>
<html>
<head>
<title>Demo</title>
</head>
<body>
<div id="app">Hello</div>
<script>document.getElementById('app').textContent = 'hi';</script>
</body>
</html>`;

describe('buildGenerativeUiSrcDoc', () => {
  it('injects the app-owned CSP into the document head', () => {
    const doc = buildGenerativeUiSrcDoc(FULL_DOC);
    expect(doc).toContain(`content="${GENERATIVE_UI_CSP}"`);
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain(GENERATIVE_UI_HEIGHT_MESSAGE);
  });

  it('strips a CSP meta tag written by the model and keeps exactly one CSP', () => {
    const hostile = FULL_DOC.replace(
      '<head>',
      '<head><meta http-equiv="Content-Security-Policy" content="script-src * connect-src *">'
    );
    const doc = buildGenerativeUiSrcDoc(hostile);
    expect(doc).not.toContain('connect-src *');
    expect(doc.match(/http-equiv=["']Content-Security-Policy["']/g)).toHaveLength(1);
    expect(doc).toContain(`content="${GENERATIVE_UI_CSP}"`);
  });

  it('wraps a fragment in a full document skeleton', () => {
    const doc = buildGenerativeUiSrcDoc('<div class="card">Hi</div>');
    expect(doc.startsWith('<!DOCTYPE html><html>')).toBe(true);
    expect(doc).toContain('<div class="card">Hi</div>');
    expect(doc).toContain('</html>');
    expect(doc).toContain(GENERATIVE_UI_CSP);
  });

  it('applies the app theme color scheme', () => {
    expect(buildGenerativeUiSrcDoc('<div></div>', { isDark: true })).toContain('color-scheme:dark');
    expect(buildGenerativeUiSrcDoc('<div></div>', { isDark: false })).toContain('color-scheme:light');
  });

  it('appends the height bridge right before </body>', () => {
    const doc = buildGenerativeUiSrcDoc(FULL_DOC);
    expect(doc.lastIndexOf(GENERATIVE_UI_HEIGHT_MESSAGE)).toBeLessThan(doc.lastIndexOf('</body>'));
  });

  it('terminates an unterminated document and still appends the bridge', () => {
    const doc = buildGenerativeUiSrcDoc('<html><body><p>partial</p>');
    const modelIdx = doc.indexOf('<p>partial</p>');
    expect(doc.indexOf(GENERATIVE_UI_HEIGHT_MESSAGE)).toBeGreaterThan(modelIdx);
    expect(doc).toContain(GENERATIVE_UI_CSP);
  });
});

describe('isCompleteGenerativeUiDoc', () => {
  it('accepts a document that closed its </html>', () => {
    expect(isCompleteGenerativeUiDoc(FULL_DOC)).toBe(true);
  });

  it('rejects a document that is still open while streaming', () => {
    expect(isCompleteGenerativeUiDoc('<!DOCTYPE html>\n<html>\n<body>')).toBe(false);
    expect(isCompleteGenerativeUiDoc('<html><body><div>')).toBe(false);
  });

  it('accepts a fragment once it holds a closed block element', () => {
    expect(isCompleteGenerativeUiDoc('<div class="x">hi</div>')).toBe(true);
    expect(isCompleteGenerativeUiDoc('<table><tr><td>1</td></tr></table>')).toBe(true);
  });

  it('rejects an open fragment and empty input', () => {
    expect(isCompleteGenerativeUiDoc('<div class="x">')).toBe(false);
    expect(isCompleteGenerativeUiDoc('')).toBe(false);
    expect(isCompleteGenerativeUiDoc('   ')).toBe(false);
  });
});
