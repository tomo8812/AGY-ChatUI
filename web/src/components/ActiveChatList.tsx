import { useLayoutEffect, useRef } from 'react';
import type { WsConnectionStatus } from '../api/ws';
import type { ChatRecord } from '../types';
import { CloseIcon } from './Icons';
import { ModalDialog } from './ModalDialog';

export function activeChatStatus(chat: ChatRecord) {
  const state = chat.activeRun?.status;
  return state === 'awaiting_permission' || state === 'running' || state === 'queued' ? state : null;
}

const groups = [
  { status: 'awaiting_permission', label: '確認待ち' },
  { status: 'running', label: '進行中' },
  { status: 'queued', label: '開始待ち' },
] as const;

export default function ActiveChatList({ chats, connection, onClose, onSelect }: {
  chats: readonly ChatRecord[]; connection: WsConnectionStatus; onClose: () => void; onSelect: (id: string) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const focusedChat = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!focusedChat.current || chats.some(chat => chat.id === focusedChat.current)) return;
    focusedChat.current = null;
    if (document.activeElement === document.body || document.activeElement === heading.current?.closest('dialog')) {
      heading.current?.focus({ preventScroll:true });
    }
  }, [chats]);

  return <ModalDialog label="進行中のチャット" size="modal-lg" onClose={onClose}>
    <div className="modal-head">
      <h3 ref={heading} tabIndex={-1}>進行中のチャット</h3>
      <button type="button" className="icon-btn" aria-label="閉じる" onClick={onClose}><CloseIcon size={18}/></button>
    </div>
    <div className="modal-body sidebar-active-chats" onBlur={event => {
      if (event.relatedTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) {
        focusedChat.current = null;
      }
    }}>
      {connection !== 'connected' && <p role="status">再接続中。最後に同期できた情報を表示しています。</p>}
      <p className="muted-sm">現在同期されている会話の状態です。バックグラウンド作業の一部は表示されません。</p>
      {!chats.length && <p role="status">該当するチャットはありません。</p>}
      {groups.map(({ status, label }) => {
        const rows = chats.filter(chat => activeChatStatus(chat) === status);
        return rows.length ? <section key={status} aria-label={label}>
          <h4>{label}</h4>
          <ul>{rows.map(chat => <li key={chat.id}>
            <button type="button" onFocus={() => { focusedChat.current = chat.id; }} onClick={() => onSelect(chat.id)}>
              <span>{chat.title}</span>
              {Boolean(chat.archivedAt) && <small className="muted-xs">アーカイブ済み</small>}
            </button>
          </li>)}</ul>
        </section> : null;
      })}
    </div>
  </ModalDialog>;
}
