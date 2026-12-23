import { bindPopup } from '../../utils/anchoredPopup.js';
import { SidebarPinIcon } from '../SidebarRowTools';
import { useEffect, useLayoutEffect, useRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { List, ListItem } from 'konsta/react';
import { CloseIcon, PencilIcon, SettingsIcon, TrashIcon } from '../Icons';

export interface RowTarget { kind: 'chat' | 'project'; id: string; ownerId: string }

// Only pending gestures install listeners. Never prevent pointerdown/move: native pan and zoom win.
const holdMs = 500;
const panSlop = 10;
export function MobileSidebarRow({ enabled, target, name, className, mainClass, active, media, subtitle, after, expanded, controls, editMode, onOpen, onSelect }: {
  enabled: boolean; target: RowTarget; name: string; className: string; mainClass: string;
  active?: boolean; expanded?:boolean; controls?:string; media?: ReactNode; subtitle?: ReactNode; after?: ReactNode;
  editMode: boolean; onOpen: (target: RowTarget, anchor: HTMLButtonElement, keyboard: boolean) => void; onSelect: () => void;
}) {
  const dispose = useRef<() => void>(() => {});
  const blockClick = useRef(false);
  const blockContext = useRef(false);
  useEffect(() => () => dispose.current(), [enabled, target.kind, target.id, target.ownerId]);
  const open = (button: HTMLButtonElement, keyboard: boolean) => {
    if (!enabled || !button.isConnected) return;
    button.focus({ preventScroll: true });
    onOpen(target, button, keyboard);
  };
  const props: ButtonHTMLAttributes<HTMLButtonElement> = {
    type: 'button', 'aria-current': active ? 'page' : undefined,
    'aria-expanded': expanded, 'aria-controls': controls, 'aria-haspopup': 'dialog', 'aria-keyshortcuts': 'Shift+F10',
    onPointerDown: (event) => {
      if (!enabled || !event.isPrimary) return;
      dispose.current();
      blockClick.current = false; blockContext.current = false;
      if (event.button !== 0 || event.pointerType === 'mouse') return;
      const { pointerId: id, clientX: x, clientY: y, currentTarget: button } = event;
      const listeners = new AbortController();
      const options = { capture: true, passive: true, signal: listeners.signal };
      const timer = window.setTimeout(() => {
        clear();
        blockClick.current = true;
        open(button, false);
      }, holdMs);
      function clear() { window.clearTimeout(timer); listeners.abort(); }
      function cancel() { clear(); blockClick.current = true; blockContext.current = true; }
      dispose.current = clear;
      window.addEventListener('pointermove', e => {
        if (e.pointerId === id && Math.hypot(e.clientX - x, e.clientY - y) > panSlop) cancel();
      }, options);
      window.addEventListener('pointerup', e => { if (e.pointerId === id) clear(); }, options);
      window.addEventListener('pointercancel', e => { if (e.pointerId === id) cancel(); }, options);
      window.addEventListener('pointerdown', e => { if (e.pointerId !== id) cancel(); }, options);
      window.addEventListener('blur', cancel, { ...options, capture: false });
      document.addEventListener('visibilitychange', cancel, options);
      document.addEventListener('scroll', cancel, options);
    },
    onContextMenu: e => {
      e.preventDefault();
      if (blockContext.current || blockClick.current) return;
      if (!enabled) return;
      dispose.current();
      blockClick.current = true;
      open(e.currentTarget, false);
    },
    onKeyDown: e => {
      if (e.nativeEvent.isComposing) return;
      blockClick.current = false;
      if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
        e.preventDefault(); e.stopPropagation(); dispose.current(); open(e.currentTarget, true);
      }
    },
    onClick: e => {
      if (e.detail && blockClick.current) { e.preventDefault(); e.stopPropagation(); return; }
      if (editMode) open(e.currentTarget, e.detail === 0); else onSelect();
    },
  };
  return <ListItem component="div" linkComponent="button" linkProps={props}
    menuListItem menuListItemActive={active} strongTitle={false} innerClassName="mobile-row-inner" titleWrapClassName="mobile-row-heading"
    className={`${className} mobile-sidebar-row`} contentClassName={mainClass}
    title={<span className="mobile-row-title">{name}</span>}
    subtitle={subtitle} media={media} after={after} />;
}

export function MobileSidebarActions({ anchor, keyboard, project, name, pinned, onPin, onProjectHome, primaryLabel, busy, error, onPrimary, onDelete, onClose }: {
  pinned:boolean; onPin:()=>void; onProjectHome?:()=>void;
  anchor: HTMLButtonElement; keyboard: boolean; project: boolean; name: string; primaryLabel: string; busy: boolean; error: string | null;
  onPrimary: () => void; onDelete: () => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const fromInside = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    const release=bindPopup(panel.current,anchor,{belowFirst:true});
    if (!keyboard) el.focus({ preventScroll: true });
    const focusFrame = keyboard ? requestAnimationFrame(() => {
      if (el.open) el.querySelector<HTMLButtonElement>('[data-row-cancel]')?.focus({ preventScroll: true });
    }) : null;
    return () => {
      if (focusFrame !== null) cancelAnimationFrame(focusFrame);
      release();
      if (el.open) el.close();
    };
  }, [keyboard,anchor]);
  const close = () => { if (!busy) { ref.current?.close(); onClose(); } };
  return <dialog className="mobile-row-action-dialog" aria-label={`「${name}」の操作`} ref={ref}
    onCancel={e => { e.preventDefault(); e.stopPropagation(); close(); }}
    onPointerDownCapture={() => { fromInside.current = true; }}
    onPointerCancel={() => { fromInside.current = false; }}
    onClickCapture={e => {
      // The finger that opened the popup cannot activate whichever item appears beneath it.
      if (e.detail > 0 && !fromInside.current) { e.preventDefault(); e.stopPropagation(); }
      fromInside.current = false;
    }}
    onClick={e => { if (e.target === e.currentTarget) close(); }}>
    <div ref={panel} className="mobile-row-menu sidebar-anchored-panel">
      <List nested strong dividers>
        {onProjectHome && <ListItem link linkComponent="button" chevron={false} title="プロジェクトホーム"
          linkProps={{type:'button',disabled:busy,'data-sidebar-project-home':'',onClick:()=>{ref.current?.close();onProjectHome();}}}/>}
        <ListItem link linkComponent="button" chevron={false} title={pinned?'ピンを解除':'ピン止め'} after={<SidebarPinIcon filled={pinned}/>}
          linkProps={{type:'button',disabled:busy,'aria-pressed':pinned,onClick:()=>{ref.current?.close();onPin();}}}/>
        <ListItem link linkComponent="button" chevron={false} title={primaryLabel} after={project ? <SettingsIcon /> : <PencilIcon />}
          linkProps={{type:'button',disabled:busy,onClick:() => { ref.current?.close(); onPrimary(); }}} />
        <ListItem link linkComponent="button" chevron={false} title="削除" after={<TrashIcon />}
          className="mobile-row-delete" linkProps={{type:'button',disabled:busy,onClick:onDelete}} />
        <ListItem link linkComponent="button" chevron={false} title="キャンセル" after={<CloseIcon />}
          linkProps={{type:'button',disabled:busy,'data-row-cancel':'',onClick:close}} />
      </List>
      {error && <p role="alert">{error}</p>}
    </div>
  </dialog>;
}
