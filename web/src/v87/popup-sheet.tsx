import { showAppModal } from '../utils/showAppModal';
import React, {useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from "react";
import {AnimatePresence,motion,useDragControls,useIsPresent,useReducedMotion} from "motion/react";
import {Button} from "@openai/apps-sdk-ui/components/Button";
import {X} from "@openai/apps-sdk-ui/components/Icon";
import {PortalHost} from "./portal";

// One real top-layer dialog for the compact model picker and other sheets.
// The opener, focus restoration, scrim, cancel handling and exit ownership
// are the same regardless of what content the dialog hosts.
interface PopupDialogProps {
  id:string;
  trigger:RefObject<HTMLButtonElement|null>;
  view:string;
  label:string;
  scopeLabel?:string;
  onCancel:()=>void;
  onDismiss:()=>void;
  dismissDisabled?:boolean;
  children:ReactNode;
}
export function PopupDialog({id,trigger,view,label,scopeLabel,onCancel,onDismiss,dismissDisabled=false,children}:PopupDialogProps) {
  const [host,setHost]=useState<HTMLDialogElement|null>(null);
  const dialog=useRef<HTMLDialogElement>(null),backdropPress=useRef(false);
  const reduced=useReducedMotion(),present=useIsPresent();
  useLayoutEffect(()=>{
    const el=dialog.current!,opener=trigger.current;
    setHost(el);
    showAppModal(el);
    return()=>{el.close();opener?.focus({preventScroll:true});};
  },[]);
  const previousView=useRef(view);
  useLayoutEffect(()=>{
    if(previousView.current===view)return;
    previousView.current=view;
    const el=dialog.current!;
    const active=el.ownerDocument.activeElement;
    const outgoing=active?.closest('[data-popup-view]');
    // An exiting pane may remain mounted for its animation. Release its
    // focus before removal, without stealing it from the new pane or chrome.
    if(el.open && (active===el.ownerDocument.body || (outgoing && el.contains(outgoing) && outgoing.getAttribute('data-popup-view')!==view)))
      el.querySelector<HTMLElement>(`[data-popup-view="${CSS.escape(view)}"]`)?.focus({preventScroll:true});
  },[view]);
  return <motion.dialog
    ref={dialog} id={id} className="reasoning-dialog" data-view={view}
    aria-label={label} aria-modal="true" aria-description={scopeLabel}
    onCancel={e=>{e.preventDefault();e.stopPropagation();onCancel();}}
    initial={{opacity:0}} animate={{opacity:1}} exit={{opacity:0}}
    transition={{duration:reduced?0:view==='slider'?0.16:0.28}}>
    <PortalHost.Provider value={host}>
      <div className="reasoning-scrim" aria-hidden="true"
        onPointerDown={()=>{backdropPress.current=!dialog.current?.querySelector('[role="listbox"]');}}
        onPointerCancel={()=>{backdropPress.current=false;}}
        onClick={()=>{if(backdropPress.current)onDismiss();backdropPress.current=false;}}/>
      <AnimatePresence initial={false}>{present?children:null}</AnimatePresence>
      <Button aria-label="閉じる" variant="ghost" color="secondary" uniform size="2xl"
        className="reasoning-close" disabled={dismissDisabled} onClick={onDismiss}><X aria-hidden/></Button>
    </PortalHost.Provider>
  </motion.dialog>;
}

interface DraggablePopupSheetProps {
  view?:string;
  title:ReactNode;
  onDismiss:()=>void;
  children:ReactNode;
  className?:string;
  dismissDisabled?:boolean;
}
export function DraggablePopupSheet({view,title,onDismiss,children,className="",dismissDisabled=false}:DraggablePopupSheetProps) {
  const controls=useDragControls(),reduced=useReducedMotion();
  return <motion.section data-dialog-surface="" tabIndex={-1} data-popup-view={view} className={["reasoning-sheet",className].filter(Boolean).join(" ")}
    initial={{y:reduced?0:"110%"}} animate={{y:0}} exit={{y:reduced?0:"110%"}}
    transition={reduced?{duration:0}:{type:"tween",duration:0.32,ease:[0.2,0.85,0.18,1]}}
    drag="y" dragControls={controls} dragListener={false}
    dragConstraints={{top:0,bottom:0}} dragElastic={{top:0.04,bottom:0.95}} dragMomentum={false}
    onDragEnd={(_,info)=>{
      if(!dismissDisabled&&(info.offset.y>80||(info.velocity.y>540&&info.offset.y>12)))onDismiss();
    }}>
    <div className="reasoning-grip" onPointerDown={e=>{if(!dismissDisabled)controls.start(e);}}>
      <span aria-hidden="true"/>{title}
    </div>
    {children}
  </motion.section>;
}
