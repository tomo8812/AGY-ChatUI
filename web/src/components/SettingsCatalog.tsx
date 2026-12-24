import * as V87ChatKit from '../v87/chat.jsx';
import React, { useLayoutEffect, useRef } from 'react';
import { ChevronIcon, SearchIcon } from './Icons';
import { SettingsAction, SettingsSearchFrame } from './mobile/SettingsChrome';
import { useMobileLayout } from './mobile/MobileKonsta';

interface CatalogProps {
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
  search, onSearch, searchLabel, actions, list, editor, onBack, busy, error, notice,
}: CatalogProps) {
  const container = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const editing = Boolean(editor);
  const lastMode = useRef(editing);
  const mobile = useMobileLayout();
  const focusWhenReady = useRef(false);

  useLayoutEffect(() => {
    if (lastMode.current !== editing) {
      lastMode.current = editing;
      focusWhenReady.current = mobile && editing && busy;
      if (editing) {
        if (!focusWhenReady.current) container.current?.querySelector<HTMLElement>('[data-catalog-back]')?.focus();
      } else {
        const node = returnTo.current;
        if (node?.isConnected) node.focus();
        else container.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
      }
    } else if (mobile && editing && !busy && focusWhenReady.current) {
      focusWhenReady.current = false;
      container.current?.querySelector<HTMLElement>('[data-catalog-back]')?.focus();
    }
  }, [editing, busy, mobile]);

  return (
    <div ref={container} className="settings-catalog">
      {editing && (
        <SettingsAction type="button" intent="plain" className="catalog-back" data-catalog-back aria-label="一覧に戻る" disabled={busy} onClick={onBack}>
          <ChevronIcon dir="left" size={19} /><span>一覧に戻る</span>
        </SettingsAction>
      )}
      {error && <V87ChatKit.Notice className="error-box" role="alert">{error}</V87ChatKit.Notice>}
      {notice && <div className="success-box" role="status">{notice}</div>}
      <div hidden={editing} onClickCapture={(event) => {
        if (event.target instanceof Element) returnTo.current = event.target.closest('button');
      }}>
        <div className="catalog-toolbar">
          <SettingsSearchFrame>
            <SearchIcon size={16} />
            <V87ChatKit.Field type="search" aria-label={searchLabel} placeholder={searchLabel} value={search}
              onChange={(event) => onSearch(event.target.value)} />
          </SettingsSearchFrame>
          {actions}
        </div>
        {list}
      </div>
      {editor}
    </div>
  );
}
