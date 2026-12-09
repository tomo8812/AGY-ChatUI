import React, { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { UnifiedViewerZoomShell } from './UnifiedViewerZoomShell';
import './markdown-mermaid-fullscreen.css';

const handsetQuery = '(min-width: 375px) and (max-width: 430px) and (orientation: portrait) and (pointer: coarse)';
const desktopQuery = '(hover: hover) and (pointer: fine)';
type FullscreenMode = 'handset' | 'desktop';

function viewerMode(): FullscreenMode | undefined {
  if (typeof window.matchMedia !== 'function' || typeof HTMLDialogElement === 'undefined' ||
      typeof HTMLDialogElement.prototype.showModal !== 'function') return;
  if (window.matchMedia(handsetQuery).matches) return 'handset';
  if (document.documentElement.dataset.deviceClass === 'desktop' && window.matchMedia(desktopQuery).matches) return 'desktop';
}

export function useMarkdownMermaidFullscreen(eligible: boolean, code: string, diagramValid: boolean, updatePending: boolean) {
  const [request, setRequest] = useState<{ code: string; inlineHeight: number; mode: FullscreenMode } | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const inlineRef = useRef<HTMLDivElement>(null);
  const fullRef = useRef<HTMLDivElement>(null);

  // Keep the single sanitized SVG in a stable portal target. Opening moves its
  // DOM rather than parsing a second SVG or duplicating marker/label IDs.
  useLayoutEffect(() => {
    if (!eligible) return;
    const media = [handsetQuery, desktopQuery].map(query => window.matchMedia?.(query));
    const sync = () => {
      // Once open, keep the dialog through rotation/resize. Recheck surface
      // support only when opening a new view.
      if (viewerMode()) setHost(prev => prev ?? document.createElement('div'));
    };
    sync();
    for (const query of media) query?.addEventListener('change', sync);
    return () => { for (const query of media) query?.removeEventListener('change', sync); };
  }, [eligible]);

  const active = eligible && diagramValid && request?.code === code ? request : null;
  useLayoutEffect(() => {
    if (request && !active) setRequest(null);
    const anchor = active ? fullRef.current : inlineRef.current;
    if (eligible && host && anchor && host.parentNode !== anchor) anchor.append(host);
  }, [active, eligible, host, request]);

  const open = (event: React.MouseEvent<HTMLButtonElement>) => {
    const inline = inlineRef.current;
    const mode = viewerMode();
    if (!eligible || !diagramValid || updatePending || !host || !inline || !mode) return;
    // Touch taps do not necessarily focus a button in WebKit. Set the native
    // dialog's return focus explicitly, without moving the reading rail.
    event.currentTarget.focus({ preventScroll: true });
    // Preserve the unscaled transcript layout while the live SVG is in the dialog.
    setRequest({ code, inlineHeight: inline.offsetHeight, mode });
  };
  return {
    supported: eligible && Boolean(host) && diagramValid,
    openingDisabled: updatePending,
    active,
    open,
    close: () => setRequest(null),
    inlineRef,
    fullRef,
    host: eligible ? host : null,
  };
}

interface FullscreenProps {
  code: string;
  diagramRef: React.Ref<HTMLDivElement>;
  onClose: () => void;
  mode: FullscreenMode;
}

const reducedMotionQuery = '(prefers-reduced-motion: reduce)';
const chromeSelector = ':scope > .markdown-mermaid-fullscreen-header, :scope > .viewer-zoom-wrap > .mermaid-toolbar';
const transitionalChromeOpacity = 0.72;

function animateFullscreenChrome(dialog: HTMLDialogElement, previous: Animation[], exiting: boolean) {
  // The rendered diagram is not a transition layer. It is the only live SVG:
  // moving or fading the fullscreen surface would uncover its now-empty slot.
  // Keep both the opaque canvas and the chart fixed and animate only chrome.
  const parts = Array.from(dialog.querySelectorAll<HTMLElement>(chromeSelector))
    .filter(part => part.getClientRects().length)
    .map(part => ({
      part,
      // When Escape interrupts entry, start at the opacity currently painted.
      from: exiting ? getComputedStyle(part).opacity : transitionalChromeOpacity,
    }));
  for (const animation of previous) animation.cancel();
  return parts.map(({ part, from }) => part.animate(
    [{ opacity: from }, { opacity: exiting ? transitionalChromeOpacity : 1 }],
    {
      duration: exiting ? 120 : 180,
      easing: exiting ? 'ease-in' : 'ease-out',
      fill: exiting ? 'forwards' : 'none',
    },
  ));
}

export function MarkdownMermaidFullscreen({ code, diagramRef, onClose, mode }: FullscreenProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const motion = useRef<Animation[]>([]);
  const dismissTimer = useRef<number | null>(null);
  const sheetPaint = useRef<Animation | null>(null);
  const stopSheetPaint = () => {
    const running = sheetPaint.current;
    sheetPaint.current = null;
    running?.cancel();
    if (ref.current) delete ref.current.dataset.mermaidSheetEntering;
  };
  const [showCode, setShowCode] = useState(false);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    const preference = window.matchMedia(reducedMotionQuery);
    if (mode === 'handset' && !preference.matches && typeof dialog.animate === 'function') {
      motion.current = animateFullscreenChrome(dialog, [], false);
      const paint = dialog.querySelector<HTMLElement>('.markdown-mermaid-fullscreen-entry-paint');
      const figure = dialog.querySelector<HTMLElement>('.markdown-mermaid-fullscreen-scroll');
      if (paint && figure && !window.matchMedia('(forced-colors: active)').matches) {
        const rect = figure.getBoundingClientRect();
        const surface = dialog.getBoundingClientRect();
        paint.style.setProperty('--mermaid-sheet-figure-top', `${Math.max(0, rect.top - surface.top)}px`);
        paint.style.setProperty('--mermaid-sheet-figure-bottom', `${Math.max(0, surface.bottom - rect.bottom)}px`);
        dialog.dataset.mermaidSheetEntering = 'true';
        // Animate just the sheet paint. The single live drawing, zoom
        // host and native modal remain fixed and continuously visible.
        const entry = paint.animate(
          [{ clipPath: 'inset(84% 0 0 0 round 24px 24px 0 0)' }, { clipPath: 'inset(0% 0 0 0 round 0 0 0 0)' }],
          { duration: 230, easing: 'cubic-bezier(.12,.78,.2,1)', fill: 'both' },
        );
        sheetPaint.current = entry;
        entry.onfinish = () => { if (sheetPaint.current === entry) stopSheetPaint(); };
      }
    }
    const settle = () => {
      if (!preference.matches) return;
      stopSheetPaint();
      for (const animation of motion.current) {
        if (animation.playState !== 'idle' && animation.playState !== 'finished') animation.finish();
      }
    };
    const confineToGeometry = () => { if (sheetPaint.current) stopSheetPaint(); };
    preference.addEventListener('change', settle);
    window.addEventListener('resize', confineToGeometry);
    return () => {
      preference.removeEventListener('change', settle);
      window.removeEventListener('resize', confineToGeometry);
      stopSheetPaint();
      if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
      dismissTimer.current = null;
      const prior = motion.current;
      motion.current = [];
      for (const animation of prior) animation.cancel();
      dialog.close();
    };
  }, [mode]);

  const requestClose = () => {
    const dialog = ref.current;
    if (!dialog || dialog.dataset.mermaidExiting) return;
    stopSheetPaint();
    if (mode === 'desktop' || typeof dialog.animate !== 'function' || window.matchMedia(reducedMotionQuery).matches) {
      onClose();
      return;
    }
    // Keep native modality and the fixed, painted SVG until we hand its host
    // back to the inline viewer in the same commit as dismounting the dialog.
    dialog.dataset.mermaidExiting = 'true';
    const exit = animateFullscreenChrome(dialog, motion.current, true);
    motion.current = exit;
    if (!exit.length) {
      onClose();
      return;
    }
    let dismissed = false;
    const finishDismiss = () => {
      if (dismissed || motion.current !== exit || ref.current !== dialog) return;
      dismissed = true;
      if (dismissTimer.current !== null) window.clearTimeout(dismissTimer.current);
      dismissTimer.current = null;
      onClose();
    };
    // A native touch close is not contingent on the browser dispatching an
    // animation completion event (e.g. after a suspended compositor).
    dismissTimer.current = window.setTimeout(finishDismiss, 250);
    void Promise.allSettled(exit.map(animation => animation.finished)).then(finishDismiss);
  };

  return createPortal(
    <dialog
      ref={ref}
      className="markdown-mermaid-fullscreen"
      data-viewer-mode={mode}
      aria-label="Mermaid 図の全画面表示"
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
        requestClose();
      }}
      onKeyDownCapture={event => {
        if (event.currentTarget.dataset.mermaidExiting && event.key !== 'Escape') {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div className="markdown-mermaid-fullscreen-entry-paint" aria-hidden="true" />
      <div className="markdown-mermaid-fullscreen-header">
        <button type="button" className="markdown-mermaid-fullscreen-close" autoFocus aria-label="全画面を閉じる" onClick={requestClose}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m6 6 12 12M18 6 6 18" /></svg>
        </button>
        <div role="group" aria-label="表示モード" className="markdown-mermaid-fullscreen-modes">
          <button type="button" aria-pressed={showCode} onClick={() => { stopSheetPaint(); setShowCode(true); }}>コード</button>
          <button type="button" aria-pressed={!showCode} onClick={() => setShowCode(false)}>プレビュー</button>
        </div>
      </div>
      {showCode && <div className="markdown-mermaid-fullscreen-source" tabIndex={0} role="region" aria-label="Mermaid コード">
        <pre className="code-pre"><code>{code}</code></pre>
      </div>}
      <UnifiedViewerZoomShell
        resetKey="fullscreen"
        scrollClassName="mermaid-zoom-scroll markdown-mermaid-fullscreen-scroll"
        fitLabel="幅に合わせる"
        dragPanMode="direct"
        ownsMessageGestures
        mermaidToolbar={{ surfaceHidden: showCode }}
      >
        <div ref={diagramRef} />
      </UnifiedViewerZoomShell>
    </dialog>,
    document.body,
  );
}
