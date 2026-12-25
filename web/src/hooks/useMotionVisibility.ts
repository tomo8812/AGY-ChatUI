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
  ref:RefObject<T|null>, visible:boolean, collapse=false, onHidden?:()=>void, onSettled?:()=>void,
){
  const previous=useRef<{el:T;visible:boolean;collapse:boolean}|null>(null);
  const animation=useRef<Animation|null>(null);
  const hiddenCallback=useRef(onHidden);hiddenCallback.current=onHidden;
  const settledCallback=useRef(onSettled);settledCallback.current=onSettled;
  useLayoutEffect(()=>{
    const el=ref.current;if(!el){previous.current=null;return}
    const prior=previous.current,first=prior?.el!==el;
    if(!first&&prior.visible===visible&&prior.collapse===collapse)return;
    previous.current={el,visible,collapse};
    if(!el.animate||matchMedia('(prefers-reduced-motion: reduce)').matches){
      animation.current?.cancel();animation.current=null;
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
    animation.current?.cancel();animation.current=null;
    el.hidden=false;el.inert=!visible;
    const natural=frame();
    const opened=collapse?{...natural,opacity:1,overflow:'hidden'}:{opacity:1,transform:'translateY(0)'};
    const closed=collapse?Object.fromEntries([['opacity',0],['overflow','hidden'],...sizeKeys.map(k=>[k,'0px'])]):{opacity:0,transform:'translateY(12px)'};
    // Already-present initial surfaces should not resize their parent
    // during the containing dialog's own entrance.
    if(first&&visible&&!onHidden){settledCallback.current?.();return;}
    const a=el.animate([fromHidden?closed:painted,visible?opened:closed],{duration:200,easing:'cubic-bezier(.2,.8,.2,1)',fill:'both'});
    animation.current=a;
    if(collapse)registerLayoutMotion(el,a);
    a.finished.then(()=>{
      if(animation.current!==a)return;
      el.hidden=!visible;
      a.cancel();animation.current=null;
      if(!visible)hiddenCallback.current?.();
      settledCallback.current?.();
    }).catch(()=>{});
  });
  useLayoutEffect(()=>{
    const media=matchMedia('(prefers-reduced-motion: reduce)');
    const finish=()=>{if(media.matches||document.hidden)animation.current?.finish()};
    media.addEventListener('change',finish);document.addEventListener('visibilitychange',finish);
    return ()=>{media.removeEventListener('change',finish);document.removeEventListener('visibilitychange',finish);animation.current?.cancel();animation.current=null;previous.current=null};
  },[]);
}
