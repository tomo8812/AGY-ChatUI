import { useRef, useState } from 'react';
import { copyTextToClipboard } from '../utils/clipboard';
import type { makeChatExport } from '../utils/chatExport';
import { CopyIcon, DownloadIcon } from './Icons';
import { ModalDialog } from './ModalDialog';

type Props = {
  snapshot: ReturnType<typeof makeChatExport>;
  onClose: () => void;
};

export function ConversationExport({ snapshot, onClose }: Props) {
  const panel = useRef<HTMLDivElement>(null);
  const isOpen = () => Boolean(panel.current?.closest('dialog[open]')?.isConnected);
  const [note, setNote] = useState('');
  const [preparingWord, setPreparingWord] = useState(false);
  const canShare = typeof navigator.share === 'function';
  const pendingWord = useRef(false);
  const pendingShare = useRef(false);
  const copy = async () => {
    if (!snapshot?.count) return;
    const ok = await copyTextToClipboard(snapshot.text, isOpen);
    if (!isOpen()) return;
    setNote(ok ? '会話の本文をコピーしました。' : 'コピーできませんでした。本文を選択するか、Markdownを保存してください。');
  };
  const save = (blob: Blob, name: string) => {
    if (!isOpen()) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const download = () => {
    if (!snapshot?.count || !isOpen()) return;
    save(new Blob([snapshot.markdown], { type: 'text/markdown;charset=utf-8' }), '会話.md');
  };
  const downloadWord = async () => {
    if (!snapshot?.count || !isOpen() || pendingWord.current) return;
    pendingWord.current = true;
    setPreparingWord(true);
    setNote('');
    try {
      const { makeConversationDocx } = await import('../utils/chatWordExport');
      if (!isOpen()) return;
      const bytes = await makeConversationDocx(snapshot.turns, snapshot.omitted);
      save(new Blob([bytes], {
        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      }), '会話.docx');
    } catch {
      if (isOpen()) setNote('Wordファイルを作成できませんでした。Markdown保存かコピーをお試しください。');
    } finally {
      pendingWord.current = false;
      if (isOpen()) setPreparingWord(false);
    }
  };
  const share = async () => {
    if (!snapshot?.count || !isOpen() || pendingShare.current) return;
    try {
      pendingShare.current = true;
      setNote('');
      // Only the already previewed text goes to the native share picker.
      // No public URL, filename or implicit destination is attached.
      await navigator.share({ text: snapshot.text });
    } catch (error) {
      if (isOpen() && (error as Error).name !== 'AbortError') {
        setNote('共有メニューを開けませんでした。コピーまたはファイル保存をお使いください。');
      }
    } finally {
      pendingShare.current = false;
    }
  };

  return <ModalDialog label="会話の本文を書き出す" size="modal-lg" onClose={onClose}>
    <div className="modal-head">
      <h3>会話の本文を書き出す</h3>
      <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる">×</button>
    </div>
    <div ref={panel} className="modal-body conversation-export">
      <p>現在の会話の本文を確認できます。添付・内部の作業履歴・承認やツールの詳細は含めません。共有先を選んでも公開リンクは作成しません。</p>
      {snapshot?.count ? <>
        <p className="muted-xs">{snapshot.count}件の発言{snapshot.omitted ? '（生成途中・送信待ちを除く）' : ''}</p>
        <textarea readOnly aria-label="書き出す会話の本文" value={snapshot.text} />
        <div className="row-actions">
          <button type="button" className="btn btn-secondary" onClick={() => void copy()}><CopyIcon size={16}/> 全文をコピー</button>
          <button type="button" className="btn btn-primary" onClick={download}><DownloadIcon size={16}/> Markdownで保存</button>
          <button type="button" className="btn btn-secondary" disabled={preparingWord}
            onClick={() => void downloadWord()}><DownloadIcon size={16}/> {preparingWord ? 'Wordを準備中…' : 'Wordで保存'}</button>
          {canShare && <button type="button" className="btn btn-secondary" onClick={() => void share()}>共有先を選ぶ</button>}

        </div>
        <span role="status">{note}</span>
      </> : <p role="status">{snapshot ? '書き出せる本文はありません。' : '書き出せる大きさ（2 MiBまたは5,000件）を超えています。個々の発言をコピーしてください。'}</p>}
    </div>
  </ModalDialog>;
}
