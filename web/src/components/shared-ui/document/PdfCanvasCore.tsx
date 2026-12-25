import { ShellButton } from '../../mobile/MobileShell';
import React,{useCallback,useEffect,useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type * as PdfJsTypes from 'pdfjs-dist';
import {PdfNavigationPanel} from './PdfNavigationPanel';
import {PreviewUnavailableFallback,SpatialPinOverlay,buildPinMarkPresentation,type NormalizedArea} from '../pin';
import {useUnifiedViewerZoom,type ZoomAnchorAdapter} from '../../../hooks/useUnifiedViewerZoom';
import {computePdfAutoFitScale,findActivePdfPage} from '../../../utils/pdfFit';
import {VIEWER_DEFAULT_SCALE,VIEWER_MAX_SCALE} from '../../../utils/contentZoom';
import {closeBitmapIfOwned,commitPdfBitmapToCanvas,computeBoundedPdfDpr,isPdfRenderCancelledError,MAX_PDF_CONCURRENT_RENDERS,MAX_TOTAL_PDF_CANVAS_PIXELS,PdfRenderJobTracker,selectPdfCanvasesToRelease} from '../../../utils/pdfRenderBudget';
import {pdfBytesCache,pdfPageBitmapCache} from '../../../utils/viewerCache';
import {sha256Hex} from '../../../utils/sha256';
import {ChevronIcon} from '../../Icons';

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null;
function loadPdfJs(): Promise<typeof import('pdfjs-dist')> {
  if (!pdfjsPromise) {
    pdfjsPromise = import('pdfjs-dist').then((mod) => {
      mod.GlobalWorkerOptions.workerSrc = new URL(
        'pdfjs-dist/build/pdf.worker.min.mjs',
        import.meta.url
      ).toString();
      return mod;
    });
  }
  return pdfjsPromise;
}

const pdfScratchCanvasPool: HTMLCanvasElement[] = [];

function acquirePdfScratchCanvas(): HTMLCanvasElement {
  return pdfScratchCanvasPool.pop() ?? document.createElement('canvas');
}

function releasePdfScratchCanvas(canvas: HTMLCanvasElement): void {
  if (pdfScratchCanvasPool.length < MAX_PDF_CONCURRENT_RENDERS) {
    pdfScratchCanvasPool.push(canvas);
  }
}

function makePdfBitmapKey(url: string, pageNum: number, scale: number, dpr: number): string {
  return `${url}@p${pageNum}@s${Math.round(scale * 100)}@d${Math.round(dpr * 100)}`;
}

async function renderPdfPageToBitmap(
  doc: PdfJsTypes.PDFDocumentProxy,
  pageNum: number,
  scale: number,
  rawDpr: number,
  isCancelled: () => boolean,
  onTask?: (task: PdfJsTypes.RenderTask | null) => void
): Promise<{ bitmap: ImageBitmap | HTMLCanvasElement; cssWidth: number; cssHeight: number } | null> {
  if (isCancelled()) return null;
  const page = await doc.getPage(pageNum);
  if (isCancelled()) return null;

  const viewport = page.getViewport({ scale });
  const cssWidth = Math.max(1, Math.floor(viewport.width));
  const cssHeight = Math.max(1, Math.floor(viewport.height));
  const dpr = computeBoundedPdfDpr(cssWidth, cssHeight, rawDpr);
  const backingWidth = Math.max(1, Math.floor(cssWidth * dpr));
  const backingHeight = Math.max(1, Math.floor(cssHeight * dpr));

  const scratch = acquirePdfScratchCanvas();
  let reusedScratch = true;
  try {
    if (isCancelled()) return null;
    if (scratch.width !== backingWidth) scratch.width = backingWidth;
    if (scratch.height !== backingHeight) scratch.height = backingHeight;
    const ctx = scratch.getContext('2d');
    if (!ctx) {
      throw new Error('2D canvas context unavailable');
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const renderTask = page.render({ canvasContext: ctx, viewport, canvas: scratch });
    onTask?.(renderTask);
    if (isCancelled()) {
      renderTask.cancel();
    }
    try {
      await renderTask.promise;
    } catch (err) {
      if (isCancelled() || isPdfRenderCancelledError(err)) {
        return null;
      }
      throw err;
    } finally {
      onTask?.(null);
    }

    if (isCancelled()) return null;

    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(scratch);
        if (isCancelled()) {
          closeBitmapIfOwned(bitmap);
          return null;
        }
        return { bitmap, cssWidth, cssHeight };
      } catch {
        // Fallback to dedicated canvas copy if ImageBitmap creation fails
      }
    }

    if (isCancelled()) return null;

    // Fallback when ImageBitmap is unavailable: hand off a dedicated canvas so scratch stays reusable
    const copy = document.createElement('canvas');
    copy.width = backingWidth;
    copy.height = backingHeight;
    const copyCtx = copy.getContext('2d');
    if (copyCtx) {
      copyCtx.drawImage(scratch, 0, 0);
      return { bitmap: copy, cssWidth, cssHeight };
    }
    reusedScratch = false;
    return { bitmap: scratch, cssWidth, cssHeight };
  } finally {
    if (reusedScratch) {
      releasePdfScratchCanvas(scratch);
    }
  }
}

interface PdfPageSize {
  width: number;
  height: number;
}

const DEFAULT_PDF_PAGE_SIZE: PdfPageSize = { width: 595, height: 842 };

export type PdfLocation={pageIndex:number;pageCount:number;x:number;y:number;width:number;height:number;pageWidth:number;pageHeight:number};
type LocationSelection='pin'|'region';

function PdfPageTextLayer({ doc, pageNumber }: { doc: PdfJsTypes.PDFDocumentProxy; pageNumber: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current!;
    let canceled = false;
    let layer: PdfJsTypes.TextLayer | undefined;
    void (async () => {
      const [pdfjs, page] = await Promise.all([loadPdfJs(), doc.getPage(pageNumber)]);
      const textContent = await page.getTextContent();
      if (canceled) return;
      const viewport = page.getViewport({ scale: 1 });
      container.style.setProperty('--pdf-user-unit', String(page.userUnit));
      layer = new pdfjs.TextLayer({ container, textContentSource: textContent, viewport });
      await layer.render();
      if (canceled) return;
      let offset = 0;
      for (let i = 0; i < layer.textDivs.length; i += 1) {
        const span = layer.textDivs[i];
        const raw = layer.textContentItemsStr[i] ?? '';
        const trimmed = raw.trim();
        if (!span || !trimmed) continue;
        const trimStart = raw.indexOf(trimmed);
        span.dataset.pdfTextStart = String(offset);
        span.dataset.pdfTextTrim = String(trimStart >= 0 ? trimStart : 0);
        span.dataset.pdfTextLength = String(trimmed.length);
        offset += trimmed.length + 1;
      }
    })().catch(() => { if (!canceled) container.replaceChildren(); });
    return () => { canceled = true; layer?.cancel(); container.replaceChildren(); };
  }, [doc, pageNumber]);
  return <div className="pdf-page-text-viewport"><div ref={ref} className="pdf-page-text" /></div>;
}

interface PdfPageSlotProps {
  pageNum: number;
  textDocument?: PdfJsTypes.PDFDocumentProxy;
  naturalWidth: number;
  naturalHeight: number;
  autoScale: number;
  selectionMode?:LocationSelection;
  highlightedArea?:NormalizedArea|null;
  onLocation?: (location:Omit<PdfLocation,'pageCount'>)=>void;
  resetKey?:string;
  registerPageEl: (pageNum: number, slot: HTMLDivElement | null, canvas: HTMLCanvasElement | null) => void;
}

/**
 * Pure structural slot for a single PDF page.
 * Sizing is driven by CSS custom properties (`--page-w`, `--page-h`, `--page-auto-scale`,
 * and parent `--pdf-zoom`), so zooming NEVER re-renders any `PdfPageSlot` or mutates
 * per-page inline styles.
 */
const PdfPageSlot: React.FC<PdfPageSlotProps> = React.memo(
  ({ pageNum, textDocument, naturalWidth, naturalHeight, autoScale, registerPageEl, selectionMode, highlightedArea, onLocation, resetKey }) => {
    const slotRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const setSlotRef = useCallback(
      (el: HTMLDivElement | null) => {
        slotRef.current = el;
        registerPageEl(pageNum, el, canvasRef.current);
      },
      [pageNum, registerPageEl]
    );

    const setCanvasRef = useCallback(
      (el: HTMLCanvasElement | null) => {
        canvasRef.current = el;
        registerPageEl(pageNum, slotRef.current, el);
      },
      [pageNum, registerPageEl]
    );

    const slotStyle = useMemo(
      () =>
        ({
          '--page-w': `${naturalWidth}px`,
          '--page-h': `${naturalHeight}px`,
          '--page-auto-scale': String(autoScale),
        }) as React.CSSProperties,
      [naturalWidth, naturalHeight, autoScale]
    );

    return (
      <div
        ref={setSlotRef}
        className="pdf-page-slot"
        data-page-number={pageNum}
        style={slotStyle}
      >
        <canvas ref={setCanvasRef} />
        {textDocument && <PdfPageTextLayer doc={textDocument} pageNumber={pageNum} />}
        {selectionMode && (
          <SpatialPinOverlay
            mode={selectionMode}
            ariaLabel={'ページ ' + pageNum + (selectionMode === 'pin' ? 'のピン位置' : 'の範囲')}
            highlightedArea={highlightedArea}
            resetKey={`${resetKey ?? ''}:${pageNum}`}
            onCommit={(area) => {
              onLocation?.({
                pageIndex: pageNum - 1,
                x: area.x,
                y: area.y,
                width: area.width,
                height: area.height,
                pageWidth: naturalWidth,
                pageHeight: naturalHeight,
              });
            }}
          />
        )}
        {!selectionMode && highlightedArea && (() => {
          const mark = buildPinMarkPresentation(highlightedArea);
          return (
            <span
              aria-hidden="true"
              className={`shared-pin-mark ${mark.kindClass}`}
              style={mark.style}
            />
          );
        })()}
      </div>
    );
  }
);

interface PdfPageFocalAnchor {
  pageNum: number;
  relX: number;
  relY: number;
}

export const PdfCanvasViewer: React.FC<{
  fallback?: React.ReactNode;
  url: string;
  /** Optional original download URL when preview URL is a converted rendition (e.g. PPTX -> PDF). */
  downloadUrl?: string;
  /** Optional filename used by the common preview-unavailable download fallback. */
  filename?: string;
  /** Stable identity enables page/zoom/scroll restoration on a newer revision. */
  documentKey?: string;
  onSelectPage?: (pageIndex: number, pageCount: number, readPage?:()=>Promise<string>) => void;
  enhancedNavigation?: boolean;
  jumpLocation?:Record<string,unknown>;
  selectedLocation?:Record<string,unknown>;
  selectionMode?:LocationSelection;
  onSelectLocation?:(location:PdfLocation,readPage:()=>Promise<string>)=>void;
}> = React.memo(({ fallback, url, downloadUrl, filename, documentKey = url, onSelectPage, enhancedNavigation=false, selectionMode, onSelectLocation, jumpLocation, selectedLocation }) => {
  const [navigation,setNavigation]=useState(false);
  const navigationId=useId();
  const [navigationRetained,setNavigationRetained]=useState(false);
  useLayoutEffect(()=>{if(navigation)setNavigationRetained(true)},[navigation]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const pagesListRef = useRef<HTMLDivElement | null>(null);
  const [pagesListEl, setPagesListEl] = useState<HTMLDivElement | null>(null);

  const pageElementsRef = useRef<Map<number, HTMLDivElement>>(new Map());
  const canvasElementsRef = useRef<Map<number, HTMLCanvasElement>>(new Map());
  const visiblePagesRef = useRef<Set<number>>(new Set([1, 2]));
  const renderedKeyByPageRef = useRef<Map<number, string>>(new Map());
  const jobTrackerRef = useRef<PdfRenderJobTracker>(new PdfRenderJobTracker());
  const isZoomInteractingRef = useRef(false);
  // Explicit navigation owns the active page until the user scrolls the document.
  // Wall-clock timeouts cannot distinguish a delayed layout event from user input.
  const programmaticScrollRef = useRef<{ targetPage: number; offsetRatio: number; horizontalRatio?:number; atBottom?:boolean; navigationAnchor?:boolean; moving?:boolean; settled?: { top:number;left:number;width:number;height:number;scrollHeight:number;scrollWidth:number } } | null>(null);
  // Keep the same page anchor throughout the presence animation and the
  // resulting ResizeObserver/React layout commits, including rapid reversals.
  const navigationLayoutRef=useRef(false);
  const navigationUserInputRef=useRef(false);
  const navigationLayoutEpoch=useRef(0);
  const navigationLayoutFrame=useRef<number|null>(null);
  const rememberScrollPosition=(container:HTMLDivElement)=>{
    const anchor=programmaticScrollRef.current;
    if(anchor)anchor.settled={top:container.scrollTop,left:container.scrollLeft,width:container.clientWidth,height:container.clientHeight,scrollHeight:container.scrollHeight,scrollWidth:container.scrollWidth};
  };
  // Layout changes can reset the browser scroll offset before ResizeObserver
  // reports the new size. Only offsets in the same geometry supersede a jump.
  const sameScrollGeometry=(container:HTMLDivElement,settled:{width:number;height:number;scrollHeight:number;scrollWidth:number})=>
    settled.width===container.clientWidth&&settled.height===container.clientHeight&&settled.scrollHeight===container.scrollHeight&&settled.scrollWidth===container.scrollWidth;
  const movedFromAnchor=(container:HTMLDivElement,settled:{top:number;left:number;width:number;height:number;scrollHeight:number;scrollWidth:number})=>
    (!navigationLayoutRef.current||navigationUserInputRef.current)&&sameScrollGeometry(container,settled)&&(Math.abs(container.scrollTop-settled.top)>2||Math.abs(container.scrollLeft-settled.left)>2);
  const scrollRafRef = useRef<number | null>(null);
  const scheduleRenderRef = useRef<() => void>(() => {});
  const pageNumRef = useRef(1);
  const loadedKeyRef = useRef<string | null>(null);
  const restoreViewRef = useRef<{ page: number; offsetY: number; scrollLeft: number } | null>(null);

  const [pdfDoc, setPdfDoc] = useState<PdfJsTypes.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  // PDF uses the same 100% = fit zoom factor as other viewers. Each page
  // retains its own base fit scale, including mixed portrait/landscape files.
  const [zoom, setZoom] = useState(VIEWER_DEFAULT_SCALE);
  const fitMode = zoom === VIEWER_DEFAULT_SCALE ? 'auto' : 'manual';
  const [pageSizes, setPageSizes] = useState<Array<PdfPageSize | null>>([]);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const committedContainerSize=useRef(containerSize);
  useLayoutEffect(()=>{committedContainerSize.current=containerSize},[containerSize]);
  const finishNavigationLayout=useCallback(()=>{
    const epoch=navigationLayoutEpoch.current;
    let stable=0;
    if(navigationLayoutFrame.current!==null)cancelAnimationFrame(navigationLayoutFrame.current);
    const verify=()=>{
      navigationLayoutFrame.current=null;
      const sc=scrollRef.current,size=committedContainerSize.current;
      if(!sc||epoch!==navigationLayoutEpoch.current||!sc.isConnected)return;
      // The final animation frame can precede the observer's fit commit.
      // Wait until the measured viewport is the one rendered by React.
      const matches=size.width===sc.clientWidth&&size.height===sc.clientHeight;
      stable=matches?stable+1:0;
      if(stable>=2){navigationLayoutRef.current=false;navigationUserInputRef.current=false;return;}
      navigationLayoutFrame.current=requestAnimationFrame(verify);
    };
    navigationLayoutFrame.current=requestAnimationFrame(verify);
  },[]);
  useEffect(()=>()=>{if(navigationLayoutFrame.current!==null)cancelAnimationFrame(navigationLayoutFrame.current)},[]);
  const [error, setError] = useState<string | null>(null);
  const [pageRenderErrorCount, setPageRenderErrorCount] = useState(0);
  const [loading, setLoading] = useState(true);

  pageNumRef.current = pageNum;

  const setScrollContainerRef = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    setScrollEl(el);
  }, []);

  const setPagesListContainerRef = useCallback((el: HTMLDivElement | null) => {
    pagesListRef.current = el;
    setPagesListEl(el);
  }, []);

  const registerPageEl = useCallback(
    (p: number, slot: HTMLDivElement | null, canvas: HTMLCanvasElement | null) => {
      if (slot) {
        pageElementsRef.current.set(p, slot);
      } else {
        pageElementsRef.current.delete(p);
      }
      if (canvas) {
        canvasElementsRef.current.set(p, canvas);
      } else {
        canvasElementsRef.current.delete(p);
      }
    },
    []
  );

  useEffect(() => {
    if (!scrollEl) return;
    const measure = () => {
      const nextW = Math.round(scrollEl.clientWidth);
      const nextH = Math.round(scrollEl.clientHeight);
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
  }, [scrollEl]);

  useEffect(() => {
    let active = true;
    let loadedDoc: PdfJsTypes.PDFDocumentProxy | null = null;
    const abort = new AbortController();
    const sameDocument = loadedKeyRef.current === documentKey;
    const previousPage = sameDocument ? pageNumRef.current : 1;
    if (sameDocument) {
      const sc = scrollRef.current;
      const slot = pageElementsRef.current.get(previousPage);
      if (sc && slot) {
        restoreViewRef.current = { page: previousPage,
          offsetY: slot.getBoundingClientRect().top - sc.getBoundingClientRect().top,
          scrollLeft: sc.scrollLeft };
      }
    } else {
      restoreViewRef.current = null;
    }
    loadedKeyRef.current = documentKey;
    setLoading(true);
    setError(null);
    setPageRenderErrorCount(0);
    setPdfDoc(null);
    setNumPages(0);
    if (!sameDocument) {
      setPageNum(1);
      setZoom(VIEWER_DEFAULT_SCALE);
    }
    setPageSizes([]);
    isZoomInteractingRef.current = false;
    programmaticScrollRef.current = null;
    navigationLayoutRef.current=false;
    navigationUserInputRef.current=false;
    navigationLayoutEpoch.current++;
    if(navigationLayoutFrame.current!==null){cancelAnimationFrame(navigationLayoutFrame.current);navigationLayoutFrame.current=null;}
    pageElementsRef.current.clear();
    canvasElementsRef.current.clear();
    visiblePagesRef.current = new Set([previousPage, previousPage + 1]);
    renderedKeyByPageRef.current.clear();
    jobTrackerRef.current.cancelAll();
    jobTrackerRef.current.clearAllFailures();

    const load = async () => {
      try {
        let bytes = pdfBytesCache.get(url);
        if (!bytes) {
          const res = await fetch(url, { credentials: 'include', signal: abort.signal });
          if (!res.ok) {
            const j = await res.json().catch(() => null);
            throw new Error(j?.message || `PDF読込エラー (${res.status})`);
          }
          const buf = await res.arrayBuffer();
          bytes = new Uint8Array(buf);
          if (!active) return;
          pdfBytesCache.set(url, bytes);
        }

        const pdfjsLib = await loadPdfJs();
        if (!active) return;
        const task = pdfjsLib.getDocument({ data: bytes.slice() });
        loadedDoc = await task.promise;
        if (!active) {
          void loadedDoc.destroy();
          return;
        }
        setPdfDoc(loadedDoc);
        setNumPages(loadedDoc.numPages);
        const nextPage = Math.max(1, Math.min(loadedDoc.numPages, previousPage));
        pageNumRef.current = nextPage;
        setPageNum(nextPage);
        if (restoreViewRef.current) restoreViewRef.current.page = nextPage;
        setPageSizes(new Array<PdfPageSize | null>(loadedDoc.numPages).fill(null));
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'PDFの表示に失敗しました');
      } finally {
        if (active) setLoading(false);
      }
    };
    void load();

    return () => {
      active = false;
      abort.abort();
      jobTrackerRef.current.cancelAll();
      if (loadedDoc) void loadedDoc.destroy();
    };
  }, [url, documentKey]);

  const pendingSizeAnchorRef = useRef<{ pageNum: number; offsetTop: number } | null>(null);

  useEffect(() => {
    if (!pdfDoc || numPages <= 0) return;
    let active = true;

    const loadPageSizes = async () => {
      try {
        const firstPage = await pdfDoc.getPage(1);
        if (!active) return;
        const firstVp = firstPage.getViewport({ scale: 1 });
        const firstSize: PdfPageSize = { width: firstVp.width, height: firstVp.height };
        setPageSizes((prev) => {
          const next = prev.length === numPages ? [...prev] : new Array<PdfPageSize | null>(numPages).fill(null);
          next[0] = firstSize;
          return next;
        });

        if (numPages <= 1) return;
        const allSizes: Array<PdfPageSize | null> = new Array<PdfPageSize | null>(numPages).fill(null);
        allSizes[0] = firstSize;

        // Fetch remaining page dimensions in bounded non-blocking batches to keep UI responsive on long PDFs
        const BATCH_SIZE = 12;
        for (let start = 2; start <= numPages; start += BATCH_SIZE) {
          if (!active) return;
          const end = Math.min(numPages, start + BATCH_SIZE - 1);
          const batchNums: number[] = [];
          for (let p = start; p <= end; p += 1) batchNums.push(p);

          const batchResults = await Promise.all(
            batchNums.map(async (p) => {
              const page = await pdfDoc.getPage(p);
              const vp = page.getViewport({ scale: 1 });
              return { p, size: { width: vp.width, height: vp.height } as PdfPageSize };
            })
          );
          if (!active) return;
          for (const item of batchResults) {
            allSizes[item.p - 1] = item.size;
          }
          if (end < numPages) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          }
        }

        if (active) {
          // Capture the active page's viewport offset before applying real page sizes so
          // downstream viewing position never jumps on mixed portrait/landscape PDFs.
          const sc = scrollRef.current;
          const anchorPage = pageNumRef.current;
          const anchorSlot = pageElementsRef.current.get(anchorPage);
          if (sc && anchorSlot && sc.scrollTop > 0) {
            pendingSizeAnchorRef.current = {
              pageNum: anchorPage,
              offsetTop: anchorSlot.getBoundingClientRect().top - sc.getBoundingClientRect().top,
            };
          }
          setPageSizes(allSizes);
        }
      } catch {
        // ignore page lookup error during teardown
      }
    };

    void loadPageSizes();
    return () => {
      active = false;
    };
  }, [pdfDoc, numPages]);

  // Synchronously preserve scroll anchor when delayed page dimensions commit
  useLayoutEffect(() => {
    const anchor = pendingSizeAnchorRef.current;
    if (!anchor) return;
    pendingSizeAnchorRef.current = null;
    const sc = scrollRef.current;
    const slot = pageElementsRef.current.get(anchor.pageNum);
    if (!sc || !slot || programmaticScrollRef.current) return;
    const afterOffsetTop = slot.getBoundingClientRect().top - sc.getBoundingClientRect().top;
    const delta = afterOffsetTop - anchor.offsetTop;
    if (Math.abs(delta) > 0.5) {
      sc.scrollTop = Math.max(0, sc.scrollTop + delta);
    }
  }, [pageSizes]);

  const fallbackPageSize = pageSizes[0] ?? DEFAULT_PDF_PAGE_SIZE;

  // Auto-fit geometry depends ONLY on pageSizes & containerSize (NOT on zoom!)
  const pageBaseSpecs = useMemo(() => {
    return Array.from({ length: numPages }, (_, idx) => {
      const p = idx + 1;
      const natural = pageSizes[idx] ?? fallbackPageSize;
      const autoScale = computePdfAutoFitScale(natural, containerSize);
      return {
        pageNum: p,
        naturalWidth: natural.width,
        naturalHeight: natural.height,
        autoScale,
      };
    });
  }, [numPages, pageSizes, fallbackPageSize, containerSize]);

  const readyToRender =
    Boolean(pdfDoc) &&
    (fitMode !== 'auto' || (pageSizes[0] !== null && containerSize.width > 0 && containerSize.height > 0));

  useLayoutEffect(() => {
    const anchor = restoreViewRef.current;
    const sc = scrollRef.current;
    if (!anchor || !sc || loading || !pdfDoc || !pageSizes[anchor.page - 1] || containerSize.width <= 0) return;
    const slot = pageElementsRef.current.get(anchor.page);
    if (!slot) return;
    restoreViewRef.current = null;
    programmaticScrollRef.current = { targetPage: anchor.page, offsetRatio: -anchor.offsetY / Math.max(1,slot.getBoundingClientRect().height) };
    sc.scrollTo({ top: Math.max(0, sc.scrollTop + slot.getBoundingClientRect().top - sc.getBoundingClientRect().top - anchor.offsetY),
      left: anchor.scrollLeft, behavior: 'instant' });
    rememberScrollPosition(sc);
    pageNumRef.current = anchor.page;
    setPageNum(anchor.page);
  }, [loading, pdfDoc, pageSizes, containerSize.width, scrollEl]);

  // A panel opening/closing, inspector appearing, or delayed page dimensions
  // can change auto-fit page heights and clamp scrollTop (especially WebKit).
  // Re-anchor the explicitly selected page against the NEW slot geometry.
  useLayoutEffect(() => {
    const lock=programmaticScrollRef.current, sc=scrollRef.current;
    if(!lock||lock.moving||!sc||loading||!pdfDoc||isZoomInteractingRef.current||!containerSize.width||!containerSize.height)return;
    const slot=pageElementsRef.current.get(lock.targetPage);
    if(!slot)return;
    const settled=lock.settled;
    // A ResizeObserver callback can be queued before an accessibility or
    // scrollbar scroll. Never restore an old page over new input when the
    // actual viewport and document geometry are unchanged.
    if(settled&&movedFromAnchor(sc,settled)){programmaticScrollRef.current=null;return;}
    if(settled&&sameScrollGeometry(sc,settled)&&fitMode==='manual'&&!navigationLayoutRef.current)return;
    const rect=slot.getBoundingClientRect(), viewport=sc.getBoundingClientRect();
    const padding=parseFloat(window.getComputedStyle(sc).paddingTop)||0;
    const top=lock.atBottom?sc.scrollHeight-sc.clientHeight:
      sc.scrollTop+rect.top-viewport.top-padding+lock.offsetRatio*rect.height;
    const left=lock.horizontalRatio===undefined?sc.scrollLeft:
      sc.scrollLeft+rect.left+lock.horizontalRatio*rect.width-(viewport.left+viewport.width/2);
    sc.scrollTo({top:Math.max(0,top),left:Math.max(0,left),behavior:'instant'});
    rememberScrollPosition(sc);
    pageNumRef.current=lock.targetPage;setPageNum(lock.targetPage);
    scheduleRenderRef.current();
  },[containerSize.width,containerSize.height,pageSizes,pdfDoc,loading,scrollEl,fitMode,navigation]);

  // Single shared IntersectionObserver for all pages (replaces N observers!)
  useEffect(() => {
    if (!scrollEl || numPages <= 0) return;
    if (typeof IntersectionObserver === 'undefined') {
      const all = new Set<number>();
      for (let p = 1; p <= numPages; p += 1) all.add(p);
      visiblePagesRef.current = all;
      if (!isZoomInteractingRef.current) {
        scheduleRenderRef.current();
      }
      return;
    }

    const io = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const p = Number((entry.target as HTMLElement).dataset.pageNumber);
          if (!Number.isFinite(p) || p < 1) continue;
          if (entry.isIntersecting) {
            if (!visiblePagesRef.current.has(p)) {
              visiblePagesRef.current.add(p);
              changed = true;
            }
          } else if (visiblePagesRef.current.has(p)) {
            visiblePagesRef.current.delete(p);
            changed = true;
          }
        }
        // Suppress renders/evictions while a GPU preview zoom gesture is actively running
        if (changed && !isZoomInteractingRef.current) {
          scheduleRenderRef.current();
        }
      },
      { root: scrollEl, rootMargin: '220px 0px' }
    );

    for (let p = 1; p <= numPages; p += 1) {
      const slot = pageElementsRef.current.get(p);
      if (slot) io.observe(slot);
    }

    return () => {
      io.disconnect();
    };
  }, [scrollEl, numPages]);

  // Prioritized PDF render scheduler with:
  // - Pause during active zoom preview gestures
  // - Strict total backing-pixel memory budget across ALL PDFs (including <= 20 pages)
  // - Single-owner bitmap cleanup when LRU cache declines an oversized entry
  // - Verified canvas 2D draw success before recording renderedScale
  // - Bounded failure retry (no infinite retry loop on corrupt pages / context failures)
  // - Job-identity-safe cancellation & concurrency accounting
  useEffect(() => {
    if (!readyToRender || !pdfDoc || numPages <= 0) return;

    let disposed = false;
    const tracker = jobTrackerRef.current;

    const getTargetScaleForPage = (p: number): number => {
      return (pageBaseSpecs[p - 1]?.autoScale ?? 1) * zoom;
    };

    const enforceCanvasMemoryBudget = () => {
      const live: Array<{ pageNum: number; pixels: number }> = [];
      for (const [p, canvas] of canvasElementsRef.current.entries()) {
        const pixels = canvas.width * canvas.height;
        if (pixels > 0) {
          live.push({ pageNum: p, pixels });
        }
      }
      const releaseList = selectPdfCanvasesToRelease(
        live,
        visiblePagesRef.current,
        pageNumRef.current,
        numPages,
        MAX_TOTAL_PDF_CANVAS_PIXELS
      );
      for (const p of releaseList) {
        const canvas = canvasElementsRef.current.get(p);
        if (canvas && (canvas.width > 0 || canvas.height > 0)) {
          canvas.width = 0;
          canvas.height = 0;
        }
        renderedKeyByPageRef.current.delete(p);
        const slot = pageElementsRef.current.get(p);
        if (slot) {
          delete slot.dataset.renderedScale;
        }
      }
    };

    const pumpQueue = () => {
      if (disposed || isZoomInteractingRef.current) return;

      const rawDpr = window.devicePixelRatio || 1;
      const anchor = pageNumRef.current;

      const candidatePages = new Set<number>(visiblePagesRef.current);
      if (anchor >= 1 && anchor <= numPages) {
        candidatePages.add(anchor);
      }

      // 1. Cancel any active render jobs that are now offscreen or at an outdated scale
      for (const activeJob of tracker.listActive()) {
        const p = activeJob.pageNum;
        const targetScale = getTargetScaleForPage(p);
        const spec = pageBaseSpecs[p - 1];
        const cssW = Math.max(1, Math.floor((spec?.naturalWidth ?? DEFAULT_PDF_PAGE_SIZE.width) * targetScale));
        const cssH = Math.max(1, Math.floor((spec?.naturalHeight ?? DEFAULT_PDF_PAGE_SIZE.height) * targetScale));
        const boundedDpr = computeBoundedPdfDpr(cssW, cssH, rawDpr);
        const desiredKey = makePdfBitmapKey(url, p, targetScale, boundedDpr);
        if (!candidatePages.has(p) || activeJob.key !== desiredKey) {
          activeJob.cancel();
        }
      }

      // 2. Collect candidate pages needing render, sorted by distance from anchor
      const pending: Array<{ pageNum: number; scale: number; key: string; priority: number }> = [];
      for (const p of candidatePages) {
        const canvas = canvasElementsRef.current.get(p);
        if (!canvas) continue;
        const targetScale = getTargetScaleForPage(p);
        if (targetScale <= 0) continue;
        const spec = pageBaseSpecs[p - 1];
        const cssW = Math.max(1, Math.floor((spec?.naturalWidth ?? DEFAULT_PDF_PAGE_SIZE.width) * targetScale));
        const cssH = Math.max(1, Math.floor((spec?.naturalHeight ?? DEFAULT_PDF_PAGE_SIZE.height) * targetScale));
        const boundedDpr = computeBoundedPdfDpr(cssW, cssH, rawDpr);
        const key = makePdfBitmapKey(url, p, targetScale, boundedDpr);

        if (renderedKeyByPageRef.current.get(p) === key && canvas.width > 0) continue;
        if (tracker.hasExceededFailures(key)) continue;

        // Instant cache hit: blit synchronously and verify draw success
        const cached = pdfPageBitmapCache.get(key);
        if (cached) {
          const { drew } = commitPdfBitmapToCanvas(canvas, cached, true);
          const slot = pageElementsRef.current.get(p);
          if (drew) {
            renderedKeyByPageRef.current.set(p, key);
            tracker.clearFailure(key);
            if (slot) {
              slot.dataset.renderedScale = String(Math.round(targetScale * 100));
              delete slot.dataset.renderError;
            }
          } else {
            tracker.recordFailure(key);
            if (slot) {
              delete slot.dataset.renderedScale;
              slot.dataset.renderError = 'true';
            }
            setPageRenderErrorCount(tracker.failedKeyCount);
          }
          continue;
        }

        if (tracker.hasActive(p)) continue;

        pending.push({
          pageNum: p,
          scale: targetScale,
          key,
          priority: Math.abs(p - anchor),
        });
      }

      pending.sort((a, b) => a.priority - b.priority || a.pageNum - b.pageNum);

      // 3. Launch up to MAX_PDF_CONCURRENT_RENDERS PDF.js tasks (counting winding-down cancelled jobs too)
      for (const jobSpec of pending) {
        if (tracker.runningCount >= MAX_PDF_CONCURRENT_RENDERS) break;

        let pdfTask: PdfJsTypes.RenderTask | null = null;
        const job = tracker.startJob(jobSpec.pageNum, jobSpec.key, () => {
          pdfTask?.cancel();
        });

        const isCancelled = () => disposed || job.cancelled || isZoomInteractingRef.current;

        void renderPdfPageToBitmap(
          pdfDoc,
          jobSpec.pageNum,
          jobSpec.scale,
          rawDpr,
          isCancelled,
          (t) => {
            pdfTask = t;
            if (t && isCancelled()) {
              t.cancel();
            }
          }
        )
          .then((rendered) => {
            if (!rendered) return;
            if (isCancelled()) {
              closeBitmapIfOwned(rendered.bitmap);
              return;
            }

            pdfPageBitmapCache.set(jobSpec.key, rendered);
            const adoptedByCache = pdfPageBitmapCache.peek(jobSpec.key) === rendered;

            const canvas = canvasElementsRef.current.get(jobSpec.pageNum) ?? null;
            const slot = pageElementsRef.current.get(jobSpec.pageNum);
            const { drew } = commitPdfBitmapToCanvas(canvas, rendered, adoptedByCache);

            if (drew) {
              renderedKeyByPageRef.current.set(jobSpec.pageNum, jobSpec.key);
              tracker.clearFailure(jobSpec.key);
              if (slot) {
                slot.dataset.renderedScale = String(Math.round(jobSpec.scale * 100));
                delete slot.dataset.renderError;
              }
              setPageRenderErrorCount(tracker.failedKeyCount);
            } else {
              tracker.recordFailure(jobSpec.key);
              if (slot) {
                delete slot.dataset.renderedScale;
                slot.dataset.renderError = 'true';
              }
              setPageRenderErrorCount(tracker.failedKeyCount);
            }
          })
          .catch((err) => {
            if (isCancelled() || isPdfRenderCancelledError(err)) {
              return;
            }
            tracker.recordFailure(jobSpec.key);
            const slot = pageElementsRef.current.get(jobSpec.pageNum);
            if (slot) {
              delete slot.dataset.renderedScale;
              slot.dataset.renderError = 'true';
            }
            setPageRenderErrorCount(tracker.failedKeyCount);
          })
          .finally(() => {
            tracker.finishJob(job);
            if (!isZoomInteractingRef.current) {
              if (!disposed) {
                enforceCanvasMemoryBudget();
              }
              // Always wake the LATEST scheduler when a concurrency slot frees up,
              // even if this cancelled job came from an earlier effect closure.
              scheduleRenderRef.current();
            }
          });
      }

      enforceCanvasMemoryBudget();
    };

    scheduleRenderRef.current = pumpQueue;
    if (!isZoomInteractingRef.current) {
      pumpQueue();
    }

    return () => {
      disposed = true;
      tracker.cancelAll();
    };
  }, [readyToRender, pdfDoc, url, numPages, zoom, pageBaseSpecs]);

  useEffect(() => {
    return () => {
      scheduleRenderRef.current = () => {};
    };
  }, []);

  const handleRetryFailedPages = useCallback(() => {
    jobTrackerRef.current.clearAllFailures();
    setPageRenderErrorCount(0);
    for (const slot of pageElementsRef.current.values()) {
      delete slot.dataset.renderError;
    }
    scheduleRenderRef.current();
  }, []);

  const scrollToPage = useCallback(
    (targetPage: number, offsetRatio = 0) => {
      if (numPages <= 0) return;
      const clamped = Math.max(1, Math.min(numPages, targetPage));
      pageNumRef.current = clamped;
      setPageNum(clamped);
      const lock={targetPage:clamped,offsetRatio,moving:false};
      programmaticScrollRef.current = lock;
      const container = scrollRef.current;
      const targetEl = pageElementsRef.current.get(clamped);
      if (container && targetEl) {
        const start=container.scrollTop;
        const destination=()=>{
          const containerRect=container.getBoundingClientRect(),targetRect=targetEl.getBoundingClientRect();
          const padding=parseFloat(getComputedStyle(container).paddingTop)||0;
          return Math.max(0,Math.min(container.scrollHeight-container.clientHeight,container.scrollTop+targetRect.top-containerRect.top-padding+offsetRatio*targetRect.height));
        };
        if(matchMedia('(prefers-reduced-motion: reduce)').matches||Math.abs(destination()-start)<2){
          container.scrollTo({top:destination(),behavior:'instant'});
          rememberScrollPosition(container);
        }else{
          lock.moving=true;
          const began=performance.now();
          const frame=(now:number)=>{
            if(programmaticScrollRef.current!==lock||!container.isConnected)return;
            const t=Math.min(1,(now-began)/260), eased=1-Math.pow(1-t,3);
            container.scrollTo({top:start+(destination()-start)*eased,behavior:'instant'});
            scheduleRenderRef.current();
            if(t<1)requestAnimationFrame(frame);
            else{lock.moving=false;rememberScrollPosition(container);}
          };
          requestAnimationFrame(frame);
        }
      }
      if (!isZoomInteractingRef.current) {
        scheduleRenderRef.current();
      }
    },
    [numPages]
  );

  useLayoutEffect(()=>{
    if(!jumpLocation)return;
    const page=jumpLocation.pageIndex;
    if(typeof page!=='number'||!Number.isSafeInteger(page)||page<0||page>=numPages)return;
    const rect=jumpLocation.rectPt;
    const quads=jumpLocation.quadsPt;
    const y=typeof jumpLocation.yPt==='number'?jumpLocation.yPt:Array.isArray(rect)?Number(rect[1]):
      Array.isArray(quads)&&Array.isArray(quads[0])?Number(quads[0][1]):0;
    const height=Number(jumpLocation.heightPt);
    scrollToPage(page+1,height>0&&Number.isFinite(y)?Math.min(1,Math.max(0,y/height)):0);
  },[jumpLocation,numPages,scrollToPage]);

  // A single reading-position capture is shared by nav toggles and new
  // explicit user scrolls during a nav size transition.
  const captureReadingPosition=(sc:HTMLDivElement,targetPage:number)=>{
    const slot=pageElementsRef.current.get(targetPage);
    if(!slot)return;
    const rect=slot.getBoundingClientRect(),viewport=sc.getBoundingClientRect();
    const padding=parseFloat(getComputedStyle(sc).paddingTop)||0;
    const atBottom=sc.scrollHeight>sc.clientHeight+2&&sc.scrollHeight-sc.clientHeight-sc.scrollTop<=2;
    programmaticScrollRef.current={targetPage,
      offsetRatio:(viewport.top+padding-rect.top)/Math.max(1,rect.height),
      horizontalRatio:fitMode==='manual'?(viewport.left+viewport.width/2-rect.left)/Math.max(1,rect.width):undefined,
      atBottom,navigationAnchor:true};
    rememberScrollPosition(sc);
  };
  const toggleNavigation=()=>{
    const sc=scrollRef.current;
    if(sc){
      const existing=programmaticScrollRef.current;
      if(existing?.settled&&movedFromAnchor(sc,existing.settled))programmaticScrollRef.current=null;
      const lock=programmaticScrollRef.current;
      // Preserve an unfinished explicit jump or the logical nav anchor even
      // when temporarily clamped by the smaller viewport. A stale pin/zoom
      // lock does not replace the actual settled reading position.
      if(!lock||(!lock.moving&&!lock.navigationAnchor&&!navigationLayoutRef.current)){
        captureReadingPosition(sc,lock?.targetPage??pageNumRef.current);
      }else if(fitMode==='manual'&&lock.horizontalRatio===undefined){
        const rect=pageElementsRef.current.get(lock.targetPage)?.getBoundingClientRect(),viewport=sc.getBoundingClientRect();
        if(rect)lock.horizontalRatio=(viewport.left+viewport.width/2-rect.left)/Math.max(1,rect.width);
      }
    }
    navigationLayoutRef.current=true;
    navigationUserInputRef.current=false;
    navigationLayoutEpoch.current++;
    if(navigationLayoutFrame.current!==null){cancelAnimationFrame(navigationLayoutFrame.current);navigationLayoutFrame.current=null;}
    setNavigation(v=>!v);
  };

  const cancelProgrammaticScrollLock = useCallback(() => {
    programmaticScrollRef.current = null;
    navigationUserInputRef.current=navigationLayoutRef.current;
  }, []);

  const handleGestureStart = useCallback(() => {
    programmaticScrollRef.current = null;
    isZoomInteractingRef.current = true;
    jobTrackerRef.current.cancelAll();
  }, []);

  const handleGestureEnd = useCallback(() => {
    isZoomInteractingRef.current = false;
    scheduleRenderRef.current();
  }, []);

  // O(visible) active page resolver (avoids scanning all N slots on long PDFs)
  const findNearestCandidatePages = useCallback(
    (container: HTMLDivElement): number[] => {
      const set = new Set<number>(visiblePagesRef.current);
      const cur = pageNumRef.current;
      for (let d = -2; d <= 2; d += 1) {
        const p = cur + d;
        if (p >= 1 && p <= numPages) set.add(p);
      }

      // Binary-search by offsetTop if scroll jumped rapidly past IO observations
      if (numPages > 0) {
        const targetOffset = container.scrollTop + Math.min(80, Math.max(0, container.clientHeight * 0.2));
        let lo = 1;
        let hi = numPages;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const el = pageElementsRef.current.get(mid);
          if (!el || el.offsetTop + el.offsetHeight < targetOffset) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        for (let d = -1; d <= 1; d += 1) {
          const p = lo + d;
          if (p >= 1 && p <= numPages) set.add(p);
        }
      }
      return Array.from(set).sort((a, b) => a - b);
    },
    [numPages]
  );

  const resolveActivePage=(container:HTMLDivElement)=>{
    const containerRect=container.getBoundingClientRect();
    const paddingTop=parseFloat(getComputedStyle(container).paddingTop)||0;
    const rects:Array<{pageNum:number;top:number;bottom:number}>=[];
    for(const p of findNearestCandidatePages(container)){
      const el=pageElementsRef.current.get(p);
      if(!el)continue;
      const r=el.getBoundingClientRect();
      rects.push({pageNum:p,top:r.top,bottom:r.bottom});
    }
    if(!rects.length)return pageNumRef.current;
    const atBottom=container.scrollHeight>container.clientHeight+2&&container.scrollHeight-container.clientHeight-container.scrollTop<=2;
    return atBottom&&rects.some(r=>r.pageNum===numPages&&r.bottom>containerRect.top)
      ?numPages:findActivePdfPage(containerRect.top,container.clientHeight,paddingTop,rects);
  };
  const adoptActivePage=(container:HTMLDivElement)=>{
    const nextActive=resolveActivePage(container);
    if(nextActive!==pageNumRef.current){
      pageNumRef.current=nextActive;
      setPageNum(nextActive);
      scheduleRenderRef.current();
    }
    return nextActive;
  };

  const handleScroll = useCallback(() => {
    if (isZoomInteractingRef.current) return;
    const sc=scrollRef.current,lock=programmaticScrollRef.current,settled=lock?.settled;
    if(sc&&settled&&movedFromAnchor(sc,settled))programmaticScrollRef.current=null;
    if(sc&&navigationLayoutRef.current&&navigationUserInputRef.current&&!programmaticScrollRef.current){
      // Capture real input before the next observer/fit commit can resize
      // the pages beneath it. Subsequent scrolls in unchanged geometry
      // supersede this anchor; internal re-anchors record their own offset.
      captureReadingPosition(sc,adoptActivePage(sc));
    }
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      if (isZoomInteractingRef.current) return;
      const container=scrollRef.current;
      if(!container||numPages<=0)return;
      const anchor=programmaticScrollRef.current;
      if(anchor){
        const settled=anchor.settled;
        if(!settled||!movedFromAnchor(container,settled))return;
        programmaticScrollRef.current=null;
      }
      adoptActivePage(container);
    });
  }, [numPages,findNearestCandidatePages,fitMode]);

  // Page-level focal anchor adapter: pins zoom center to exact normalized (relX, relY) inside
  // the actual target PDF page so mixed portrait/landscape auto-fit -> manual transitions never jump pages.
  const pdfAnchorAdapter = useMemo<ZoomAnchorAdapter<PdfPageFocalAnchor>>(
    () => ({
      capture: (clientX, clientY) => {
        const container = scrollRef.current;
        if (!container || numPages <= 0) return null;
        const candidates = findNearestCandidatePages(container);
        let bestPage = pageNumRef.current;
        let bestRect: DOMRect | null = null;
        let bestDist = Infinity;

        for (const p of candidates) {
          const el = pageElementsRef.current.get(p);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (r.width <= 0 || r.height <= 0) continue;
          if (clientY >= r.top && clientY <= r.bottom) {
            bestPage = p;
            bestRect = r;
            bestDist = 0;
            break;
          }
          const dist = clientY < r.top ? r.top - clientY : clientY - r.bottom;
          if (dist < bestDist) {
            bestDist = dist;
            bestPage = p;
            bestRect = r;
          }
        }

        if (!bestRect) return null;
        return {
          pageNum: bestPage,
          relX: (clientX - bestRect.left) / Math.max(1, bestRect.width),
          relY: (clientY - bestRect.top) / Math.max(1, bestRect.height),
        };
      },
      restore: (anchor, clientX, clientY, screenScale=1) => {
        const container = scrollRef.current;
        const slot = pageElementsRef.current.get(anchor.pageNum);
        if (!container || !slot) return;
        const afterRect = slot.getBoundingClientRect();
        if (afterRect.width <= 0 || afterRect.height <= 0) return;
        const targetClientX = afterRect.left + anchor.relX * afterRect.width;
        const targetClientY = afterRect.top + anchor.relY * afterRect.height;
        programmaticScrollRef.current = { targetPage: anchor.pageNum, offsetRatio: (container.getBoundingClientRect().top + (parseFloat(window.getComputedStyle(container).paddingTop)||0)*screenScale - (clientY-anchor.relY*afterRect.height))/Math.max(1,afterRect.height) };
        const deltaX = targetClientX - clientX;
        const deltaY = targetClientY - clientY;
        if (Math.abs(deltaX) > 0.5) {
          container.scrollLeft = Math.max(0, container.scrollLeft + deltaX/screenScale);
        }
        if (Math.abs(deltaY) > 0.5) {
          container.scrollTop = Math.max(0, container.scrollTop + deltaY/screenScale);
        }
        rememberScrollPosition(container);
        if (anchor.pageNum !== pageNumRef.current) {
          pageNumRef.current = anchor.pageNum;
          setPageNum(anchor.pageNum);
        }
      },
    }),
    [numPages, findNearestCandidatePages]
  );

  const { isPanning } = useUnifiedViewerZoom({
    scrollEl,
    stageEl: pagesListEl,
    anchorAdapter: pdfAnchorAdapter,
    committedScale: zoom,
    minScale: VIEWER_DEFAULT_SCALE,
    maxScale: VIEWER_MAX_SCALE,
    enableDragPan: true,
    dragPanMode: 'modifier-or-surface',
    onCommitScale: setZoom,
    onGestureStart: handleGestureStart,
    onGestureEnd: handleGestureEnd,
    onPanStart: cancelProgrammaticScrollLock,
    resetKey: documentKey,
  });

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const readPageIdentity=async(index:number)=>{
    if(!pdfDoc)throw Error('PDF が読み込まれていません。');
    const page=await pdfDoc.getPage(index+1);
    const [text,operators]=await Promise.all([page.getTextContent(),page.getOperatorList()]);
    const identity=JSON.stringify([page.view,page.rotate,page.userUnit,text.items,operators.fnArray,operators.argsArray],(_,value)=>
      ArrayBuffer.isView(value)?Array.from(new Uint8Array(value.buffer,value.byteOffset,value.byteLength)):value);
    return sha256Hex(identity);
  };

  const highlightedForPage = (spec: { pageNum: number; naturalWidth: number; naturalHeight: number }): NormalizedArea | null => {
    const activeLocation = selectedLocation ?? jumpLocation;
    if (!activeLocation || activeLocation.pageIndex !== spec.pageNum - 1) return null;
    const widthPt = typeof activeLocation.widthPt === 'number' && activeLocation.widthPt > 0 ? activeLocation.widthPt : spec.naturalWidth;
    const heightPt = typeof activeLocation.heightPt === 'number' && activeLocation.heightPt > 0 ? activeLocation.heightPt : spec.naturalHeight;
    if (Array.isArray(activeLocation.rectPt) && activeLocation.rectPt.length === 4) {
      const [x, y, w, h] = activeLocation.rectPt.map(Number);
      if ([x, y, w, h].every(Number.isFinite) && w >= 0 && h >= 0 && (w > 0 || h > 0)) {
        return { x: x / widthPt, y: y / heightPt, width: w / widthPt, height: h / heightPt };
      }
    }
    if (typeof activeLocation.xPt === 'number' && typeof activeLocation.yPt === 'number') {
      return { x: activeLocation.xPt / widthPt, y: activeLocation.yPt / heightPt, width: 0, height: 0 };
    }
    if (activeLocation.wholePage === true) {
      return { x: 0, y: 0, width: 1, height: 1 };
    }
    return null;
  };

  if (loading) return <div className="viewer-state muted-sm">PDFを読み込み中...</div>;
  if (fallback && (error || pageRenderErrorCount > 0)) return <>{fallback}</>;
  if (error) {
    return (
      <PreviewUnavailableFallback
        filename={filename ?? 'document.pdf'}
        downloadUrl={downloadUrl ?? url}
        reason={error}
      />
    );
  }

  const isManuallyZoomed = zoom > VIEWER_DEFAULT_SCALE;

  return (
    <div className="pdf-viewer-wrap">
      <div className="viewer-toolbar pdf-viewer-toolbar">
        <div className="pdf-toolbar-group pdf-nav-group">
          <ShellButton mobileVariant="secondary"
            type="button"
            className="btn btn-secondary btn-xs"
            disabled={pageNum <= 1}
            onClick={() => scrollToPage(pageNum - 1)}
          >
            <ChevronIcon size={14} dir="left" /> 前
          </ShellButton>
          <span className="muted-xs pdf-page-indicator">
            {pageNum} / {numPages}
          </span>
          <ShellButton mobileVariant="secondary"
            type="button"
            className="btn btn-secondary btn-xs"
            disabled={pageNum >= numPages}
            onClick={() => scrollToPage(pageNum + 1)}
          >
            次 <ChevronIcon size={14} dir="right" />
          </ShellButton>
          {enhancedNavigation&&<ShellButton mobileVariant="secondary" type="button" className="btn btn-secondary btn-xs" aria-expanded={navigation} aria-controls={navigation||navigationRetained?navigationId:undefined} onClick={toggleNavigation}>ナビゲーション</ShellButton>}
          {onSelectPage && <ShellButton mobileVariant="secondary" type="button" className="btn btn-secondary btn-xs" disabled={!numPages}
            onClick={() => onSelectPage(pageNumRef.current - 1, numPages, ()=>readPageIdentity(pageNumRef.current-1))}>ページを対象にする</ShellButton>}
        </div>
      </div>
      {enhancedNavigation&&(navigation||navigationRetained)&&pdfDoc&&<PdfNavigationPanel id={navigationId} visible={navigation} onHidden={()=>setNavigationRetained(false)} doc={pdfDoc} page={pageNum} onSettled={finishNavigationLayout} onJump={scrollToPage}/>}
      {pageRenderErrorCount > 0 && (
        <div className="warn-banner pdf-render-error-banner" role="status">
          <span>一部ページの描画に失敗しました（他のページは閲覧を継続できます）。</span>
          <ShellButton mobileVariant="secondary" type="button" className="btn btn-secondary btn-xs" onClick={handleRetryFailedPages}>
            再試行
          </ShellButton>
        </div>
      )}
      <div
        ref={setScrollContainerRef}
        className={`pdf-canvas-scroll content-zoom-surface${isManuallyZoomed ? ' is-pannable' : ''}${isPanning ? ' is-panning' : ''}`}
        data-viewer-zoom-surface="true"
        data-zoom-scale={Math.round(zoom * 100)}
        data-fit-mode={fitMode}
        onScroll={handleScroll}
        tabIndex={0}
        aria-label="PDFページ表示"
        onWheel={cancelProgrammaticScrollLock}
        onPointerDown={cancelProgrammaticScrollLock}
        onTouchStart={cancelProgrammaticScrollLock}
        onKeyDown={e=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key))cancelProgrammaticScrollLock()}}
      >
        <div
          ref={setPagesListContainerRef}
          className="pdf-pages-list"
          data-fit-mode={fitMode}
          style={{ '--pdf-zoom': String(zoom) } as React.CSSProperties}
        >
          {pdfDoc &&
            pageBaseSpecs.map((spec) => (
              <PdfPageSlot
                key={`${url}:${spec.pageNum}`}
                pageNum={spec.pageNum}
                textDocument={Math.abs(spec.pageNum - pageNum) <= 2 ? pdfDoc : undefined}
                naturalWidth={spec.naturalWidth}
                naturalHeight={spec.naturalHeight}
                autoScale={spec.autoScale}
                selectionMode={selectionMode}
                highlightedArea={highlightedForPage(spec)}
                resetKey={documentKey}
                onLocation={onSelectLocation?location=>{const targetPage=location.pageIndex+1;pageNumRef.current=targetPage;setPageNum(targetPage);programmaticScrollRef.current={targetPage,offsetRatio:0};if(scrollRef.current)rememberScrollPosition(scrollRef.current);onSelectLocation({...location,pageCount:numPages},()=>readPageIdentity(location.pageIndex));}:undefined}
                registerPageEl={registerPageEl}
              />
            ))}
        </div>
      </div>
    </div>
  );
});

