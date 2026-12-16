import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyTextToClipboard } from '../utils/clipboard';
import { CheckIcon, CloseIcon, CopyIcon, DownloadIcon, StopIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import { AnswerRatingButtons } from './AnswerFeedback';
import { findLocalAnswerVoice, localVoiceKey, useLocalVoices, useLocalVoiceSelection } from '../hooks/useLocalSpeech';
import { sameReadAloudSource, useConversationSpeech, type ReadAloudSource } from './ConversationReadAloud';

type AnswerPanel = 'share' | 'more' | 'select';

function ActionGlyph({ icon, filled }: { icon: 'up' | 'down' | 'share' | 'more' | 'speak' | 'select'; filled?: boolean }) {
  return (
    <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
      {icon === 'share' && <path d="M8 9H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-2M12 14V2m-4 4 4-4 4 4" />}
      {icon === 'more' && [4, 12, 20].map(x => <circle key={x} cx={x} cy="12" r="1.85" fill="currentColor" stroke="none" />)}
      {(icon === 'up' || icon === 'down') && (
        <g transform={icon === 'down' ? 'rotate(180 12 12)' : undefined} fill={filled ? 'currentColor' : 'none'}>
          <rect x="2.5" y="9.5" width="3.5" height="11" rx="1.75" />
          <path d="M9 9c1.5-1.9 2.6-3.7 3.1-6 .2-.9 1.5-1 2.2-.2 1.5 1.8.3 4.8.1 6H19c2 0 2.7 1.5 2.2 3.5l-1.8 6.2a3.2 3.2 0 0 1-3.2 2.3H13c-1.5 0-2.7-.4-4-1.2z" />
        </g>
      )}
      {icon === 'speak' && <path d="M3 9v6h4l5 4V5L7 9H3m13-1c2.5 2.5 2.5 5.5 0 8m3-11c4 4.5 4 9.5 0 14" />}
      {icon === 'select' && <path d="M3 7V4h18v3M12 4v16m-4 0h8" />}
    </svg>
  );
}

function downloadAnswer(text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = '回答.md';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Only the same text the user can copy. No transcript URL, tool logs or UI state. */
export function MessageTextOptions({ initial, text, close, subject = 'answer', speechSource, speechOrigin }: {
  initial: AnswerPanel; text: string; close: () => void; subject?: 'answer' | 'prompt';
  speechSource?: ReadAloudSource; speechOrigin?: HTMLButtonElement | null;
}) {
  const [panel, setPanel] = useState(initial);
  const [notice, setNotice] = useState('');
  const [copied, setCopied] = useState(false);
  const selection = useRef<HTMLTextAreaElement>(null);
  const readerHeading = useRef<HTMLHeadingElement>(null);
  const speech = useConversationSpeech();
  const canRead = Boolean(panel === 'more' && subject === 'answer' && speechSource && speech?.canRead(speechSource));
  const voices = useLocalVoices(canRead);
  const { selected } = useLocalVoiceSelection(canRead ? speechSource?.ownerId : undefined);
  const reading = Boolean(canRead && speech?.playing && sameReadAloudSource(speech.target, speechSource));
  const otherReading = Boolean(canRead && speech?.playing && !reading);
  const speechError = canRead && speechSource ? speech?.errorFor(speechSource) : '';
  const voice = canRead ? findLocalAnswerVoice(voices, selected, text) : undefined;
  useEffect(() => {
    if (panel === 'select') {
      const { layoutMode, deviceClass } = document.documentElement.dataset;
      if (layoutMode === 'mobile' && deviceClass === 'mobile-touch') {
        readerHeading.current?.focus({ preventScroll: true });
      } else {
        selection.current?.focus({ preventScroll: true });
        selection.current?.select();
      }
    }
  }, [panel]);
  const read = () => {
    setNotice('');
    if (!speechSource || !speech || !canRead) return;
    if (reading) speech.closePlayer(false);
    else if (voice && !otherReading && speech.begin({ source: speechSource, origin: speechOrigin }, text, localVoiceKey(voice))) close();
  };
  const share = async () => {
    try {
      await navigator.share({ text });
      close();
    } catch (error) {
      if ((error as Error).name !== 'AbortError') setNotice('共有できませんでした。本文をコピーしてお使いください。');
    }
  };
  const copy = async () => {
    const input = selection.current;
    if (panel === 'select' && (!input || input.selectionStart === input.selectionEnd)) {
      setCopied(false);
      setNotice('コピーする範囲を選択してください。');
      return;
    }
    const part = panel === 'select' && input ? input.value.slice(input.selectionStart, input.selectionEnd) : text;
    const ok = await copyTextToClipboard(part);
    setCopied(ok);
    setNotice(ok ? 'コピーしました。' : 'コピーできませんでした。本文を選択してコピーしてください。');
  };
  const title = panel === 'share' ? (subject === 'prompt' ? 'メッセージを共有' : '回答を共有')
    : panel === 'select' ? 'テキストを選択' : '回答の操作';
  const bodyLabel = subject === 'prompt' ? 'メッセージの本文' : '回答の本文';
  return createPortal(
    <ModalDialog label={title} size={panel === 'select' ? 'answer-options answer-options--select' : 'answer-options'} onClose={close}>
      <div className="answer-options-heading">
        <h3 ref={readerHeading} tabIndex={-1}>{title}</h3>
        <button type="button" aria-label={panel === 'select' ? '選択を完了して閉じる' : '閉じる'} onClick={close}>
          <CloseIcon size={18} />
          {panel === 'select' && <span className="answer-options-done">完了</span>}
        </button>
      </div>
      {panel === 'more' ? (
        <>
          {(voice || reading) && <button type="button" onClick={read} disabled={otherReading}>
            {reading ? <StopIcon /> : <ActionGlyph icon="speak" />}
            {reading ? '読み上げを停止' : '端末で読み上げる'}
          </button>}
          {otherReading && <span role="status">別の回答を読み上げています。先に停止してください。</span>}
          {!otherReading && selected && !voice && !reading && <span role="status">保存した音声を利用できません。設定から選び直してください。</span>}
          {speechError && <span role="alert">{speechError}</span>}
          <button type="button" onClick={() => { setNotice(''); setPanel('select'); }}>
            <ActionGlyph icon="select" />テキストを選択
          </button>
          <button type="button" onClick={() => downloadAnswer(text)}><DownloadIcon size={19} />Markdownで保存</button>
        </>
      ) : (
        <>
          <textarea readOnly aria-label={bodyLabel} value={text} ref={selection}
            onSelect={() => { setCopied(false); setNotice(''); }} />
          {panel === 'share' && typeof navigator.share === 'function' && (
            <button type="button" onClick={share}><ActionGlyph icon="share" />共有先を選ぶ</button>
          )}
          <button type="button" onClick={copy}>
            {copied ? <CheckIcon size={19} /> : <CopyIcon size={19} />}
            {panel === 'select' ? '選択範囲をコピー' : '本文をコピー'}
          </button>
        </>
      )}
      {notice && <span role="status">{notice}</span>}
    </ModalDialog>, document.body,
  );
}

export function AnswerActions({ readText, messageId, feedbackEnabled, ownerId, chatId }: {
  readText: () => string; messageId: string; feedbackEnabled: boolean; ownerId?: string; chatId?: string;
}) {
  const [panel, setPanel] = useState<AnswerPanel>();
  const moreButton = useRef<HTMLButtonElement>(null);
  return (
    <>
      <AnswerRatingButtons messageId={messageId} enabled={feedbackEnabled}
        glyph={(value, selected) => <ActionGlyph icon={value} filled={selected} />} />
      <button type="button" className="msg-action-icon-btn answer-extra-action" aria-label="回答を共有" title="回答を共有"
        aria-haspopup="dialog" onClick={event => { event.currentTarget.focus({ preventScroll: true }); setPanel('share'); }}><ActionGlyph icon="share" /></button>
      <button type="button" ref={moreButton} className="msg-action-icon-btn answer-extra-action" aria-label="その他の回答操作" title="その他の回答操作"
        aria-haspopup="dialog" onClick={event => { event.currentTarget.focus({ preventScroll: true }); setPanel('more'); }}><ActionGlyph icon="more" /></button>
      {panel && <MessageTextOptions key={ownerId} initial={panel} text={readText()}
        speechSource={ownerId && chatId ? { ownerId, chatId, messageId } : undefined} speechOrigin={moreButton.current}
        close={() => setPanel(undefined)} />}
    </>
  );
}
