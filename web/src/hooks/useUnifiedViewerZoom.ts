import {useViewerPresentation} from '../components/ViewerPresentation';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  computeFocalScrollDelta,
  computePinchScale,
  computeTouchPinchGeometry,
  computeWheelZoomScale,
  type RelativeFocalPoint,
} from '../utils/contentZoom';

export interface ZoomAnchorAdapter<TAnchor = unknown> {
  /** Capture a viewer-specific focal anchor (e.g. PDF pageNum + page-local normalized coords) */
  capture: (clientX: number, clientY: number) => TAnchor | null;
  /** Synchronously adjust scroll offsets after layout commit so the captured anchor stays at (clientX, clientY) */
  restore: (anchor: TAnchor, clientX: number, clientY: number, screenScale?:number) => void;
}

export type DragPanMode = 'direct' | 'modifier-or-surface';

export interface UseUnifiedViewerZoomOptions<TAnchor = unknown> {
  /** Scroll container element */
  scrollEl: HTMLElement | null;
  /** Visual stage element that receives GPU preview transforms during gestures */
  stageEl: HTMLElement | null;
  /** Optional element whose rect represents the true scaled content bounds for focal anchoring (defaults to stageEl) */
  anchorEl?: HTMLElement | null;
  /** Optional viewer-specific anchor adapter (e.g. PDF page-level focal anchoring) */
  anchorAdapter?: ZoomAnchorAdapter<TAnchor>;
  /** Committed scale currently rendered in React */
  committedScale: number;
  /** Minimum allowed scale */
  minScale: number;
  /** Maximum allowed scale */
  maxScale: number;
  /** Whether PC mouse drag-to-pan is enabled when overflowing */
  enableDragPan?: boolean;
  /**
   * 'direct': left-click drag pans immediately on non-interactive targets (PDF, Image, SVG).
   * 'modifier-or-surface': preserves native text selection on text elements while allowing
   * drag-pan via Space+drag, Alt+drag, middle-click drag, or dragging non-text surfaces.
   */
  dragPanMode?: DragPanMode;
  /** Wheel sensitivity multiplier (default 0.0025) */
  wheelSensitivity?: number;
  /** Delay (ms) after the last wheel event before committing high-res layout/render */
  wheelCommitDelayMs?: number;
  /** Called once when a gesture ends to commit the final scale */
  onCommitScale: (nextScale: number) => void;
  /** Optional callback when a zoom gesture starts */
  onGestureStart?: () => void;
  /** Optional callback when a zoom gesture finishes or is cancelled */
  onGestureEnd?: () => void;
  /** Optional callback when a mouse drag-to-pan starts (does not pause rendering) */
  onPanStart?: () => void;
  /** Optional key that resets any in-flight gesture state (e.g. file/artifact change) */
  resetKey?: string;
}

export interface UseUnifiedViewerZoomResult {
  isPanning: boolean;
  isSpacePanReady: boolean;
  /** Feed a wheel zoom event forwarded from a sandboxed iframe into the same 3-phase zoom engine */
  handleExternalWheel: (deltaY: number, deltaMode: number, clientX: number, clientY: number) => void;
  /** Feed a pinch gesture event forwarded from a sandboxed iframe into the same 3-phase zoom engine */
  handleExternalPinch: (
    kind: 'start' | 'move' | 'end' | 'cancel',
    distance?: number,
    clientX?: number,
    clientY?: number
  ) => void;
}

// Release at or below this outer-card scale dismisses the viewer.
// Allow a slightly deeper shrink before dismissal; file zoom's fit is unchanged.
const VIEWER_DISMISS_SCALE=.65;

interface ActiveGestureState<TAnchor = unknown> {
  kind: 'wheel' | 'touch' | 'safari' | 'iframe';
  pinchStartDistance: number;
  presentationScale:number;
  presentationStartScale:number;
  startClientX:number;startClientY:number;
  curClientX:number;curClientY:number;
  presentationActive: boolean;
  baseScale: number;
  liveScale: number;
  scrollRectLeft: number;
  scrollRectTop: number;
  startStageRect: DOMRect;
  startViewportWidth:number;
  startViewportHeight:number;
  startClientWidth:number;startClientHeight:number;
  startAnchorWidth: number;
  startAnchorHeight: number;
  startPointerX: number;
  startPointerY: number;
  curPointerX: number;
  curPointerY: number;
  /** Focal point relative to stageEl's un-transformed top-left (for GPU translate3d+scale preview) */
  focalStageX: number;
  focalStageY: number;
  /** Focal point relative to anchorEl's un-transformed top-left (for fallback relative anchoring) */
  focalAnchorX: number;
  focalAnchorY: number;
  /** Optional custom anchor captured at gesture start (e.g. PDF pageNum + page-local normalized coords) */
  customAnchor: TAnchor | null;
}

type PendingFocalAnchor<TAnchor = unknown> =
  | { kind: 'custom'; anchor: TAnchor; clientX: number; clientY: number }
  | { kind: 'relative'; focal: RelativeFocalPoint };

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('button, a, input, select, textarea, label, [role="button"]'));
}

function isEditableFocusedElement(): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  const tag = active.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || active.isContentEditable;
}

function isNonTextPanSurface(
  target: EventTarget | null,
  scrollEl: HTMLElement,
  stageEl: HTMLElement | null
): boolean {
  if (!(target instanceof Element)) return false;
  if (target === scrollEl || target === stageEl) return true;
  if (target.closest('img, canvas, svg')) return true;
  return false;
}

/**
 * Unified, 3-phase (start -> GPU preview update -> commit) zoom & pan engine
 * shared by all file viewers (PDF, PPTX, Image, SVG, DOCX, Markdown, Code, Diff,
 * CSV/Excel, Mermaid, HTML).
 */
export function useUnifiedViewerZoom<TAnchor = unknown>({
  scrollEl,
  stageEl,
  anchorEl = null,
  anchorAdapter,
  committedScale,
  minScale,
  maxScale,
  enableDragPan = true,
  dragPanMode = 'direct',
  wheelSensitivity = 0.0025,
  wheelCommitDelayMs = 140,
  onCommitScale,
  onGestureStart,
  onGestureEnd,
  onPanStart,
  resetKey,
}: UseUnifiedViewerZoomOptions<TAnchor>): UseUnifiedViewerZoomResult {
  const presentation=useViewerPresentation();
  const [isPanning, setIsPanning] = useState(false);
  const [isSpacePanReady, setIsSpacePanReady] = useState(false);

  const pendingAnchorRef = useRef<PendingFocalAnchor<TAnchor> | null>(null);
  const gestureRef = useRef<ActiveGestureState<TAnchor> | null>(null);
  const gestureActiveFlagRef = useRef(false);
  const releaseLayoutMotionRef=useRef<(()=>void)|null>(null);
  const rafIdRef = useRef<number | null>(null);
  const wheelCommitTimerRef = useRef<number | null>(null);
  const spacePressedRef = useRef(false);

  const latestRef = useRef({
    presentation,
    scrollEl,
    stageEl,
    anchorEl,
    anchorAdapter,
    committedScale,
    minScale,
    maxScale,
    wheelSensitivity,
    wheelCommitDelayMs,
    onCommitScale,
    onGestureStart,
    onGestureEnd,
    onPanStart,
  });
  latestRef.current = {
    presentation,
    scrollEl,
    stageEl,
    anchorEl,
    anchorAdapter,
    committedScale,
    minScale,
    maxScale,
    wheelSensitivity,
    wheelCommitDelayMs,
    onCommitScale,
    onGestureStart,
    onGestureEnd,
    onPanStart,
  };

  const clearTimersAndPreview = useCallback(() => {
    const { scrollEl: sc, stageEl: st, committedScale: curScale } = latestRef.current;
    if (rafIdRef.current !== null) {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (wheelCommitTimerRef.current !== null) {
      window.clearTimeout(wheelCommitTimerRef.current);
      wheelCommitTimerRef.current = null;
    }
    if (st) {
      st.style.transform = '';
      st.style.willChange = '';
    }
    if (sc) {
      delete sc.dataset.zoomInteracting;
      sc.dataset.zoomScale = String(Math.round(curScale * 100));
    }
  }, []);

  const notifyGestureEndedIfActive = useCallback(() => {
    const release=releaseLayoutMotionRef.current;releaseLayoutMotionRef.current=null;release?.();
    if (gestureActiveFlagRef.current) {
      gestureActiveFlagRef.current = false;
      latestRef.current.onGestureEnd?.();
    }
  }, []);

  const cancelActiveGesture = useCallback(() => {
    if(gestureRef.current?.presentationActive)latestRef.current.presentation?.recover();
    gestureRef.current = null;
    pendingAnchorRef.current = null;
    clearTimersAndPreview();
    notifyGestureEndedIfActive();
  }, [clearTimersAndPreview, notifyGestureEndedIfActive]);

  // Reset gesture state cleanly when switching files/views
  useEffect(() => {
    cancelActiveGesture();
  }, [resetKey, cancelActiveGesture]);

  // Cancel any in-flight gesture if the scroll container resizes mid-gesture
  useEffect(() => {
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const nextW = Math.round(scrollEl.clientWidth);
      const nextH = Math.round(scrollEl.clientHeight);
      const active=gestureRef.current;
      // A resize notification may have been queued before direct input.
      // The actual viewport at gesture start is the cancellation baseline.
      if(active&&(Math.abs(nextW-active.startClientWidth)>1||Math.abs(nextH-active.startClientHeight)>1)){
        cancelActiveGesture();
      }
    });
    ro.observe(scrollEl);
    return () => ro.disconnect();
  }, [scrollEl, cancelActiveGesture]);

  const restoreFocalAnchor = useCallback((pending: PendingFocalAnchor<TAnchor>) => {
    const {scrollEl:sc,stageEl:st,anchorEl:aEl,anchorAdapter:adapter,presentation:viewer}=latestRef.current;
    if(!sc)return;
    const p=pending.kind==='custom'?{x:pending.clientX,y:pending.clientY}:{x:pending.focal.clientX,y:pending.focal.clientY};
    const screen=viewer?.toScreen(p)??{point:p,scale:1};
    if(pending.kind==='custom'){
      adapter?.restore(pending.anchor,screen.point.x,screen.point.y,screen.scale);
      return;
    }
    const target=aEl??st;if(!target)return;
    const {deltaX,deltaY}=computeFocalScrollDelta(target.getBoundingClientRect(),{...pending.focal,clientX:screen.point.x,clientY:screen.point.y});
    if(Math.abs(deltaX)>.5)sc.scrollLeft=Math.max(0,sc.scrollLeft+deltaX/screen.scale);
    if(Math.abs(deltaY)>.5)sc.scrollTop=Math.max(0,sc.scrollTop+deltaY/screen.scale);
  }, []);

  // After React commits `committedScale`, clear preview transform, abort any stale
  // in-flight gesture (e.g. external scale change), and synchronously restore the exact focal anchor.
  useLayoutEffect(() => {
    if (gestureRef.current) {
      gestureRef.current = null;
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
    }

    const st = stageEl;
    const sc = scrollEl;
    if (st) {
      st.style.transform = '';
      st.style.willChange = '';
    }
    if (sc) {
      delete sc.dataset.zoomInteracting;
      sc.dataset.zoomScale = String(Math.round(committedScale * 100));
    }

    const pending = pendingAnchorRef.current;
    if (pending && sc) {
      pendingAnchorRef.current = null;
      restoreFocalAnchor(pending);
    }

    notifyGestureEndedIfActive();
  }, [committedScale, scrollEl, stageEl, anchorEl, notifyGestureEndedIfActive, restoreFocalAnchor]);

  const externalHandlersRef = useRef<{
    wheel: (deltaY: number, deltaMode: number, clientX: number, clientY: number) => void;
    pinch: (kind: 'start' | 'move' | 'end' | 'cancel', distance?: number, clientX?: number, clientY?: number) => void;
  }>({
    wheel: () => {},
    pinch: () => {},
  });

  // Gesture event listeners (Wheel Ctrl/Meta + Touch 2-finger pinch + Safari gesture*)
  useEffect(() => {
    if (!scrollEl) return;

    const beginGesture = (kind: ActiveGestureState<TAnchor>['kind'], clientX: number, clientY: number): ActiveGestureState<TAnchor> | null => {
      if (gestureRef.current) cancelActiveGesture();
      const {
        scrollEl: sc,
        stageEl: st,
        anchorEl: aEl,
        anchorAdapter: adapter,
        committedScale: curScale,
        onGestureStart: notifyStart,presentation:viewer,
      } = latestRef.current;
      if (!sc || !st) return null;
      const releaseLayout=viewer?.holdLayout();
      const basis=kind==='iframe'?undefined:viewer?.begin(kind==='touch'||kind==='safari');
      if(viewer&&kind!=='iframe'&&!basis){releaseLayout?.();return null;}
      // A new direct gesture can arrive before React flushes the prior
      // scale commit. Acquire first, then release the outgoing hold.
      releaseLayoutMotionRef.current?.();
      releaseLayoutMotionRef.current=releaseLayout??null;

      if (!gestureActiveFlagRef.current) {
        gestureActiveFlagRef.current = true;
        notifyStart?.();
      }

      const scRect=basis?.rect(sc.getBoundingClientRect())??sc.getBoundingClientRect();
      const stRect=basis?.rect(st.getBoundingClientRect())??st.getBoundingClientRect();
      const targetAnchorEl = aEl ?? st;
      const anchorRect = targetAnchorEl === st ? stRect : basis?.rect(targetAnchorEl.getBoundingClientRect())??targetAnchorEl.getBoundingClientRect();

      const startAnchorWidth = Math.max(1, anchorRect.width);
      const startAnchorHeight = Math.max(1, anchorRect.height);
      const pointer=basis?.point({x:clientX,y:clientY})??{x:clientX,y:clientY};
      const startPointerX=pointer.x-scRect.left;
      const startPointerY=pointer.y-scRect.top;

      const stageOriginX = stRect.left - scRect.left + sc.scrollLeft;
      const stageOriginY = stRect.top - scRect.top + sc.scrollTop;
      const focalStageX = sc.scrollLeft + startPointerX - stageOriginX;
      const focalStageY = sc.scrollTop + startPointerY - stageOriginY;

      const anchorOriginX = anchorRect.left - scRect.left + sc.scrollLeft;
      const anchorOriginY = anchorRect.top - scRect.top + sc.scrollTop;
      const focalAnchorX = sc.scrollLeft + startPointerX - anchorOriginX;
      const focalAnchorY = sc.scrollTop + startPointerY - anchorOriginY;

      // Custom anchors measure the painted page in screen coordinates,
      // even while the outer card finishes a presentation motion.
      const customAnchor = adapter ? adapter.capture(
        clientX,clientY
      ) : null;

      sc.dataset.zoomInteracting = 'true';
      st.style.transformOrigin = '0 0';
      st.style.willChange = 'transform';

      const g: ActiveGestureState<TAnchor> = {
        kind,pinchStartDistance:0,presentationScale:basis?.scale??1,presentationStartScale:basis?.scale??1,
        presentationActive:(basis?.scale??1)<1,
        startClientX:clientX,startClientY:clientY,curClientX:clientX,curClientY:clientY,
        startStageRect:stRect,startViewportWidth:scRect.width,startViewportHeight:scRect.height,
        startClientWidth:sc.clientWidth,startClientHeight:sc.clientHeight,
        baseScale: curScale,
        liveScale: curScale,
        scrollRectLeft: scRect.left,
        scrollRectTop: scRect.top,
        startAnchorWidth,
        startAnchorHeight,
        startPointerX,
        startPointerY,
        curPointerX: startPointerX,
        curPointerY: startPointerY,
        focalStageX,
        focalStageY,
        focalAnchorX,
        focalAnchorY,
        customAnchor,
      };
      gestureRef.current = g;
      return g;
    };

    const drawGesture = (g:ActiveGestureState<TAnchor>) => {
      const {scrollEl:sc,stageEl:st,presentation:viewer}=latestRef.current;
      if(!sc||!st)return;
      const ratio=g.liveScale/Math.max(.0001,g.baseScale);
      let tx=g.curPointerX-g.startPointerX+g.focalStageX*(1-ratio);
      let ty=g.curPointerY-g.startPointerY+g.focalStageY*(1-ratio);
      if(sc.dataset.fitContent==='true'){
        // A fit-sized spatial stage cannot be dragged outside its legal
        // pan limits. At 100% its origin is exactly the viewport origin.
        const w=g.startStageRect.width*ratio,h=g.startStageRect.height*ratio;
        const dx=g.scrollRectLeft-g.startStageRect.left,dy=g.scrollRectTop-g.startStageRect.top;
        tx=Math.min(dx,Math.max(dx+g.startViewportWidth-w,tx));
        ty=Math.min(dy,Math.max(dy+g.startViewportHeight-h,ty));
      }
      st.style.transform=`translate3d(${tx.toFixed(2)}px,${ty.toFixed(2)}px,0) scale(${ratio.toFixed(5)})`;
      sc.dataset.zoomScale=String(Math.round(g.liveScale*100));
      if(g.presentationScale<1&&viewer){
        g.presentationActive=true;
        // The same pointer stream now moves the whole native dialog; no
        // other gesture listener or duplicate file surface participates.
        viewer.update(g.presentationScale,
          {x:g.startClientX,y:g.startClientY},
          {x:g.curClientX,y:g.curClientY});
      }else if(g.presentationActive){
        viewer?.update(1,{x:g.startClientX,y:g.startClientY},{x:g.curClientX,y:g.curClientY});
        g.presentationActive=false;viewer?.recover(false);
      }
    };
    const schedulePreviewFrame=()=>{
      if(rafIdRef.current!==null)return;
      rafIdRef.current=window.requestAnimationFrame(()=>{
        rafIdRef.current=null;
        const g=gestureRef.current;if(g)drawGesture(g);
      });
    };

    const finishGesture = () => {
      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
        wheelCommitTimerRef.current = null;
      }
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }

      const g = gestureRef.current;
      gestureRef.current = null;
      if (!g) {
        notifyGestureEndedIfActive();
        return;
      }

      const { committedScale: curCommitted, onCommitScale: commit, presentation:viewer } = latestRef.current;
      const finalScale = g.liveScale;
      // Finger release settles the currently visible dialog position. This
      // replaces the old threshold-triggered DOM click/instant close.
      if(viewer&&g.presentationScale<1){
        drawGesture(g);
        // A recovering document retains its page/flow anchor even while
        // the whole dialog is scaled. A refused close can recover it too.
        const clientX=g.scrollRectLeft+g.startPointerX,clientY=g.scrollRectTop+g.startPointerY;
        pendingAnchorRef.current=g.customAnchor!==null
          ?{kind:'custom',anchor:g.customAnchor,clientX,clientY}
          :{kind:'relative',focal:{relX:g.focalAnchorX/g.startAnchorWidth,relY:g.focalAnchorY/g.startAnchorHeight,clientX,clientY}};
        clearTimersAndPreview();
        if(Math.abs(finalScale-curCommitted)>=.0005)commit(finalScale);
        else pendingAnchorRef.current=null;
        notifyGestureEndedIfActive();
        if(g.presentationScale<=VIEWER_DISMISS_SCALE)viewer.dismiss();
        else viewer.recover();
        return;
      }
      if(g.presentationActive){drawGesture(g);viewer?.recover();}

      const finalClientX = g.scrollRectLeft + g.curPointerX;
      const finalClientY = g.scrollRectTop + g.curPointerY;

      if (g.customAnchor !== null) {
        pendingAnchorRef.current = {
          kind: 'custom',
          anchor: g.customAnchor,
          clientX: finalClientX,
          clientY: finalClientY,
        };
      } else {
        pendingAnchorRef.current = {
          kind: 'relative',
          focal: {
            relX: g.focalAnchorX / g.startAnchorWidth,
            relY: g.focalAnchorY / g.startAnchorHeight,
            clientX: finalClientX,
            clientY: finalClientY,
          },
        };
      }

      if (Math.abs(finalScale - curCommitted) < 0.0005) {
        const pending = pendingAnchorRef.current;
        pendingAnchorRef.current = null;
        clearTimersAndPreview();
        // Moving both fingers at the same scale is a real pan, not a preview
        // that should spring back. Wheel no-ops do not alter the scroll.
        if (pending && g.kind !== 'wheel' &&
            (g.curPointerX !== g.startPointerX || g.curPointerY !== g.startPointerY)) {
          restoreFocalAnchor(pending);
        }
        notifyGestureEndedIfActive();
        return;
      }
      // Single layout commit, retaining the exact captured focal point.
      commit(finalScale);
    };

    const processWheelZoom = (deltaY: number, deltaMode: number, clientX: number, clientY: number) => {
      const { minScale: minS, maxScale: maxS, wheelSensitivity: sens, wheelCommitDelayMs: delay } = latestRef.current;

      let g = gestureRef.current;
      if (g && g.kind !== 'wheel') return;
      const continuing=Boolean(g);
      if (!g) {
        g = beginGesture('wheel', clientX, clientY);
        if (!g) return;
      }

      const nextScale = computeWheelZoomScale(g.liveScale, deltaY, deltaMode, minS, maxS, sens);
      if (Math.abs(nextScale - g.liveScale) >= 0.0002) {
        g.liveScale = nextScale;
        // beginGesture has already transformed the first wheel point if
        // it interrupted a moving presentation.
        if(continuing){
          const pointer=latestRef.current.presentation?.toLayout({x:clientX,y:clientY})??{x:clientX,y:clientY};
          g.curPointerX = pointer.x - g.scrollRectLeft;
          g.curPointerY = pointer.y - g.scrollRectTop;
        }
        schedulePreviewFrame();
      }

      if (wheelCommitTimerRef.current !== null) {
        window.clearTimeout(wheelCommitTimerRef.current);
      }
      wheelCommitTimerRef.current = window.setTimeout(finishGesture, delay);
    };

    const processPinch = (
      kind: 'start' | 'move' | 'end' | 'cancel',
      distance = 0,
      centerX = 0,
      centerY = 0,
      input: 'touch' | 'safari' | 'iframe' = 'touch'
    ) => {
      if (kind === 'start') {
        if (distance <= 4) return;
        // Safari may emit both touch and gesture events for one physical pinch.
        // The touch sequence owns that gesture; never run both streams.
        if (gestureRef.current?.kind === 'touch' && input === 'safari') return;
        const g = beginGesture(input, centerX, centerY);
        if (g) g.pinchStartDistance = distance;
        return;
      }

      const g = gestureRef.current;
      if (!g || g.kind !== input) return;
      if (kind === 'cancel') {
        cancelActiveGesture();
        return;
      }
      if (kind === 'end') {
        finishGesture();
        return;
      }

      if (distance <= 0 || g.pinchStartDistance <= 4) return;
      const { minScale: minS, maxScale: maxS } = latestRef.current;
      const initialScale=g.baseScale*g.presentationStartScale;
      const nextScale=computePinchScale(initialScale,g.pinchStartDistance,distance,minS,maxS);
      const rawScale=initialScale*distance/g.pinchStartDistance;
      g.presentationScale=latestRef.current.presentation&&input!=='iframe'?Math.min(1,rawScale/minS):1;
      g.liveScale = nextScale;
      g.curClientX=centerX; g.curClientY=centerY;
      g.curPointerX = centerX - g.scrollRectLeft;
      g.curPointerY = centerY - g.scrollRectTop;
      schedulePreviewFrame();
    };

    externalHandlersRef.current = {
      wheel: processWheelZoom,
      // Opaque sandbox content may send arbitrary messages. It owns only file zoom, never the outer dialog dismissal.
      pinch: (kind,distance,x,y)=>processPinch(kind,distance,x,y,'iframe'),
    };

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      processWheelZoom(e.deltaY, e.deltaMode, e.clientX, e.clientY);
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length > 2) {
        if (gestureRef.current?.kind === 'touch') cancelActiveGesture();
        e.preventDefault();
        return;
      }
      if (e.touches.length === 2) {
        e.preventDefault();
        e.stopPropagation();
        const geom = computeTouchPinchGeometry(e.touches[0], e.touches[1]);
        processPinch('start', geom.distance, geom.centerX, geom.centerY);
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2) return;
      e.preventDefault();
      e.stopPropagation();
      const geom = computeTouchPinchGeometry(e.touches[0], e.touches[1]);
      processPinch('move', geom.distance, geom.centerX, geom.centerY);
    };

    const endPinch = (e: TouchEvent) => {
      if (gestureRef.current?.kind !== 'touch') return;
      if (e.type === 'touchcancel') processPinch('cancel');
      else if (e.touches.length < 2) processPinch('end');
    };

    const handleSafariGesture = (e: Event) => {
      e.preventDefault();
      e.stopPropagation();
      if (gestureRef.current?.kind === 'touch') return;
      const event = e as Event & {scale?: number; clientX?: number; clientY?: number};
      const rect = scrollEl.getBoundingClientRect();
      const x = Number.isFinite(event.clientX) ? event.clientX! : rect.left + rect.width / 2;
      const y = Number.isFinite(event.clientY) ? event.clientY! : rect.top + rect.height / 2;
      if (e.type === 'gesturestart') processPinch('start', 100, x, y, 'safari');
      if (e.type === 'gesturechange' && Number.isFinite(event.scale)) processPinch('move', 100 * event.scale!, x, y, 'safari');
      if (e.type === 'gestureend') processPinch('end', 0, x, y, 'safari');
    };

    scrollEl.addEventListener('wheel', handleWheel, { passive: false });
    scrollEl.addEventListener('touchstart', handleTouchStart, { passive: false });
    scrollEl.addEventListener('touchmove', handleTouchMove, { passive: false });
    scrollEl.addEventListener('touchend', endPinch, { passive: true });
    scrollEl.addEventListener('touchcancel', endPinch, { passive: true });
    scrollEl.addEventListener('gesturestart', handleSafariGesture, { passive: false });
    scrollEl.addEventListener('gesturechange', handleSafariGesture, { passive: false });
    scrollEl.addEventListener('gestureend', handleSafariGesture, { passive: false });

    return () => {
      externalHandlersRef.current = { wheel: () => {}, pinch: () => {} };
      scrollEl.removeEventListener('wheel', handleWheel);
      scrollEl.removeEventListener('touchstart', handleTouchStart);
      scrollEl.removeEventListener('touchmove', handleTouchMove);
      scrollEl.removeEventListener('touchend', endPinch);
      scrollEl.removeEventListener('touchcancel', endPinch);
      scrollEl.removeEventListener('gesturestart', handleSafariGesture);
      scrollEl.removeEventListener('gesturechange', handleSafariGesture);
      scrollEl.removeEventListener('gestureend', handleSafariGesture);
      cancelActiveGesture();
    };
  }, [scrollEl, clearTimersAndPreview, cancelActiveGesture, notifyGestureEndedIfActive, restoreFocalAnchor]);

  const handleExternalWheel = useCallback(
    (deltaY: number, deltaMode: number, clientX: number, clientY: number) => {
      externalHandlersRef.current.wheel(deltaY, deltaMode, clientX, clientY);
    },
    []
  );

  const handleExternalPinch = useCallback(
    (kind: 'start' | 'move' | 'end' | 'cancel', distance?: number, clientX?: number, clientY?: number) => {
      externalHandlersRef.current.pinch(kind, distance, clientX, clientY);
    },
    []
  );

  // Track Space key for grab-to-pan in text-selectable document viewers
  useEffect(() => {
    if (!scrollEl || !enableDragPan || dragPanMode !== 'modifier-or-surface') {
      spacePressedRef.current = false;
      setIsSpacePanReady(false);
      return;
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat && !isEditableFocusedElement()) {
        spacePressedRef.current = true;
        setIsSpacePanReady(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spacePressedRef.current = false;
        setIsSpacePanReady(false);
      }
    };
    const onBlur = () => {
      spacePressedRef.current = false;
      setIsSpacePanReady(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      spacePressedRef.current = false;
      setIsSpacePanReady(false);
    };
  }, [scrollEl, enableDragPan, dragPanMode]);

  // PC Mouse drag-to-pan when content overflows the scroll container
  useEffect(() => {
    if (!scrollEl || !enableDragPan) return;

    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startScrollLeft = 0;
    let startScrollTop = 0;

    const handleMouseDown = (e: MouseEvent) => {
      const isMiddle = e.button === 1;
      const isLeft = e.button === 0;
      if (!isLeft && !isMiddle) return;
      if (isInteractiveTarget(e.target)) return;

      const canPanX = scrollEl.scrollWidth > scrollEl.clientWidth + 1;
      const canPanY = scrollEl.scrollHeight > scrollEl.clientHeight + 1;
      if (!canPanX && !canPanY) return;

      if (dragPanMode === 'modifier-or-surface' && !isMiddle) {
        const hasModifier = spacePressedRef.current || e.altKey;
        const onPanSurface = isNonTextPanSurface(e.target, scrollEl, latestRef.current.stageEl);
        if (!hasModifier && !onPanSurface) {
          // Allow native browser text selection & copy inside zoomed documents
          return;
        }
      }

      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      startScrollLeft = scrollEl.scrollLeft;
      startScrollTop = scrollEl.scrollTop;
      setIsPanning(true);
      latestRef.current.onPanStart?.();
      e.preventDefault();
    };

    const handleMouseMove = (e: MouseEvent) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      scrollEl.scrollLeft = startScrollLeft - dx;
      scrollEl.scrollTop = startScrollTop - dy;
    };

    const handleMouseUp = () => {
      if (!dragging) return;
      dragging = false;
      setIsPanning(false);
    };

    scrollEl.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    window.addEventListener('blur', handleMouseUp);

    return () => {
      scrollEl.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
      window.removeEventListener('blur', handleMouseUp);
    };
  }, [scrollEl, enableDragPan, dragPanMode]);

  return {
    isPanning,
    isSpacePanReady,
    handleExternalWheel,
    handleExternalPinch,
  };
}
