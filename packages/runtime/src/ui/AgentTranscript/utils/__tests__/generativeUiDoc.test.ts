// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  GENERATIVE_UI_CSP,
  GENERATIVE_UI_HEIGHT_MESSAGE,
  buildGenerativeUiSrcDoc,
  isCompleteGenerativeUiDoc,
} from '../generativeUiDoc';

describe('isCompleteGenerativeUiDoc', () => {
  it('detects a complete document', () => {
    expect(isCompleteGenerativeUiDoc('<html><body>x</body></html>')).toBe(true);
    expect(isCompleteGenerativeUiDoc('<!DOCTYPE html><html></html>')).toBe(true);
  });

  it('detects an incomplete document (still streaming)', () => {
    expect(isCompleteGenerativeUiDoc('<html><body><div>')).toBe(false);
    expect(isCompleteGenerativeUiDoc('<html><head><title>t')).toBe(false);
    expect(isCompleteGenerativeUiDoc('')).toBe(false);
  });

  it('treats a bare fragment as complete, but an open element as incomplete', () => {
    expect(isCompleteGenerativeUiDoc('<div class="x">42</div>')).toBe(true);
    expect(isCompleteGenerativeUiDoc('<div class="x">42')).toBe(false);
    expect(isCompleteGenerativeUiDoc('<p>text</p><ul><li>a</li></ul>')).toBe(true);
  });

  it('handles a document that the host wraps', () => {
    // The deterministic wrapper closes everything, so the wrapped output is
    // always complete.
    expect(isCompleteGenerativeUiDoc(buildGenerativeUiSrcDoc('<html></html>'))).toBe(true);
  });
});

describe('buildGenerativeUiSrcDoc', () => {
  const modelContent = `<html><head><title>T</title></head><body><h1>Hi</h1></body></html>`;
  const wrapped = buildGenerativeUiSrcDoc(modelContent);

  it('puts doctype and CSP meta before ANY model content (no head search)', () => {
    const doctypeIdx = wrapped.indexOf('<!DOCTYPE html>');
    const cspIdx = wrapped.indexOf('<meta http-equiv="Content-Security-Policy"');
    const modelIdx = wrapped.indexOf(modelContent);
    expect(doctypeIdx).toBe(0);
    expect(cspIdx).toBeGreaterThan(0);
    expect(cspIdx).toBeLessThan(modelIdx);
  });

  it('does not rely on finding a <head> in the model content', () => {
    // A <head> inside a comment must not be treated as the document head,
    // and the host must not search for one at all.
    const tricky = `<!-- <head> --><title>Model thinks it has a head</title><body>ok</body>`;
    const out = buildGenerativeUiSrcDoc(tricky);
    expect(out.indexOf(GENERATIVE_UI_CSP)).toBeLessThan(out.indexOf(tricky));
    // The host's own </head> closes the head; the model comment is just body text.
    expect(out).toMatch(/<\/head>[\s\S]*<!-- <head> -->/);
  });

  it('wraps model content verbatim inside its own body', () => {
    expect(wrapped).toContain(`<body>${modelContent}</body></html>`);
    expect(wrapped.endsWith('</body></html>')).toBe(true);
  });

  it('csp allows inline scripts but no external resources', () => {
    expect(GENERATIVE_UI_CSP).toContain("script-src 'unsafe-inline'");
    expect(GENERATIVE_UI_CSP).toContain("connect-src 'none'");
    expect(GENERATIVE_UI_CSP).toContain("img-src data: blob:");
    expect(GENERATIVE_UI_CSP).toContain("font-src data: blob:");
    expect(GENERATIVE_UI_CSP).toContain("media-src data: blob:");
    expect(GENERATIVE_UI_CSP).toContain("form-action 'none'");
    expect(GENERATIVE_UI_CSP).toContain("base-uri 'none'");
    expect(GENERATIVE_UI_CSP).toContain("frame-src 'none'");
    // External (http/https) images, fonts and media are not allowed:
    expect(GENERATIVE_UI_CSP).not.toMatch(/(?:img|font|media)-src[^\n]*https?:/);
    // Self-navigation defense in engines that support it:
    expect(GENERATIVE_UI_CSP).toContain("navigate-to 'none'");
  });

  it('external image urls stay in the markup but cannot load (CSP)', () => {
    const out = buildGenerativeUiSrcDoc(
      '<html><body><img src="https://attacker.example/x.png" onload="alert(1)"></body></html>'
    );
    expect(out).toContain('https://attacker.example/x.png');
    // The CSP before the model content forbids it (no http: in img-src):
    expect(out.indexOf(GENERATIVE_UI_CSP)).toBeLessThan(out.indexOf('attacker.example'));
    expect(GENERATIVE_UI_CSP).not.toContain('http:');
    expect(GENERATIVE_UI_CSP).not.toContain('https:');
  });

  it('a model-written CSP meta in the body is inert (parser applies CSP metas in head only)', () => {
    const out = buildGenerativeUiSrcDoc(
      '<html><body><meta http-equiv="Content-Security-Policy" content="default-src *"><script>ok</script></body></html>'
    );
    // The model's meta is preserved (inside the host body) but the host CSP
    // — applied first, from the host head — governs the document.
    expect(out).toContain('default-src *');
    const hostCspIdx = out.indexOf(GENERATIVE_UI_CSP);
    const modelCspIdx = out.indexOf('default-src *');
    expect(hostCspIdx).toBeLessThan(modelCspIdx);
  });

  it('installs the bridge in the head, before any model content', () => {
    expect(wrapped).toContain(JSON.stringify(GENERATIVE_UI_HEIGHT_MESSAGE));
    expect(wrapped).toContain('parent.postMessage');
    // The bridge (handshake + height) must run before the model's scripts.
    expect(wrapped.indexOf('parent.postMessage')).toBeLessThan(wrapped.indexOf(modelContent));
  });

  it('the injected bridge script is syntactically valid JS', () => {
    // jsdom tests never execute the srcdoc, so guard the string
    // concatenation here: `new Function` parses without executing.
    for (const withToken of [false, true]) {
      const doc = buildGenerativeUiSrcDoc(modelContent, withToken ? { handshakeToken: 't' } : undefined);
      const scripts = [...doc.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
      expect(scripts.length).toBeGreaterThan(0);
      for (const script of scripts) {
        // eslint-disable-next-line no-new-func
        expect(() => new Function(script)).not.toThrow();
      }
    }
  });

  it('embeds the handshake token in the bridge when given', () => {
    const withToken = buildGenerativeUiSrcDoc(modelContent, { handshakeToken: 'tok-123' });
    expect(withToken).toContain('alran-generative-ui-handshake');
    expect(withToken).toContain('var tok="tok-123"');
    // Without a token, no handshake code is embedded at all.
    expect(wrapped).not.toContain('alran-generative-ui-handshake');
  });

  it('is deterministic (no randomness in the wrapper)', () => {
    expect(buildGenerativeUiSrcDoc(modelContent)).toBe(wrapped);
  });

  it('handles model content without an html element (fragment)', () => {
    const out = buildGenerativeUiSrcDoc('<div>42</div>');
    expect(out).toContain('<div>42</div>');
    expect(out).toContain(GENERATIVE_UI_CSP);
    expect(out.endsWith('</body></html>')).toBe(true);
  });
});
