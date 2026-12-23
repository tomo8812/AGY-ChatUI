// Shared compact anchored panel for Layout/Popover, Inputs/Select and Inputs/DatePicker.
// Swift presents these as popovers even on an iPhone; a sheet or OS select is not equivalent.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button, Popover } from 'konsta/react';
import { useIsStreaming } from '@openuidev/react-lang';

interface Props {
  trigger: ReactNode; children: (close: () => void) => ReactNode;
  view?:string; inline?:boolean; attrs?: ButtonHTMLAttributes<HTMLButtonElement>; panelClass?: string; panelName?:string;
}
export function KonstaPopover({trigger,children,attrs={},view='Popover',inline=true,panelClass='',panelName}:Props) {
  const button=useRef<HTMLElement>(null),panel=useRef<HTMLElement>(null),uid=useId();
  const id=attrs.id??uid, [open,setOpen]=useState(false),[unnamed,setUnnamed]=useState(false);
  const paused=useIsStreaming();
  const close=(focus:boolean)=>{setOpen(false);if(focus)button.current?.focus({preventScroll:true});};
  useLayoutEffect(()=>{setUnnamed(!button.current?.textContent?.trim());},[trigger]);
  useEffect(()=>{if(paused)setOpen(false);},[paused]);
  useEffect(()=>{
    if(!open||paused)return;
    panel.current?.focus({preventScroll:true});
    const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!button.current?.contains(e.target)&&!panel.current?.contains(e.target))close(false);};
    const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')close(true);};
    // A genuine gesture outside the panel dismisses it. The scroll event
    // itself also fires after WebKit keyboard/focus adjustment, which isn't
    // an intentional dismissal. Leave actual window resizing to Konsta.
    const outsideScrollGesture=(e:Event)=>{
      if(e.target instanceof Node&&!panel.current?.contains(e.target))close(false);
    };
    document.addEventListener('pointerdown',outside);document.addEventListener('keydown',escape);
    document.addEventListener('wheel',outsideScrollGesture,{capture:true,passive:true});
    document.addEventListener('touchmove',outsideScrollGesture,{capture:true,passive:true});
    return ()=>{
      document.removeEventListener('pointerdown',outside);document.removeEventListener('keydown',escape);
      document.removeEventListener('wheel',outsideScrollGesture,true);document.removeEventListener('touchmove',outsideScrollGesture,true);
    };
  },[open,paused]);
  const anchor=button.current;
  return <><Button {...attrs} data-pwa-view={view} ref={button} rounded inline={inline} clear type="button" id={id}
    className={attrs.className??'agy-openui-ios-button'} disabled={paused||attrs.disabled}
    aria-haspopup="dialog" aria-expanded={!paused&&open} aria-controls={!paused&&open?id+'-panel':undefined}
    aria-label={attrs['aria-label']??(unnamed?'Show details':undefined)} onClick={()=>setOpen(!open)}>{trigger}</Button>
    {open&&!paused&&anchor&&createPortal(<div className={'agy-openui-ios k-ios'+(anchor.closest('.agy-openui-ios.dark')?' dark':'')}>
      <Popover opened angle backdrop={false} target={anchor} ref={panel} className={'agy-oiu-popover '+panelClass}
        id={id+'-panel'} role="dialog" tabIndex={-1} aria-label={panelName} aria-labelledby={panelName?undefined:id}
        onKeyDown={e=>{
          if(e.key!=='Tab'||!panel.current)return;
          const items=Array.from(panel.current.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])')).filter(el=>!el.matches(':disabled')&&el.getClientRects().length>0);
          const current=document.activeElement;
          if(!items.length||(e.shiftKey?(current===items[0]||current===panel.current):current===items.at(-1))){e.preventDefault();close(true);}
        }}
        onBlur={e=>{if(e.relatedTarget instanceof Node&&!panel.current?.contains(e.relatedTarget)&&e.relatedTarget!==anchor)close(false);}}>
        {children(()=>close(true))}
      </Popover></div>,document.body)}</>;
}
