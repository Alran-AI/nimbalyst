import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import * as rtl from '@testing-library/react';
import { MarkdownRenderer } from '../MarkdownRenderer';
import { GENERATIVE_UI_CSP, GENERATIVE_UI_HEIGHT_MESSAGE } from '../../utils/generativeUiDoc';

const { render, screen, fireEvent, act } = rtl;

const COMPLETE_DOC = `<!DOCTYPE html>
<html>
<body>
<div class="demo">Interactive</div>
</body>
</html>`;

const fence = (body: string) => '```generative-ui\n' + body + '\n```';

describe('MarkdownRenderer generative-ui blocks', () => {
  it('renders a complete generative-ui fence as a sandboxed iframe', () => {
    const { container } = render(<MarkdownRenderer content={fence(COMPLETE_DOC)} />);

    const iframe = container.querySelector('iframe');
    expect(iframe).not.toBeNull();
    expect(iframe!.getAttribute('sandbox')).toBe('allow-scripts');
    expect(iframe!.getAttribute('srcdoc')).toContain('class="demo"');
    // The app-owned CSP is enforced; model markup never enters the parent DOM.
    expect(iframe!.getAttribute('srcdoc')).toContain(GENERATIVE_UI_CSP);
    expect(container.querySelector('.demo')).toBeNull();
    expect(container.querySelector('.generative-ui-widget')).not.toBeNull();
  });

  it('shows a generating placeholder while the streamed document is incomplete', () => {
    const { container } = render(<MarkdownRenderer content={'```generative-ui\n<html><body><div>'} />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('Generating interface');
  });

  it('renders an incomplete document after the settle timeout', async () => {
    vi.useFakeTimers();
    try {
      const { container } = render(<MarkdownRenderer content={fence('<html><body><div>late</div>')} />);
      expect(container.querySelector('iframe')).toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(2000);
      });
      const iframe = container.querySelector('iframe');
      expect(iframe).not.toBeNull();
      expect(iframe!.getAttribute('srcdoc')).toContain('<div>late</div>');
    } finally {
      vi.useRealTimers();
    }
  });

  it('resizes from the height-bridge message, ignoring other windows', async () => {
    const { container } = render(<MarkdownRenderer content={fence(COMPLETE_DOC)} />);
    const iframe = container.querySelector('iframe')!;
    expect(iframe.style.height).toBe('120px');

    // A message from an unrelated window must be ignored.
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: null,
          data: { type: GENERATIVE_UI_HEIGHT_MESSAGE, height: 9999 }
        })
      );
    });
    expect(iframe.style.height).toBe('120px');

    await act(async () => {
      window.dispatchEvent(
        new MessageEvent('message', {
          source: iframe.contentWindow,
          data: { type: GENERATIVE_UI_HEIGHT_MESSAGE, height: 342.4 }
        })
      );
    });
    expect(iframe.style.height).toBe('343px');
  });

  it('toggles to a source view with the raw HTML', () => {
    const { container } = render(<MarkdownRenderer content={fence(COMPLETE_DOC)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Show source' }));
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('pre')?.textContent).toContain('<!DOCTYPE html>');
    fireEvent.click(screen.getByRole('button', { name: 'Show preview' }));
    expect(container.querySelector('iframe')).not.toBeNull();
  });

  it('leaves ordinary fenced blocks untouched', () => {
    const { container } = render(<MarkdownRenderer content={'```bash\nnpm install\n```'} />);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toContain('npm install');
  });
});
