import {useEffect,useRef,type ReactNode,type RefObject} from 'react';

export type PageViewportLocation={id:string;offsetRatio:number};

/** Tracks the real scroll location of a continuous, lazily mounted page list.
 * Stable outer page elements own location even while their costly contents
 * are unmounted. The viewport center breaks ties between equally visible
 * pages; only the visible page range is inspected per scroll event. */
export function PagedViewportList({children,location,restoreId,onActive}:{
  children:ReactNode;
  location:RefObject<PageViewportLocation|null>;
  restoreId?:string;
  onActive:(id:string)=>void;
}){
  const root=useRef<HTMLDivElement>(null);
  const initial=useRef(restoreId);
  const active=useRef(onActive);active.current=onActive;
  useEffect(()=>{
    const list=root.current,scroller=list?.closest<HTMLElement>('.viewer-zoom-scroll');
    if(!list||!scroller)return;
    let ready=false;
    const pages=()=>list.children;
    const update=()=>{
      if(!ready)return;
      const viewport=scroller.getBoundingClientRect(),nodes=pages();
      if(!viewport.height||!nodes.length)return;
      let lo=0,hi=nodes.length;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        if(nodes[mid].getBoundingClientRect().bottom<=viewport.top)lo=mid+1;
        else hi=mid;
      }
      let best:Element|null=null,bestVisible=0,bestDistance=Infinity;
      const center=(viewport.top+viewport.bottom)/2;
      for(let i=lo;i<nodes.length;i++){
        const node=nodes[i],rect=node.getBoundingClientRect();
        if(rect.top>=viewport.bottom)break;
        const visible=Math.max(0,Math.min(rect.bottom,viewport.bottom)-Math.max(rect.top,viewport.top));
        const distance=Math.abs((rect.top+rect.bottom)/2-center);
        if(visible>bestVisible||(visible===bestVisible&&distance<bestDistance)){
          best=node;bestVisible=visible;bestDistance=distance;
        }
      }
      const last=nodes[nodes.length-1];
      if(scroller.scrollHeight>scroller.clientHeight+2&&scroller.scrollHeight-scroller.clientHeight-scroller.scrollTop<=2&&last.getBoundingClientRect().bottom>viewport.top)best=last;
      const id=best?.getAttribute('data-workspace-page-id');
      if(!id||!best)return;
      const rect=best.getBoundingClientRect();
      if(!rect.height)return;
      location.current={id,offsetRatio:(viewport.top-rect.top)/rect.height};
      active.current(id);
    };
    // The shell resets its zoom during its own mount layout effect. Restore
    // afterwards, before recording any of those transient top-of-list poses.
    const frame=requestAnimationFrame(()=>{
      const stored=location.current,id=initial.current||stored?.id;
      const target=id?Array.from(pages()).find(node=>node.getAttribute('data-workspace-page-id')===id):undefined;
      if(target){
        const viewport=scroller.getBoundingClientRect(),rect=target.getBoundingClientRect();
        const scale=viewport.height/Math.max(1,scroller.clientHeight);
        const offset=stored&&stored.id===id?stored.offsetRatio:0;
        if(scale>0)scroller.scrollTop+=(rect.top-viewport.top+offset*rect.height)/scale;
      }
      ready=true;update();
    });
    scroller.addEventListener('scroll',update,{passive:true});
    return()=>{cancelAnimationFrame(frame);scroller.removeEventListener('scroll',update)};
  },[location]);
  return <div ref={root}>{children}</div>;
}
