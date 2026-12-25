import {useEffect,useRef,useState,type ReactNode} from 'react';

// Mount expensive document pages only around the scroll viewport. The parent
// owns their stable dimensions, so dropping a distant page never moves text.
export function NearViewport({children}:{children:ReactNode}) {
  const element=useRef<HTMLDivElement>(null);
  const [near,setNear]=useState(false);
  useEffect(()=>{
    const node=element.current;
    if(!node)return;
    const observer=new IntersectionObserver(([entry])=>setNear(entry.isIntersecting),{root:node.closest('.viewer-zoom-scroll'),rootMargin:'100% 0px'});
    observer.observe(node);
    return ()=>observer.disconnect();
  },[]);
  return <div ref={element} className="workspace-page-contents">{near?children:null}</div>;
}
