import React, { useLayoutEffect, useRef } from 'react';
import { ChevronIcon, SearchIcon } from './Icons';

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

  useLayoutEffect(() => {
    if (lastMode.current === editing) return;
    lastMode.current = editing;
    if (editing) {
      container.current?.querySelector<HTMLElement>('.catalog-back')?.focus();
    } else {
      const node = returnTo.current;
      if (node?.isConnected) node.focus();
      else container.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    }
  }, [editing]);

  return (
    <div ref={container} className="settings-catalog">
      {editing && (
        <button type="button" className="catalog-back" aria-label="一覧に戻る" disabled={busy} onClick={onBack}>
          <ChevronIcon dir="left" size={19} /><span>一覧に戻る</span>
        </button>
      )}
      {error && <div className="error-box" role="alert">{error}</div>}
      {notice && <div className="success-box" role="status">{notice}</div>}
      <div hidden={editing} onClickCapture={(event) => {
        if (event.target instanceof Element) returnTo.current = event.target.closest('button');
      }}>
        <div className="catalog-toolbar">
          <label className="catalog-search">
            <SearchIcon size={16} />
            <input type="search" aria-label={searchLabel} placeholder={searchLabel} value={search}
              onChange={(event) => onSearch(event.target.value)} />
          </label>
          {actions}
        </div>
        {list}
      </div>
      {editor}
    </div>
  );
}
