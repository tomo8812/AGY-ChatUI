import {createContext,useContext,useMemo,useRef,useLayoutEffect,type RefObject} from 'react';
import {flushSync} from 'react-dom';

import {holdViewerLayoutMotion} from '../hooks/useMotionVisibility';

type Point={x:number;y:number};
interface PresentationBasis {scale:number;point:(p:Point)=>Point;rect:(r:DOMRect)=>DOMRect}
interface ViewerPresentation {
  begin:(pinch:boolean)=>PresentationBasis|null;
  holdLayout:()=>()=>void;
  toScreen:(p:Point)=>{point:Point;scale:number};
  update: (ratio:number,start:Point,current:Point)=>void;
  recover: (animated?:boolean)=>void;
  dismiss: (completed?:boolean)=>void;
  toLayout:(p:Point)=>Point;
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
  const active=useRef<{rect:DOMRect;scale:number;x:number;y:number;initialScale:number;initialX:number;initialY:number;initialOpacity:number;initialDim:number;initialRadius:number}|null>(null);
  const animation=useRef<{cancel:()=>void;finish:()=>void}|null>(null);
  const closing=useRef(false);
  const alive=useRef(false);

  const controller=useMemo(()=>{
    const holdLayout=()=>dialog.current?holdViewerLayoutMotion(dialog.current):()=>{};
    const sheet=()=>dialog.current?.querySelector<HTMLElement>(':scope > .modal-card');
    const reduced=()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const stop=()=>{animation.current?.cancel();animation.current=null};
    const dim=(value:number)=>dialog.current?.style.setProperty('--viewer-backdrop-opacity',String(value));
    const clear=()=>{
      const card=sheet();
      if(card){
        card.inert=false;
        card.style.removeProperty('transform');
        card.style.removeProperty('opacity');
        card.style.removeProperty('--viewer-corner-radius');
      }
      dialog.current?.removeAttribute('data-viewer-motion');
      dialog.current?.style.removeProperty('--viewer-backdrop-opacity');
      dialog.current?.style.removeProperty('--viewer-motion-duration');
    };
    // Capture the *painted* pose before cancelling an in-flight animation.
    // Inline state becomes the starting frame, including the native backdrop.
    const freeze=()=>{
      const card=sheet(),d=dialog.current;
      if(!card||!d)return null;
      const computed=getComputedStyle(card);
      const transform=computed.transform,opacity=computed.opacity,radius=computed.borderRadius;
      const backdrop=getComputedStyle(d,'::backdrop').opacity;
      const actual=card.getBoundingClientRect();
      d.dataset.viewerMotion='dragging';
      card.style.transform=transform;
      card.style.opacity=opacity;
      card.style.setProperty('--viewer-corner-radius',radius);
      d.style.setProperty('--viewer-backdrop-opacity',backdrop);
      stop();
      return {transform,opacity:Number(opacity),radius,backdrop:Number(backdrop),actual};
    };
    const settle=(mode:'open'|'recover'|'close',animated=true)=>{
      const card=sheet();
      const d=dialog.current;
      const state=active.current;
      active.current=null;
      if(!card||!d){if(mode==='close')options.current.onClose();return}
      const pose=freeze()!;
      const isViewer=options.current.enabled;
      const restingRadius=getComputedStyle(card).getPropertyValue('--viewer-settled-radius')||pose.radius;
      const edge=isViewer?'translate3d(0,18px,0) scale(.92)':document.documentElement.dataset.layoutMode==='mobile'?'translate3d(0,24px,0)':'translate3d(0,8px,0) scale(.98)';
      const from=mode==='open'?edge:pose.transform;
      // A live viewer contains the real chat composer. Fading its ancestor
      // would make even an opaque form reveal the page/chat underneath.
      // Entrance/recovery therefore animate geometry and backdrop only.
      // Closing remains a fade of the already inert presentation.
      const alpha=isViewer&&mode!=='close'?1:mode==='open'?0:pose.opacity;
      if(!animated||reduced()){
        clear();
        if(mode==='close'&&alive.current){closing.current=false;options.current.onClose();}
        return;
      }
      const duration=mode==='close'?240:260;
      const to=mode==='close'
        ? state?`translate3d(${state.x}px,${state.y+16}px,0) scale(${Math.max(.12,state.scale*.65)})`:edge
        :'none';
      if(mode==='close')card.inert=true;
      if(mode==='open'){
        dim(0);
        if(isViewer)card.style.setProperty('--viewer-corner-radius','28px');
      }
      // One clock drives the actual card and its native backdrop. This
      // avoids a CSS transition/compositor finishing one part a frame before
      // another on mobile WebKit. A late frame advances at most 48 ms:
      // even a busy renderer paints intermediate poses rather than teleporting.
      const values=(transform:string)=>{
        const m=new DOMMatrixReadOnly(transform==='none'?undefined:transform);
        return {x:m.e,y:m.f,s:Math.hypot(m.a,m.b)};
      };
      const a0=values(from),a1=values(to);
      const r0=mode==='open'?28:parseFloat(pose.radius)||0;
      const r1=mode==='close'?28:parseFloat(restingRadius)||0;
      const dim0=mode==='open'?0:pose.backdrop,dim1=mode==='close'?0:1;
      const alpha1=mode==='close'?0:1;
      d.dataset.viewerMotion='settling';
      let deadline=0,frame=0,elapsed=0,last=performance.now(),paintedFrames=0,paintedProgress=0;
      const began=last;
      const finish=()=>{
        if(animation.current!==a||!alive.current)return;
        a.cancel();animation.current=null;
        paint(1);
        if(mode==='close'){
          // Closing has already passed beforeClose. Commit the owner update
          // at the terminal pose; clearing before React commits would paint a
          // full-size frame again. A callback that leaves this very dialog
          // mounted is the only case where its interactive pose is restored.
          flushSync(()=>options.current.onClose());
          if(alive.current&&closing.current&&dialog.current===d&&d.isConnected){clear();closing.current=false;}
        }else clear();
      };
      const a={cancel:()=>{cancelAnimationFrame(frame);window.clearTimeout(deadline)},finish};
      animation.current=a;
      const paint=(t:number)=>{
        paintedProgress=t;
        const mix=(x:number,y:number)=>x+(y-x)*t;
        card.style.transform=`translate3d(${mix(a0.x,a1.x)}px,${mix(a0.y,a1.y)}px,0) scale(${mix(a0.s,a1.s)})`;
        card.style.opacity=String(mix(alpha,alpha1));
        if(isViewer)card.style.setProperty('--viewer-corner-radius',`${mix(r0,r1)}px`);
        dim(mix(dim0,dim1));
      };
      paint(0);
      const tick=(now:number)=>{
        if(animation.current!==a||!alive.current)return;
        elapsed+=Math.max(0,Math.min(48,now-last));last=now;
        paintedFrames++;
        const progress=Math.min(1,paintedFrames>=5&&now-began>520?1:elapsed/duration);
        paint(1-Math.pow(1-progress,3));
        if(progress<1){frame=requestAnimationFrame(tick);return;}
        // Commit the exact terminal pose first, then clean up / close after
        // that frame. A competing input can still cancel a recovery.
        frame=requestAnimationFrame(finish);
      };
      const terminalAfterStarvation=()=>{
        if(animation.current!==a||!alive.current)return;
        // Even after a stalled frame clock, publish the terminal pose before
        // the owner is unmounted. Resume on the very next paint; an absolute
        // second deadline still releases a dialog when painting cannot resume.
        cancelAnimationFrame(frame);
        const terminal=()=>{
          if(animation.current!==a||!alive.current)return;
          paint(1);
          frame=requestAnimationFrame(finish);
        };
        if(paintedFrames<=1&&paintedProgress<1){
          // On the first resumed browser frame, keep a genuine intermediate
          // pose if the regular clock was unable to supply one.
          paint(Math.max(.5,paintedProgress));
          frame=requestAnimationFrame(terminal);
        }else terminal();
        deadline=window.setTimeout(finish,12*duration);
      };
      if(document.hidden)finish();else {
        deadline=window.setTimeout(terminalAfterStarvation,4*duration);
        frame=requestAnimationFrame(tick);
      }
    };
    const recover=(animated=true)=>{
      if(closing.current)return;
      if(active.current||animation.current){
        if(animated)settle('recover');
        else{active.current=null;stop();clear()}
      }
    };
    const dismiss=(completed=false)=>{
      if(closing.current||!alive.current)return;
      if(!completed&&options.current.beforeClose&&!options.current.beforeClose()){recover();return}
      closing.current=true;
      settle('close');
    };
    const begin=(pinch:boolean):PresentationBasis|null=>{
      if(closing.current)return null;
      const card=sheet();
      if(!card||!options.current.enabled)return {scale:1,point:p=>p,rect:r=>r};
      if(animation.current){
        const pose=freeze()!;
        const matrix=new DOMMatrixReadOnly(pose.transform==='none'?undefined:pose.transform);
        const scale=Math.max(.2,Math.hypot(matrix.a,matrix.b));
        const x=matrix.e,y=matrix.f,actual=pose.actual;
        const rect=new DOMRect(actual.x+actual.width/2-x-card.offsetWidth/2,actual.y+actual.height/2-y-card.offsetHeight/2,card.offsetWidth,card.offsetHeight);
        const state={rect,scale,x,y,initialScale:scale,initialX:x,initialY:y,initialOpacity:pose.opacity,initialDim:pose.backdrop,initialRadius:parseFloat(pose.radius)||0};
        const cx=rect.x+rect.width/2,cy=rect.y+rect.height/2;
        const point=(p:Point)=>({x:cx+(p.x-cx-x)/scale,y:cy+(p.y-cy-y)/scale});
        const basis={scale:pinch?scale:1,point,rect:(r:DOMRect)=>{const p=point({x:r.x,y:r.y});return new DOMRect(p.x,p.y,r.width/scale,r.height/scale)}};
        if(pinch){active.current=state}
        else{
          // Wheel zoom has no outer-card gesture. Continue the visual
          // recovery independently while its focal point uses layout space.
          active.current=null;
          settle('recover');
        }
        return basis;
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
    const toLayout=(p:Point)=>{
      const card=sheet();if(!card)return p;
      const transform=getComputedStyle(card).transform;
      const matrix=new DOMMatrixReadOnly(transform==='none'?undefined:transform);
      const scale=Math.max(.2,Math.hypot(matrix.a,matrix.b));
      const r=card.getBoundingClientRect(),cx=r.x+r.width/2-matrix.e,cy=r.y+r.height/2-matrix.f;
      return {x:cx+(p.x-cx-matrix.e)/scale,y:cy+(p.y-cy-matrix.f)/scale};
    };
    const update=(ratio:number,start:Point,current:Point)=>{
      if(closing.current||!options.current.enabled)return;
      const card=sheet(),d=dialog.current;
      if(!card||!d)return;
      if(!active.current){
        stop();clear();
        active.current={rect:card.getBoundingClientRect(),scale:1,x:0,y:0,initialScale:1,initialX:0,initialY:0,initialOpacity:1,initialDim:1,initialRadius:parseFloat(getComputedStyle(card).borderRadius)||0};
      }
      const v=active.current;
      const scale=Math.max(.2,Math.min(1,ratio));
      const centerX=v.rect.x+v.rect.width/2,centerY=v.rect.y+v.rect.height/2;
      v.scale=scale;
      v.x=current.x-centerX-(start.x-centerX-v.initialX)*scale/v.initialScale;
      v.y=current.y-centerY-(start.y-centerY-v.initialY)*scale/v.initialScale;
      d.dataset.viewerMotion='dragging';
      // Near fit, ease residual pan continuously to the full-viewport
      // origin. At exactly 100% the next file-zoom frame starts at identity.
      const taper=(s:number)=>Math.min(1,Math.max(0,(1-s)/.08));
      const weight=Math.min(1,taper(scale)/Math.max(.001,taper(v.initialScale)||1));
      v.x*=weight;v.y*=weight;
      card.style.transform=`translate3d(${v.x}px,${v.y}px,0) scale(${scale})`;
      const fitProgress=v.initialScale<1?Math.max(0,(scale-v.initialScale)/(1-v.initialScale)):0;
      const progress=Math.min(1,Math.max(fitProgress,Math.abs(scale-v.initialScale)*8,Math.hypot(current.x-start.x,current.y-start.y)/32));
      const settledRadius=parseFloat(getComputedStyle(card).getPropertyValue('--viewer-settled-radius'))||0;
      const radius=Math.max(settledRadius,Math.min(36,(1-scale)*80));
      card.style.opacity=String(v.initialOpacity+(1-v.initialOpacity)*progress);
      card.style.setProperty('--viewer-corner-radius',`${v.initialRadius+(radius-v.initialRadius)*progress}px`);
      dim(v.initialDim+(.3+.7*scale-v.initialDim)*progress);
    };
    return {begin,holdLayout,toScreen,toLayout,update,recover,dismiss,mount:()=>{alive.current=true;closing.current=false;settle('open')},unmount:()=>{alive.current=false;stop();clear();active.current=null;closing.current=false}};
  },[dialog]);

  useLayoutEffect(()=>{
    controller.mount();
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const complete=()=>{if(document.hidden||media.matches)animation.current?.finish()};
    document.addEventListener('visibilitychange',complete);media.addEventListener('change',complete);
    return ()=>{document.removeEventListener('visibilitychange',complete);media.removeEventListener('change',complete);controller.unmount()};
  },[controller]);
  return controller;
}
