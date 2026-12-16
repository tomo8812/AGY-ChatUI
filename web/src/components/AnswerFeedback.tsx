import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api/client';
import {
  answerFeedbackReasons, countFeedbackGraphemes, MAX_ANSWER_FEEDBACK_CODE_UNITS, MAX_ANSWER_FEEDBACK_GRAPHEMES,
  type AnswerFeedbackInput, type AnswerFeedbackRating, type AnswerFeedbackReason,
} from '../../../shared/answer-feedback';
import { CloseIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import './answer-feedback.css';

type FeedbackState = { phase: 'loading' | 'failed' } | { phase: 'ready'; ratings: ReadonlyMap<string, AnswerFeedbackRating> };
type FeedbackScope = {
  state: FeedbackState;
  reload: () => void;
  save: (messageId: string, input: AnswerFeedbackInput) => Promise<void>;
};

const Context = createContext<FeedbackScope | null>(null);
// When the user navigates away and back during an authorized write, don't
// read its older value into the new visit. Nothing here persists on logout.
const outstanding = new Map<string, Set<Promise<unknown>>>();

export function AnswerFeedbackScope({ ownerId, chatId, children }: {
  ownerId?: string; chatId?: string; children: ReactNode;
}) {
  const scope = ownerId && chatId ? JSON.stringify([ownerId, chatId]) : null;
  const [state, setState] = useState<FeedbackState>({ phase: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const visit = useRef<object | null>(null);
  useLayoutEffect(() => {
    visit.current = {};
    setState({ phase: 'loading' });
    return () => { visit.current = null; };
  }, [scope]);
  useEffect(() => {
    if (!scope || !chatId) return;
    const ab = new AbortController();
    const stamp = visit.current;
    const current = () => !ab.signal.aborted && stamp === visit.current;
    const fetchRatings = async () => {
      try {
        const pending = outstanding.get(scope);
        if (pending?.size) await Promise.allSettled(pending);
        if (!current()) return;
        const { feedback } = await api.listAnswerFeedback(chatId, ab.signal);
        if (current()) setState({
          phase: 'ready', ratings: new Map(feedback.map(row => [row.messageId, row.rating])),
        });
      } catch {
        if (current()) setState({ phase: 'failed' });
      }
    };
    void fetchRatings();
    return () => ab.abort();
  }, [attempt, chatId, scope]);

  const reload = useCallback(() => {
    setState({ phase: 'loading' });
    setAttempt(value => value + 1);
  }, []);
  const save = useCallback(async (messageId: string, input: AnswerFeedbackInput) => {
    const stamp = visit.current;
    if (!scope || !chatId || !stamp) throw Error('No active feedback context');
    const pending = outstanding.get(scope) ?? new Set<Promise<unknown>>();
    outstanding.set(scope, pending);
    const request = api.saveAnswerFeedback(chatId, messageId, input);
    pending.add(request);
    try {
      const result = await request;
      if (result.messageId !== messageId || result.rating !== input.rating) throw Error('Unexpected feedback acknowledgment');
      if (stamp !== visit.current) return;
      setState(previous => {
        if (previous.phase !== 'ready' || stamp !== visit.current) return previous;
        const ratings = new Map(previous.ratings);
        if (result.rating) ratings.set(messageId, result.rating);
        else ratings.delete(messageId);
        return { phase: 'ready', ratings };
      });
    } finally {
      pending.delete(request);
      if (pending.size === 0 && outstanding.get(scope) === pending) outstanding.delete(scope);
    }
  }, [chatId, scope]);
  const value = useMemo(() => scope ? { state, reload, save } : null, [scope, state, reload, save]);
  // Retain all transcript DOM even if its owner/prop becomes temporarily
  // unresolved. Only this independent read state belongs to the visit.
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

const reasonLabels: Record<AnswerFeedbackReason, string> = {
  visual: '見た目の品質', incorrect: '不正確または不完全', mismatch: '質問への答えになっていない',
  performance: '遅い、または不具合がある', tone: '文体やトーン', safety: '安全上または法的な懸念', other: 'その他',
};

function FeedbackDialog({ save, close }: { save: (input: AnswerFeedbackInput) => Promise<boolean>; close: () => void }) {
  const id = useId();
  const [reason, setReason] = useState<AnswerFeedbackReason | ''>('');
  const [details, setDetails] = useState('');
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const composing = useRef(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const length = countFeedbackGraphemes(details);
  const tooLong = length > MAX_ANSWER_FEEDBACK_GRAPHEMES;
  const dismiss = () => { if (!inFlight.current && !composing.current) close(); };
  return createPortal(<ModalDialog label="回答を評価" size="answer-feedback-dialog" onClose={dismiss}>
    <header className="answer-feedback-heading">
      <h3>回答を評価</h3>
      <button type="button" aria-label="閉じる" className="circle-icon-btn" aria-disabled={saving || undefined}
        onClick={dismiss}><CloseIcon size={20}/></button>
    </header>
    <form className="answer-feedback-form" onSubmit={event => {
      event.preventDefault();
      event.stopPropagation();
      if (tooLong || composing.current || inFlight.current) return;
      inFlight.current = true;
      setError(false);
      setSaving(true);
      void save({ rating: 'down', ...(reason ? { reason } : {}), ...(details.trim() ? { details } : {}) }).then(ok => {
        if (!mounted.current) return;
        inFlight.current = false;
        if (ok) close();
        else { setSaving(false); setError(true); }
      });
    }}>
      <p className="answer-feedback-question">どこを改善できると思いますか？</p>
      <label className="answer-feedback-reason">
        <span>評価の理由</span>
        <select aria-label="評価の理由" value={reason} disabled={saving} onChange={event => setReason(event.currentTarget.value as typeof reason)}>
          <option value="">指定しない</option>
          {answerFeedbackReasons.map(key => <option key={key} value={key}>{reasonLabels[key]}</option>)}
        </select>
      </label>
      <label className="answer-feedback-details">
        <span>詳しい内容（任意）</span>
        <textarea aria-label="詳しい内容（任意）" value={details} maxLength={MAX_ANSWER_FEEDBACK_CODE_UNITS} readOnly={saving}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          aria-describedby={id} aria-invalid={tooLong || undefined}
          rows={6} onChange={event => setDetails(event.currentTarget.value)}/>
        <small id={id}>{length.toLocaleString('ja-JP')} / 2,000</small>
      </label>
      <p className="answer-feedback-privacy">評価はこのAGY-ChatUIサーバーに保存されます。AntigravityやOpenAIには送信されません。</p>
      {tooLong && <p className="answer-feedback-error" role="status">詳しい内容は2,000文字までです。</p>}
      {error && <p className="answer-feedback-error" role="alert">評価を保存できませんでした。入力は残っています。</p>}
      <button className="answer-feedback-submit" type="submit" aria-disabled={saving || tooLong || undefined}>
        {saving ? '保存中…' : '評価を保存'}
      </button>
    </form>
  </ModalDialog>, document.body);
}

export function AnswerRatingButtons({ messageId, enabled, glyph }: {
  messageId: string; enabled: boolean; glyph: (value: AnswerFeedbackRating, selected: boolean) => ReactNode;
}) {
  const feedback = useContext(Context);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const mounted = useRef(false);
  const inFlight = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  if (!enabled || !feedback) return null;
  const { state, save, reload } = feedback;
  const current = state.phase === 'ready' ? state.ratings.get(messageId) : undefined;
  const change = async (input: AnswerFeedbackInput, inDialog = false) => {
    if (state.phase !== 'ready' || inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setNotice('');
    try {
      await save(messageId, input);
      if (mounted.current) setNotice(input.rating ? '評価を保存しました。' : '評価を取り消しました。');
      return true;
    } catch {
      if (!inDialog && mounted.current) setNotice('評価を保存できませんでした。もう一度お試しください。');
      return false;
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return <>
    {(['up', 'down'] as const).map(value => {
      const label = value === 'up' ? '高評価' : '低評価';
      return <button type="button" key={value} className="msg-action-icon-btn answer-extra-action" title={label}
        aria-label={label} aria-pressed={current === value} aria-haspopup={value === 'down' && current !== 'down' ? 'dialog' : undefined}
        aria-disabled={busy || state.phase === 'loading' || undefined}
        onClick={event => {
          if (busy || inFlight.current || state.phase === 'loading') return;
          if (state.phase === 'failed') {
            reload();
            setNotice('評価を読み込み直しています。完了後、もう一度選んでください。');
            return;
          }
          if (current === value) void change({ rating: null });
          else if (value === 'up') void change({ rating: 'up' });
          else {
            event.currentTarget.focus({ preventScroll: true });
            setNotice('');
            setOpen(true);
          }
        }}>
        {glyph(value, current === value)}
      </button>;
    })}
    {notice && <span className="answer-feedback-notice" data-error={notice.includes('できませんでした') || undefined}
      role={notice.includes('できませんでした') ? 'alert' : 'status'}>{notice}</span>}
    {open && <FeedbackDialog save={input => change(input, true)} close={() => setOpen(false)}/>}
  </>;
}
