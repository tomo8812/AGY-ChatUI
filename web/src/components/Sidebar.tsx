import * as V87ChatKit from '../v87/chat.jsx';
import {sortPinned as sortProjectMembers} from '../utils/sidebarPins';
import { sidebarRowFocusEvents, SidebarRowTools, useSidebarPinnedIds, togglePinned, setPinned, partitionSidebarChats, orderSidebarProjects } from './SidebarRowTools';
import './sidebar-row-tools.css';
import { ShellButton } from './mobile/MobileShell';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api } from '../api/client';
import { Avatar, Row as ListItem } from '../v87/chat.jsx';
import { DialogSheet } from './ModalDialog';
import { useMobileLayout } from './mobile/MobileKonsta';
import { useSidebarSwipe } from '../hooks/useSidebarSwipe';
import { MobileSidebarActions, MobileSidebarRow, type RowTarget } from './mobile/MobileSidebarActions';
import { deleteProjectWithConfirmation } from './projectDeletion';
import './sidebar-history-search.css';
import './sidebar-header.css';
import type { AgyProfile, ChatRecord, ProjectRecord, WebUser } from '../types';
import {
  CloseIcon,
  ComposeIcon,
  FolderIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  ShieldIcon,
  SidebarPanelIcon,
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
  const mobile = useMobileLayout();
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
    <DialogSheet className="history-search-content" mobileClassName="agy-history-sheet">
      <div className="history-search-heading">
        <h2 id={id}>チャット履歴を検索</h2>
        <ShellButton type="button" className="btn btn-ghost btn-xs history-search-close" aria-label="検索を閉じる" onClick={close}>閉じる</ShellButton>
      </div>
      <div className="history-search-field">
        <SearchIcon size={17}/>
        <V87ChatKit.Field ref={inputRef} type="text" role="searchbox" inputMode="search" enterKeyHint="search"
          aria-label="タイトルやメッセージを検索" placeholder="タイトルやメッセージを検索"
          value={query.text} maxLength={200} onChange={event => change(event.target.value)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={event => { change(event.currentTarget.value); setComposing(false); }}/>
        {query.text && <ShellButton type="button" className="history-search-icon" aria-label="検索をクリア"
          onClick={() => { change(''); inputRef.current?.focus(); }}><CloseIcon size={15}/></ShellButton>}
      </div>
      <div className="history-search-results">
        {failed ?
          <V87ChatKit.EmptyMessage className="history-search-message" role="alert">
            <span>検索できませんでした。</span>
            <ShellButton mobileVariant="secondary" type="button" className="btn btn-secondary btn-xs"
              onClick={() => { inputRef.current?.focus(); setQuery(value => ({ ...value, revision: value.revision + 1 })); }}>再試行</ShellButton>
          </V87ChatKit.EmptyMessage> : <p className="history-search-message" role="status">
            {!term ? (items.length ? '最近のチャット' : '履歴はまだありません') :
              loading ? '検索中…' :
              composing ? '' :
              items.length ? `${items.length}件` : '一致するチャットがありません'}
          </p>}
        {items.length > 0 && <ul className="history-search-list">
          {items.map(item => {
            const title = <span className="history-search-result-title" title={item.title}>{historyMatch(item.title, term)}</span>;
            const snippet = term && item.searchSnippet ? <span className="history-search-snippet">{historyMatch(item.searchSnippet, term)}</span> : null;
            const date = <time dateTime={new Date(item.lastMessageAt).toISOString()}>{latestHistory.format(item.lastMessageAt)}</time>;
            const action = { type: 'button' as const, 'data-history-result': true, 'aria-current': item.id === activeChatId ? 'page' as const : undefined, onClick: () => choose(item.id) };
            return mobile
              ? <ListItem key={item.id} link chevron={false} linkComponent="button" linkProps={action}
                  contentClassName="history-search-result" innerClassName="agy-settings-list-inner" titleWrapClassName="agy-settings-list-title"
                  title={title} text={snippet} after={date} />
              : <li key={item.id}><V87ChatKit.Action {...action} className="history-search-result">
                  <span className="history-search-result-content">{title}{snippet}</span>{date}
                </V87ChatKit.Action></li>;
          })}
        </ul>}
      </div>
    </DialogSheet>
  </dialog>;
}

interface SidebarProps {
  openMobile: boolean;
  user: WebUser;
  agyProfile: AgyProfile | null;
  chats: ChatRecord[];
  projects: ProjectRecord[];
  activeChatId: string | null;
  onOpenMobile: () => void;
  swipeScope: string;
  onCloseMobile: () => void;
  onShowProjectHome: (project: ProjectRecord) => void;
  onNewChat: (projectId?: string | null) => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onDeleteChat: (chatId: string) => Promise<void>;
  onProjectDeleted: (id: string, ownerId: string) => void;
  onOpenProjectModal: (project: ProjectRecord | null) => void;
  onOpenSettings: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  openMobile,
  user,
  agyProfile,
  chats,
  projects,
  activeChatId,
  onOpenMobile,
  swipeScope,
  onCloseMobile,
  onShowProjectHome,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onDeleteChat,
  onProjectDeleted,
  onOpenProjectModal,
  onOpenSettings,
}) => {
  const [expanded, setExpanded] = useState<{owner: string; ids: Set<string>}>(() => ({owner: user.id, ids: new Set()}));
  const expandedProjects = expanded.owner === user.id ? expanded.ids : new Set<string>();
  const projectGroupId = (id: string) => 'sidebar-project-chats-' + id;
  const toggleProject = (id: string) => setExpanded(previous => {
    const ids = new Set(previous.owner === user.id ? previous.ids : []);
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    return {owner: user.id, ids};
  });
  const projectMembers = useMemo(() => {
    const groups = new Map<string, ChatRecord[]>();
    for (const chat of [...chats].sort((a,b) => b.lastMessageAt-a.lastMessageAt || b.createdAt-a.createdAt)) {
      if (chat.userId !== user.id || !chat.projectId) continue;
      const members = groups.get(chat.projectId) ?? [];
      members.push(chat); groups.set(chat.projectId,members);
    }
    return groups;
  }, [chats,user.id]);
  const openProjectHome = (project: ProjectRecord) => {
    if (project.userId !== user.id) return;
    onShowProjectHome(project); onCloseMobile();
  };
  const renderProjectGroup = (project: ProjectRecord, row: React.ReactNode) => {
    const open = expandedProjects.has(project.id);
    const members = projectMembers.get(project.id) ?? [];
    return <div key={project.id} className="sidebar-project-group">{row}
      <div role="group" id={projectGroupId(project.id)} aria-label={project.name + 'のチャット'} className="sidebar-project-chats" hidden={!open}>
        {open && (members.length ? sortProjectMembers(members, user.id, 'chat').map(chat => renderChat(chat,true)) : <span className="sidebar-project-empty">チャットはありません</span>)}
      </div>
    </div>;
  };
  const [searchOpen, setSearchOpen] = useState(false);
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const editInProject = useRef(false);
  const editOrder = useRef<Map<string, { rank: number; lastMessageAt: number }> | null>(null);

  const pinnedChatIds = useSidebarPinnedIds(user.id,"chat");
  const pinnedProjectIds = useSidebarPinnedIds(user.id,"project");
  const projectById = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const { pinnedChats, recentChats, groupedChats } = useMemo(() => {
    const editing = editingChatId ? editOrder.current : null;
    // Keep the actual focused input in its original section while other
    // devices update recency. Re-sort as soon as rename ends.
    const rank = (id: string) => editing?.get(id)?.rank ?? Number.MAX_SAFE_INTEGER;
    const ordered = [...chats].sort((a, b) =>
      rank(a.id) - rank(b.id) || b.lastMessageAt - a.lastMessageAt || b.createdAt - a.createdAt
    );
    const {pinned,normal}=partitionSidebarChats(ordered,pinnedChatIds);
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

    for (const c of normal.slice(visibleRecentChatCount)) {
      const date = editing?.get(c.id)?.lastMessageAt ?? c.lastMessageAt;
      if (date >= startOfToday) today.push(c);
      else if (date >= startOf7Days) week.push(c);
      else older.push(c);
    }
    return {
      pinnedChats: pinned,
      recentChats: normal.slice(0, visibleRecentChatCount),
      groupedChats: [
        { label: '今日', items: today },
        { label: '過去7日', items: week },
        { label: 'それ以前', items: older },
      ].filter((g) => g.items.length > 0),
    };
  }, [chats, editingChatId, pinnedChatIds]);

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

  const mobile = useMobileLayout();
  const [desktopClosed, setDesktopClosed] = useState(false);
  const [backdropPresent,setBackdropPresent]=useState(openMobile);
  useLayoutEffect(()=>{
    if(openMobile){setBackdropPresent(true);return}
    if(!mobile||matchMedia('(prefers-reduced-motion: reduce)').matches){setBackdropPresent(false);return}
    const timeout=window.setTimeout(()=>setBackdropPresent(false),220);
    return ()=>window.clearTimeout(timeout);
  },[openMobile,mobile]);
  const closeTrigger = useRef<HTMLButtonElement>(null);
  const reopenTrigger = useRef<HTMLButtonElement>(null);
  const pendingPanelFocus = useRef(false);
  useLayoutEffect(() => {
    if (!pendingPanelFocus.current) return;
    pendingPanelFocus.current = false;
    (desktopClosed ? reopenTrigger.current : closeTrigger.current)?.focus({ preventScroll: true });
  }, [desktopClosed]);
  const toggleDesktop = () => {
    pendingPanelFocus.current = true;
    setDesktopClosed(closed => !closed);
  };
  const closeMobilePanel = useCallback(() => {
    onCloseMobile();
    requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLButtonElement>('.header-bar button[aria-controls="main-sidebar"]');
      if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
    });
  }, [onCloseMobile]);
  useSidebarSwipe(mobile, openMobile, swipeScope, onOpenMobile, closeMobilePanel);
  const closePanel = () => {
    if (!mobile) { toggleDesktop(); return; }
    closeMobilePanel();
  };
  const [target, setTarget] = useState<(RowTarget & {anchor: HTMLButtonElement; keyboard: boolean}) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = useRef<symbol | null>(null);
  const visibleTarget = (mobile ? openMobile : !desktopClosed) && target?.ownerId === user.id ? target : null;
  const chatTarget = visibleTarget?.kind === 'chat' ? chats.find(c => c.id === visibleTarget.id && c.userId === user.id) : undefined;
  const projectTarget = visibleTarget?.kind === 'project' ? projects.find(p => p.id === visibleTarget.id && p.userId === user.id) : undefined;
  useEffect(() => {
    setTarget(null); setBusy(false); setError(null); operation.current = null;
  }, [mobile, openMobile, user.id]);
  useEffect(() => {
    if (target && !chatTarget && !projectTarget) setTarget(null);
  }, [target, chatTarget, projectTarget]);
  const showActions = (row: RowTarget, anchor: HTMLButtonElement, keyboard: boolean) => {
    if ((mobile ? !openMobile : desktopClosed) || row.ownerId !== user.id) return;
    operation.current = null; setError(null); setBusy(false); setTarget({...row, anchor, keyboard});
  };
  const deleteTarget = async () => {
    if (operation.current || (!chatTarget && !projectTarget)) return;
    const token = Symbol();
    operation.current = token;
    try {
      if (chatTarget) {
        if (!window.confirm(`「${chatTarget.title}」を削除しますか？`)) return;
        setBusy(true); await onDeleteChat(chatTarget.id);
        setPinned(user.id,"chat",chatTarget.id,false);
      } else if (projectTarget) {
        if (!await deleteProjectWithConfirmation(projectTarget, () => setBusy(true))) return;
        setPinned(user.id,"project",projectTarget.id,false);
        onProjectDeleted(projectTarget.id, projectTarget.userId);
      }
      if (operation.current === token) {
        setTarget(null);
        window.requestAnimationFrame(() => closeTrigger.current?.focus({ preventScroll: true }));
      }
    } catch (err) {
      if (operation.current === token) setError(err instanceof ApiError ? err.message : '削除に失敗しました。');
    } finally {
      if (operation.current === token) { operation.current = null; setBusy(false); }
    }
  };
  const renderChat = (chat: ChatRecord, inProject: boolean | number = false) => {
    const editingHere=editingChatId===chat.id && (inProject===true)===editInProject.current;
    const isActive = chat.id === activeChatId;
    const runStatus = chat.activeRun?.status;
    const proj = chat.projectId ? projectById.get(chat.projectId) : null;

    if (mobile && !editingHere) return <MobileSidebarRow key={chat.id} enabled={openMobile}
      target={{ kind: 'chat', id: chat.id, ownerId: chat.userId }} name={chat.title}
      className={`chat-item ${isActive ? 'active' : ''}`} mainClass="chat-item-main" active={isActive}
      media={runStatus === 'running' || runStatus === 'queued' ? <span className="pulse-dot" title="実行中"/> :
        runStatus === 'awaiting_permission' ? <ShieldIcon size={13} className="warn-icon"/> : undefined}
      subtitle={proj && <span className="chat-item-proj truncate"><FolderIcon size={11}/> {proj.name}</span>}
      editMode={false} onOpen={showActions} onSelect={() => { onSelectChat(chat.id); onCloseMobile(); }}/>;
    return (
      <div
        key={chat.id}
        {...sidebarRowFocusEvents}
        className={`chat-item ${isActive ? 'active' : ''}`}
      >
        {editingHere ? (
          <V87ChatKit.Field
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
            <V87ChatKit.Action
              type="button"
              className="chat-item-main"
              aria-current={isActive ? 'page' : undefined}
              onClick={() => {
                onSelectChat(chat.id);
                onCloseMobile();
              }}
            >
              {runStatus === 'running' || runStatus === 'queued' ? (
                <span className="pulse-dot" title="実行中" />
              ) : runStatus === 'awaiting_permission' ? (
                <ShieldIcon size={13} className="warn-icon" />
              ) : null}
              <div className="chat-item-texts">
                <div className="chat-item-title truncate" title={chat.title}>{chat.title}</div>
                {proj && (
                  <div className="chat-item-proj truncate">
                    <FolderIcon size={11} /> {proj.name}
                  </div>
                )}
              </div>
            </V87ChatKit.Action>
            <SidebarRowTools activeAnchor={visibleTarget?.anchor} kind="chat" name={chat.title} pinned={pinnedChatIds.includes(chat.id)}
              onPin={() => togglePinned(user.id,'chat',chat.id)}
              onMore={(anchor,keyboard)=>showActions({kind:'chat',id:chat.id,ownerId:chat.userId},anchor,keyboard)}/>
          </>
        )}
      </div>
    );
  };

  return (
    <>
      {mobile && (openMobile||backdropPresent) && <div className="sidebar-backdrop" data-open={openMobile} aria-hidden="true" onClick={closePanel} />}
      {!mobile && desktopClosed && <div className="sidebar-reopen-rail">
        <ShellButton ref={reopenTrigger} type="button" className="circle-icon-btn sidebar-desktop-reopen"
          onClick={toggleDesktop} aria-controls="main-sidebar" aria-expanded={false}
          aria-label="サイドバーを開く" title="サイドバーを開く"><SidebarPanelIcon size={19}/></ShellButton>
      </div>}
      <aside id="main-sidebar" inert={mobile && !openMobile} hidden={!mobile && desktopClosed} className={`sidebar ${mobile && openMobile ? 'open' : ''}`}>
        <div className="sidebar-top">
          <ShellButton type="button" className="circle-icon-btn sidebar-history-trigger" aria-label="履歴を検索"
            title="履歴を検索" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" onClick={event => {
              event.currentTarget.focus({ preventScroll: true });
              setSearchOpen(true);
            }}><SearchIcon size={19}/></ShellButton>
          <ShellButton ref={closeTrigger} type="button" className="circle-icon-btn sidebar-close-trigger" onClick={closePanel}
            aria-label="サイドバーを閉じる" aria-controls="main-sidebar" aria-expanded={!mobile || openMobile}
            title="サイドバーを閉じる"><SidebarPanelIcon size={19}/></ShellButton>
        </div>

        <div className="sidebar-scroll">
          {pinnedChats.length > 0 && <section className="sidebar-section chat-group sidebar-pinned-chats" aria-label="ピン止め">
            <h2 className="chat-group-label">ピン止め</h2>{pinnedChats.map(renderChat)}</section>}
          {recentChats.length > 0 && (
            <section className="sidebar-section chat-group sidebar-recent-chats" aria-labelledby="sidebar-recent-label">
              <h2 id="sidebar-recent-label" className="chat-group-label">最近のチャット</h2>
              {recentChats.map(renderChat)}
            </section>
          )}
          <div className="sidebar-section">
            <div className="sidebar-section-head">
              <span>プロジェクト</span>
              <ShellButton
                type="button"
                className="icon-btn-sm"
                onClick={() => onOpenProjectModal(null)}
                aria-label="プロジェクトを作成"
                title="プロジェクトを作成"
              >
                <PlusIcon size={14} />
              </ShellButton>
            </div>
            {projects.length === 0 ? (
              <ShellButton
                type="button"
                className="sidebar-empty-action"
                onClick={() => onOpenProjectModal(null)}
              >
                <span className="sidebar-nav-left">
                  <PlusIcon size={14} />
                  <span>共有指示・資料をまとめる</span>
                </span>
              </ShellButton>
            ) : (
              <div className="project-pills">
                {orderSidebarProjects(projects,pinnedProjectIds).map((p) => renderProjectGroup(p,mobile ? <MobileSidebarRow key={p.id} enabled={openMobile}
                  target={{ kind: 'project', id: p.id, ownerId: p.userId }} name={p.name}
                  className="project-row" mainClass="project-row-main" media={<FolderIcon size={15}/>}
                  after={p.files.length > 0 ? <span className="count-tag">{p.files.length}</span> : undefined}
                  editMode={false} onOpen={showActions} expanded={expandedProjects.has(p.id)} controls={projectGroupId(p.id)} onSelect={()=>toggleProject(p.id)}/> : (
                  <div key={p.id} {...sidebarRowFocusEvents} className="project-row">
                    <V87ChatKit.Action
                      type="button"
                      className="project-row-main"
                      aria-expanded={expandedProjects.has(p.id)} aria-controls={projectGroupId(p.id)}
                      onClick={()=>toggleProject(p.id)}
                    >
                      <FolderIcon size={15} />
                      <span className="truncate">{p.name}</span>
                      {p.files.length > 0 && <span className="count-tag">{p.files.length}</span>}
                    </V87ChatKit.Action>
                    <SidebarRowTools activeAnchor={visibleTarget?.anchor} kind="project" name={p.name} pinned={pinnedProjectIds.includes(p.id)}
                      onPin={()=>togglePinned(user.id,'project',p.id)} onNew={()=>{onNewChat(p.id);onCloseMobile();}}
                      onMore={(anchor,keyboard)=>showActions({kind:'project',id:p.id,ownerId:p.userId},anchor,keyboard)}/>
                  </div>
                )))}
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
          <ShellButton
            type="button"
            className="sidebar-new-chat-pill"
            onClick={() => {
              onNewChat(null);
              onCloseMobile();
            }}
          >
            <ComposeIcon size={17} />
            <span>新規チャット</span>
          </ShellButton>

          <ShellButton
            type="button"
            className="sidebar-avatar-btn"
            onClick={onOpenSettings}
            aria-label="設定を開く"
            title={`設定：${user.displayName}${agyProfile?.accountLabel ? `（${agyProfile.accountLabel}）` : ''}`}
          >
            <Avatar size={28} name={user.displayName || '?'} />
            <span
              className={`avatar-status-badge ${agyProfile?.authStatus === 'authenticated' ? 'ok' : 'warn'}`}
              aria-hidden="true"
            />
          </ShellButton>
        </div>
      </aside>
      {visibleTarget && (chatTarget || projectTarget) && <MobileSidebarActions
        anchor={visibleTarget.anchor} keyboard={visibleTarget.keyboard} project={Boolean(projectTarget)}
        name={chatTarget?.title ?? projectTarget!.name} busy={busy} error={error}
        pinned={(projectTarget ? pinnedProjectIds : pinnedChatIds).includes(visibleTarget.id)}
        onPin={()=>{togglePinned(user.id,visibleTarget.kind,visibleTarget.id);setTarget(null);}}
        onProjectHome={projectTarget ? ()=>{setTarget(null);openProjectHome(projectTarget);} : undefined}
        primaryLabel={chatTarget ? '名前を変更' : 'プロジェクト設定'}
        onClose={() => setTarget(null)} onDelete={() => { void deleteTarget(); }}
        onPrimary={() => {
          setTarget(null);
          if (chatTarget) {
            editInProject.current=Boolean(visibleTarget.anchor.closest('.sidebar-project-chats'));
            beginRename(chatTarget);
          }
          else if (projectTarget) onOpenProjectModal(projectTarget);
        }}/>}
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
