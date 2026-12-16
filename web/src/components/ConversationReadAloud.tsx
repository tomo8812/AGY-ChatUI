import { createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocalSpeechPlayback } from '../hooks/useLocalSpeech';
import type { MessageRecord } from '../types';
import { CloseIcon, StopIcon } from './Icons';
import './conversation-read-aloud.css';

export type ReadAloudSource = { ownerId: string; chatId: string; messageId: string };
type Request = { source: ReadAloudSource; origin?: HTMLButtonElement | null };
type VisibleConversation = {
  ownerId: string | undefined;
  chatId: string | undefined;
  messages: readonly MessageRecord[];
};

export function sameReadAloudSource(a: ReadAloudSource | undefined, b: ReadAloudSource | undefined) {
  return Boolean(a && b && a.ownerId === b.ownerId && a.chatId === b.chatId && a.messageId === b.messageId);
}

function permits(conv: VisibleConversation | null, source: ReadAloudSource) {
  return Boolean(conv && conv.ownerId === source.ownerId && conv.chatId === source.chatId &&
    !source.messageId.startsWith('optimistic-') && conv.messages.some(message =>
      message.id === source.messageId && message.userId === source.ownerId && message.chatId === source.chatId &&
      message.role === 'assistant' && message.status !== 'streaming' && message.status !== 'queued'));
}

interface ConversationSpeech {
  target?: ReadAloudSource;
  playing: boolean;
  playerError: string;
  errorFor: (source: ReadAloudSource) => string;
  canRead: (source: ReadAloudSource) => boolean;
  begin: (request: Request, text: string, voiceId: string) => boolean;
  closePlayer: (restoreFocus: boolean) => void;
}

const SpeechContext = createContext<ConversationSpeech | null>(null);

export function useConversationSpeech() {
  return useContext(SpeechContext);
}

/** Speech belongs to the real conversation, not to the lifetime of a menu,
 * an answer row DOM node, or the local voice preview in Settings. */
export function ConversationReadAloudScope({ ownerId, chatId, messages, children }: VisibleConversation & { children: ReactNode }) {
  const scope = ownerId && chatId ? JSON.stringify([ownerId, chatId]) : undefined;
  const { playing, error, play, stop, ownsPlayback } = useLocalSpeechPlayback(scope, Boolean(scope));
  const [request, setRequest] = useState<Request>();
  const [attempt, setAttempt] = useState<ReadAloudSource>();
  const live = useRef<VisibleConversation | null>(null);
  useLayoutEffect(() => {
    live.current = { ownerId, chatId, messages };
    return () => { live.current = null; };
  }, [ownerId, chatId, messages]);

  const target = request && permits({ ownerId, chatId, messages }, request.source) ? request.source : undefined;

  const clear = useCallback(() => {
    stop();
    setRequest(undefined);
    setAttempt(undefined);
  }, [stop]);

  useLayoutEffect(() => {
    if (request && !target) clear();
    else if (attempt && !permits(live.current, attempt)) setAttempt(undefined);
  }, [request, target, attempt, ownerId, chatId, messages, clear]);

  useLayoutEffect(() => {
    if (!scope) return;
    const hide = () => { if (document.visibilityState === 'hidden') clear(); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', clear);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', clear);
    };
  }, [scope, clear]);

  const canRead = useCallback((source: ReadAloudSource) =>
    permits({ ownerId, chatId, messages }, source), [ownerId, chatId, messages]);
  const begin = useCallback((next: Request, text: string, voiceId: string) => {
    // A second DOM activation can arrive before the UI sees "playing".
    // A real owned utterance already accepted by the engine wins that race.
    if (ownsPlayback() || !permits(live.current, next.source) || document.visibilityState === 'hidden' || !text.trim()) {
      return false;
    }
    setAttempt(next.source);
    if (!play(text, voiceId)) return false;
    setRequest(next);
    return true;
  }, [play, ownsPlayback]);

  const closePlayer = useCallback((restoreFocus: boolean) => {
    const prior = request;
    clear();
    if (!restoreFocus || !prior?.origin) return;
    window.requestAnimationFrame(() => {
      const origin = prior.origin;
      if (!origin?.isConnected || !permits(live.current, prior.source) ||
          (document.activeElement !== document.body && document.activeElement !== document.documentElement) ||
          document.querySelector('dialog[open]') || origin.closest('[inert]')) return;
      const rect = origin.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.left < innerWidth &&
          rect.bottom > 0 && rect.top < innerHeight && getComputedStyle(origin).visibility === 'visible') {
        origin.focus({ preventScroll: true });
      }
    });
  }, [request, clear]);

  const playerError = target && sameReadAloudSource(target, attempt) ? error : '';
  const errorFor = useCallback((source: ReadAloudSource) => sameReadAloudSource(source, attempt) ? error : '', [attempt, error]);
  const value = useMemo<ConversationSpeech>(() =>
    ({ target, playing: Boolean(target && playing), playerError, errorFor, canRead, begin, closePlayer }),
    [target, playing, playerError, errorFor, canRead, begin, closePlayer]);
  return <SpeechContext.Provider value={value}>{children}</SpeechContext.Provider>;
}

export function ConversationReadAloudPlayer() {
  const speech = useConversationSpeech();
  const headingId = useId();
  if (!speech?.target) return null;
  return <section className="conversation-read-aloud" aria-labelledby={headingId}>
    <div className="conversation-read-aloud-label">
      <h3 id={headingId}>端末の読み上げ</h3>
      {speech.playerError ? <p role="alert">{speech.playerError}</p> :
        <p role="status">{speech.playing ? '回答を読み上げています' : '読み上げが終わりました'}</p>}
    </div>
    <button type="button" className="btn btn-secondary" onClick={() => speech.closePlayer(true)}
      aria-label={speech.playing ? '読み上げを停止' : '読み上げを閉じる'}>
      {speech.playing ? <StopIcon size={16} /> : <CloseIcon size={16} />} {speech.playing ? '停止' : '閉じる'}
    </button>
  </section>;
}
