import {createContext,useContext,useMemo,useRef,useLayoutEffect,type RefObject} from 'react';

type Point={x:number;y:number};
interface PresentationBasis {scale:number;point:(p:Point)=>Point;rect:(r:DOMRect)=>DOMRect}
interface ViewerPresentation {
  begin:(pinch:boolean)=>PresentationBasis|null;
  toScreen:(p:Point)=>{point:Point;scale:number};
  update: (ratio:number,start:Point,current:Point)=>void;
  recover: (animated?:boolean)=>void;
  dismiss: ()=>void;
}
const Context=createContext<ViewerPresentation|null>(null);
export const ViewerPresentationProvider=Context.Provider;
export const useViewerPresentation=()=>useContext(Context);

interface PresentationOptions {
  dialog:RefObject<HTMLDialogElement|null>;
  enabled:boolean;
  beforeClose?:()=>boolean;
  onClose:()=>void;
}

/** Animate the one real native-dialog card, never a duplicate preview or its
 * file layout. Pinches below fit are presentation gestures; zoom remains
 * the responsibility of the file's own gesture engine. */
export function useViewerDialogPresentation({dialog,enabled,beforeClose,onClose}:PresentationOptions){
  const options=useRef({enabled,beforeClose,onClose});options.current={enabled,beforeClose,onClose};
  const active=useRef<{rect:DOMRect;scale:number;x:number;y:number;initialScale:number;initialX:number;initialY:number}|null>(null);
  const animation=useRef<Animation|null>(null);
  const closing=useRef(false);
  const alive=useRef(false);

  const controller=useMemo(()=>{
    const sheet=()=>dialog.current?.querySelector<HTMLElement>(':scope > .modal-card');
    const reduced=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const stop=()=>{animation.current?.cancel();animation.current=null};
    const dim=(value:number)=>dialog.current?.style.setProperty('--viewer-backdrop-opacity',String(value));
    const clear=()=>{
      const card=sheet();
      if(card){
        card.style.removeProperty('transform');
        card.style.removeProperty('opacity');
        card.style.removeProperty('--viewer-corner-radius');
      }
      dialog.current?.removeAttribute('data-viewer-motion');
      dialog.current?.style.removeProperty('--viewer-backdrop-opacity');
    };
    const settle=(mode:'open'|'recover'|'close',animated=true)=>{
      const card=sheet();
      const d=dialog.current;
      const state=active.current;
      active.current=null;
      if(!card||!d){if(mode==='close')options.current.onClose();return}
      const computed=getComputedStyle(card);
      const from=mode==='open'?'translate3d(0,18px,0) scale(.92)':computed.transform==='none'?'none':computed.transform;
      const alpha=mode==='open'?0:Number(computed.opacity);
      stop();
      if(!animated||reduced()||!card.animate){
        clear();
        if(mode==='close'&&alive.current)options.current.onClose();
        return;
      }
      d.dataset.viewerMotion='settling';
      const to=mode==='close'
        ? state?`translate3d(${state.x}px,${state.y+16}px,0) scale(${Math.max(.12,state.scale*.65)})`:'translate3d(0,18px,0) scale(.92)'
        :'none';
      if(mode==='open'){
        dim(0);
        card.style.setProperty('--viewer-corner-radius','28px');
        // Flush only the presentation style, not the viewer's layout.
        void getComputedStyle(d,'::backdrop').opacity;
      }
      dim(mode==='close'?0:1);
      card.style.setProperty('--viewer-corner-radius',mode==='close'?'28px':getComputedStyle(card).getPropertyValue('--viewer-settled-radius')||'0px');
      const a=card.animate([{transform:from,opacity:alpha},{transform:to,opacity:mode==='close'?0:1}],{
        duration:mode==='close'?200:260,easing:'cubic-bezier(.2,.8,.2,1)',fill:'both',
      });
      animation.current=a;
      a.finished.then(()=>{
        if(animation.current!==a||!alive.current)return;
        animation.current=null;
        if(mode==='close'){
          options.current.onClose();
          return;
        }
        a.cancel();clear();
      }).catch(()=>{});
    };
    const recover=(animated=true)=>{
      if(closing.current)return;
      if(active.current||animation.current){
        if(animated)settle('recover');
        else{active.current=null;stop();clear()}
      }
    };
    const dismiss=()=>{
      if(closing.current||!alive.current)return;
      if(options.current.beforeClose&&!options.current.beforeClose()){recover();return}
      if(!options.current.enabled){options.current.onClose();return}
      closing.current=true;
      settle('close');
    };
    const begin=(pinch:boolean):PresentationBasis|null=>{
      if(closing.current)return null;
      const card=sheet();
      if(!card||!options.current.enabled)return {scale:1,point:p=>p,rect:r=>r};
      if(!pinch&&animation.current){
        // A real wheel input may arrive before the opening/recovery motion
        // finishes. Keep its focal point in the settled card's coordinates,
        // then finish the presentation instead of dropping the input.
        const actual=card.getBoundingClientRect();
        const computed=getComputedStyle(card);
        const matrix=new DOMMatrixReadOnly(computed.transform==='none'?undefined:computed.transform);
        const scale=Math.max(.2,Math.hypot(matrix.a,matrix.b));
        const cx=actual.x+actual.width/2-matrix.e,cy=actual.y+actual.height/2-matrix.f;
        const point=(p:Point)=>({x:cx+(p.x-cx-matrix.e)/scale,y:cy+(p.y-cy-matrix.f)/scale});
        active.current=null;
        stop();clear();
        return {scale:1,point,rect:r=>r};
      }
      if(pinch&&animation.current){
        const actual=card.getBoundingClientRect(),computed=getComputedStyle(card);
        const matrix=new DOMMatrixReadOnly(computed.transform==='none'?undefined:computed.transform);
        const scale=Math.max(.2,Math.hypot(matrix.a,matrix.b));
        const x=matrix.e,y=matrix.f;
        const rect=new DOMRect(actual.x+actual.width/2-x-card.offsetWidth/2,actual.y+actual.height/2-y-card.offsetHeight/2,card.offsetWidth,card.offsetHeight);
        stop();
        card.style.transform=`translate3d(${x}px,${y}px,0) scale(${scale})`;
        card.style.opacity='1';
        active.current={rect,scale,x,y,initialScale:scale,initialX:x,initialY:y};
        if(dialog.current)dialog.current.dataset.viewerMotion='dragging';
      }
      const v=active.current;
      if(!v)return {scale:1,point:p=>p,rect:r=>r};
      const cx=v.rect.x+v.rect.width/2,cy=v.rect.y+v.rect.height/2;
      const point=(p:Point)=>({x:cx+(p.x-cx-v.initialX)/v.initialScale,y:cy+(p.y-cy-v.initialY)/v.initialScale});
      return {scale:v.initialScale,point,rect:r=>{const p=point({x:r.x,y:r.y});return new DOMRect(p.x,p.y,r.width/v.initialScale,r.height/v.initialScale)}};
    };
    const toScreen=(p:Point)=>{
      const card=sheet();if(!card)return {point:p,scale:1};
      const matrix=new DOMMatrixReadOnly(getComputedStyle(card).transform==='none'?undefined:getComputedStyle(card).transform);
      const scale=Math.max(.2,Math.hypot(matrix.a,matrix.b));
      const r=card.getBoundingClientRect(),cx=r.x+r.width/2-matrix.e,cy=r.y+r.height/2-matrix.f;
      return {scale,point:{x:cx+matrix.e+(p.x-cx)*scale,y:cy+matrix.f+(p.y-cy)*scale}};
    };
    const update=(ratio:number,start:Point,current:Point)=>{
      if(closing.current||!options.current.enabled)return;
      const card=sheet(),d=dialog.current;
      if(!card||!d)return;
      if(!active.current){
        stop();clear();
        active.current={rect:card.getBoundingClientRect(),scale:1,x:0,y:0,initialScale:1,initialX:0,initialY:0};
      }
      const v=active.current;
      const scale=Math.max(.2,Math.min(1,ratio));
      const centerX=v.rect.x+v.rect.width/2,centerY=v.rect.y+v.rect.height/2;
      v.scale=scale;
      v.x=current.x-centerX-(start.x-centerX-v.initialX)*scale/v.initialScale;
      v.y=current.y-centerY-(start.y-centerY-v.initialY)*scale/v.initialScale;
      d.dataset.viewerMotion='dragging';
      card.style.transform=`translate3d(${v.x}px,${v.y}px,0) scale(${scale})`;
      card.style.setProperty('--viewer-corner-radius',`${Math.min(36,(1-scale)*80)}px`);
      dim(.3+.7*scale);
    };
    return {begin,toScreen,update,recover,dismiss,mount:()=>{alive.current=true;closing.current=false;if(options.current.enabled)settle('open')},unmount:()=>{alive.current=false;stop();clear();active.current=null;closing.current=false}};
  },[dialog]);

  useLayoutEffect(()=>{controller.mount();return controller.unmount},[controller]);
  return controller;
}
