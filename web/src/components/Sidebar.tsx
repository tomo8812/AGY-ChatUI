import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api/client';
import './sidebar-history-search.css';
import type { AgyProfile, ChatRecord, ProjectRecord, WebUser } from '../types';
import {
  CloseIcon,
  ComposeIcon,
  FolderIcon,
  PencilIcon,
  PlugIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  SidebarPanelIcon,
  SparklesIcon,
  TrashIcon,
} from './Icons';

type HistoryResult = { revision: number; matches: ChatRecord[] } | { revision: number; failed: true };
const latestHistory = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' });
const searchDelayMs = 180;
// Keep the frequent path first without putting the entire archive ahead of Projects.
const visibleRecentChatCount = 4;

function historyMatch(text: string, term: string) {
  if (!term) return text;
  const match = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(text);
  if (!match) return text;
  const end = match.index + match[0].length;
  return <>{text.slice(0, match.index)}<mark>{text.slice(match.index, end)}</mark>{text.slice(end)}</>;
}

function HistorySearchDialog({ chats, activeChatId, onClose, onSelect }: {
  chats: ChatRecord[];
  activeChatId: string | null;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState({ text: '', revision: 0 });
  const [composing, setComposing] = useState(false);
  const [response, setResponse] = useState<HistoryResult | null>(null);
  const term = query.text.trim();
  const revision = query.revision;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    inputRef.current?.focus({ preventScroll: true });
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  useEffect(() => {
    if (!term || composing) return;
    const request = new AbortController();
    const delay = window.setTimeout(async () => {
      try {
        const { chats: matches } = await api.listChats({ search: term }, request.signal);
        if (!request.signal.aborted) setResponse({ revision, matches });
      } catch {
        if (!request.signal.aborted) setResponse({ revision, failed: true });
      }
    }, searchDelayMs);
    return () => {
      window.clearTimeout(delay);
      request.abort();
    };
  }, [term, revision, composing]);

  const outcome = !composing && response?.revision === revision ? response : null;
  const items = term ? (outcome && 'matches' in outcome ? outcome.matches : []) : chats.slice(0, 12);
  const loading = Boolean(term && !composing && !outcome);
  const failed = Boolean(term && outcome && 'failed' in outcome);
  const change = (text: string) => setQuery(previous => ({
    text,
    revision: previous.revision + Number(text.trim() !== previous.text.trim()),
  }));
  const close = () => {
    dialogRef.current?.close();
    onClose();
  };
  const choose = (chatId: string) => {
    dialogRef.current?.close();
    onSelect(chatId);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      // Don't let the dialog interpret IME Escape as a request to close.
      if (event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const fromInput = event.target === inputRef.current;
    if (fromInput && term && event.key === 'Enter' && items.length) {
      event.preventDefault();
      choose(items[0].id);
      return;
    }
    if (!items.length || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-history-result]'));
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (!fromInput && current < 0) return;
    event.preventDefault();
    if (event.key === 'ArrowUp' && current === 0) {
      inputRef.current?.focus();
      return;
    }
    const next = fromInput ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1) :
      Math.min(current + (event.key === 'ArrowDown' ? 1 : -1), buttons.length - 1);
    buttons[next]?.focus();
  };

  return <dialog ref={dialogRef} className="history-search-dialog" aria-labelledby={id} onKeyDown={onKeyDown}
    onCancel={event => { event.preventDefault(); if (!composing) close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="history-search-content">
      <div className="history-search-heading">
        <h2 id={id}>チャット履歴を検索</h2>
        <button type="button" className="btn btn-ghost btn-xs history-search-close" aria-label="検索を閉じる" onClick={close}>閉じる</button>
      </div>
      <div className="history-search-field">
        <SearchIcon size={17}/>
        <input ref={inputRef} type="text" role="searchbox" inputMode="search" enterKeyHint="search"
          aria-label="タイトルやメッセージを検索" placeholder="タイトルやメッセージを検索"
          value={query.text} maxLength={200} onChange={event => change(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={event => { change(event.currentTarget.value); setComposing(false); }}/>
        {query.text && <button type="button" className="history-search-icon" aria-label="検索をクリア"
          onClick={() => { change(''); inputRef.current?.focus(); }}><CloseIcon size={15}/></button>}
      </div>
      <div className="history-search-results">
        {failed ?
          <div className="history-search-message" role="alert">
            <span>検索できませんでした。</span>
            <button type="button" className="btn btn-secondary btn-xs"
              onClick={() => { inputRef.current?.focus(); setQuery(value => ({ ...value, revision: value.revision + 1 })); }}>再試行</button>
          </div> : <p className="history-search-message" role="status">
            {!term ? (items.length ? '最近のチャット' : '履歴はまだありません') :
              loading ? '検索中…' :
              composing ? '' :
              items.length ? `${items.length}件` : '一致するチャットがありません'}
          </p>}
        {items.length > 0 && <ul className="history-search-list">
          {items.map(item => <li key={item.id}>
            <button type="button" data-history-result aria-current={item.id === activeChatId ? 'page' : undefined}
              className="history-search-result" onClick={() => choose(item.id)}>
              <span className="history-search-result-content">
                <span className="history-search-result-title">{historyMatch(item.title, term)}</span>
                {term && item.searchSnippet && <span className="history-search-snippet">{historyMatch(item.searchSnippet, term)}</span>}
              </span>
              <time dateTime={new Date(item.lastMessageAt).toISOString()}>{latestHistory.format(item.lastMessageAt)}</time>
            </button>
          </li>)}
        </ul>}
      </div>
    </div>
  </dialog>;
}

interface SidebarProps {
  openMobile: boolean;
  user: WebUser;
  agyProfile: AgyProfile | null;
  chats: ChatRecord[];
  projects: ProjectRecord[];
  activeChatId: string | null;
  skillCount?: number;
  onCloseMobile: () => void;
  onNewChat: (projectId?: string | null) => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onDeleteChat: (chatId: string) => void;
  onOpenProjectModal: (project: ProjectRecord | null) => void;
  onOpenSkills: () => void;
  onOpenMcp?: () => void;
  onOpenSettings: () => void;
  onOpenTasks: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  openMobile,
  user,
  agyProfile,
  chats,
  projects,
  activeChatId,
  skillCount = 0,
  onCloseMobile,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onOpenProjectModal,
  onOpenSkills,
  onOpenMcp,
  onOpenSettings,
  onOpenTasks,
}) => {
  const [searchOpen, setSearchOpen] = useState(false);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const editOrder = useRef<Map<string, { rank: number; lastMessageAt: number }> | null>(null);

  const projectById = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const { recentChats, groupedChats } = useMemo(() => {
    const editing = editingChatId ? editOrder.current : null;
    // Keep the actual focused input in its original section while other
    // devices update recency. Re-sort as soon as rename ends.
    const rank = (id: string) => editing?.get(id)?.rank ?? Number.MAX_SAFE_INTEGER;
    const ordered = [...chats].sort((a, b) =>
      rank(a.id) - rank(b.id) || b.lastMessageAt - a.lastMessageAt || b.createdAt - a.createdAt
    );
    const nowDate = new Date();
    const startOfToday = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate()
    ).getTime();
    const dayMs = 24 * 60 * 60 * 1000;
    const startOf7Days = startOfToday - 6 * dayMs;
    const today: ChatRecord[] = [];
    const week: ChatRecord[] = [];
    const older: ChatRecord[] = [];

    for (const c of ordered.slice(visibleRecentChatCount)) {
      const date = editing?.get(c.id)?.lastMessageAt ?? c.lastMessageAt;
      if (date >= startOfToday) today.push(c);
      else if (date >= startOf7Days) week.push(c);
      else older.push(c);
    }
    return {
      recentChats: ordered.slice(0, visibleRecentChatCount),
      groupedChats: [
        { label: '今日', items: today },
        { label: '過去7日', items: week },
        { label: 'それ以前', items: older },
      ].filter((g) => g.items.length > 0),
    };
  }, [chats, editingChatId]);

  const beginRename = (chat: ChatRecord) => {
    const ordered = [...chats].sort((a, b) => b.lastMessageAt - a.lastMessageAt || b.createdAt - a.createdAt);
    editOrder.current = new Map(ordered.map((item, rank) => [item.id, { rank, lastMessageAt: item.lastMessageAt }]));
    setEditingChatId(chat.id);
    setEditTitle(chat.title);
  };

  const commitRename = (chatId: string) => {
    const clean = editTitle.trim();
    setEditingChatId(null);
    if (clean) onRenameChat(chatId, clean);
  };

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      const otherDialog = document.querySelector('dialog[open]:not(.history-search-dialog), [role="dialog"][aria-modal="true"]:not(.history-search-dialog)');
      if (otherDialog) return;
      event.preventDefault();
      if (searchOpen) document.querySelector<HTMLInputElement>('.history-search-dialog input')?.focus();
      else setSearchOpen(true);
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [searchOpen]);

  const renderChat = (chat: ChatRecord) => {
    const isActive = chat.id === activeChatId;
    const runStatus = chat.activeRun?.status;
    const proj = chat.projectId ? projectById.get(chat.projectId) : null;

    return (
      <div
        key={chat.id}
        className={`chat-item ${isActive ? 'active' : ''}`}
      >
        {editingChatId === chat.id ? (
          <input
            type="text"
            className="chat-rename-input"
            aria-label="新しいチャット名"
            value={editTitle}
            autoFocus
            onChange={(e) => setEditTitle(e.target.value)}
            onBlur={() => commitRename(chat.id)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') commitRename(chat.id);
              if (e.key === 'Escape') setEditingChatId(null);
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className="chat-item-main"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => {
                onSelectChat(chat.id);
                onCloseMobile();
              }}
              onDoubleClick={() => beginRename(chat)}
            >
              {runStatus === 'running' || runStatus === 'queued' ? (
                <span className="pulse-dot" title="実行中" />
              ) : runStatus === 'awaiting_permission' ? (
                <ShieldIcon size={13} className="warn-icon" />
              ) : null}
              <div className="chat-item-texts">
                <div className="chat-item-title truncate">{chat.title}</div>
                {proj && (
                  <div className="chat-item-proj truncate">
                    <FolderIcon size={11} /> {proj.name}
                  </div>
                )}
              </div>
            </button>
            <div className="chat-item-actions">
              <button
                type="button"
                className="icon-btn-sm"
                aria-label={`「${chat.title}」の名前を変更`}
                title="名前を変更"
                onClick={(e) => {
                  e.stopPropagation();
                  beginRename(chat);
                }}
              >
                <PencilIcon size={14} />
              </button>
              <button
                type="button"
                className="icon-btn-sm danger"
                aria-label={`「${chat.title}」を削除`}
                title="削除"
                onClick={(e) => {
                  e.stopPropagation();
                  if (window.confirm(`「${chat.title}」を削除しますか？`)) {
                    onDeleteChat(chat.id);
                  }
                }}
              >
                <TrashIcon size={13} />
              </button>
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <>
      {openMobile && <div className="sidebar-backdrop" onClick={onCloseMobile} />}
      <aside id="main-sidebar" className={`sidebar ${openMobile ? 'open' : ''}`}>
        <div className="sidebar-top">
          <div className="sidebar-brand">
            <span className="brand-title">Antigravity</span>
          </div>
          <div className="row-actions">
            {openMobile && (
              <button
                type="button"
                className="circle-icon-btn mobile-only"
                onClick={onCloseMobile}
                aria-label="サイドバーを閉じる"
                aria-controls="main-sidebar"
                title="サイドバーを閉じる"
              >
                <SidebarPanelIcon size={19} />
              </button>
            )}
          </div>
        </div>

        <button type="button" className="sidebar-nav-btn sidebar-history-trigger" aria-haspopup="dialog"
          aria-keyshortcuts="Control+K Meta+K" onClick={event => {
            event.currentTarget.focus({ preventScroll: true });
            setSearchOpen(true);
          }}>
          <span className="sidebar-nav-left"><SearchIcon size={16}/><span>履歴を検索</span></span>
        </button>

        <button type="button" className="sidebar-nav-btn" aria-haspopup="dialog" onClick={onOpenTasks}>
          <span className="sidebar-nav-left">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5h3.5"/>
            </svg>
            <span>タスク</span>
          </span>
        </button>

        <div className="sidebar-scroll">
          {recentChats.length > 0 && (
            <section className="sidebar-section chat-group sidebar-recent-chats" aria-labelledby="sidebar-recent-label">
              <h2 id="sidebar-recent-label" className="chat-group-label">最近のチャット</h2>
              {recentChats.map(renderChat)}
            </section>
          )}
          <div className="sidebar-section">
            <button
              type="button"
              className="sidebar-nav-btn"
              onClick={() => {
                onOpenSkills();
                onCloseMobile();
              }}
            >
              <span className="sidebar-nav-left">
                <SparklesIcon size={15} />
                <span>スキル管理</span>
              </span>
              {skillCount > 0 && <span className="count-tag">{skillCount}</span>}
            </button>
            {user.role === 'admin' && onOpenMcp && (
              <button
                type="button"
                className="sidebar-nav-btn"
                style={{ marginTop: 4 }}
                onClick={() => {
                  onOpenMcp();
                  onCloseMobile();
                }}
              >
                <span className="sidebar-nav-left">
                  <PlugIcon size={15} />
                  <span>MCP 管理（管理者）</span>
                </span>
              </button>
            )}
          </div>

          <div className="sidebar-section">
            <div className="sidebar-section-head">
              <span>プロジェクト</span>
              <button
                type="button"
                className="icon-btn-sm"
                onClick={() => onOpenProjectModal(null)}
                aria-label="プロジェクトを作成"
                title="プロジェクトを作成"
              >
                <PlusIcon size={14} />
              </button>
            </div>
            {projects.length === 0 ? (
              <button
                type="button"
                className="sidebar-empty-action"
                onClick={() => onOpenProjectModal(null)}
              >
                <span className="sidebar-nav-left">
                  <PlusIcon size={14} />
                  <span>共有指示・資料をまとめる</span>
                </span>
              </button>
            ) : (
              <div className="project-pills">
                {projects.map((p) => (
                  <div key={p.id} className="project-row">
                    <button
                      type="button"
                      className="project-row-main"
                      onClick={() => {
                        onNewChat(p.id);
                        onCloseMobile();
                      }}
                      title={`"${p.name}" で新規チャットを開始`}
                    >
                      <FolderIcon size={15} />
                      <span className="truncate">{p.name}</span>
                      {p.files.length > 0 && <span className="count-tag">{p.files.length}</span>}
                    </button>
                    <button
                      type="button"
                      className="icon-btn-sm"
                      onClick={() => onOpenProjectModal(p)}
                      title="プロジェクト設定・資料編集"
                    >
                      <SettingsIcon size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="sidebar-section">
            {chats.length === 0 ? (
              <div className="muted-xs" style={{ padding: '8px 10px' }}>
                履歴はまだありません
              </div>
            ) : (
              groupedChats.map((group) => (
                <div key={group.label} className="chat-group">
                  <div className="chat-group-label">{group.label}</div>
                  {group.items.map(renderChat)}
                </div>
              ))
            )}
          </div>
        </div>

        <div className="sidebar-footer">
          <button
            type="button"
            className="sidebar-new-chat-pill"
            onClick={() => {
              onNewChat(null);
              onCloseMobile();
            }}
          >
            <ComposeIcon size={17} />
            <span>新規チャット</span>
          </button>

          <button
            type="button"
            className="sidebar-avatar-btn"
            onClick={onOpenSettings}
            aria-label="設定を開く"
            title={`設定：${user.displayName}${agyProfile?.accountLabel ? `（${agyProfile.accountLabel}）` : ''}`}
          >
            <SettingsIcon size={17} />
            <span
              className={`avatar-status-badge ${agyProfile?.authStatus === 'authenticated' ? 'ok' : 'warn'}`}
              aria-hidden="true"
            />
          </button>
        </div>
      </aside>
      {searchOpen && <HistorySearchDialog key={user.id} chats={chats} activeChatId={activeChatId}
        onClose={() => setSearchOpen(false)} onSelect={chatId => {
          setSearchOpen(false);
          onSelectChat(chatId);
          onCloseMobile();
          if (openMobile) window.requestAnimationFrame(() => {
            document.querySelector<HTMLButtonElement>('.header-bar [aria-controls="main-sidebar"]')?.focus({ preventScroll: true });
          });
        }}/> }
    </>
  );
});
