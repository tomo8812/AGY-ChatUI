import {useLayoutEffect,useRef,useState,type RefObject} from 'react';

/** The positioned popup performs its own entrance. Keep that very node
 * during close, without leaving actionable controls or a stale focus trap. */
export function usePopupPresence<T extends HTMLElement>(ref:RefObject<T|null>, open:boolean){
  const [retained,setRetained]=useState(false);
  const motion=useRef<Animation|null>(null);
  useLayoutEffect(()=>{
    const el=ref.current;
    if(open){
      if(el){
        el.inert=false;
        if(motion.current){
          const css=getComputedStyle(el),opacity=css.opacity,transform=css.transform;
          motion.current.cancel();motion.current=null;
          if(!matchMedia('(prefers-reduced-motion: reduce)').matches)
            motion.current=el.animate([{opacity,transform},{opacity:1,transform:'none'}],{duration:145,easing:'ease-out'});
        }
        setRetained(true);
      }
      return;
    }
    if(!el||!retained)return;
    el.inert=true;
    if(matchMedia('(prefers-reduced-motion: reduce)').matches||!el.animate){setRetained(false);return;}
    const css=getComputedStyle(el),opacity=css.opacity,transform=css.transform;
    el.getAnimations().forEach(a=>a.cancel());
    const a=el.animate([{opacity,transform},{opacity:0,transform:'scale(.975)'}],{duration:145,easing:'ease-out',fill:'both'});
    motion.current=a;
    a.finished.then(()=>{if(motion.current===a){motion.current=null;setRetained(false);}}).catch(()=>{});
  },[open,retained,ref]);
  useLayoutEffect(()=>()=>{motion.current?.cancel();motion.current=null},[]);
  return open||retained;
}
