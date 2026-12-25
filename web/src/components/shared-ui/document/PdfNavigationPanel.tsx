import {useMotionVisibility} from '../../../hooks/useMotionVisibility';
import { ShellButton } from '../../mobile/MobileShell';
import {AdaptiveSegments,AdaptiveSegment} from '../../mobile/AdaptiveControls';
import {ChevronIcon} from '../../Icons';
import React,{useEffect,useRef,useState} from 'react';
import type {PDFDocumentProxy,RenderTask} from 'pdfjs-dist';
type OutlineItem={title:string;page?:number;depth:number};
type SearchHit={page:number;excerpt:string};
import { pdfTextLayout } from '../../../../../server/src/artifacts/adapters/pdf-text-layout';

async function getPageTextLayout(doc:PDFDocumentProxy,pageNumber:number){
  const page=await doc.getPage(pageNumber);
  return pdfTextLayout((await page.getTextContent()).items,page.getViewport({scale:1}));
}
async function getPageText(doc:PDFDocumentProxy,pageNumber:number){
  return (await getPageTextLayout(doc,pageNumber)).text;
}

function Thumbnail({doc,page,onClick,active}:{doc:PDFDocumentProxy;page:number;onClick:()=>void;active:boolean}){
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    let cancelled=false,task:RenderTask|null=null;
    void (async()=>{try{
      const proxy=await doc.getPage(page);if(cancelled||!canvas.current)return;
      const natural=proxy.getViewport({scale:1});
      const viewport=proxy.getViewport({scale:Math.min(104/natural.width,120/natural.height,1)});
      const el=canvas.current;el.width=Math.ceil(viewport.width);el.height=Math.ceil(viewport.height);
      const ctx=el.getContext('2d');if(!ctx)return;
      task=proxy.render({canvas:el,canvasContext:ctx,viewport});await task.promise;
    }catch{}})();
    return()=>{cancelled=true;task?.cancel();if(canvas.current){canvas.current.width=0;canvas.current.height=0}};
  },[doc,page]);
  return <button className="pdf-nav-thumbnail" type="button" aria-label={'ページ '+page} aria-pressed={active} onClick={onClick}><canvas ref={canvas}/><span>{page}</span></button>;
}
export function PdfNavigationPanel({
  doc,
  page,
  onJump,
  id,
  visible=true,onHidden,
  tab: controlledTab,
  onTabChange,
  query: controlledQuery,
  onQueryChange,
  searchCommitted: controlledSearchCommitted,
  onSearchCommittedChange,
}: {
  doc: PDFDocumentProxy;
  page: number;
  onJump: (page: number) => void;
  id:string;
  visible?:boolean;onHidden?:()=>void;
  tab?: 'pages' | 'outline' | 'search' | 'text';
  onTabChange?: (tab: 'pages' | 'outline' | 'search' | 'text') => void;
  query?: string;
  onQueryChange?: (query: string) => void;
  searchCommitted?: boolean;
  onSearchCommittedChange?: (committed: boolean) => void;
}) {
  const [localTab, setLocalTab] = useState<'pages' | 'outline' | 'search' | 'text'>('pages');
  const tab = controlledTab ?? localTab;
  const setTab = (next: 'pages' | 'outline' | 'search' | 'text') => {
    setLocalTab(next);
    onTabChange?.(next);
  };
  const [jump, setJump] = useState(String(page));
  const [outline, setOutline] = useState<OutlineItem[] | null>(null);
  const [text, setText] = useState('');
  const [textLoading, setTextLoading] = useState(false);
  const SEARCH_RESULTS_PAGE_SIZE = 100;
  const [localQuery, setLocalQuery] = useState('');
  const query = controlledQuery ?? localQuery;
  const setQuery = (next: string) => {
    setLocalQuery(next);
    onQueryChange?.(next);
  };
  const [localSearchCommitted, setLocalSearchCommitted] = useState(false);
  const searchCommitted = controlledSearchCommitted ?? localSearchCommitted;
  const setSearchCommitted = (next: boolean) => {
    setLocalSearchCommitted(next);
    onSearchCommittedChange?.(next);
  };
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [resultsPage, setResultsPage] = useState(0);
  const [scan, setScan] = useState<{ done: number; running: boolean; stopped: boolean; errors: number }>({
    done: 0,
    running: false,
    stopped: false,
    errors: 0,
  });
  const [error, setError] = useState('');
  const task = useRef<AbortController | null>(null);
  const latestQueryRef = useRef(query);
  latestQueryRef.current = query;
  useEffect(() => setJump(String(page)), [page]);
  const runSearchFor = async (searchText: string) => {
    const q = searchText.trim().toLocaleLowerCase();
    if (!q) return;
    task.current?.abort();
    const controller = new AbortController();
    task.current = controller;
    setHits([]);
    setResultsPage(0);
    setError('');
    setScan({ done: 0, running: true, stopped: false, errors: 0 });
    let errors = 0;
    const found: SearchHit[] = [];
    // Scan all pages sequentially without retaining full document text in memory.
    // Results are paginated in the UI so all matching pages remain reachable with bounded DOM size.
    for (let p = 1; p <= doc.numPages; p++) {
      if (controller.signal.aborted) return;
      try {
        const value = await getPageText(doc, p);
        if (controller.signal.aborted) return;
        const i = value.toLocaleLowerCase().indexOf(q);
        if (i >= 0) found.push({ page: p, excerpt: value.slice(Math.max(0, i - 42), i + q.length + 60) });
      } catch {
        errors++;
      }
      if (controller.signal.aborted) return;
      if (p % 8 === 0 || p === doc.numPages) {
        setHits([...found]);
        setScan({ done: p, running: p < doc.numPages, stopped: false, errors });
      }
    }
  };
  useEffect(() => {
    setOutline(null);
    setHits([]);
    setResultsPage(0);
    setText('');
    setScan({ done: 0, running: false, stopped: false, errors: 0 });
    setError('');
    if (searchCommitted && latestQueryRef.current.trim()) {
      void runSearchFor(latestQueryRef.current);
    }
    return () => task.current?.abort();
  }, [doc]);
  useEffect(() => {
    if (tab !== 'outline' || outline !== null) return;
    let alive = true;
    void (async () => {
      try {
        const tree = await doc.getOutline(),
          out: OutlineItem[] = [];
        async function walk(items: NonNullable<typeof tree>, depth: number) {
          if (depth > 12 || !alive) return;
          for (const item of items) {
            if (!alive || out.length >= 300) return;
            let number: number | undefined;
            try {
              const dest = typeof item.dest === 'string' ? await doc.getDestination(item.dest) : item.dest;
              const target = dest?.[0];
              if (typeof target === 'number') number = target + 1;
              else if (target && typeof target === 'object') number = (await doc.getPageIndex(target)) + 1;
              if (number !== undefined && (number < 1 || number > doc.numPages)) number = undefined;
            } catch {}
            out.push({ title: item.title, page: number, depth });
            if (item.items?.length) await walk(item.items, depth + 1);
          }
        }
        if (tree) await walk(tree, 0);
        if (alive) setOutline(out);
      } catch {
        if (alive) {
          setOutline([]);
          setError('目次を取得できませんでした。');
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [doc, tab, outline]);
  useEffect(() => {
    if (tab !== 'text') return;
    let alive = true;
    setText('');
    setTextLoading(true);
    setError('');
    void getPageText(doc, page)
      .then(
        (value) => {
          if (alive) setText(value);
        },
        () => {
          if (alive) setError('本文を取得できませんでした。');
        }
      )
      .finally(() => {
        if (alive) setTextLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [doc, page, tab]);
  async function search() {
    if (!query.trim()) return;
    setSearchCommitted(true);
    await runSearchFor(query);
  }
  const totalResultPages = Math.max(1, Math.ceil(hits.length / SEARCH_RESULTS_PAGE_SIZE));
  const safeResultsPage = Math.min(resultsPage, totalResultPages - 1);
  const pageStartIdx = safeResultsPage * SEARCH_RESULTS_PAGE_SIZE;
  const visibleHits = hits.slice(pageStartIdx, pageStartIdx + SEARCH_RESULTS_PAGE_SIZE);
  const first = Math.max(1, Math.min(page - 2, doc.numPages - 4));
  const numbers = Array.from({ length: Math.min(5, doc.numPages) }, (_, i) => first + i);
  const panel=useRef<HTMLElement>(null);
  useMotionVisibility(panel,visible,true,onHidden);
  const jumpPage=Number(jump);
  const validJump=Number.isInteger(jumpPage)&&jumpPage>=1&&jumpPage<=doc.numPages;
  return <section id={id} ref={panel} className="pdf-navigation-panel" aria-label="PDFナビゲーション">
    <AdaptiveSegments block size="md" aria-label="PDF表示切替">
      {([['pages','ページ'],['outline','目次'],['search','検索'],['text','本文']] as const).map(([value,label])=>
        <AdaptiveSegment key={value} active={tab===value} onClick={()=>{setTab(value);setError('')}}>{label}</AdaptiveSegment>)}
    </AdaptiveSegments>
    {error&&<p role="alert" className="muted-xs">{error}</p>}
    {tab==='pages'&&<div className="pdf-panel-pages">
      <form className="pdf-page-jump" onSubmit={event=>{event.preventDefault();if(validJump)onJump(jumpPage)}}>
        <input type="number" inputMode="numeric" enterKeyHint="go" aria-label="移動先ページ" value={jump} min={1} max={doc.numPages}
          onChange={event=>setJump(event.target.value)}/>
        <ShellButton mobileVariant="secondary" className="btn btn-secondary btn-xs" type="submit" aria-label="移動" title="移動" disabled={!validJump}>
          <ChevronIcon dir="right" size={16}/>
        </ShellButton>
      </form>
      <div className="pdf-thumbnail-list">{numbers.map(n=><Thumbnail key={n} doc={doc} page={n} active={page===n} onClick={()=>onJump(n)}/>)}</div>
    </div>}
    {tab==='outline'&&<div className="pdf-panel-results">{outline===null?<p className="muted-xs">読み込み中…</p>:!outline.length?<p className="muted-xs">目次はありません。</p>:outline.map((item,i)=><ShellButton key={i} type="button" disabled={item.page===undefined} onClick={()=>item.page!==undefined&&onJump(item.page)} style={{paddingInlineStart:8+item.depth*10}}>{item.title}{item.page!==undefined&&' · '+item.page}</ShellButton>)}</div>}
    {tab==='search'&&<>
      <form className="pdf-panel-search" onSubmit={e=>{e.preventDefault();void search()}}><input type="search" aria-label="PDF全文検索" value={query} maxLength={200} onChange={e=>setQuery(e.target.value)}/><ShellButton mobileVariant="secondary" type="submit" className="btn btn-secondary btn-xs" disabled={!query.trim()}>検索実行</ShellButton>{scan.running&&<ShellButton className="btn btn-ghost btn-xs" type="button" onClick={()=>{task.current?.abort();setScan(s=>({...s,running:false,stopped:true}))}}>停止</ShellButton>}</form>
      <p className="muted-xs" role="status">{scan.done} / {doc.numPages} ページ · {hits.length} 件{scan.stopped?'（停止済み）':''}{scan.errors?' · 読取不可 '+scan.errors+' ページ':''}</p>
      {hits.length > SEARCH_RESULTS_PAGE_SIZE && (
        <div className="pdf-panel-pagination" role="navigation" aria-label="検索結果ページ移動">
          <ShellButton type="button" className="btn btn-ghost btn-xs" disabled={safeResultsPage === 0} onClick={() => setResultsPage(p => Math.max(0, p - 1))}>前へ</ShellButton>
          <span className="muted-xs">{pageStartIdx + 1}–{Math.min(hits.length, pageStartIdx + SEARCH_RESULTS_PAGE_SIZE)} / {hits.length}</span>
          <ShellButton type="button" className="btn btn-ghost btn-xs" disabled={safeResultsPage >= totalResultPages - 1} onClick={() => setResultsPage(p => Math.min(totalResultPages - 1, p + 1))}>次へ</ShellButton>
        </div>
      )}
      <div className="pdf-panel-results">{visibleHits.map(hit=><ShellButton key={hit.page} type="button" onClick={()=>onJump(hit.page)}><strong>ページ {hit.page}</strong><span>{hit.excerpt}</span></ShellButton>)}</div>
    </>}
    {tab==='text'&&<><p className="muted-xs">ページ {page} の本文</p><textarea aria-label="ページ本文" readOnly value={text} placeholder={textLoading?'読み込み中…':'テキストがありません。'} rows={6}/></>}
  </section>;
}
