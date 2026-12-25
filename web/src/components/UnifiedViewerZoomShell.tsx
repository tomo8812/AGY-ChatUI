import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  clampZoomScale,
  VIEWER_DEFAULT_SCALE,
  VIEWER_MAX_SCALE,
  VIEWER_MIN_SCALE,
} from '../utils/contentZoom';
import { useUnifiedViewerZoom, type DragPanMode } from '../hooks/useUnifiedViewerZoom';

export interface UnifiedViewerZoomShellProps {
  resetKey: string;
  /** Optional revision/content key: re-measures content and clamps scroll bounds without resetting zoom/scroll. */
  contentKey?: string;
  /** Optional extra class on the scroll container */
  scrollClassName?: string;
  /** Whether the child fills the viewport height (e.g. HTML sandbox iframe) */
  fillViewportHeight?: boolean;
  /** Optional left-side toolbar controls rendered inside the zoom toolbar (never zoomed) */
  toolbarLeft?: React.ReactNode;
  /** Fit image content to available surface at the 100% baseline. */
  fitContentToViewport?: boolean;
  /** Opt-in Mermaid chrome: keep author controls when the diagram is hidden. */
  mermaidToolbar?: { surfaceHidden: boolean };
  /** Optional app controls/banners rendered ABOVE the zoomable content surface (never zoomed) */
  controlsTop?: React.ReactNode;
  /** Optional app controls/pagination rendered BELOW the zoomable content surface (never zoomed) */
  controlsBottom?: React.ReactNode;
  /** Drag-pan interaction mode (default: 'modifier-or-surface' to preserve text selection) */
  dragPanMode?: DragPanMode;
  children: React.ReactNode;
}

interface IframeGestureBasis {
  left: number;
  top: number;
  scale: number;
}

/**
 * Unified zoom shell for all document, code, diff, table, markdown, docx, mermaid,
 * and HTML viewers. Keeps all viewer controls (toolbar, search, sheet tabs, pagination,
 * banners) strictly outside the zoomable content surface so only the file content scales.
 */
export const UnifiedViewerZoomShell: React.FC<UnifiedViewerZoomShellProps> = ({
  resetKey,
  contentKey,
  scrollClassName,
  fillViewportHeight = false,
  toolbarLeft,
  fitContentToViewport = false,
  mermaidToolbar,
  controlsTop,
  controlsBottom,
  dragPanMode = 'modifier-or-surface',
  children,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const iframeGestureBasisRef = useRef<IframeGestureBasis | null>(null);
  const mermaidScrollPosition = useRef({ left: 0, top: 0 });
  const surfaceHidden = mermaidToolbar?.surfaceHidden ?? false;
  const compactMermaid = Boolean(mermaidToolbar);

  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [innerEl, setInnerEl] = useState<HTMLDivElement | null>(null);

  const [scale, setScale] = useState<number>(VIEWER_DEFAULT_SCALE);
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [contentSize, setContentSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const setScrollContainerRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
  }, []);

  const setStageContainerRef = useCallback((el: HTMLDivElement | null) => {
    stageRef.current = el;
    setStageEl(el);
  }, []);

  const setInnerContainerRef = useCallback((el: HTMLDivElement | null) => {
    innerRef.current = el;
    setInnerEl(el);
  }, []);

  useLayoutEffect(() => {
    iframeGestureBasisRef.current = null;
    mermaidScrollPosition.current = { left: 0, top: 0 };
    setScale(VIEWER_DEFAULT_SCALE);
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [resetKey]);

  // The source view hides only the diagram surface, never the shell. Restore
  // its viewport once visible again; zero-sized hidden nodes are not measured.
  useLayoutEffect(() => {
    if (compactMermaid && !surfaceHidden) scrollRef.current?.scrollTo(mermaidScrollPosition.current);
  }, [compactMermaid, surfaceHidden]);

  // Observe scroll viewport dimensions
  useEffect(() => {
    if (!scrollEl || surfaceHidden) return;
    const measure = () => {
      const nextW = Math.max(0, Math.floor(scrollEl.clientWidth));
      const nextH = Math.max(0, Math.floor(scrollEl.clientHeight));
      setContainerSize((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }
      );
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(scrollEl);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [scrollEl, surfaceHidden]);

  // Observe unscaled inner content layout dimensions (offsetWidth/offsetHeight ignore CSS transform)
  useEffect(() => {
    const inner = innerRef.current;
    if (!inner || surfaceHidden) return;
    const measure = () => {
      const nextW = Math.max(0, inner.offsetWidth, inner.scrollWidth);
      const nextH = Math.max(0, inner.offsetHeight, inner.scrollHeight);
      setContentSize((prev) =>
        prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }
      );
      const scroller = scrollRef.current;
      if (scroller) {
        const maxLeft = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
        if (scroller.scrollLeft > maxLeft) scroller.scrollLeft = maxLeft;
        if (scroller.scrollTop > maxTop) scroller.scrollTop = maxTop;
      }
    };
    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(inner);
      return () => ro.disconnect();
    }
  }, [resetKey, contentKey, surfaceHidden]);

  const handleCommitScale = useCallback((nextScale: number) => {
    iframeGestureBasisRef.current = null;
    setScale(clampZoomScale(nextScale, VIEWER_MIN_SCALE, VIEWER_MAX_SCALE));
  }, []);

  const handleGestureEnd = useCallback(() => {
    iframeGestureBasisRef.current = null;
  }, []);

  const isDefault = scale === VIEWER_DEFAULT_SCALE;
  const isZoomedIn = scale > VIEWER_DEFAULT_SCALE;
  useLayoutEffect(()=>{
    if(fitContentToViewport && isDefault)scrollRef.current?.scrollTo({left:0,top:0});
  },[fitContentToViewport,isDefault,containerSize.width,containerSize.height]);

  const {
    isPanning,
    isSpacePanReady,
    handleExternalWheel,
    handleExternalPinch,
  } = useUnifiedViewerZoom({
    scrollEl,
    stageEl,
    // The exact content box owns focal coordinates. The outer stage can
    // include blank viewport space or a scroll tail, never part of the file.
    anchorEl: innerEl,
    committedScale: scale,
    minScale: VIEWER_DEFAULT_SCALE,
    maxScale: VIEWER_MAX_SCALE,
    enableDragPan: isZoomedIn,
    dragPanMode,
    onCommitScale: handleCommitScale,
    onGestureEnd: handleGestureEnd,
    resetKey,
  });

  // Bridge zoom gestures from sandboxed HTML iframes (`sandbox="allow-scripts"`) into the same
  // unified 3-phase zoom engine without weakening the opaque-origin sandbox boundary.
  // Crucially, the iframe->viewport coordinate basis is frozen at gesture start using the
  // committed scale (excluding any live GPU preview transform) so multi-frame pinches never
  // feed the preview scale back into distance or focal-point calculations.
  useEffect(() => {
    if (!fillViewportHeight) return;

    const getOrFreezeBasis = (iframe: HTMLIFrameElement, forceCapture: boolean): IframeGestureBasis => {
      if (!forceCapture && iframeGestureBasisRef.current) {
        return iframeGestureBasisRef.current;
      }
      const rect = iframe.getBoundingClientRect();
      const basis: IframeGestureBasis = {
        left: rect.left,
        top: rect.top,
        scale: scaleRef.current,
      };
      iframeGestureBasisRef.current = basis;
      return basis;
    };

    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (!data || typeof data !== 'object' || data.type !== 'agy-sandbox-zoom') return;

      const iframe = innerRef.current?.querySelector('iframe.html-sandbox-frame') as HTMLIFrameElement | null;
      if (!iframe || !iframe.contentWindow || event.source !== iframe.contentWindow) return;

      if (data.kind === 'wheel') {
        const deltaY = Number(data.deltaY);
        const deltaMode = Number(data.deltaMode) || 0;
        const localX = Number(data.localX);
        const localY = Number(data.localY);
        if (!Number.isFinite(deltaY) || !Number.isFinite(localX) || !Number.isFinite(localY)) return;
        const isFreshGesture = scrollRef.current?.dataset.zoomInteracting !== 'true';
        const basis = getOrFreezeBasis(iframe, isFreshGesture);
        const clientX = basis.left + localX * basis.scale;
        const clientY = basis.top + localY * basis.scale;
        handleExternalWheel(deltaY, deltaMode, clientX, clientY);
        return;
      }

      if (data.kind === 'pinch-start' || data.kind === 'pinch-move') {
        const distance = Number(data.distance);
        const localX = Number(data.localX);
        const localY = Number(data.localY);
        if (!Number.isFinite(distance) || !Number.isFinite(localX) || !Number.isFinite(localY)) return;
        const isStart = data.kind === 'pinch-start';
        const basis = getOrFreezeBasis(iframe, isStart);
        const clientX = basis.left + localX * basis.scale;
        const clientY = basis.top + localY * basis.scale;
        handleExternalPinch(isStart ? 'start' : 'move', distance * basis.scale, clientX, clientY);
        return;
      }

      if (data.kind === 'pinch-end' || data.kind === 'pinch-cancel') {
        handleExternalPinch(data.kind === 'pinch-end' ? 'end' : 'cancel');
        iframeGestureBasisRef.current = null;
      }
    };

    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      iframeGestureBasisRef.current = null;
    };
  }, [fillViewportHeight, handleExternalWheel, handleExternalPinch]);

  const viewportContent = fillViewportHeight || fitContentToViewport;
  const viewportWidth = containerSize.width || contentSize.width;
  const viewportHeight = containerSize.height || contentSize.height;
  const baseW = viewportContent ? viewportWidth : Math.max(viewportWidth, contentSize.width);
  const baseH = viewportContent ? viewportHeight : contentSize.height;

  // A single unscaled layout box inside a correctly sized scroll stage.
  // Viewport-sized media/iframes use the viewport rather than feeding their
  // transformed stage height back into the next measurement.
  const sizerStyle: React.CSSProperties =
    !isDefault && baseW > 0 && baseH > 0
      ? {
          width: `${Math.max(1, Math.ceil(baseW * scale))}px`,
          height: `${Math.max(1, Math.ceil(baseH * scale))}px`,
          overflow: 'hidden',
        }
      : {
          width: '100%',
          minHeight: '100%',
          height: viewportContent ? '100%' : undefined,
        };

  const innerStyle: React.CSSProperties = {
    width: !isDefault && viewportWidth > 0 ? `${viewportWidth}px` : '100%',
    height: viewportContent
      ? isDefault ? '100%' : viewportHeight > 0 ? `${viewportHeight}px` : '100%'
      : undefined,
    transform: isDefault ? undefined : `scale(${scale})`,
    transformOrigin: '0 0',
  };

  const showGrabCursor =
    isZoomedIn && (dragPanMode === 'direct' || isSpacePanReady);

  return (
    <div className="viewer-zoom-wrap">
      {toolbarLeft && <div className={compactMermaid ? 'mermaid-toolbar' : 'viewer-toolbar'}
        role={compactMermaid ? 'group' : undefined} aria-label={compactMermaid ? '図の操作' : undefined}>
        {toolbarLeft}
      </div>}
      {controlsTop && <div className="viewer-controls-top">{controlsTop}</div>}
      <div
        ref={setScrollContainerRef}
        hidden={surfaceHidden}
        aria-label={compactMermaid ? 'Mermaid の図' : undefined}
        role={compactMermaid ? 'group' : undefined}
        onScroll={compactMermaid ? event => {
          if (!surfaceHidden) {
            const { scrollLeft: left, scrollTop: top } = event.currentTarget;
            mermaidScrollPosition.current = { left, top };
          }
        } : undefined}
        style={containerSize.height > 0 ? ({ '--viewer-viewport-height': `${containerSize.height}px` } as React.CSSProperties) : undefined}
        className={`viewer-zoom-scroll content-zoom-surface${scrollClassName ? ` ${scrollClassName}` : ''}${showGrabCursor ? ' is-pannable' : ''}${isPanning ? ' is-panning' : ''}`}
        data-viewer-zoom-surface="true"
        data-zoom-scale={Math.round(scale * 100)}
        data-fit-mode={isDefault ? 'auto' : 'manual'}
        data-fit-content={fitContentToViewport||undefined}
        data-fill-viewport={fillViewportHeight||undefined}
      >
        <div ref={setStageContainerRef} className="viewer-zoom-stage" style={sizerStyle}>
          <div ref={setInnerContainerRef} className="viewer-zoom-content-inner" style={innerStyle}>
            {children}
          </div>
        </div>
      </div>
      {controlsBottom && <div className="viewer-controls-bottom">{controlsBottom}</div>}
    </div>
  );
};
