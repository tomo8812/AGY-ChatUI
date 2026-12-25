import {type ReactNode,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {computePosition,autoUpdate,flip,offset,shift,type Placement} from '@floating-ui/dom';


export function AnchoredPopover({trigger,children,disabled,initialOpen=false,side='bottom',align='center'}:{trigger:ReactNode;children:ReactNode|((close:()=>void)=>ReactNode);disabled?:boolean;initialOpen?:boolean;side?:string;align?:string}){
 const anchor=useRef<HTMLElement>(null), panel=useRef<HTMLDivElement>(null), uid=useId();
 const [open,setOpen]=useState(initialOpen&&!disabled),[placement,setPlacement]=useState<Placement|null>(null);
 const [retained,setRetained]=useState(false);
 const motion=useRef<Animation|null>(null);
 const close=(focus=false)=>{setOpen(false);if(focus)anchor.current?.focus({preventScroll:true})};
 useEffect(()=>{setOpen(initialOpen&&!disabled)},[initialOpen,disabled]);
 useLayoutEffect(()=>{
  if(!open||disabled||!anchor.current||!panel.current)return;
  const a=anchor.current,p=panel.current;let alive=true,epoch=0,positioned=false;
  const release=autoUpdate(a,p,async()=>{
   const own=++epoch,r=await computePosition(a,p,{strategy:'fixed',placement:(side+(align==='center'?'':'-'+align)) as Placement,middleware:[offset(8),flip({padding:12}),shift({padding:12})]});
   if(!alive||own!==epoch)return;
   Object.assign(p.style,{left:r.x+'px',top:r.y+'px',visibility:'visible'});setPlacement(r.placement);
   if(!positioned){
    positioned=true;p.inert=false;
    const opacity=getComputedStyle(p).opacity,transform=getComputedStyle(p).transform;
    motion.current?.cancel();
    if(!matchMedia('(prefers-reduced-motion: reduce)').matches&&p.animate){
      motion.current=p.animate([{opacity:retained?opacity:0,transform:retained?transform:'translateY(4px) scale(.98)'},{opacity:1,transform:'none'}],{duration:160,easing:'ease-out'});
    }
    setRetained(true);p.focus({preventScroll:true});
   }
  });
  const pointer=(e:PointerEvent)=>{if(e.target instanceof Node&&!a.contains(e.target)&&!p.contains(e.target))close()};
  const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();close(true)}};
  document.addEventListener('pointerdown',pointer);document.addEventListener('keydown',key);
  return ()=>{alive=false;release();document.removeEventListener('pointerdown',pointer);document.removeEventListener('keydown',key);};
 },[open,disabled,side,align]);
 useLayoutEffect(()=>{
  if(disabled){motion.current?.cancel();motion.current=null;setRetained(false);return;}
  if(open)return;
  const p=panel.current;
  if(!p||!retained)return;
  p.inert=true;
  const css=getComputedStyle(p),opacity=css.opacity,transform=css.transform;
  motion.current?.cancel();motion.current=null;
  if(matchMedia('(prefers-reduced-motion: reduce)').matches||!p.animate){setRetained(false);return}
  const a=p.animate([{opacity,transform},{opacity:0,transform:'translateY(4px) scale(.98)'}],{duration:160,easing:'ease-out',fill:'both'});
  motion.current=a;
  a.finished.then(()=>{if(motion.current===a){motion.current=null;setRetained(false);}}).catch(()=>{});
 },[open,disabled,retained]);
 useLayoutEffect(()=>()=>{motion.current?.cancel();motion.current=null},[]);
 const attrs={'data-agy-batch':'structure','data-d-component':'popover-trigger','data-d-inline':'','data-state':open&&!disabled?'open':'closed',
  'data-radix-popper-side':open?placement?.split('-')[0]:undefined,'data-radix-popper-align':open?placement?.split('-')[1]??'center':undefined,
  className:'dil-pop-trigger',type:'button' as const,id:uid,disabled,'aria-haspopup':'dialog' as const,'aria-expanded':open&&!disabled,'aria-controls':open&&!disabled?uid+'-panel':undefined,
  onClick:()=>{setPlacement(null);setOpen(o=>!o)}};
 return <>{<button {...attrs} ref={el=>{anchor.current=el}}>{trigger}</button>}
 {!disabled&&(open||retained)&&createPortal(<div role="dialog" aria-hidden={!open||disabled||undefined} id={uid+'-panel'} aria-labelledby={uid} ref={panel} tabIndex={-1} data-agy-batch="structure" data-d-component="popover-content"
 className={'dil-pop-content'+(anchor.current?.closest('.dark,[data-theme=dark]')?' dark':'')} onBlur={e=>{if(e.relatedTarget instanceof Node&&!e.currentTarget.contains(e.relatedTarget)&&e.relatedTarget!==anchor.current)close()}}
 onKeyDown={e=>{
  if(e.key!=='Tab')return;
  const items=Array.from(e.currentTarget.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')).filter(x=>x.getClientRects().length);
  if(!items.length||(e.shiftKey?(document.activeElement===items[0]||document.activeElement===e.currentTarget):document.activeElement===items.at(-1))){e.preventDefault();close(true);}
 }}>{typeof children==="function"?children(()=>close(true)):children}</div>,document.body)}</>;
}
