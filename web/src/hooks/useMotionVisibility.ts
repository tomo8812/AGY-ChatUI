import {useLayoutEffect,useRef,type RefObject} from 'react';

// Only the measured, flow-affecting presence animations are registered.
// A direct file gesture owns the viewport dimensions until its commit.
const layoutMotions=new WeakMap<HTMLDialogElement,Set<Animation>>();
const gestureHolds=new WeakMap<HTMLDialogElement,number>();
function pauseAnimation(a:Animation){
  if(a.playState!=='running'&&!a.pending)return;
  const time=a.currentTime;
  a.pause();
  if(time!==null)a.currentTime=time;
}
function registerLayoutMotion(el:HTMLElement,a:Animation){
  const dialog=el.closest('dialog');if(!dialog)return;
  let set=layoutMotions.get(dialog);
  if(!set){set=new Set();layoutMotions.set(dialog,set);}
  set.add(a);
  if(gestureHolds.get(dialog))pauseAnimation(a);
  a.finished.then(()=>set!.delete(a),()=>set!.delete(a));
}
export function holdViewerLayoutMotion(dialog:HTMLDialogElement){
  const count=gestureHolds.get(dialog)??0;
  gestureHolds.set(dialog,count+1);
  if(!count)layoutMotions.get(dialog)?.forEach(pauseAnimation);
  let released=false;
  return ()=>{
    if(released)return;released=true;
    const remaining=(gestureHolds.get(dialog)??1)-1;
    if(remaining>0){gestureHolds.set(dialog,remaining);return}
    gestureHolds.delete(dialog);
    layoutMotions.get(dialog)?.forEach(a=>{if(a.playState==='paused'&&dialog.isConnected)a.play();});
  };
}

/** Keep one real surface until its exit finishes. Rapid reversal starts at
 * the painted pose; a closing surface immediately leaves the focus order. */
export function useMotionVisibility<T extends HTMLElement>(
  ref:RefObject<T|null>, visible:boolean, collapse=false, onHidden?:()=>void, onSettled?:()=>void, paceFrames=false,
  presentation:'fade'|'opaque-slide'='fade',
){
  const previous=useRef<{el:T;visible:boolean;collapse:boolean}|null>(null);
  const animation=useRef<Animation|null>(null);
  const frameRequest=useRef<number|null>(null);
  const deadline=useRef<number|null>(null);
  const finishMotion=useRef<(()=>void)|null>(null);
  const cancelMotion=()=>{
    if(frameRequest.current!==null){cancelAnimationFrame(frameRequest.current);frameRequest.current=null;}
    if(deadline.current!==null){window.clearTimeout(deadline.current);deadline.current=null;}
    animation.current?.cancel();animation.current=null;finishMotion.current=null;
  };
  const hiddenCallback=useRef(onHidden);hiddenCallback.current=onHidden;
  const settledCallback=useRef(onSettled);settledCallback.current=onSettled;
  useLayoutEffect(()=>{
    const el=ref.current;if(!el){previous.current=null;return}
    const prior=previous.current,first=prior?.el!==el;
    if(!first&&prior.visible===visible&&prior.collapse===collapse)return;
    previous.current={el,visible,collapse};
    if(!el.animate||matchMedia('(prefers-reduced-motion: reduce)').matches){
      cancelMotion();
      el.hidden=!visible;el.inert=!visible;
      if(!visible)hiddenCallback.current?.();
      settledCallback.current?.();
      return;
    }
    if((el.hidden||first)&&!visible){el.hidden=true;el.inert=true;hiddenCallback.current?.();settledCallback.current?.();return}
    const fromHidden=el.hidden||first;
    const inline=collapse&&el.parentElement&&getComputedStyle(el.parentElement).flexDirection==='row';
    const sizeKeys=inline?['flexBasis','paddingLeft','paddingRight','borderLeftWidth','borderRightWidth'] as const:
      ['height','paddingTop','paddingBottom','borderTopWidth','borderBottomWidth'] as const;
    const frame=()=>{
      const css=getComputedStyle(el);
      return collapse?Object.fromEntries([['opacity',css.opacity],...sizeKeys.map(k=>[k,k==='flexBasis'?css.width:css[k]])]):{opacity:css.opacity,transform:css.transform};
    };
    const painted=frame();
    cancelMotion();
    el.hidden=false;el.inert=!visible;
    const natural=frame();
    const opaqueSlide=!collapse&&presentation==='opaque-slide';
    const opened=collapse?{...natural,opacity:1,overflow:'hidden'}:{opacity:1,transform:'translateY(0)'};
    const closed=collapse?Object.fromEntries([['opacity',0],['overflow','hidden'],...sizeKeys.map(k=>[k,'0px'])]):
      opaqueSlide?{opacity:1,transform:'translateY(100%)'}:{opacity:0,transform:'translateY(12px)'};
    // Already-present initial surfaces should not resize their parent
    // during the containing dialog's own entrance.
    if(first&&visible&&!onHidden){settledCallback.current?.();return;}
    // Slide the existing clipped dock out of the viewport instead of fading
    // the live input's actual paint. Interrupted transitions keep its opacity.
    const from=fromHidden?closed:opaqueSlide?{...painted,opacity:1}:painted;
    const a=el.animate([from,visible?opened:closed],{duration:200,easing:'cubic-bezier(.2,.8,.2,1)',fill:'both'});
    animation.current=a;
    if(paceFrames){
      // For expensive layout surfaces the document clock can advance an
      // entire WAAPI animation between two rendered frames. Keep the same
      // effect and play/pause ownership, but advance its time from the
      // rendered-frame clock so an expensive PDF render cannot skip all
      // intermediate layout poses.
      a.playbackRate=0;
      a.currentTime=0;
    }
    if(collapse)registerLayoutMotion(el,a);
    const complete=()=>{
      if(animation.current!==a)return;
      el.hidden=!visible;
      cancelMotion();
      if(!visible)hiddenCallback.current?.();
      settledCallback.current?.();
    };
    if(!paceFrames){
      // A heavy render may suspend a WAAPI completion callback on mobile
      // WebKit. The actual composer must finish entering or leaving even
      // when that callback never arrives; keep the same owner and token.
      if(opaqueSlide){
        const finishDock=()=>{
          if(animation.current!==a)return;
          complete();
        };
        finishMotion.current=finishDock;
        deadline.current=window.setTimeout(finishDock,800);
      }else finishMotion.current=()=>a.finish();
      a.finished.then(complete).catch(()=>{});
      return;
    }
    // Direct completion preserves the exact native end pose. Some WebKit
    // builds momentarily reset it when changing playbackRate and finishing.
    finishMotion.current=complete;
    let last=performance.now(),elapsed=0,activeTime=0,paintedFrames=0;
    let wasRunning=true,terminal=false;
    const tick=(now:number)=>{
      frameRequest.current=null;
      if(animation.current!==a)return;
      const running=a.playState==='running'&&!a.pending;
      const dt=running&&wasRunning?Math.max(0,now-last):0;
      wasRunning=running;last=now;
      if(running){
        if(terminal){complete();return;}
        activeTime+=dt;
        if(dt>0){
          elapsed+=Math.min(48,dt);paintedFrames++;
          const duration=Number(a.effect?.getComputedTiming().endTime)||200;
          if(paintedFrames>=4&&activeTime>520)elapsed=duration;
          terminal=elapsed>=duration;
          a.currentTime=Math.min(duration,elapsed);
        }
      }
      frameRequest.current=requestAnimationFrame(tick);
    };
    if(document.hidden)complete();
    else frameRequest.current=requestAnimationFrame(tick);
  });
  useLayoutEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const finish=()=>{if(media.matches||document.hidden)finishMotion.current?.()};
    media.addEventListener('change',finish);document.addEventListener('visibilitychange',finish);
    return ()=>{media.removeEventListener('change',finish);document.removeEventListener('visibilitychange',finish);cancelMotion();previous.current=null};
  },[]);
}
