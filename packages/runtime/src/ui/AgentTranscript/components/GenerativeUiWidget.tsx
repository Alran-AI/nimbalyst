import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { isDarkThemeAtom } from '../../../store/atoms/theme';
import { MaterialSymbol } from '../../icons/MaterialSymbol';
import { copyToClipboard } from '../../../utils/clipboard';
import {
  GENERATIVE_UI_HEIGHT_MESSAGE,
  GENERATIVE_UI_IFRAME_SANDBOX,
  buildGenerativeUiSrcDoc,
  isCompleteGenerativeUiDoc
} from '../utils/generativeUiDoc';

const MIN_WIDGET_HEIGHT = 120;
const MAX_WIDGET_HEIGHT = 4000;
/** Quiet period after the last streamed change before a fragment counts as final. */
const FRAGMENT_SETTLE_MS = 350;
/** Fallback for documents that never closed their `</html>` tag. */
const DOCUMENT_SETTLE_MS = 2000;

interface GenerativeUiWidgetProps {
  /** Raw HTML from the `generative-ui` fenced block. */
  code: string;
}

/**
 * Renders a model-generated interactive interface (Generative UI) inside the
 * transcript. The document is model output, so it runs in a sandboxed iframe
 * (`allow-scripts` only, opaque origin) under an app-owned CSP; the only
 * channel back to the host is the height-reporting `postMessage` bridge.
 */
export const GenerativeUiWidget = React.memo(function GenerativeUiWidget({
  code
}: GenerativeUiWidgetProps) {
  const isDark = useAtomValue(isDarkThemeAtom);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [settled, setSettled] = useState(() => isCompleteGenerativeUiDoc(code));
  const [height, setHeight] = useState(MIN_WIDGET_HEIGHT);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Streaming: content grows chunk by chunk. A well-formed document completes
  // the moment `</html>` lands; a fragment completes after a short pause; a
  // document that forgot its closing tag is rendered anyway after a longer
  // pause so the user sees something rather than an eternal placeholder.
  // Once settled, the widget stays rendered — later chunks just refresh it.
  useEffect(() => {
    if (isCompleteGenerativeUiDoc(code)) {
      setSettled(true);
      return;
    }
    if (settled) return;
    const fragmentTimer = setTimeout(() => {
      if (!/^\s*<(?:!doctype|html)\b/i.test(code.trim())) setSettled(true);
    }, FRAGMENT_SETTLE_MS);
    const documentTimer = setTimeout(() => setSettled(true), DOCUMENT_SETTLE_MS);
    return () => {
      clearTimeout(fragmentTimer);
      clearTimeout(documentTimer);
    };
  }, [code, settled]);

  // Height bridge: accept height reports only from this widget's iframe.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const data = event.data as { type?: unknown; height?: unknown } | null;
      if (!data || data.type !== GENERATIVE_UI_HEIGHT_MESSAGE) return;
      const next = Number(data.height);
      if (!Number.isFinite(next)) return;
      setHeight(Math.min(MAX_WIDGET_HEIGHT, Math.max(MIN_WIDGET_HEIGHT, Math.ceil(next))));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const srcDoc = useMemo(
    () => (settled ? buildGenerativeUiSrcDoc(code, { isDark }) : undefined),
    [settled, code, isDark]
  );

  const handleCopySource = async () => {
    await copyToClipboard(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const headerButtonClass =
    'flex items-center gap-1 px-2 py-1 text-[0.6875rem] text-[var(--nim-text-muted)] bg-transparent border-none cursor-pointer rounded-md hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)] transition-colors';

  return (
    <div className="generative-ui-widget my-2 overflow-hidden rounded-md border border-[var(--nim-border)] bg-[var(--nim-bg-secondary)]">
      <div className="generative-ui-widget-header flex items-center gap-2 px-3 py-1.5 border-b border-[var(--nim-border)]">
        <MaterialSymbol icon="widgets" size={14} className="text-[var(--nim-text-faint)]" />
        <span className="text-[0.6875rem] font-semibold tracking-wide text-[var(--nim-text-muted)]">
          Interactive
        </span>
        <div className="ml-auto flex items-center gap-1">
          {showSource ? (
            <button
              type="button"
              className={headerButtonClass}
              aria-label="Show preview"
              onClick={() => setShowSource(false)}
            >
              <MaterialSymbol icon="widgets" size={14} />
              <span>Preview</span>
            </button>
          ) : (
            <button
              type="button"
              className={headerButtonClass}
              aria-label="Show source"
              onClick={() => setShowSource(true)}
            >
              <MaterialSymbol icon="code" size={14} />
              <span>Source</span>
            </button>
          )}
        </div>
      </div>
      {showSource ? (
        <div className="relative">
          <pre className="generative-ui-widget-source m-0 max-h-96 overflow-auto p-3 font-mono text-xs leading-relaxed text-[var(--nim-text)] select-text">
            {code}
          </pre>
          <div className="absolute right-2 top-2">
            <button
              type="button"
              className={headerButtonClass}
              aria-label={copied ? 'Copied' : 'Copy source'}
              onClick={handleCopySource}
            >
              <MaterialSymbol icon={copied ? 'check' : 'content_copy'} size={14} />
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>
      ) : !settled || srcDoc === undefined ? (
        <div className="generative-ui-widget-generating flex items-center gap-2 px-3 py-4 text-xs text-[var(--nim-text-muted)]">
          <MaterialSymbol icon="widgets" size={16} className="animate-pulse text-[var(--nim-primary)]" />
          <span>Generating interface&hellip;</span>
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          className="generative-ui-widget-frame block w-full border-none"
          style={{ height }}
          sandbox={GENERATIVE_UI_IFRAME_SANDBOX}
          srcDoc={srcDoc}
          title="Generated interactive interface"
        />
      )}
    </div>
  );
});
