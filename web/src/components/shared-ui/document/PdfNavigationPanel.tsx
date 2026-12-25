import {useMotionVisibility} from '../../../hooks/useMotionVisibility';
import { ShellButton } from '../../mobile/MobileShell';
import {ChevronIcon} from '../../Icons';
import React,{useEffect,useRef,useState} from 'react';
import type {PDFDocumentProxy,RenderTask} from 'pdfjs-dist';
function Thumbnail({doc,page,onClick,active}:{doc:PDFDocumentProxy;page:number;onClick:()=>void;active:boolean}){
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    let cancelled=false,task:RenderTask|null=null;
    void (async()=>{try{
      const proxy=await doc.getPage(page);if(cancelled||!canvas.current)return;
      const natural=proxy.getViewport({scale:1});
      const viewport=proxy.getViewport({scale:Math.min(48/natural.width,64/natural.height,1)});
      const el=canvas.current;el.width=Math.ceil(viewport.width);el.height=Math.ceil(viewport.height);
      const ctx=el.getContext('2d');if(!ctx)return;
      task=proxy.render({canvas:el,canvasContext:ctx,viewport});await task.promise;
    }catch{}})();
    return()=>{cancelled=true;task?.cancel();if(canvas.current){canvas.current.width=0;canvas.current.height=0}};
  },[doc,page]);
  return <button className="pdf-nav-thumbnail" type="button" aria-label={'ページ '+page} aria-pressed={active} onClick={onClick}><canvas ref={canvas}/><span>{page}</span></button>;
}
export function PdfNavigationPanel({
  doc,page,onJump,id,visible=true,onHidden,onSettled,
}: {
  doc:PDFDocumentProxy;
  page:number;
  onJump:(page:number)=>void;
  id:string;
  visible?:boolean;
  onHidden?:()=>void;
  onSettled?:()=>void;
}) {
  const [jump,setJump]=useState(String(page));
  useEffect(()=>setJump(String(page)),[page]);
  const first=Math.max(1,Math.min(page-2,doc.numPages-4));
  const numbers=Array.from({length:Math.min(5,doc.numPages)},(_,i)=>first+i);
  const panel=useRef<HTMLElement>(null);
  const strip=useRef<HTMLDivElement>(null);
  useMotionVisibility(panel,visible,true,onHidden,onSettled,true);
  useEffect(()=>{
    const el=strip.current,selected=el?.querySelector('[aria-pressed="true"]');
    if(!el||!selected)return;
    const bounds=el.getBoundingClientRect(),item=selected.getBoundingClientRect();
    if(item.left<bounds.left)el.scrollLeft+=item.left-bounds.left;
    else if(item.right>bounds.right)el.scrollLeft+=item.right-bounds.right;
  },[page,visible,doc]);
  const jumpPage=Number(jump);
  const validJump=Number.isInteger(jumpPage)&&jumpPage>=1&&jumpPage<=doc.numPages;

  return <section id={id} ref={panel} className="pdf-navigation-panel" aria-label="PDFナビゲーション">
    <form className="pdf-page-jump" onSubmit={event=>{event.preventDefault();if(validJump)onJump(jumpPage)}}>
      <input type="number" inputMode="numeric" enterKeyHint="go" aria-label="移動先ページ" value={jump} min={1} max={doc.numPages}
        onChange={event=>setJump(event.target.value)}/>
      <ShellButton mobileVariant="secondary" className="btn btn-secondary btn-xs" type="submit" aria-label="移動" title="移動" disabled={!validJump}>
        <ChevronIcon dir="right" size={16}/>
      </ShellButton>
    </form>
    <div ref={strip} className="pdf-thumbnail-list">{numbers.map(n=><Thumbnail key={n} doc={doc} page={n} active={page===n} onClick={()=>onJump(n)}/>)}</div>
  </section>;
}
