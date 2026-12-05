import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, api, type CreateTaskWake, type TaskWake } from '../api/client';
import type { ChatRecord } from '../types';
import { CloseIcon } from './Icons';
import { ModalDialog } from './ModalDialog';
import './tasks-dialog.css';

const dates = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });
const statusText: Record<TaskWake['status'], string> = {
  pending: '待機中',
  admitted: '受付済み',
  cancelled: '取り消し済み',
  expired: '期限切れ',
  needs_attention: '要確認',
};
const runText: Record<string, string> = {
  queued: '順番待ち',
  running: '処理中',
  awaiting_permission: '許可待ち',
  completed: '応答終了',
  cancelled: '停止済み',
  error: '要確認',
};
const createRefusals = new Set([
  'UNAUTHENTICATED', 'CSRF_INVALID', 'AGY_AUTH_REQUIRED', 'INVALID_INPUT',
  'INVALID_TIME', 'NOT_FOUND', 'CHAT_DELETING', 'TOO_MANY_TASKS', 'TASK_ID_CONFLICT', 'TASK_OWNER_CHANGED',
]);
const receiptSettledBy = new Set(['INVALID_TIME', 'TASK_ID_CONFLICT', 'NOT_FOUND']);
const ownerChangedError = (error: unknown) => error instanceof ApiError && error.code === 'TASK_OWNER_CHANGED';
function taskOrder(task: TaskWake) {
  if (task.status === 'admitted' && task.runStatus === 'awaiting_permission') return 0;
  if (task.status === 'admitted' && (task.runStatus === 'running' || task.runStatus === 'queued')) return 1;
  if (task.status === 'pending') return 2;
  return 3;
}

function makeId() {
  // getRandomValues remains available on local HTTP deployments.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function readPendingReservation(ownerId: string): CreateTaskWake | null {
  try {
    const row: unknown = JSON.parse(sessionStorage.getItem(`agy-chat:unconfirmed-reservation:${ownerId}`) ?? 'null');
    if (!row || typeof row !== 'object') return null;
    const item = row as Partial<CreateTaskWake>;
    return typeof item.clientTaskId === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.clientTaskId) &&
      typeof item.chatId === 'string' && item.chatId.length > 0 && item.chatId.length <= 128 &&
      typeof item.text === 'string' && item.text.length <= 100_000 && item.text.trim() && typeof item.executeAt === 'number' &&
      Number.isSafeInteger(item.executeAt) && Number.isFinite(new Date(item.executeAt).getTime())
      ? item as CreateTaskWake : null;
  } catch {
    return null;
  }
}

function savePendingReservation(ownerId: string, request: CreateTaskWake | null): boolean {
  try {
    const key = `agy-chat:unconfirmed-reservation:${ownerId}`;
    if (request) sessionStorage.setItem(key, JSON.stringify(request));
    else sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

function inputDateTime(epochMs: number): string {
  const local = new Date(epochMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`;
}

interface Props {
  ownerId: string;
  open: boolean;
  chats: ChatRecord[];
  activeChatId: string | null;
  onClose: () => void;
  onOpenChat: (id: string) => void;
}

export function TasksDialog({ ownerId, open, chats, activeChatId, onClose, onOpenChat }: Props) {
  const [restoredReceipt] = useState(() => readPendingReservation(ownerId));
  const [tasks, setTasks] = useState<TaskWake[] | null>(null);
  const [listError, setListError] = useState(false);
  const [ownerMismatch, setOwnerMismatch] = useState(false);
  const [refresh, setRefresh] = useState(0);
  // null means infer the target for a new form; '' is an intentionally
  // untargeted draft and must remain blank across chat navigation.
  const [chatId, setChatId] = useState<string | null>(restoredReceipt?.chatId ?? null);
  const [localTime, setLocalTime] = useState(restoredReceipt ? inputDateTime(restoredReceipt.executeAt) : '');
  const [text, setText] = useState(restoredReceipt?.text ?? '');
  const [createError, setCreateError] = useState(restoredReceipt ? '前の予約結果が不明です。同じ予約を再試行してください。' : '');
  const [receiptUnknown, setReceiptUnknown] = useState(Boolean(restoredReceipt));
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const revision = useRef(0);
  const attempt = useRef<CreateTaskWake | null>(restoredReceipt);
  const chatsById = new Map(chats.map((chat) => [chat.id, chat]));
  // An unsaved conversation has no stable target. Never pick a different
  // conversation just because it is newest in the account.
  const selectedChatId = chatId ?? (activeChatId && chatsById.has(activeChatId) ? activeChatId : '');

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      const started = ++revision.current;
      try {
        const result = await api.listTaskWakes(ownerId, controller.signal);
        if (started !== revision.current || controller.signal.aborted) return;
        setTasks(result.tasks);
        setListError(false);
        setOwnerMismatch(false);
      } catch (error) {
        if (started === revision.current && !controller.signal.aborted) {
          if (ownerChangedError(error)) {
            setTasks(null);
            setOwnerMismatch(true);
          } else setListError(true);
        }
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden && !busyRef.current) void load(); }, 5_000);
    const focus = () => { if (!document.hidden && !busyRef.current) void load(); };
    window.addEventListener('focus', focus);
    document.addEventListener('visibilitychange', focus);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', focus);
      document.removeEventListener('visibilitychange', focus);
    };
  }, [open, ownerId, refresh]);

  function markOwnerChanged() {
    revision.current += 1;
    setTasks(null);
    setOwnerMismatch(true);
  }

  function replace(task: TaskWake) {
    revision.current += 1;
    setTasks((previous) => previous ? [task, ...previous.filter((item) => item.id !== task.id)] : null);
    setRefresh((value) => value + 1);
  }

  function edited() {
    if (receiptUnknown) return;
    attempt.current = null;
    setCreateError('');
  }
  function editedDetails() {
    edited();
    // Once a form has a draft, subsequent chat navigation must not retarget it.
    if (chatId === null) setChatId(selectedChatId);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || ownerMismatch || (!receiptUnknown && !chatsById.has(selectedChatId))) return;
    const previous = attempt.current;
    const executeAt = receiptUnknown && previous ? previous.executeAt : new Date(localTime).getTime();
    const prompt = receiptUnknown && previous ? previous.text : text.trim();
    const same = previous && previous.chatId === selectedChatId && previous.executeAt === executeAt && previous.text === prompt;
    if (receiptUnknown && !same) return; // an unresolved receipt can only be retried verbatim
    if (!prompt || !Number.isFinite(executeAt) || (!same && executeAt <= Date.now())) {
      setCreateError(!prompt ? '依頼内容を入力してください。' : 'これからの日時を選んでください。');
      return;
    }
    const request = same ? previous : { clientTaskId: makeId(), chatId: selectedChatId, executeAt, text: prompt };
    attempt.current = request;
    const storedInTab = savePendingReservation(ownerId, request);
    setChatId(selectedChatId);
    busyRef.current = true;
    setBusy('create');
    setCreateError('');
    try {
      const { task } = await api.createTaskWake(ownerId, request);
      replace(task);
      attempt.current = null;
      savePendingReservation(ownerId, null);
      setReceiptUnknown(false);
      setChatId(null);
      setText('');
      setLocalTime('');
    } catch (error) {
      if (ownerChangedError(error)) markOwnerChanged();
      const refused = error instanceof ApiError && error.status >= 400 && error.status < 500;
      // Only the same-ID server validation can supersede an uncertain receipt.
      // A transient login or negotiation failure does not prove it was unsaved.
      const settled = refused && (receiptUnknown ? receiptSettledBy : createRefusals).has(error.code);
      if (settled) {
        attempt.current = null;
        savePendingReservation(ownerId, null);
        setReceiptUnknown(false);
        setCreateError(receiptUnknown && error.code === 'NOT_FOUND'
          ? '予約先のチャットがありません。前の予約結果は確認できません。別のチャットを選べます。'
          : error.message);
      } else {
        setReceiptUnknown(true);
        const note = storedInTab ? '' : 'このタブを閉じる前に確認してください。';
        setCreateError(refused ? `予約結果が不明です。${error.message}${note}` : `予約結果が不明です。同じ予約を再試行してください。${note}`);
      }
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function cancel(id: string) {
    if (busyRef.current || ownerMismatch) return;
    busyRef.current = true;
    setBusy(id);
    setActionError(null);
    try {
      const { task } = await api.cancelTaskWake(ownerId, id);
      replace(task);
    } catch (error) {
      if (ownerChangedError(error)) markOwnerChanged();
      setActionError({ id, message: error instanceof ApiError && error.status < 500
        ? error.message : '取り消し結果を確認できませんでした。' });
      setRefresh((value) => value + 1);
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  if (!open) return null;
  return (
    <ModalDialog label="タスク" size="tasks-dialog" onClose={onClose}>
      <header className="modal-head">
        <h3>タスク</h3>
        <button type="button" className="circle-icon-btn" aria-label="タスクを閉じる" onClick={onClose}><CloseIcon size={19} /></button>
      </header>
      <div className="tasks-body">
        {ownerMismatch && <p className="task-note task-error" role="alert">ログイン中のアカウントが変わりました。ページを再読み込みしてください。</p>}
        <section aria-labelledby="task-new-title">
          <h4 id="task-new-title">新しい予約</h4>
          <form className="task-form" onSubmit={create}>
            <fieldset className="task-controls" disabled={ownerMismatch || busy !== null || (!chats.length && !receiptUnknown)} aria-label="予約の設定">
              <label>対象チャット
                <select value={selectedChatId} disabled={receiptUnknown} onChange={(event) => { edited(); setChatId(event.target.value); }} required>
                  {!selectedChatId && <option value="">チャットを選ぶ</option>}
                  {chatId && !chatsById.has(chatId) && <option value={chatId} disabled>利用できないチャット</option>}
                  {chats.map((chat) => <option value={chat.id} key={chat.id}>{chat.title}</option>)}
                </select>
              </label>
              <label>実行日時（端末時刻）
                <input id="task-execute-at" type="datetime-local" value={localTime} disabled={receiptUnknown} onChange={(event) => { editedDetails(); setLocalTime(event.target.value); }} required />
              </label>
              <label className="task-prompt">依頼内容
                <textarea value={text} rows={3} disabled={receiptUnknown} onChange={(event) => { editedDetails(); setText(event.target.value); }} required />
              </label>
              <button type="submit" className="btn btn-primary task-submit" disabled={!receiptUnknown && !chatsById.has(selectedChatId)}>{busy === 'create' ? '予約中…' : receiptUnknown ? '同じ予約を再試行' : '予約する'}</button>
            </fieldset>
            {!chats.length && <p className="task-note">予約には、履歴に保存されたチャットが必要です。</p>}
            {!ownerMismatch && createError && <p className="task-note task-error" role="alert">{createError}</p>}
          </form>
        </section>
        <section aria-labelledby="task-list-title">
          <h4 id="task-list-title">予約一覧</h4>
          {!ownerMismatch && listError && <div className="task-list-error"><p className="task-note" role="alert">予約一覧を更新できませんでした。</p><button type="button" className="btn btn-ghost" onClick={() => setRefresh((value) => value + 1)}>再読み込み</button></div>}
          {!ownerMismatch && !listError && tasks === null && <p className="task-note" role="status">読み込み中…</p>}
          {tasks?.length === 0 && <p className="task-note">予約はありません。</p>}
          {tasks && tasks.length > 0 && <ul className="task-list">
            {[...tasks].sort((a, b) => taskOrder(a) - taskOrder(b) ||
              (a.status === 'pending' && b.status === 'pending' ? a.executeAt - b.executeAt : b.createdAt - a.createdAt))
              .map((task) => {
                const chat = chatsById.get(task.chatId);
                const phase = task.runStatus ? runText[task.runStatus] ?? null : null;
                return <li key={task.id} className="task-row">
                  <div className="task-row-head">
                    <time dateTime={new Date(task.executeAt).toISOString()}>{dates.format(task.executeAt)}</time>
                    <span className={`task-state task-state--${task.status}`}>{task.status === 'admitted' && phase ? phase : statusText[task.status]}</span>
                  </div>
                  <p className="task-text">{task.text}</p>
                  <p className="task-note">{chat?.title ?? '利用できないチャット'}</p>
                  {task.errorMessage && <p className="task-note task-error">{task.errorMessage}</p>}
                  {actionError?.id === task.id && <p className="task-note task-error" role="alert">{actionError.message}</p>}
                  <div className="task-row-actions">
                    {chat && <button className="btn btn-ghost" type="button" onClick={() => onOpenChat(chat.id)}>チャットを開く</button>}
                    {chat && task.text && !task.runId && task.status !== 'pending' && task.status !== 'admitted' && (
                      <button className="btn btn-ghost" type="button" disabled={busy !== null} onClick={() => {
                        if (attempt.current || text.trim() || localTime) {
                          setActionError({ id: task.id, message: '先に入力中の予約を確認してください。' });
                          return;
                        }
                        setActionError(null);
                        edited();
                        setChatId(chat.id);
                        setLocalTime('');
                        setText(task.text);
                        document.getElementById('task-execute-at')?.focus();
                      }}>予約し直す</button>
                    )}
                    {task.status === 'pending' && <button className="btn btn-ghost" type="button" disabled={busy !== null} onClick={() => void cancel(task.id)}>{busy === task.id ? '取り消し中…' : '予約を取り消す'}</button>}
                  </div>
                </li>;
              })}
          </ul>}
        </section>
      </div>
    </ModalDialog>
  );
}
