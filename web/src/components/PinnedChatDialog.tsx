import { useState } from 'react';
import type { ChatRecord } from '../types';
import { catalogMatch, CatalogSearch } from './CatalogSearch';
import { CloseIcon, PushpinIcon } from './Icons';
import { ModalDialog } from './ModalDialog';

const PAGE_SIZE = 25;

export function PinnedChatDialog({ chats, onOpen, onClose, onUnpin, busy, notice }: {
  chats: readonly ChatRecord[]; onOpen: (chatId: string) => void; onClose: () => void;
  onUnpin: (chat: ChatRecord) => Promise<boolean>; busy: boolean;
  notice: { text: string; failed: boolean } | null;
}) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const matched = chats.filter(chat => catalogMatch(search, chat.title));
  return <ModalDialog label="ピン留めしたチャット" size="modal-lg" onClose={onClose}>
    <div className="modal-head">
      <h3>ピン留めしたチャット</h3>
      <button className="icon-btn" type="button" aria-label="閉じる" onClick={onClose}><CloseIcon size={18}/></button>
    </div>
    <div className="modal-body sidebar-pinned-dialog">
      <CatalogSearch label="ピン留めを検索" value={search} onChange={value => { setSearch(value); setLimit(PAGE_SIZE); }} />
      {notice && <p className="muted-sm" role={notice.failed ? 'alert' : 'status'}>{notice.text}</p>}
      {!matched.length && <p className="muted-sm">{chats.length ? '一致するチャットはありません。' : 'ピン留めしたチャットはありません。'}</p>}
      <ul>
        {matched.slice(0, limit).map(chat => <li key={chat.id}>
          <button type="button" className="sidebar-pinned-open" onClick={() => onOpen(chat.id)} title={chat.title}>
            <span className="truncate">{chat.title}</span>
          </button>
          <button className="btn btn-ghost btn-xs" type="button" disabled={busy}
            aria-label={`「${chat.title}」のピン留めを解除`} onClick={event => {
              const search = event.currentTarget.closest('dialog')?.querySelector<HTMLInputElement>('input[type="search"]');
              search?.focus({ preventScroll: true });
              void onUnpin(chat);
            }}><PushpinIcon size={16} />解除</button>
        </li>)}
      </ul>
      {matched.length > limit && <button type="button" className="btn btn-secondary" onClick={() => setLimit(value => value + PAGE_SIZE)}>さらに表示</button>}
    </div>
  </ModalDialog>;
}
