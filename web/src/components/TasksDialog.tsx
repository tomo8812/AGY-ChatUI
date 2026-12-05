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

interface Props {
  open: boolean;
  chats: ChatRecord[];
  activeChatId: string | null;
  onClose: () => void;
  onOpenChat: (id: string) => void;
}

export function TasksDialog({ open, chats, activeChatId, onClose, onOpenChat }: Props) {
  const [tasks, setTasks] = useState<TaskWake[] | null>(null);
  const [listError, setListError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [chatId, setChatId] = useState('');
  const [localTime, setLocalTime] = useState('');
  const [text, setText] = useState('');
  const [createError, setCreateError] = useState('');
  const [actionError, setActionError] = useState<{ id: string; message: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef(false);
  const revision = useRef(0);
  const attempt = useRef<CreateTaskWake | null>(null);
  const chatsById = new Map(chats.map((chat) => [chat.id, chat]));
  // An unsaved conversation has no stable target. Never pick a different
  // conversation just because it is newest in the account.
  const selectedChatId = chatId || (activeChatId && chatsById.has(activeChatId) ? activeChatId : '');

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      const started = ++revision.current;
      try {
        const result = await api.listTaskWakes(controller.signal);
        if (started !== revision.current || controller.signal.aborted) return;
        setTasks(result.tasks);
        setListError(false);
      } catch {
        if (started === revision.current && !controller.signal.aborted) setListError(true);
      } finally {
        inFlight = false;
      }
    };
    void load();
    const timer = window.setInterval(() => { if (!document.hidden && !busyRef.current) void load(); }, 5_000);
    const focus = () => { if (!busyRef.current) void load(); };
    window.addEventListener('focus', focus);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', focus);
    };
  }, [open, refresh]);

  function replace(task: TaskWake) {
    revision.current += 1;
    setTasks((previous) => previous ? [task, ...previous.filter((item) => item.id !== task.id)] : null);
    setRefresh((value) => value + 1);
  }

  function edited() {
    attempt.current = null;
    setCreateError('');
  }
  function editedDetails() {
    edited();
    // Once a form has a draft, subsequent chat navigation must not retarget it.
    if (!chatId && selectedChatId) setChatId(selectedChatId);
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || !chatsById.has(selectedChatId)) return;
    const executeAt = new Date(localTime).getTime();
    const prompt = text.trim();
    const previous = attempt.current;
    const same = previous && previous.chatId === selectedChatId && previous.executeAt === executeAt && previous.text === prompt;
    if (!prompt || !Number.isFinite(executeAt) || (!same && executeAt <= Date.now())) {
      setCreateError(!prompt ? '依頼内容を入力してください。' : 'これからの日時を選んでください。');
      return;
    }
    const request = same ? previous : { clientTaskId: makeId(), chatId: selectedChatId, executeAt, text: prompt };
    attempt.current = request;
    setChatId(selectedChatId);
    busyRef.current = true;
    setBusy('create');
    setCreateError('');
    try {
      const { task } = await api.createTaskWake(request);
      replace(task);
      attempt.current = null;
      setChatId('');
      setText('');
      setLocalTime('');
    } catch (error) {
      setCreateError(error instanceof ApiError && error.status >= 400 && error.status < 500
        ? error.message
        : '予約結果が不明です。一覧を確認するか、内容を変えずに再試行してください。');
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  }

  async function cancel(id: string) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(id);
    setActionError(null);
    try {
      const { task } = await api.cancelTaskWake(id);
      replace(task);
    } catch (error) {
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
        <section aria-labelledby="task-new-title">
          <h4 id="task-new-title">新しい予約</h4>
          <form className="task-form" onSubmit={create}>
            <fieldset className="task-controls" disabled={busy !== null || !chats.length} aria-label="予約の設定">
              <label>対象チャット
                <select value={selectedChatId} onChange={(event) => { edited(); setChatId(event.target.value); }} required>
                  {!selectedChatId && <option value="">チャットを選ぶ</option>}
                  {chatId && !chatsById.has(chatId) && <option value={chatId} disabled>利用できないチャット</option>}
                  {chats.map((chat) => <option value={chat.id} key={chat.id}>{chat.title}</option>)}
                </select>
              </label>
              <label>実行日時（端末時刻）
                <input id="task-execute-at" type="datetime-local" value={localTime} onChange={(event) => { editedDetails(); setLocalTime(event.target.value); }} required />
              </label>
              <label className="task-prompt">依頼内容
                <textarea value={text} rows={3} onChange={(event) => { editedDetails(); setText(event.target.value); }} required />
              </label>
              <button type="submit" className="btn btn-primary task-submit" disabled={!chatsById.has(selectedChatId)}>{busy === 'create' ? '予約中…' : '予約する'}</button>
            </fieldset>
            {!chats.length && <p className="task-note">予約には、履歴に保存されたチャットが必要です。</p>}
            {createError && <p className="task-note task-error" role="alert">{createError}</p>}
          </form>
        </section>
        <section aria-labelledby="task-list-title">
          <h4 id="task-list-title">予約一覧</h4>
          {listError && <div className="task-list-error"><p className="task-note" role="alert">予約一覧を更新できませんでした。</p><button type="button" className="btn btn-ghost" onClick={() => setRefresh((value) => value + 1)}>再読み込み</button></div>}
          {!listError && tasks === null && <p className="task-note" role="status">読み込み中…</p>}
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
