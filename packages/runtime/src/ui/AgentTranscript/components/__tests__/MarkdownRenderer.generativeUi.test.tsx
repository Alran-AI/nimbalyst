import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import * as rtl from '@testing-library/react';
import { MarkdownRenderer } from '../MarkdownRenderer';

const { render, screen, fireEvent, act } = rtl;

const { copyToClipboard } = vi.hoisted(() => ({ copyToClipboard: vi.fn() }));
vi.mock('../../../../utils/clipboard', () => ({ copyToClipboard }));

const WIDGET_MD = '```generative-ui\n<html><body><button onclick="x()">hi</button></body></html>\n```\n';

function renderWidget(md: string) {
  return render(<MarkdownRenderer content={md} />);
}

function widgetIframe(): HTMLIFrameElement {
  return screen.getByTitle('Generated interactive interface');
}

describe('MarkdownRenderer generative-ui fence', () => {
  it('renders a sandboxed iframe for language-generative-ui fences', () => {
    renderWidget(WIDGET_MD);
    const iframe = widgetIframe();
    expect(iframe.getAttribute('sandbox')).toBe('allow-scripts');
    expect(screen.getByText('Interactive')).toBeTruthy();
    // The wrapper starts with doctype + app-owned CSP before any model content.
    const srcDoc = iframe.getAttribute('srcdoc')!;
    expect(srcDoc).toContain(
      '<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy"'
    );
    expect(srcDoc).toContain('Content-Security-Policy" content="default-src \'none\'');
    expect(srcDoc).toContain('<button onclick="x()">hi</button>');
    expect(srcDoc.indexOf('<meta http-equiv="Content-Security-Policy"')).toBeLessThan(
      srcDoc.indexOf('<button onclick="x()">hi</button>')
    );
  });

  it('renders a plain code block for any other language', () => {
    const { container } = render(<MarkdownRenderer content={'```html\n<html><body>x</body></html>\n```\n'} />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('<html><body>x</body></html>');
  });

  it('keeps rendering (streaming) while the document is incomplete and completes later', () => {
    const { rerender } = render(<MarkdownRenderer content="" />);
    rerender(
      <MarkdownRenderer content={'```generative-ui\n<html><body><div id="app">partial'} />
    );
    rerender(
      <MarkdownRenderer
        content={'```generative-ui\n<html><body><div id="app">partial</div></body></html>\n```\n'}
      />
    );
    const srcDoc = widgetIframe().getAttribute('srcdoc')!;
    expect(srcDoc).toContain('<div id="app">partial</div></body></html>');
    expect(srcDoc.endsWith('</body></html>')).toBe(true);
  });

  it('updates the srcdoc when the fence content changes', () => {
    const { rerender } = render(<MarkdownRenderer content="" />);
    rerender(<MarkdownRenderer content={'```generative-ui\n<html><body><h1>One</h1></body></html>\n```\n'} />);
    expect(widgetIframe().getAttribute('srcdoc')).toContain('<h1>One</h1>');
    rerender(<MarkdownRenderer content={'```generative-ui\n<html><body><h1>Two</h1></body></html>\n```\n'} />);
    expect(widgetIframe().getAttribute('srcdoc')).toContain('<h1>Two</h1>');
  });

  it('sizes itself from the height bridge message', () => {
    renderWidget(WIDGET_MD);
    const iframe = widgetIframe();
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: 'alran-generative-ui-height', height: 240 },
        })
      );
    });
    expect(iframe.style.height).toBe('240px');
  });

  function postHandshake(iframe: HTMLIFrameElement) {
    const token = /var tok="([^"]+)"/.exec(iframe.getAttribute('srcdoc')!)![1];
    act(() => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: 'alran-generative-ui-handshake', tok: token },
        })
      );
    });
  }

  const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 300)); });

  it('accepts the frame load after the document handshake (no reset)', async () => {
    renderWidget(WIDGET_MD);
    const iframe = widgetIframe();
    // Post the handshake before the frame's load event (the jsdom-fired
    // initial srcdoc load stands in for the real one).
    postHandshake(iframe);
    await settle();
    expect(screen.getByTitle('Generated interactive interface')).toBe(iframe);
  });

  it('accepts a handshake that arrives after the load (real-engine task order)', async () => {
    renderWidget(WIDGET_MD);
    const iframe = widgetIframe();
    // Let the frame's load event settle first, without a marker — the
    // grace timer is now running. A real engine can deliver the host load
    // before the child document's handshake message task.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    postHandshake(iframe);
    await settle();
    expect(screen.getByTitle('Generated interactive interface')).toBe(iframe);
  });

  it('remounts the frame on a load without a handshake (self-navigation during first parse)', async () => {
    renderWidget(WIDGET_MD);
    const iframe = widgetIframe();
    const firstSrcDoc = iframe.getAttribute('srcdoc');
    // No handshake: a synchronous `location.href` during the initial parse
    // destroys our document before it can post the token, so the load
    // settles without one → remount with our srcdoc.
    await settle();
    const remounted = widgetIframe();
    expect(remounted).not.toBe(iframe);
    expect(remounted.getAttribute('srcdoc')).toBe(firstSrcDoc);
    // A remounted frame is armed again: its load settles without a token too.
    await settle();
    expect(widgetIframe()).not.toBe(remounted);
  });

  it('shows a blocked notice after repeated self-navigations', async () => {
    renderWidget(WIDGET_MD);
    // Every (re)mounted frame loads without a handshake → 3 resets → blocked.
    await settle();
    await settle();
    await settle();
    expect(screen.queryByTitle('Generated interactive interface')).toBeNull();
    expect(screen.getByText('Blocked')).toBeTruthy();
    expect(screen.getByText(/tried to navigate away and was blocked/)).toBeTruthy();
  });

  it('offers a source preview and a copy action', async () => {
    copyToClipboard.mockResolvedValueOnce(undefined);
    renderWidget(WIDGET_MD);
    act(() => {
      fireEvent.click(screen.getByLabelText('Show source'));
    });
    expect(screen.getByLabelText('Show preview')).toBeTruthy();
    expect(
      screen.getByText('<html><body><button onclick="x()">hi</button></body></html>')
    ).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Copy source'));
    });
    expect(copyToClipboard).toHaveBeenCalledWith('<html><body><button onclick="x()">hi</button></body></html>');
    expect(screen.getByLabelText('Copied')).toBeTruthy();
  });

  it('does not render the raw fence as a plain code block', () => {
    const { container } = renderWidget(WIDGET_MD);
    expect(container.textContent).not.toContain('language-generative-ui');
    expect(container.textContent).not.toContain('```generative-ui');
  });
});
