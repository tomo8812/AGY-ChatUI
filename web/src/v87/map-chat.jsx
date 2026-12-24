import React, {createContext, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from "react";
import {createPortal} from "react-dom";
import {PortalHost} from "./portal";

const Chat = createContext(null);
const Answer = createContext(null);
const noopSubscribe = () => () => {};
const notSelected = () => false;

// Each mounted ChatView owns one session, never one shared across accounts, tabs,
// projects or chats. The transcript defines order: an older lazy mount is not
// a new answer. No answer source, marker data or OpenLang state is rewritten.
export function createMapChatSession() {
  const maps = new Set(), listeners = new Set(), slots = new Map();
  let file = null, transcript = [], selected = null, baseline = null, composer = null, returnTo = null, handoffFocus = null;
  const emit = () => { for (const fn of listeners) fn(); };
  function restoreFocus(el) {
    if (el?.isConnected && !el.closest("[inert]")) el.focus({preventScroll:true});
  }
  function choose(map) {
    if (map === selected) return;
    handoffFocus=map && selected && composer?.host.contains(document.activeElement) ? document.activeElement : null;
    selected = map;
    emit();
  }
  function advance() {
    if (!selected) return;
    const selectedIndex = transcript.findIndex(m => m.id === selected.id);
    if (selectedIndex < 0) { api.close(); return; }
    // Newest eligible *answer*, first admitted Map in that answer. Do not
    // displace a manually selected older map with maps already in the history.
    for (let i=transcript.length-1; i>selectedIndex; i--) {
      const row=transcript[i];
      if (row.role !== "assistant" || row.status !== "completed" || baseline.has(row.id)) continue;
      const entry=Array.from(maps).find(m => m.id === row.id && m.hasPlaces !== false);
      if (entry) { choose(entry); return; }
    }
  }
  function relocate() {
    if (!composer) return;
    const {host,home}=composer;
    const slot=slots.get(selected);
    const target=file?.slot || slot || (!selected && home);
    // During a handoff leave the form where it is until the new slot is ready.
    if (!target || host.parentNode === target) return;
    const focused=handoffFocus || (host.contains(document.activeElement) ? document.activeElement : null);
    handoffFocus=null;
    if (target.moveBefore && host.isConnected && target.isConnected) target.moveBefore(host,null);
    else target.appendChild(host);
    if (focused) {
      // The slot commits just before its parent opens the native popover.
      // Restore only after all layout effects; never reopen a closed viewer.
      const targetAtMove=selected;
      queueMicrotask(()=>{if(selected===targetAtMove && host.parentNode===target && document.activeElement!==focused)restoreFocus(focused);});
    }
  }
  const api = {
    get active(){return selected;},
    get file(){return file;},
    attachFile(view){
      if(file || selected || !composer)return;
      file=view;
      view.detach=()=>{
        if(file!==view)return;
        file=null;
        relocate();
        emit();
      };
      relocate();
      emit();
    },
    subscribe(fn){listeners.add(fn);return ()=>listeners.delete(fn);},
    transcript(rows){transcript=rows;advance();},
    register(map) {
      maps.add(map); advance();
      return () => {
        maps.delete(map);
        // The final renderer can remount after a successful local replay. Give
        // the same message + statement a chance to register before closing.
        queueMicrotask(()=>{
          if (selected !== map || maps.has(map)) return;
          const replacement=Array.from(maps).find(m=>m.id===map.id && m.statement===map.statement);
          if (replacement) choose(replacement); else api.close();
        });
      };
    },
    open(map){
      if (!maps.has(map)) return;
      if (!selected) {
        baseline = new Set(transcript.filter(m=>m.status==="completed").map(m=>m.id));
        returnTo = document.activeElement;
      }
      choose(map);
    },
    close(){
      if (!selected) return;
      const trigger=returnTo;
      returnTo=null;baseline=null;
      choose(null);relocate();
      queueMicrotask(()=>{if (!selected && trigger?.isConnected)restoreFocus(trigger);});
    },
    bindComposer(host,home){
      composer={host,home};relocate();
      return ()=>{if(composer?.host===host){composer=null;if(host.parentNode!==home)home.appendChild(host);}};
    },
    slot(map,node){
      if(node) slots.set(map,node); else slots.delete(map);
      relocate();
    },
  };
  return api;
}

export function MapChatLayout({chatViewRef,scope,messages,children,...props}) {
  const session=useMemo(()=>createMapChatSession(),[scope]);
  useLayoutEffect(()=>{session.transcript(messages);},[session,messages]);
  useLayoutEffect(()=>()=>session.close(),[session]);
  return <Chat.Provider value={session}><div {...props} ref={chatViewRef}>{children}</div></Chat.Provider>;
}
export function MapChatMessage({id,eligible,children}){
  return <Answer.Provider value={eligible?id:null}>{children}</Answer.Provider>;
}

// Only the portal carrier moves. The mounted ChatComposer, form, input, draft,
// attachments, retry/stop/queue controls and request callbacks are not cloned.
export function MapChatComposer({children,onHomeHeightChange}){
  const session=useContext(Chat);
  const home=useRef(null);
  const file=useSyncExternalStore(session.subscribe,()=>session.file,()=>null);
  const inViewer=useSyncExternalStore(session.subscribe,()=>!!session.active,notSelected);
  const [host]=useState(()=>Object.assign(document.createElement("div"),{className:"map-chat-carrier"}));
  useLayoutEffect(()=>{
    const node=home.current;
    const unbind=session.bindComposer(host,node);
    const attach=e=>session.attachFile(e.detail);
    node.addEventListener("agy:file-composer",attach);
    return ()=>{
      node.removeEventListener("agy:file-composer",attach);
      const current=session.file;
      current?.detach();
      current?.close();
      unbind();
    };
  },[host,session]);
  // Reserve only the live composer when it is at home. The same carrier can
  // move into a map or file viewer without leaving an empty transcript spacer.
  useLayoutEffect(()=>{
    const dock=host.querySelector(".composer-dock"), node=home.current;
    if(!dock || !node || !onHomeHeightChange)return;
    const measure=()=>onHomeHeightChange(host.parentNode===node?Math.ceil(dock.getBoundingClientRect().height):0);
    const observer=new ResizeObserver(measure);
    observer.observe(dock,{box:"border-box"});measure();
    return ()=>observer.disconnect();
  },[host,session,file,inViewer,onHomeHeightChange]);
  // Keep the original form mounted. Only new messages receive a file target.
  const content=file ? React.cloneElement(children,{
    onSendPrompt:async(text,...args)=>{
      if(args[1] || session.file!==file)return children.props.onSendPrompt(text,...args);
      await children.props.onSendPrompt(file.describe(text),...args);
      if(session.file===file)file.close();
    }
  }) : children;
  return <><div ref={home} className="map-chat-composer-home"/>{createPortal(<PortalHost.Provider value={inViewer||file?host:null}>{content}</PortalHost.Provider>,host)}</>;
}

export function useMapExpansion(statement,id,ready,hasPlaces) {
  const session=useContext(Chat), answer=useContext(Answer);
  const target=useMemo(()=>({id:answer,statement:statement??id,hasPlaces}),[answer,statement,id,hasPlaces]);
  const managed=!!session&&answer!=null;
  useLayoutEffect(()=>{if(managed&&ready)return session.register(target);},[managed,ready,session,target]);
  const expanded=useSyncExternalStore(managed?session.subscribe:noopSubscribe,managed?()=>session.active===target:notSelected,notSelected);
  const [standalone,setStandalone]=useState(false);
  return managed?[expanded,on=>on?session.open(target):session.close(),target]:[standalone,setStandalone,null];
}

export function MapChatComposerSlot({target,expanded}){
  const session=useContext(Chat);
  const ref=useRef(null);
  useLayoutEffect(()=>{
    if (!expanded||!target||!session||!ref.current) return;
    const slot=ref.current, box=slot.closest(".iui-map");
    session.slot(target,slot);
    const size=()=>{
      box.style.setProperty("--map-chat-composer-height",slot.getBoundingClientRect().height+"px");
      const form=slot.querySelector("form.composer-box");
      if(form)box.style.setProperty("--map-chat-left",form.getBoundingClientRect().left-box.getBoundingClientRect().left+"px");
    };
    size();
    // The attribution row is slot padding: watch border-box, not only content.
    const observer=new ResizeObserver(size);observer.observe(slot,{box:"border-box"});
    return ()=>{observer.disconnect();box.style.removeProperty("--map-chat-composer-height");box.style.removeProperty("--map-chat-left");session.slot(target,null);};
  },[expanded,target,session]);
  return target&&expanded?<div ref={ref} className="map-chat-composer-slot"/>:null;
}

// The map is the top-layer region, including the real composer. Keep keyboard
// navigation inside both, and let the chat session own focus across map swaps.
export function useMapDialog(ref,expanded,close,target){
  const session=useContext(Chat), closeRef=useRef(close);
  closeRef.current=close;
  useLayoutEffect(()=>{
    const box=ref.current;
    if(!expanded||!box)return;
    const oldFocus=document.activeElement;
    const oldOverflow=document.body.style.overflow;
    document.body.style.overflow="hidden";
    if(!box.contains(document.activeElement))box.focus({preventScroll:true});
    const handle=event=>{
      if(event.defaultPrevented||event.isComposing||document.querySelector("dialog:modal"))return;
      if(event.key==="Escape"){event.preventDefault();closeRef.current(false);return;}
      if(event.key!=="Tab")return;
      const order=Array.from(box.querySelectorAll('button,input,textarea,select,a[href],[tabindex]')).filter(el=>el.tabIndex>=0&&!el.disabled&&!el.closest("[inert]")&&el.getClientRects().length);
      const [first,last]=[order[0],order.at(-1)];
      if (!first) return;
      if(event.shiftKey&&(document.activeElement===first||document.activeElement===box)) {event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    };
    window.addEventListener("keydown",handle);
    return ()=>{
      document.body.style.overflow=oldOverflow;
      window.removeEventListener("keydown",handle);
      if(!target&&!session?.active&&oldFocus?.isConnected)oldFocus.focus({preventScroll:true});
    };
  },[ref,expanded,target,session]);
}
