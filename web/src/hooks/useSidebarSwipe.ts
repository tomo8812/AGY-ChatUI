import {useLayoutEffect,useRef,type RefObject} from 'react';
import {flushSync} from 'react-dom';

const OS_EDGE=24;
const HORIZONTAL_RATIO=1.6;
const INTENT_SLOP=12;
const TRAVEL_FRACTION=.30;
const FLICK_DISTANCE=32;
const FLICK_VELOCITY=.45;
const FLICK_MAX_PAUSE=120;
const SETTLE_MS=220;

// Text-entry and native media controls have their own selection/scrub
// gestures. Tap-only buttons, links, static images and answer components
// do not: they may start a swipe, but still receive undragged taps.
const horizontalControls='input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="slider"], [role="scrollbar"], [role="combobox"], [draggable="true"], [data-horizontal-gesture], video, audio, iframe, .composer-box';
const clamp=(value:number,min:number,max:number)=>Math.max(min,Math.min(max,value));

function hasBlockingOverlay(){
  return Array.from(document.querySelectorAll('dialog[open], [role="dialog"], [role="menu"], [role="listbox"]'))
    .some(element=>element.getClientRects().length>0&&getComputedStyle(element).visibility!=='hidden'
      &&!element.closest('[hidden], [aria-hidden="true"], [inert]'));
}

function ownsHorizontalInput(target:Element,boundary:Element){
  for(let node:Element|null=target;node;node=node.parentElement){
    if(node.matches(horizontalControls))return true;
    const style=getComputedStyle(node);
    // Detect actual scrollable descendants rather than banning every table,
    // code block or rich component, including ones with no horizontal range.
    if(node.scrollWidth>node.clientWidth+1&&/auto|scroll|overlay/.test(style.overflowX))return true;
    // Native or app-defined horizontal/pointer gesture ownership. Generic
    // auto/manipulation and vertical-only pan do not reserve a horizontal drag.
    if(/(?:^|\s)(?:none|pan-x|pan-left|pan-right)(?:\s|$)/.test(style.touchAction??''))return true;
    if(node===boundary)break;
  }
  return false;
}

type DrawerRefs={drawer:RefObject<HTMLElement|null>;backdrop:RefObject<HTMLDivElement|null>};
interface Gesture {
  id:number;x:number;y:number;target:Element;startedOpen:boolean;
  claimed:boolean;width:number;initialOffset:number;lastX:number;lastTime:number;velocity:number;
}

/** The actual mobile history drawer follows a deliberate horizontal finger
 * gesture. React still owns the committed open state. Native vertical pans,
 * OS-edge navigation, embedded controls, and multitouch keep their ownership. */
export function useSidebarSwipe(mobile:boolean,open:boolean,scope:string,refs:DrawerRefs,onOpen:()=>void,onClose:()=>void){
  const latest=useRef({open,onOpen,onClose});
  latest.current={open,onOpen,onClose};
  const sync=useRef<(next:boolean)=>void>(()=>{});
  useLayoutEffect(()=>{
    if(!mobile)return;
    const drawer=refs.drawer.current,backdrop=refs.backdrop.current;
    if(!drawer||!backdrop)return;
    let gesture:Gesture|null=null;
    let settling:boolean|null=null;
    let timer:number|null=null,frame:number|null=null;
    let suppress:{target:Element;until:number}|null=null;
    const cancelClock=()=>{
      if(timer!==null){window.clearTimeout(timer);timer=null;}
      if(frame!==null){cancelAnimationFrame(frame);frame=null;}
    };
    const width=()=>drawer.getBoundingClientRect().width;
    const offset=()=>{
      const transform=getComputedStyle(drawer).transform;
      return transform==='none'?0:new DOMMatrixReadOnly(transform).m41;
    };
    const opacity=()=>Number(getComputedStyle(backdrop).opacity);
    const hiddenOffset=(w:number)=>-w*1.02;
    const textEntryFocused=()=>{
      const element=document.activeElement;
      if(element instanceof HTMLInputElement)
        return !['checkbox','radio','range','color','file','button','submit','reset','image','hidden'].includes(element.type);
      return element?.matches('textarea, [contenteditable]:not([contenteditable="false"])');
    };
    const unavailable=()=> (window.visualViewport?.scale??1)!==1
      || textEntryFocused()
      || document.getSelection()?.isCollapsed===false || hasBlockingOverlay();
    const setPhase=(phase:'dragging'|'settling')=>{
      drawer.dataset.sidebarSwipe=phase;
      backdrop.dataset.sidebarSwipe=phase;
    };
    const pose=(x:number,w:number,dim?:number)=>{
      drawer.style.setProperty('--sidebar-swipe-offset',`${x}px`);
      backdrop.style.setProperty('--sidebar-swipe-opacity',String(dim??clamp((x-hiddenOffset(w))/-hiddenOffset(w),0,1)));
    };
    const release=()=>{
      cancelClock();settling=null;
      // Rejoin React's committed class with transitions still disabled.
      // Otherwise WebKit can start a second native tween from the last
      // composited frame while the custom gesture pose is being removed.
      drawer.dataset.sidebarSwipe='releasing';
      backdrop.dataset.sidebarSwipe='releasing';
      drawer.style.removeProperty('--sidebar-swipe-offset');
      backdrop.style.removeProperty('--sidebar-swipe-opacity');
      void getComputedStyle(drawer).transform;
      void getComputedStyle(backdrop).opacity;
      drawer.removeAttribute('data-sidebar-swipe');
      backdrop.removeAttribute('data-sidebar-swipe');
    };
    const settled=()=>{
      if(settling===null||latest.current.open!==settling)return;
      release();
    };
    const settle=(targetOpen:boolean,notify:boolean)=>{
      cancelClock();
      const w=width();
      if(!w){release();return}
      const x=offset(),dim=opacity();
      // A single rendered-frame clock owns both the drawer and dimmer.
      // Starting from the actually painted pose also makes a new gesture
      // able to interrupt an in-flight settle without a jump.
      setPhase('settling');pose(x,w,dim);settling=targetOpen;
      if(notify&&latest.current.open!==targetOpen)
        flushSync(()=>targetOpen?latest.current.onOpen():latest.current.onClose());
      const destination=targetOpen?0:hiddenOffset(w),destinationDim=targetOpen?1:0;
      const finish=()=>{pose(destination,w,destinationDim);settled();};
      if(matchMedia('(prefers-reduced-motion: reduce)').matches||Math.abs(x-destination)<.5||document.hidden){
        finish();return;
      }
      let last=performance.now(),elapsed=0,terminal=false;
      const tick=(now:number)=>{
        frame=null;
        if(settling!==targetOpen)return;
        if(terminal){settled();return;}
        elapsed+=Math.min(48,Math.max(0,now-last));last=now;
        const progress=clamp(elapsed/SETTLE_MS,0,1),eased=1-(1-progress)**3;
        pose(x+(destination-x)*eased,w,dim+(destinationDim-dim)*eased);
        terminal=progress===1;
        frame=requestAnimationFrame(tick);
      };
      frame=requestAnimationFrame(tick);
      // A backgrounded tab must not retain gesture ownership indefinitely.
      timer=window.setTimeout(finish,1500);
    };
    sync.current=next=>{
      if(gesture?.claimed&&gesture.startedOpen!==next){gesture=null;settle(next,false);}
      else if(settling!==null&&settling!==next)settle(next,false);
    };

    const cancel=()=>{
      const current=gesture;gesture=null;
      if(current?.claimed)settle(latest.current.open,false);
    };
    const start=(event:TouchEvent)=>{
      cancel();
      suppress=null;
      if(event.touches.length!==1||unavailable()||!(event.target instanceof Element))return;
      const touch=event.touches[0],target=event.target,startedOpen=latest.current.open;
      // Do not compete with Safari's own back/forward swipe.
      if(touch.clientX<OS_EDGE||touch.clientX>window.innerWidth-OS_EDGE)return;
      const boundary=target.closest(startedOpen?'.sidebar.open, .sidebar-backdrop':'.main-pane');
      // Any ordinary chat surface may start a rightward history gesture,
      // not just a fixed-width strip. The OS edges, actual interactive
      // controls and active menus retain their own gesture ownership.
      if(!boundary)return;
      if(ownsHorizontalInput(target,boundary))return;
      gesture={id:touch.identifier,x:touch.clientX,y:touch.clientY,target,startedOpen,claimed:false,
        width:0,initialOffset:0,lastX:touch.clientX,lastTime:performance.now(),velocity:0};
    };
    const sample=(current:Gesture,clientX:number)=>{
      const now=performance.now(),dt=now-current.lastTime;
      if(dt>0){
        current.velocity=dt>FLICK_MAX_PAUSE?0:(clientX-current.lastX)/Math.max(dt,1);
        current.lastTime=now;current.lastX=clientX;
      }
      const next=clamp(current.initialOffset+clientX-current.x,hiddenOffset(current.width),0);
      pose(next,current.width);
    };
    const move=(event:TouchEvent)=>{
      if(!gesture)return;
      const current=gesture,point=event.touches[0];
      if(event.touches.length!==1||point.identifier!==current.id||unavailable()||!current.target.isConnected)return cancel();
      if(current.startedOpen!==latest.current.open)return cancel();
      const dx=point.clientX-current.x,dy=point.clientY-current.y,direction=current.startedOpen?-dx:dx;
      if(!current.claimed){
        if(Math.abs(dy)>INTENT_SLOP&&Math.abs(dx)<Math.abs(dy)*HORIZONTAL_RATIO){gesture=null;return;}
        if(direction < -INTENT_SLOP){gesture=null;return;}
        if(direction<INTENT_SLOP||direction<Math.abs(dy)*HORIZONTAL_RATIO)return;
        // Ownership is established only now. If the native scroll already
        // claimed a noncancelable event, do not fight its moving surface.
        if(!event.cancelable){gesture=null;return;}
        const w=width();
        if(!w){gesture=null;return;}
        const x=offset(),dim=opacity();
        cancelClock();settling=null;
        setPhase('dragging');pose(x,w,dim);
        current.claimed=true;current.width=w;current.initialOffset=x;
      }
      if(!event.cancelable)return cancel();
      event.preventDefault();
      sample(current,point.clientX);
    };
    const end=(event:TouchEvent)=>{
      const current=gesture;gesture=null;
      if(!current?.claimed)return;
      const point=Array.from(event.changedTouches).find(touch=>touch.identifier===current.id);
      if(!point||event.touches.length!==0||unavailable()||!current.target.isConnected){
        settle(latest.current.open,false);return;
      }
      if(event.cancelable)event.preventDefault();
      const sign=current.startedOpen?-1:1;
      const distance=(point.clientX-current.x)*sign;
      // A final stationary release keeps the most recent motion sample;
      // a lingering hold is deliberately not a flick.
      const pause=performance.now()-current.lastTime;
      if(point.clientX!==current.lastX)sample(current,point.clientX);
      const velocity=pause<=FLICK_MAX_PAUSE?current.velocity*sign:0;
      const commit=distance>=FLICK_DISTANCE&&(distance>=current.width*TRAVEL_FRACTION||velocity>=FLICK_VELOCITY);
      suppress={target:current.target,until:performance.now()+350};
      settle(commit?!current.startedOpen:current.startedOpen,commit);
    };
    const click=(event:MouseEvent)=>{
      if(!suppress)return;
      const attempt=suppress;suppress=null;
      if(event.detail===0||performance.now()>attempt.until||!(event.target instanceof Node))return;
      // Cancel the synthetic completion click for this touch only. A new
      // touchstart clears the guard before any ordinary tap.
      if(attempt.target.contains(event.target)||event.target.contains(attempt.target)||event.target===backdrop){
        event.preventDefault();event.stopImmediatePropagation();
      }
    };
    const pointerDown=()=>{suppress=null;};
    const hide=()=>{if(document.hidden){cancel();release();}};
    document.addEventListener('touchstart',start,{capture:true,passive:true});
    document.addEventListener('touchmove',move,{capture:true,passive:false});
    document.addEventListener('touchend',end,{capture:true,passive:false});
    document.addEventListener('touchcancel',cancel,true);
    document.addEventListener('scroll',cancel,true);
    document.addEventListener('click',click,true);
    document.addEventListener('visibilitychange',hide);
    window.addEventListener('blur',cancel);
    document.addEventListener('pointerdown',pointerDown,true);
    return ()=>{
      gesture=null;suppress=null;release();sync.current=()=>{};
      document.removeEventListener('touchstart',start,true);
      document.removeEventListener('touchmove',move,true);
      document.removeEventListener('touchend',end,true);
      document.removeEventListener('touchcancel',cancel,true);
      document.removeEventListener('scroll',cancel,true);
      document.removeEventListener('click',click,true);
      document.removeEventListener('visibilitychange',hide);
      window.removeEventListener('blur',cancel);
      document.removeEventListener('pointerdown',pointerDown,true);
    };
  },[mobile,scope,refs.drawer,refs.backdrop]);
  useLayoutEffect(()=>{sync.current(open);},[mobile,scope,open]);
}
