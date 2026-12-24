import * as V87ChatKit from '../v87/chat.jsx';
import { type FocusEvent, type PointerEvent, useCallback, useRef, useSyncExternalStore } from 'react';
import { getPinnedIds, subscribePinned } from '../utils/sidebarPins';

type Kind = 'chat' | 'project';
export function useSidebarPinnedIds(owner: string, kind: Kind) {
  const subscribe = useCallback((notify: () => void) => subscribePinned(owner,kind,notify),[owner,kind]);
  const snapshot = useCallback(() => getPinnedIds(owner,kind),[owner,kind]);
  return useSyncExternalStore(subscribe,snapshot,snapshot);
}
export function SidebarPinIcon({filled=false}: {filled?:boolean}) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill={filled?'currentColor':'none'} stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" strokeLinecap="round"><path d="m16.8 3.5 3.7 3.7-2.1 1.4-2.9 4.8-.3 3.3-2 2-3.8-3.8-5.7 5.7-.4-.4 5.7-5.7-3.8-3.8 2-2 3.3-.3 4.8-2.9z"/></svg>;
}
export function SidebarRowTools({kind,name,pinned,onPin,onMore,onNew,activeAnchor}: {
  activeAnchor?:HTMLButtonElement|null; kind: Kind; name:string; pinned:boolean; onPin:()=>void; onMore:(anchor:HTMLButtonElement, keyboard:boolean)=>void; onNew?:()=>void
}) {
  const moreRef=useRef<HTMLButtonElement>(null);
  const open=Boolean(activeAnchor && activeAnchor===moreRef.current);
  const label=pinned?'ピンを解除':'ピン止め';
  return <span className="sidebar-row-tools" data-menu-open={open||undefined}>
    {kind==='chat' && <V87ChatKit.Action type="button" data-sidebar-action="pin" className="icon-btn-sm" aria-pressed={pinned} aria-label={label} title={label} onClick={onPin}><SidebarPinIcon filled={pinned}/></V87ChatKit.Action>}
    <V87ChatKit.Action type="button" data-sidebar-action="more" ref={moreRef} aria-expanded={open} className="icon-btn-sm" aria-haspopup="dialog" aria-label={`「${name}」の操作`} title="その他の操作" onClick={e=>onMore(e.currentTarget,e.detail===0)}><svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="3" cy="8" r="1.4"/><circle cx="8" cy="8" r="1.4"/><circle cx="13" cy="8" r="1.4"/></svg></V87ChatKit.Action>
    {kind==='project' && <V87ChatKit.Action type="button" data-sidebar-action="new-chat" data-sidebar-project-new="" className="icon-btn-sm" aria-label="このプロジェクトで新規チャット" title="このプロジェクトで新規チャット" onClick={onNew}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"><path d="M8 3v10M3 8h10"/></svg></V87ChatKit.Action>}
  </span>;
}
export { togglePinned, setPinned } from '../utils/sidebarPins';
export function partitionSidebarChats<T extends { id:string }>(ordered:T[], ids:readonly string[]) {
  const pins=new Set(ids);
  return {pinned:ordered.filter(row=>pins.has(row.id)), normal:ordered.filter(row=>!pins.has(row.id))};
}
export { prioritizePinned as orderSidebarProjects, sortPinned } from '../utils/sidebarPins';


/** Keep keyboard controls in the tab order across the blur/focus boundary.
 * :has(:focus-visible) alone can briefly turn false between two buttons,
 * causing display:none on the very button receiving focus. Other rows never
 * expose invisible tab stops. Pointer focus doesn't latch this state. */
export const sidebarRowFocusEvents = {
  onFocusCapture(event: FocusEvent<HTMLDivElement>) {
    if (event.target.matches(':focus-visible')) event.currentTarget.dataset.keyboardActive='true';
  },
  onBlurCapture(event: FocusEvent<HTMLDivElement>) {
    if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
      delete event.currentTarget.dataset.keyboardActive;
    }
  },
  onPointerDownCapture(event: PointerEvent<HTMLDivElement>) {
    delete event.currentTarget.dataset.keyboardActive;
  },
};
