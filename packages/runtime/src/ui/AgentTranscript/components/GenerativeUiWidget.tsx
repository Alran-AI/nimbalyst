import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAtomValue } from 'jotai';
import { isDarkThemeAtom } from '../../../store/atoms/theme';
import { MaterialSymbol } from '../../icons/MaterialSymbol';
import { copyToClipboard } from '../../../utils/clipboard';
import {
  GENERATIVE_UI_HANDSHAKE_MESSAGE,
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
/**
 * Consecutive self-navigations tolerated before the widget is blocked
 * outright. A document that navigates on every load (deliberate) must not
 * produce an endless remount loop.
 */
const MAX_NAV_RESETS = 3;
/**
 * Grace window after the iframe's `load` event for our document's handshake
 * to arrive. The spec fires the nested document's load before the iframe
 * element's load, but both (and the handshake's message task) are separate
 * tasks, so in real engines the host load can run first; a legitimate
 * handshake then lands milliseconds later. A foreign page can never deliver
 * the token, so settling without one is a self-navigation.
 */
const HANDSHAKE_SETTLE_MS = 200;

interface GenerativeUiWidgetProps {
  /** Raw HTML from the `generative-ui` fenced block. */
  code: string;
}

/**
 * Renders a model-generated interactive interface (Generative UI) inside the
 * transcript. The document is model output, so it runs in a sandboxed iframe
 * (`allow-scripts` only, opaque origin) under an app-owned CSP installed in
 * the wrapper head before any model content is parsed (see
 * `generativeUiDoc.ts` for what is and is not blocked).
 *
 * Self-navigation defense: the CSP cannot stop the iframe navigating ITSELF
 * to an external URL in any engine we test (the `navigate-to` directive is
 * not implemented), so the widget enforces it: each srcdoc embeds a random
 * handshake token the bridge posts when the document's OWN load event fires
 * (delivered before the host's iframe load event). Exactly one load per
 * srcdoc commit is allowed, and only one preceded by that handshake:
 * a load without the handshake means our document was destroyed before its
 * own load (e.g. a synchronous `location.href` during the first parse), and
 * any second load means a later navigation — both remount the frame with
 * our srcdoc; repeated attempts block the widget.
 */
export const GenerativeUiWidget = React.memo(function GenerativeUiWidget({
  code
}: GenerativeUiWidgetProps) {
  const isDark = useAtomValue(isDarkThemeAtom);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [settled, setSettled] = useState(() => isCompleteGenerativeUiDoc(code));
  const [height, setHeight] = useState(MIN_WIDGET_HEIGHT);
  const [frameKey, setFrameKey] = useState(0);
  const [navBlocked, setNavBlocked] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const navResetsRef = useRef(0);
  /**
   * Armed by each srcdoc commit / remount: exactly one `load` is allowed,
   * and only one that is accompanied by the document's handshake.
   */
  const loadPendingRef = useRef(false);
  /** True between the iframe's load event and the settled decision. */
  const loadArrivedRef = useRef(false);
  /** Set by a matching handshake message; cleared when armed. */
  const markerSeenRef = useRef(false);
  /** Pending settle timer for a load that is still waiting on its handshake. */
  const settleTimerRef = useRef<number | null>(null);

  // Per-commit random token; model content cannot know or forge it.
  const docToken = useMemo(() => crypto.randomUUID(), [code, isDark, settled]);
  const docTokenRef = useRef(docToken);
  const srcDoc = useMemo(
    () =>
      settled ? buildGenerativeUiSrcDoc(code, { isDark, handshakeToken: docToken }) : undefined,
    [settled, code, isDark, docToken]
  );
  const srcDocRef = useRef(srcDoc);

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

  // Whenever srcDoc (re)commits, the frame must handshake before its next
  // load is legitimate — and a new widget content clears the self-navigation
  // counter.
  const clearSettleTimer = () => {
    if (settleTimerRef.current !== null) {
      window.clearTimeout(settleTimerRef.current);
      settleTimerRef.current = null;
    }
  };

  useEffect(() => {
    srcDocRef.current = srcDoc;
    if (srcDoc !== undefined) {
      docTokenRef.current = docToken;
      navResetsRef.current = 0;
      setNavBlocked(false);
      loadPendingRef.current = true;
      loadArrivedRef.current = false;
      markerSeenRef.current = false;
      clearSettleTimer();
    }
  }, [srcDoc, docToken]);

  // A remounted frame (after a navigation reset) must handshake again.
  useEffect(() => {
    if (srcDocRef.current !== undefined) {
      loadPendingRef.current = true;
      loadArrivedRef.current = false;
      markerSeenRef.current = false;
      clearSettleTimer();
    }
  }, [frameKey]);

  useEffect(() => clearSettleTimer, []);

  // Bridge messages: the handshake (token match, once per commit) legitimizes
  // the frame's next load; height reports size the iframe. Both are accepted
  // only from this widget's own iframe.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe || event.source !== iframe.contentWindow) return;
      const data = event.data as
        | { type?: unknown; height?: unknown; tok?: unknown }
        | null;
      if (!data) return;
      if (data.type === GENERATIVE_UI_HANDSHAKE_MESSAGE) {
        if (data.tok === docTokenRef.current) {
          markerSeenRef.current = true;
          settleLoad();
        }
        return;
      }
      if (data.type !== GENERATIVE_UI_HEIGHT_MESSAGE) return;
      const next = Number(data.height);
      if (!Number.isFinite(next)) return;
      setHeight(Math.min(MAX_WIDGET_HEIGHT, Math.max(MIN_WIDGET_HEIGHT, Math.ceil(next))));
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  /**
   * Settle the armed load: legitimate if the document's handshake has
   * arrived; otherwise wait up to HANDSHAKE_SETTLE_MS for it (real engines
   * deliver the host load before the handshake's message task). Settling
   * without a handshake is a self-navigation.
   */
  const settleLoad = useCallback(() => {
    // A decision needs both sides: the load event AND the handshake. A
    // handshake before the load only arms the decision; it must not consume
    // the one allowed load.
    if (!loadPendingRef.current || !loadArrivedRef.current) return;
    if (markerSeenRef.current) {
      // Both sides in: legitimate — also cancels a pending grace timer
      // (the handshake may land after the load, in real task order).
      loadPendingRef.current = false;
      loadArrivedRef.current = false;
      clearSettleTimer();
      return;
    }
    if (settleTimerRef.current !== null) return;
    settleTimerRef.current = window.setTimeout(() => {
      settleTimerRef.current = null;
      if (!loadPendingRef.current || !loadArrivedRef.current) return;
      loadPendingRef.current = false;
      loadArrivedRef.current = false;
      if (markerSeenRef.current) return;
      // The frame loaded without our document's handshake: it navigated
      // itself (e.g. location.href to an external URL) — even a synchronous
      // navigation during the very first parse lands here, because the
      // external page never posts the token.
      navResetsRef.current += 1;
      if (navResetsRef.current >= MAX_NAV_RESETS) {
        setNavBlocked(true);
        return;
      }
      setFrameKey((key) => key + 1);
    }, HANDSHAKE_SETTLE_MS);
  }, []);

  const handleFrameLoad = useCallback(() => {
    // Any load while the frame is not armed is a navigation (late or
    // repeated): reset immediately. An armed load settles via the
    // handshake (see settleLoad).
    if (!loadPendingRef.current) {
      navResetsRef.current += 1;
      if (navResetsRef.current >= MAX_NAV_RESETS) {
        setNavBlocked(true);
        return;
      }
      setFrameKey((key) => key + 1);
      return;
    }
    loadArrivedRef.current = true;
    settleLoad();
  }, [settleLoad]);

  const handleCopySource = async () => {
    await copyToClipboard(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const headerButtonClass =
    'flex items-center gap-1 px-2 py-1 text-[0.6875rem] text-[var(--nim-text-muted)] bg-transparent border-none cursor-pointer rounded-md hover:bg-[var(--nim-bg-hover)] hover:text-[var(--nim-text)] transition-colors';

  const renderFrame =
    settled && srcDoc !== undefined && !navBlocked ? (
      <iframe
        key={frameKey}
        ref={iframeRef}
        className="generative-ui-widget-frame block w-full border-none"
        style={{ height }}
        sandbox={GENERATIVE_UI_IFRAME_SANDBOX}
        srcDoc={srcDoc}
        onLoad={handleFrameLoad}
        title="Generated interactive interface"
      />
    ) : null;

  return (
    <div className="generative-ui-widget my-2 overflow-hidden rounded-md border border-[var(--nim-border)] bg-[var(--nim-bg-secondary)]">
      <div className="generative-ui-widget-header flex items-center gap-2 px-3 py-1.5 border-b border-[var(--nim-border)]">
        <MaterialSymbol icon="widgets" size={14} className="text-[var(--nim-text-faint)]" />
        <span className="text-[0.6875rem] font-semibold tracking-wide text-[var(--nim-text-muted)]">
          {navBlocked ? 'Blocked' : 'Interactive'}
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
      ) : navBlocked ? (
        <div className="generative-ui-widget-blocked px-3 py-4 text-xs text-[var(--nim-text-muted)]">
          This widget tried to navigate away and was blocked. Its source is shown in the source view.
        </div>
      ) : !settled || srcDoc === undefined ? (
        <div className="generative-ui-widget-generating flex items-center gap-2 px-3 py-4 text-xs text-[var(--nim-text-muted)]">
          <MaterialSymbol icon="widgets" size={16} className="animate-pulse text-[var(--nim-primary)]" />
          <span>Generating interface&hellip;</span>
        </div>
      ) : (
        renderFrame
      )}
    </div>
  );
});
