import { useEffect, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArchiveGlyph, CloseIcon, PencilIcon, PrivateLinkIcon, TrashIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import './header-thread-actions.css';

export interface HeaderThreadManagement {
  scope: string;
  title: string;
  archived: boolean;
  onCopyLink: () => Promise<boolean>;
  onRename: (title: string) => Promise<boolean>;
  onSetArchived: (archived: boolean) => Promise<boolean>;
  onDelete: (trigger: HTMLButtonElement) => void;
}


function RenameConversation({ initial, submit, close }: {
  initial: string;
  submit: (title: string) => Promise<boolean>;
  close: () => void;
}) {
  const [title, setTitle] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const inFlight = useRef(false);
  const composing = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    input.current?.focus({ preventScroll: true });
    input.current?.select();
  }, []);
  const dismiss = () => { if (!inFlight.current && !composing.current) close(); };
  const next = title.trim();

  return createPortal(<ModalDialog label="チャットの名前を変更" size="header-thread-rename" onClose={dismiss}>
    <div className="modal-head">
      <h3>チャットの名前を変更</h3>
      <button type="button" className="icon-btn" aria-label="閉じる" aria-disabled={saving || undefined} onClick={dismiss}>
        <CloseIcon size={18} />
      </button>
    </div>
    <form onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      if (!next || inFlight.current || composing.current) return;
      if (next === initial) { close(); return; }
      setError(false);
      setSaving(true);
      inFlight.current = true;
      void (async () => {
        let success = false;
        try { success = await submit(next); } catch { /* Keep the input for explicit retry. */ }
        inFlight.current = false;
        if (!mounted.current) return;
        if (success) close();
        else { setSaving(false); setError(true); }
      })();
    }}>
      <div className="modal-body">
        <label htmlFor="header-thread-title">チャット名</label>
        <input ref={input} id="header-thread-title" maxLength={120} value={title}
          required readOnly={saving}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onKeyDown={event => {
            if ((event.nativeEvent.isComposing || event.keyCode === 229) && event.key === 'Enter') event.preventDefault();
          }}
          onChange={event => setTitle(event.currentTarget.value)} />
        {error && <p role="alert" className="error-box">名前を保存できませんでした。もう一度お試しください。</p>}
      </div>
      <footer className="modal-foot">
        <button type="button" className="btn btn-secondary" aria-disabled={saving || undefined} onClick={dismiss}>キャンセル</button>
        <button type="submit" className="btn btn-primary" aria-disabled={!next || saving || undefined}>
          {saving ? '保存中…' : '保存'}
        </button>
      </footer>
    </form>
  </ModalDialog>, document.body);
}

export function HeaderThreadActions({ actions, trigger, anchor, choose }: {
  actions: HeaderThreadManagement;
  trigger: RefObject<HTMLButtonElement | null>;
  anchor: RefObject<HTMLDivElement | null>;
  choose: (operation: () => void) => void;
}) {
  const [renameFrom, setRenameFrom] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const pending = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const copyLink = async () => {
    setNotice(null);
    const success = await actions.onCopyLink();
    if (mounted.current) setNotice({
      text: success ? 'チャットのリンクをコピーしました。' : 'チャットのリンクをコピーできませんでした。', failed: !success,
    });
  };
  const archive = async () => {
    if (pending.current) return;
    const archived = !actions.archived;
    pending.current = true;
    setBusy(true);
    setNotice(null);
    try {
      if (!await actions.onSetArchived(archived)) throw Error('Archive not applied');
      if (mounted.current) setNotice({
        text: archived ? 'チャットをアーカイブしました。' : 'チャットを履歴に戻しました。', failed: false,
      });
    } catch {
      if (mounted.current) setNotice({ text: '履歴の状態を変更できませんでした。', failed: true });
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  return <>
    <button type="button" className="circle-icon-btn header-thread-rename-trigger" aria-haspopup="dialog"
      onClick={() => choose(() => { setNotice(null); setRenameFrom(actions.title); })}>
      <PencilIcon size={17}/><span>名前を変更</span>
    </button>
    <button type="button" className="circle-icon-btn" aria-label="チャットへのリンクをコピー"
      title="アクセス権のあるユーザーだけが開けるチャットのリンク"
      onClick={() => choose(() => void copyLink())}>
      <PrivateLinkIcon size={17}/><span>チャットのリンクをコピー</span>
    </button>
    <button type="button" className="circle-icon-btn" aria-disabled={busy || undefined}
      onClick={() => { if (!pending.current) choose(() => void archive()); }}>
      <ArchiveGlyph/><span>{actions.archived ? '履歴に戻す' : 'アーカイブ'}</span>
    </button>
    <button type="button" className="circle-icon-btn header-thread-delete" aria-haspopup="dialog"
      onClick={() => choose(() => {
        setNotice(null);
        if (trigger.current) actions.onDelete(trigger.current);
      })}>
      <TrashIcon size={17}/><span>削除</span>
    </button>
    {renameFrom !== null && <RenameConversation initial={renameFrom} submit={actions.onRename} close={() => setRenameFrom(null)} />}
    {notice && anchor.current && createPortal(
      <div className="header-thread-notice" role={notice.failed ? 'alert' : 'status'}
        data-error={notice.failed || undefined}>{notice.text}</div>, anchor.current,
    )}
  </>;
}
