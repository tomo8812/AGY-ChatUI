import {focusDialogSurface} from '../utils/showAppModal';
import * as V87ChatKit from '../v87/chat.jsx';
import React, { useCallback, useLayoutEffect, useRef } from 'react';
import { SearchIcon } from './Icons';

export interface CatalogBack {
  label:string;
  disabled:boolean;
  onBack:()=>void;
}
export interface CatalogNavigation {
  active:boolean;
  onBackChange:(back:CatalogBack|null)=>void;
}

interface CatalogProps extends CatalogNavigation {
  search: string;
  onSearch: (value: string) => void;
  searchLabel: string;
  actions: React.ReactNode;
  list: React.ReactNode;
  editor: React.ReactNode;
  onBack: () => void;
  busy: boolean;
  error?: string | null;
  notice?: string | null;
}

export function SettingsCatalog({
  search, onSearch, searchLabel, actions, list, editor, onBack, busy, error, notice, active, onBackChange,
}: CatalogProps) {
  const container = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const editing = Boolean(editor);
  const lastMode = useRef(editing);
  const latestBack=useRef(onBack);
  latestBack.current=onBack;
  const returnToList=useCallback(()=>latestBack.current(),[]);

  useLayoutEffect(()=>{
    if(!active||!editing)return;
    onBackChange({label:'一覧に戻る',disabled:busy,onBack:returnToList});
    return()=>onBackChange(null);
  },[active,editing,busy,onBackChange,returnToList]);

  useLayoutEffect(() => {
    if (lastMode.current !== editing) {
      lastMode.current = editing;
      if (!editing && active) {
        const node = returnTo.current;
        if (node?.isConnected) node.focus();
        else focusDialogSurface(container.current);
      }
    }
  }, [editing, active]);

  return (
    <div ref={container} className="settings-catalog">
      {error && <V87ChatKit.Notice className="error-box" role="alert">{error}</V87ChatKit.Notice>}
      {notice && <div className="success-box" role="status">{notice}</div>}
      <div hidden={editing} onClickCapture={(event) => {
        if (event.target instanceof Element) returnTo.current = event.target.closest('button');
      }}>
        <div className="catalog-toolbar">
          <V87ChatKit.Field type="search" className="catalog-search" pill
            startAdornment={<SearchIcon size={16} />} aria-label={searchLabel} placeholder={searchLabel} value={search}
            onChange={(event) => onSearch(event.target.value)} />
          {actions}
        </div>
        {list}
      </div>
      {editor}
    </div>
  );
}
