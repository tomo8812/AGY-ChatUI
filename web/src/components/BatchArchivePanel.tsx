import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { MAX_CHAT_ARCHIVE_BATCH } from '../../../shared/chat-archive';
import type { ChatRecord } from '../types';
import { activeChatStatus } from './ActiveChatList';
import { catalogMatch, CatalogSearch } from './CatalogSearch';
import { ChevronIcon } from './Icons';
import './batch-archive-panel.css';

const PAGE_SIZE = 25;
const localDate = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
const activeLabels = { awaiting_permission: '確認待ち', running: '進行中', queued: '開始待ち' };

function BatchArchiveTitle({ chat, metaId }: { chat: ChatRecord; metaId?: string }) {
  const status = activeChatStatus(chat);
  const date = new Date(chat.lastMessageAt);
  return <span className="batch-archive-description">
    <span className="batch-archive-title">{chat.title}</span>
    <small id={metaId} className="muted-xs">
      <time dateTime={date.toISOString()}>{localDate.format(date)}</time>
      {status && <> ・ {activeLabels[status]}</>}
    </small>
  </span>;
}

export function BatchArchivePanel({ chats, onBack, onArchive }: {
  chats: readonly ChatRecord[];
  onBack: () => void;
  onArchive: (ids: readonly string[]) => Promise<boolean>;
}) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [review, setReview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<readonly ChatRecord[] | null>(null);
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  const submitting = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const selected = useMemo(() => chats.filter(chat => selectedIds.has(chat.id)), [chats, selectedIds]);
  const currentSelection = selected.length === selectedIds.size;
  const shownSelection = busy && submitted ? submitted : selected;
  const matched = chats.filter(chat => catalogMatch(query, chat.title));
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useLayoutEffect(() => { heading.current?.focus({ preventScroll: true }); }, [review]);
  useEffect(() => {
    if (busy || currentSelection) return;
    setSelectedIds(new Set(selected.map(chat => chat.id)));
    setReview(false);
    setNotice('表示中に対象が変わりました。選択を確認してください。');
  }, [busy, currentSelection, selected]);

  const toggle = (id: string) => {
    setNotice('');
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else if (next.size < MAX_CHAT_ARCHIVE_BATCH) next.add(id);
      return next;
    });
  };
  const submit = async () => {
    if (submitting.current || !review || !currentSelection || !selected.length) return;
    submitting.current = true;
    setSubmitted(selected);
    setBusy(true);
    setNotice('');
    try {
      if (!await onArchive(selected.map(chat => chat.id))) {
        throw new Error('STALE_ARCHIVE_CONFIRMATION');
      }
    } catch {
      if (mounted.current) setNotice('アーカイブを確認できませんでした。履歴を確認するか、もう一度お試しください。');
    } finally {
      submitting.current = false;
      if (mounted.current) { setBusy(false); setSubmitted(null); }
    }
  };

  return <>
    <div className="modal-head">
      <button type="button" className="icon-btn" disabled={busy} aria-label={review ? '選択に戻る' : '一覧に戻る'} onClick={() => {
        if (review) { setReview(false); setNotice(''); }
        else onBack();
      }}><ChevronIcon dir="left" size={18}/></button>
      <h3 ref={heading} tabIndex={-1}>{review ? 'アーカイブするチャットを確認' : 'アーカイブするチャットを選択'}</h3>
    </div>
    <div className="modal-body batch-archive-panel">
      {review ? <>
        <p className="muted-sm">次の{shownSelection.length}件を通常の履歴から非表示にします。会話や添付は削除されません。進行中の処理や承認待ちは引き続き確認でき、あとから一覧で履歴に戻せます。</p>
        <ul className="batch-archive-review" aria-label="選んだチャット">
          {shownSelection.map(chat => <li key={chat.id}><BatchArchiveTitle chat={chat}/></li>)}
        </ul>
      </> : <>
        <CatalogSearch label="アーカイブ候補を検索" value={query} onChange={value => { setQuery(value); setLimit(PAGE_SIZE); }}/>
        {selected.length === MAX_CHAT_ARCHIVE_BATCH && <p className="muted-sm">一度に選べるのは{MAX_CHAT_ARCHIVE_BATCH}件です。</p>}
        {!matched.length && <p className="muted-sm">{chats.length ? '一致するチャットはありません。' : 'アーカイブできるチャットはありません。'}</p>}
        <ul>
          {matched.slice(0, limit).map(chat => <li key={chat.id}>
            <label>
              <input type="checkbox" aria-label={chat.title} aria-describedby={`${id}-${chat.id}`}
                checked={selectedIds.has(chat.id)} disabled={!selectedIds.has(chat.id) && selectedIds.size >= MAX_CHAT_ARCHIVE_BATCH}
                onChange={() => toggle(chat.id)}/>
              <BatchArchiveTitle chat={chat} metaId={`${id}-${chat.id}`}/>
            </label>
          </li>)}
        </ul>
        {matched.length > limit && <button type="button" className="btn btn-secondary"
          onClick={() => setLimit(value => value + PAGE_SIZE)}>さらに表示</button>}
      </>}
      {notice && <p className="muted-sm" role="alert">{notice}</p>}
    </div>
    <div className="modal-foot batch-archive-footer">
      <span className="muted-sm" role="status">{shownSelection.length}件選択済み</span>
      {review ? <button type="button" className="btn btn-primary" disabled={busy || !selected.length || !currentSelection}
        onClick={() => void submit()}>{busy ? '変更中…' : `選んだ${selected.length}件をアーカイブ`}</button>
        : <button type="button" className="btn btn-primary" disabled={!selected.length || !currentSelection}
          onClick={() => { setReview(true); setNotice(''); }}>確認へ</button>}
    </div>
  </>;
}
