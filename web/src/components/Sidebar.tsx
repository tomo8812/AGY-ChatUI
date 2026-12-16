import { ProjectBadge } from './ProjectBadge';
import { BatchArchivePanel } from './BatchArchivePanel';
import './sidebar-pinned.css';
import { PinnedChatDialog } from './PinnedChatDialog';
import { useMobileDrawerFocus } from '../hooks/useMobileDrawerFocus';
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../api/client';
import { ModalDialog } from './ModalDialog';
import ActiveChatList, { activeChatStatus } from './ActiveChatList';
import { confirmConversationDelete } from '../utils/confirmConversationDelete';
import { ArtifactLibraryDialog } from './ArtifactLibraryDialog';
import type { WsConnectionStatus } from '../api/ws';
import { sharedBetaBackend } from '../utils/channel';
import './sidebar-history-search.css';
import './sidebar-chat-actions.css';
import type { AgyProfile, ArtifactRecord, ChatRecord, ProjectRecord, WebUser } from '../types';
import {
  ArchiveGlyph,
  PushpinIcon,
  ChevronIcon,
  CloseIcon,
  ComposeIcon,
  FileIcon,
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
type HistoryOpenerSelection = {
  input: HTMLInputElement | HTMLTextAreaElement;
  value: string;
  start: number;
  end: number;
  direction: 'forward' | 'backward' | 'none';
};
const latestHistory = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric' });
const searchDelayMs = 180;
// Keep the frequent path first without putting the entire archive ahead of Projects.
const visibleRecentChatCount = 4;




function sidebarLayout() {
  const {layoutMode,deviceClass} = document.documentElement.dataset;
  return layoutMode === 'mobile' && deviceClass === 'mobile-touch';
}

function desktopSidebarLayout() {
  return document.documentElement.dataset.layoutMode === 'desktop';
}

function accountInitials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
  const letters = (text: string) => segmenter
    ? Array.from(segmenter.segment(text), ({ segment }) => segment)
    : Array.from(text);
  if (words.length > 1) return (letters(words[0])[0] + letters(words.at(-1)!)[0]).toLocaleUpperCase();
  return (letters(words[0] ?? '').slice(0, 2).join('') || '?').toUpperCase();
}

function historyShortcutLabel() {
  return /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
}

function observeSidebarLayout(notify: () => void) {
  const changes = new MutationObserver(notify);
  changes.observe(document.documentElement, {attributes:true,attributeFilter:['data-layout-mode','data-device-class']});
  return () => changes.disconnect();
}

function historyMatch(text: string, term: string) {
  if (!term) return text;
  const match = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu').exec(text);
  if (!match) return text;
  const end = match.index + match[0].length;
  return <>{text.slice(0, match.index)}<mark>{text.slice(match.index, end)}</mark>{text.slice(end)}</>;
}

function HistorySearchResult({ item, term, activeChatId, choose, onFocusedDetach }: {
  item: ChatRecord;
  term: string;
  activeChatId: string | null;
  choose: (chatId: string) => void;
  onFocusedDetach: (chatId: string) => void;
}) {
  const node = useRef<HTMLButtonElement>(null);
  const attach = useCallback((next: HTMLButtonElement | null) => {
    if (!next && node.current?.ownerDocument.activeElement === node.current) {
      onFocusedDetach(item.id);
    }
    node.current = next;
  }, [item.id, onFocusedDetach]);
  return <li>
    <button ref={attach} type="button" data-history-result aria-current={item.id === activeChatId ? 'page' : undefined}
      className="history-search-result" onClick={() => choose(item.id)}>
      <span className="history-search-result-glyph" aria-hidden="true"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3.8a7.7 7.7 0 0 0-6.65 11.6L4.4 20l4.55-1.1A7.7 7.7 0 1 0 12 3.8Z"/>
      </svg></span>
      <span className="history-search-result-content">
        <span className="history-search-result-title">{historyMatch(item.title, term)}</span>
        {term && item.searchSnippet && <span className="history-search-snippet">{historyMatch(item.searchSnippet, term)}</span>}
      </span>
      <time dateTime={new Date(item.lastMessageAt).toISOString()}>{latestHistory.format(item.lastMessageAt)}</time>
    </button>
  </li>;
}

function HistorySearchDialog({ chats, deletedChatIds, activeChatId, nativeDrawer, onClose, onSelect }: {
  chats: ChatRecord[];
  deletedChatIds?: ReadonlySet<string>;
  activeChatId: string | null;
  nativeDrawer: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const id = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const selectionRef = useRef<HistoryOpenerSelection | null>(null);
  const closingSearch = useRef(false);
  const focusedDetachedResult = useRef<string | null>(null);
  const rememberFocusedDetach = useCallback((chatId: string) => { focusedDetachedResult.current = chatId; }, []);
  const openingChatId = useRef(activeChatId);
  const [query, setQuery] = useState({ text: '', revision: 0 });
  const [composing, setComposing] = useState(false);
  const [response, setResponse] = useState<HistoryResult | null>(null);
  const term = query.text.trim();
  const revision = query.revision;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const owner = dialog.ownerDocument;
    const opener = owner.activeElement;
    // The search button already focuses itself. Capture only an editor
    // that the user's desktop keyboard shortcut actually displaced.
    if (!selectionRef.current && owner.documentElement.dataset.deviceClass === 'desktop' &&
        (opener instanceof HTMLTextAreaElement || opener instanceof HTMLInputElement) &&
        opener.selectionStart !== null && opener.selectionEnd !== null) {
      selectionRef.current = {
        input: opener, value: opener.value,
        start: opener.selectionStart, end: opener.selectionEnd,
        direction: opener.selectionDirection ?? 'none',
      };
    }
    dialog.showModal();
    inputRef.current?.focus({ preventScroll: true });
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  useLayoutEffect(() => {
    // A navigated-away editor no longer owns a dismiss-only restoration,
    // even if an external navigation later returns to the original chat.
    if (activeChatId !== openingChatId.current) selectionRef.current = null;
  }, [activeChatId]);

  useLayoutEffect(() => {
    const detached = focusedDetachedResult.current;
    focusedDetachedResult.current = null;
    if (!detached || !deletedChatIds?.has(detached)) return;
    const dialog = dialogRef.current;
    const owner = dialog?.ownerDocument;
    // The row was the focused node when it detached. Only repair the focus
    // if Chromium/WebKit has not already moved it to another control.
    if (dialog?.open && owner?.hasFocus() &&
        (owner.activeElement === owner.body || owner.activeElement === dialog)) {
      inputRef.current?.focus({ preventScroll: true });
    }
  });

  useEffect(() => {
    if (!term || composing) return;
    const request = new AbortController();
    const delay = window.setTimeout(async () => {
      try {
        const { chats: matches } = await api.listChats({ search: term }, request.signal);
        if (!request.signal.aborted && !closingSearch.current) setResponse({ revision, matches });
      } catch {
        if (!request.signal.aborted && !closingSearch.current) setResponse({ revision, failed: true });
      }
    }, searchDelayMs);
    return () => {
      window.clearTimeout(delay);
      request.abort();
    };
  }, [term, revision, composing]);

  const outcome = !composing && response?.revision === revision ? response : null;
  // An authenticated search may finish after a durable removal, and the
  // displayed response can already be open when the deletion arrives.
  // Use owner-confirmed removals rather than a current-list intersection:
  // ordinary history navigation and search need not show the same chats.
  const matches = outcome && 'matches' in outcome ? outcome.matches : [];
  const visible = (term ? matches : chats).filter(item => !deletedChatIds?.has(item.id));
  const items = term ? visible : nativeDrawer ? [] : visible.slice(0, 12);
  const loading = Boolean(term && !composing && !outcome);
  const failed = Boolean(term && outcome && 'failed' in outcome);
  const change = (text: string) => setQuery(previous => ({
    text,
    revision: previous.revision + Number(text.trim() !== previous.text.trim()),
  }));
  const finishClose = () => {
    const selection = selectionRef.current;
    selectionRef.current = null;
    dialogRef.current?.close();
    // Let the browser restore focus. Chromium can restore the same field
    // but reset its range. Do not touch a changed draft or steal focus.
    if (selection && activeChatId === openingChatId.current &&
        selection.input.isConnected && selection.input.ownerDocument.documentElement.dataset.deviceClass === 'desktop' &&
        selection.input.ownerDocument.activeElement === selection.input &&
        selection.input.selectionStart !== null &&
        selection.input.value === selection.value) {
      selection.input.setSelectionRange(selection.start, selection.end, selection.direction);
    }
    // Resizing can hide the opener without dismissing the modal. In that
    // case select a currently visible way to reopen search or navigation.
    const owner = dialogRef.current?.ownerDocument;
    if (owner && (owner.activeElement === owner.body || owner.activeElement === owner.documentElement)) {
      const desktop = owner.documentElement.dataset.layoutMode === 'desktop';
      const selector = desktop ? '.header-history-search, .sidebar-history-trigger, .desktop-sidebar-toggle'
        : '.sidebar-history-trigger, .header-bar .mobile-only[aria-controls="main-sidebar"]';
      Array.from(owner.querySelectorAll<HTMLButtonElement>(selector)).find(button => {
        if (button.disabled || button.closest('[inert]')) return false;
        const rect = button.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && rect.right > 0 && rect.bottom > 0 &&
          rect.left < window.innerWidth && rect.top < window.innerHeight && getComputedStyle(button).visibility === 'visible';
      })?.focus({ preventScroll: true });
    }
    onClose();
  };
  const close = () => {
    const dialog = dialogRef.current;
    const win = dialog?.ownerDocument.defaultView;
    if (!dialog?.open || closingSearch.current) return;
    if (!nativeDrawer || !win?.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches) {
      finishClose();
      return;
    }

    closingSearch.current = true;
    // Let the real keyboard retire while the previous surface is revealed,
    // but keep native modal isolation until the outgoing paint has settled.
    inputRef.current?.blur();
    const content = dialog.querySelector<HTMLElement>('.history-search-content');
    if (content) content.inert = true;
    dialog.dataset.closing = 'true';
    void getComputedStyle(dialog).animationName;
    const animations = dialog.getAnimations().filter(animation =>
      'animationName' in animation && animation.animationName === 'history-search-dismiss');
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (dialogRef.current === dialog && dialog.open) finishClose();
    });
  };
  const choose = (chatId: string) => {
    if (closingSearch.current) return;
    selectionRef.current = null;
    dialogRef.current?.close();
    onSelect(chatId);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>) => {
    if (closingSearch.current) { event.preventDefault(); return; }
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
    data-query-empty={!term}
    onCancel={event => { event.preventDefault(); if (!composing) close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="history-search-content">
      <div className="history-search-heading">
        <h2 id={id}>チャット履歴を検索</h2>
        <button type="button" className="btn btn-ghost btn-xs history-search-close" aria-label="検索を閉じる" onClick={close}>
          <span>閉じる</span><CloseIcon size={18} />
        </button>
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
        {!term && items.length === 0 && (
          <div className="history-search-empty" aria-hidden="true"><SearchIcon size={24} /></div>
        )}
        {nativeDrawer && loading && <div className="history-search-loading" aria-hidden="true">{[0,1,2,3].map(i =>
          <span className="history-search-loading-row" key={i}><i/><b><i/><i/></b></span>)}</div>}
        {failed ?
          <div className="history-search-message" role="alert">
            <span>検索できませんでした。</span>
            <button type="button" className="btn btn-secondary btn-xs"
              onClick={() => { inputRef.current?.focus(); setQuery(value => ({ ...value, revision: value.revision + 1 })); }}>再試行</button>
          </div> : <p className={`history-search-message${nativeDrawer && (loading || items.length > 0) ? ' history-search-announce-only' : ''}`} role="status">
            {!term ? (nativeDrawer ? 'チャットを検索' : items.length ? '最近のチャット' : '履歴はまだありません') :
              loading ? '検索中…' :
              composing ? '' :
              items.length ? `${items.length}件` : '一致するチャットがありません'}
          </p>}
        {nativeDrawer && !loading && term && items.length > 0 && <p className="history-search-section-label" aria-hidden="true">チャット</p>}
        {items.length > 0 && <ul className="history-search-list">
          {items.map(item => <HistorySearchResult key={item.id} item={item} term={term} activeChatId={activeChatId}
            choose={choose} onFocusedDetach={rememberFocusedDetach} />)}
        </ul>}
      </div>
    </div>
  </dialog>;
}

type ChatActionAnchor = {
  chatId: string;
  ownerId: string;
  trigger: HTMLButtonElement;
  keyboard: boolean;
  preview?: { activeChatId: string | null };
};
type HistoryPress = { id: number; timer: number; highlightTimer: number; trigger: HTMLButtonElement; controller: AbortController };
type PreviewMessage = { role: 'user' | 'assistant'; text: string };

function RowPreview({ chatId }: { chatId: string }) {
  const [messages, setMessages] = useState<PreviewMessage[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const messageArea = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (messages?.length && messageArea.current) messageArea.current.scrollTop = messageArea.current.scrollHeight;
  }, [messages]);
  useEffect(() => {
    const request = new AbortController();
    const isCurrent = () => !request.signal.aborted &&
      messageArea.current?.closest('dialog')?.dataset.closing !== 'true';
    api.getChatPreview(chatId, request.signal).then(result => {
      if (isCurrent()) setMessages(result.messages);
    }).catch(() => {
      if (isCurrent()) setUnavailable(true);
    });
    return () => request.abort();
  }, [chatId]);
  return <section className="chat-row-preview" aria-label="会話のプレビュー">
    <div className="chat-row-preview-messages" ref={messageArea}>
      {messages?.length ? messages.map(({ role, text }, index) =>
        <p className={`chat-row-preview-message is-${role}`} key={index}
          aria-label={role === 'user' ? 'ユーザー' : 'アシスタント'}>{text}</p>
      ) : <p className="chat-row-preview-status" role="status">{unavailable ? 'プレビューを表示できません' :
        messages ? '表示できるメッセージはありません' : 'プレビューを読み込み中…'}</p>}
    </div>
  </section>;
}

function positionChatActions(dialog: HTMLDialogElement, trigger: HTMLButtonElement) {
  const win = dialog.ownerDocument.defaultView;
  if (!win || !trigger.isConnected || !dialog.open) return;
  const viewport = win.visualViewport;
  if (dialog.classList.contains('chat-row-actions-preview-dialog')) {
    dialog.style.setProperty('--preview-viewport-height', `${viewport?.height ?? win.innerHeight}px`);
    dialog.style.setProperty('--preview-viewport-width', `${viewport?.width ?? win.innerWidth}px`);
    dialog.style.setProperty('--preview-viewport-top', `${viewport?.offsetTop ?? 0}px`);
    dialog.style.setProperty('--preview-viewport-left', `${viewport?.offsetLeft ?? 0}px`);
    return;
  }
  const row = trigger.getBoundingClientRect();
  const leftEdge = (viewport?.offsetLeft ?? 0) + 8;
  const rightEdge = (viewport?.offsetLeft ?? 0) + (viewport?.width ?? win.innerWidth) - 8;
  const topEdge = (viewport?.offsetTop ?? 0) + 8;
  const bottomEdge = (viewport?.offsetTop ?? 0) + (viewport?.height ?? win.innerHeight) - 8;
  const below = row.bottom + 4;
  const above = row.top - 4;
  const belowRoom = Math.max(0, bottomEdge - below);
  const aboveRoom = Math.max(0, above - topEdge);
  const chromeHeight = dialog.offsetHeight - dialog.clientHeight;
  const idealHeight = dialog.scrollHeight + chromeHeight;
  const placeBelow = belowRoom >= idealHeight || belowRoom >= aboveRoom;
  dialog.style.maxWidth = `${Math.max(0, rightEdge - leftEdge)}px`;
  dialog.style.maxHeight = `${Math.min(bottomEdge - topEdge, placeBelow ? belowRoom : aboveRoom)}px`;
  const bounds = dialog.getBoundingClientRect();
  dialog.style.left = `${Math.max(leftEdge, Math.min(row.right, rightEdge) - bounds.width)}px`;
  dialog.style.top = `${Math.max(topEdge, Math.min(bottomEdge - bounds.height, placeBelow ? below : above - bounds.height))}px`;
}

interface SidebarProps {
  openMobile: boolean;
  desktopCollapsed: boolean;
  historySearchOpen: boolean;
  onOpenHistory: () => void;
  onCloseHistory: () => void;
  user: WebUser;
  agyProfile: AgyProfile | null;
  connection: WsConnectionStatus;
  chats: ChatRecord[];
  projects: ProjectRecord[];
  activeChatId: string | null;
  skillCount?: number;
  onCloseMobile: () => void;
  onNewChat: (projectId?: string | null) => void;
  onSelectChat: (chatId: string) => void;
  onRenameChat: (chatId: string, title: string) => void;
  onArchiveChat: (chatId: string, archived: boolean) => Promise<boolean>;
  onArchiveChats: (chatIds: readonly string[]) => Promise<boolean>;
  onPinChat: (chatId: string, pinned: boolean) => Promise<boolean>;
  onOpenProjects: () => void;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onDeleteChat: (chatId: string, trigger: HTMLButtonElement) => void;
  pendingChatDeletionIds: ReadonlySet<string>;
  deletedChatIds?: ReadonlySet<string>;
  onOpenProjectModal: (project: ProjectRecord | null) => void;
  onOpenSkills: () => void;
  onOpenMcp?: () => void;
  onOpenSettings: () => void;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  openMobile,
  desktopCollapsed,
  historySearchOpen: searchOpen,
  onOpenHistory,
  onCloseHistory,
  user,
  agyProfile,
  connection,
  chats,
  projects,
  activeChatId,
  skillCount = 0,
  onCloseMobile,
  onNewChat,
  onSelectChat,
  onRenameChat,
  onArchiveChat,
  onArchiveChats,
  onPinChat,
  onOpenProjects,
  onOpenArtifact,
  onDeleteChat,
  pendingChatDeletionIds,
  deletedChatIds,
  onOpenProjectModal,
  onOpenSkills,
  onOpenMcp,
  onOpenSettings,
}) => {
  const nativeDrawer = useSyncExternalStore(observeSidebarLayout, sidebarLayout, () => false);
  const desktopLayout = useSyncExternalStore(observeSidebarLayout, desktopSidebarLayout, () => false);
  const [exploreOpen, setExploreOpen] = useState(false);
  const exploreId = useId();
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [archiveBatchOpen, setArchiveBatchOpen] = useState(false);
  const [pinnedOpen, setPinnedOpen] = useState(false);
  const [pinBusy, setPinBusy] = useState(false);
  const [pinNotice, setPinNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const pinnedViewTrigger = useRef<HTMLButtonElement>(null);
  const pinRequest = useRef<object | null>(null);
  useLayoutEffect(() => {
    setPinnedOpen(false);
    setPinBusy(false);
    setPinNotice(null);
    pinRequest.current = null;
    return () => { pinRequest.current = null; };
  }, [user.id]);
  const [activeChatsOpen, setActiveChatsOpen] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [archiveNotice, setArchiveNotice] = useState<{ text: string; failed: boolean } | null>(null);
  const [archiveBusy, setArchiveBusy] = useState<string | null>(null);
  const archiveRequest = useRef<object | null>(null);
  const archiveTrigger = useRef<HTMLButtonElement>(null);
  const archiveHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    setArchiveOpen(false);
    setArchiveBatchOpen(false);
    setActiveChatsOpen(false);
    setLibraryOpen(false);
    setArchiveNotice(null);
    setArchiveBusy(null);
    archiveRequest.current = null;
  }, [user.id]);
  useLayoutEffect(() => {
    if (!nativeDrawer || !openMobile) setExploreOpen(false);
  }, [nativeDrawer, openMobile]);
  const indexedChats = useMemo(() => chats.filter(chat => chat.userId === user.id && activeChatStatus(chat) &&
    !deletedChatIds?.has(chat.id) && !pendingChatDeletionIds.has(chat.id)), [chats, user.id, deletedChatIds, pendingChatDeletionIds]);
  const archivedChats = useMemo(() => chats.filter(chat => Boolean(chat.archivedAt) &&
    !deletedChatIds?.has(chat.id) && !pendingChatDeletionIds.has(chat.id))
    .sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)), [chats, deletedChatIds, pendingChatDeletionIds]);
  const archiveCandidates = useMemo(() => chats.filter(chat => chat.userId === user.id && !chat.archivedAt &&
    !deletedChatIds?.has(chat.id) && !pendingChatDeletionIds.has(chat.id)),
  [chats, user.id, deletedChatIds, pendingChatDeletionIds]);
  useLayoutEffect(() => {
    if (archiveOpen && !archiveBatchOpen) archiveHeading.current?.focus({ preventScroll: true });
  }, [archiveOpen, archiveBatchOpen]);
  const closeArchive = () => {
    if (archiveBatchOpen) {
      if (!archiveRequest.current) setArchiveBatchOpen(false);
    } else {
      setArchiveOpen(false);
    }
  };
  const updateArchiveBatch = async (ids: readonly string[]) => {
    if (archiveRequest.current || !ids.length) return false;
    const token = {};
    archiveRequest.current = token;
    setArchiveBusy('batch');
    setArchiveNotice(null);
    try {
      const ok = await onArchiveChats(ids);
      if (!ok || archiveRequest.current !== token) return false;
      setArchiveNotice({ text: `${ids.length}件のチャットをアーカイブしました。`, failed: false });
      setArchiveBatchOpen(false);
      return true;
    } finally {
      if (archiveRequest.current === token) {
        archiveRequest.current = null;
        setArchiveBusy(null);
      }
    }
  };
  const updateArchive = async (chat: ChatRecord, archived: boolean) => {
    if (archiveRequest.current || deletedChatIds?.has(chat.id) || pendingChatDeletionIds.has(chat.id)) return;
    const token = {};
    archiveRequest.current = token;
    setArchiveBusy(chat.id);
    setArchiveNotice(null);
    try {
      const ok = await onArchiveChat(chat.id, archived);
      if (archiveRequest.current !== token) return;
      if (!ok) throw Error('Stale archive request');
      setArchiveNotice({ text: archived ? 'チャットをアーカイブしました。' : 'チャットを履歴に戻しました。', failed: false });
    } catch {
      if (archiveRequest.current !== token) return;
      setArchiveNotice({ text: 'アーカイブの変更を確認できませんでした。もう一度お試しください。', failed: true });
    } finally {
      if (archiveRequest.current === token) {
        archiveRequest.current = null;
        setArchiveBusy(null);
      }
    }
  };
  const rowMenuAvailable = desktopLayout ? !desktopCollapsed : openMobile;
  const updatePin = async (chat: ChatRecord, pinned: boolean) => {
    if (chat.archivedAt || pinRequest.current || deletedChatIds?.has(chat.id) || pendingChatDeletionIds.has(chat.id)) return false;
    const request = {};
    pinRequest.current = request;
    setPinBusy(true);
    setPinNotice(null);
    try {
      const applied = await onPinChat(chat.id, pinned);
      if (!applied) throw Error('Pin not applied');
      if (pinRequest.current !== request) return false;
      setPinNotice({ text: pinned ? 'チャットをピン留めしました。' : 'ピン留めを解除しました。', failed: false });
      return true;
    } catch {
      if (pinRequest.current === request) setPinNotice({ text: 'ピン留めを更新できませんでした。', failed: true });
      return false;
    } finally {
      if (pinRequest.current === request) { pinRequest.current = null; setPinBusy(false); }
    }
  };
  const [editingChatId, setEditingChatId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const editOrder = useRef<Map<string, { rank: number; lastMessageAt: number; pinnedAt?: number | null }> | null>(null);
  const [chatActions, setChatActions] = useState<ChatActionAnchor | null>(null);
  const chatActionsId = useId();
  const actionsDialogRef = useRef<HTMLDialogElement>(null);
  const actionsBackdropPress = useRef(false);
  const closingActions = useRef<HTMLDialogElement | null>(null);
  const actionsMotion = useRef<{ animations: Animation[]; timeout: number } | null>(null);

  const clearActionsMotion = () => {
    const current = actionsMotion.current;
    if (!current) return;
    actionsMotion.current = null;
    window.clearTimeout(current.timeout);
    for (const animation of current.animations) animation.cancel();
  };

  const trackActionsMotion = (animations: Animation[], deadline: number, complete?: () => void) => {
    const finish = () => {
      if (actionsMotion.current?.animations !== animations) return;
      clearActionsMotion();
      complete?.();
    };
    actionsMotion.current = { animations, timeout: window.setTimeout(finish, deadline) };
    void Promise.allSettled(animations.map(animation => animation.finished)).then(finish);
  };
  const historyPress = useRef<HistoryPress | null>(null);
  // Releasing a held finger can still generate a click after Escape closed the preview.
  // A new pointer press or keyboard click must continue to activate the row normally.
  const heldRowClick = useRef<HTMLButtonElement | null>(null);
  const cancelHistoryPress = useCallback(() => {
    const press = historyPress.current;
    if (!press) return;
    historyPress.current = null;
    press.controller.abort();
    window.clearTimeout(press.timer);
    window.clearTimeout(press.highlightTimer);
    delete press.trigger.dataset.historyHolding;
  }, []);
  useLayoutEffect(() => cancelHistoryPress, [cancelHistoryPress, nativeDrawer, openMobile, searchOpen, user.id, activeChatId]);
  const refocusAfterRename = useRef<string | null>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  useMobileDrawerFocus(nativeDrawer && openMobile, sidebarRef, onCloseMobile);
  const focusHistoryFallback = () => {
    const drawer = sidebarRef.current;
    if (!drawer || drawer.inert) return;
    const target = drawer.querySelector<HTMLElement>('[data-mobile-drawer-close], .sidebar-history-trigger');
    if (target?.getClientRects().length) target.focus({ preventScroll: true });
  };
  const closePinnedDialog = () => {
    setPinnedOpen(false);
    window.requestAnimationFrame(() => {
      if (document.querySelector('dialog[open]') || !sidebarRef.current?.isConnected ||
          (document.activeElement && document.activeElement !== document.body)) return;
      const trigger = pinnedViewTrigger.current;
      if (trigger?.getClientRects().length) trigger.focus({ preventScroll: true });
      else focusHistoryFallback();
    });
  };

  const actionsChat = rowMenuAvailable && chatActions?.ownerId === user.id && !searchOpen &&
      (!chatActions.preview || chatActions.preview.activeChatId === activeChatId)
    ? chats.find(chat => chat.id === chatActions.chatId && !deletedChatIds?.has(chat.id) && !pendingChatDeletionIds.has(chat.id))
    : undefined;
  const actionsAnchor = actionsChat ? chatActions?.trigger : undefined;
  const actionsByKeyboard = Boolean(chatActions?.keyboard);

  const focusRowActions = (chatId: string) => {
    sidebarRef.current?.querySelector<HTMLButtonElement>(
      `button[data-chat-row-actions="${CSS.escape(chatId)}"]`,
    )?.focus({ preventScroll: true });
  };
  const closeChatActions = (restoreFocus = true) => {
    actionsDialogRef.current?.close();
    clearActionsMotion();
    if (restoreFocus && chatActions?.trigger.isConnected) chatActions.trigger.focus({ preventScroll: true });
    setChatActions(null);
  };

  const dismissChatActions = () => {
    const dialog = actionsDialogRef.current;
    if (!dialog || closingActions.current === dialog) return;
    if (!chatActions?.preview || !window.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches) {
      closeChatActions();
      return;
    }
    const stack = dialog.querySelector<HTMLElement>('.chat-row-preview-stack');
    if (!stack?.animate) {
      closeChatActions();
      return;
    }
    const { opacity, transform } = getComputedStyle(stack);
    const scrim = dialog.querySelector<HTMLElement>('.chat-row-preview-scrim');
    const dim = scrim && getComputedStyle(scrim).opacity;
    clearActionsMotion();
    closingActions.current = dialog;
    dialog.dataset.closing = 'true';
    const animation = { duration: 150, fill: 'forwards' } as const;
    const exiting = [
      stack.animate([{ opacity }, { opacity: 0 }], { ...animation, easing: 'linear' }),
      stack.animate([{ transform }, { transform: 'scale(.97)' }], { ...animation, easing: 'ease-in' }),
    ];
    if (scrim && dim) exiting.push(scrim.animate([{ opacity: dim }, { opacity: 0 }], animation));
    trackActionsMotion(exiting, 235, () => {
      if (actionsDialogRef.current === dialog && closingActions.current === dialog && dialog.open) closeChatActions();
      if (closingActions.current === dialog) closingActions.current = null;
    });
  };

  useLayoutEffect(() => {
    const dialog = actionsDialogRef.current;
    if (!dialog || !actionsAnchor?.isConnected) return;
    dialog.showModal();
    const position = () => positionChatActions(dialog, actionsAnchor);
    position();
    const motionMedia = window.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)');
    const stack = dialog.querySelector<HTMLElement>('.chat-row-preview-stack');
    if (stack?.animate && motionMedia.matches) {
      // Native dialog paint has already been committed. Never rely on
      // @starting-style for a top layer promoted by WebKit; even the first
      // authored frame is legible and the natural settled style is opaque.
      trackActionsMotion([stack.animate(
        [{ opacity: .72, transform: 'scale(.97)' }, { opacity: 1, transform: 'scale(1)' }],
        { duration: 180, easing: 'cubic-bezier(.2,.75,.25,1)' },
      )], 235);
    }
    const settle = () => {
      if (motionMedia.matches) return;
      if (closingActions.current === dialog) closeChatActions();
      else clearActionsMotion();
    };
    motionMedia.addEventListener('change', settle);
    // An intentional key press starts on the safe first action. Touch
    // starts on the whole card so it doesn't paint a keyboard focus ring.
    dialog.querySelector<HTMLElement>(actionsByKeyboard ? 'button' : '.chat-row-actions-content')
      ?.focus({ preventScroll: true });
    const viewport = dialog.ownerDocument.defaultView?.visualViewport;
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    return () => {
      motionMedia.removeEventListener('change', settle);
      clearActionsMotion();
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      if (closingActions.current === dialog) closingActions.current = null;
      if (dialog.open) dialog.close();
    };
  }, [actionsAnchor, actionsByKeyboard]);

  useLayoutEffect(() => {
    if (chatActions) {
      // Another tab may remove or reorder this row across history sections.
      // Retire an orphaned menu, preserving focus on the drawer when possible.
      if (!actionsChat || !actionsAnchor?.isConnected) {
        if (actionsDialogRef.current?.open) actionsDialogRef.current.close();
        if (rowMenuAvailable && chatActions.ownerId === user.id && !searchOpen &&
            (document.activeElement === document.body || document.activeElement === chatActions.trigger)) {
          focusRowActions(chatActions.chatId);
          if (document.activeElement === document.body) {
            sidebarRef.current?.querySelector<HTMLButtonElement>('.sidebar-new-chat-top')?.focus({ preventScroll: true });
          }
        }
        setChatActions(null);
      } else if (actionsDialogRef.current) {
        positionChatActions(actionsDialogRef.current, actionsAnchor);
      }
    }
    if (!editingChatId && refocusAfterRename.current) {
      if (rowMenuAvailable) focusRowActions(refocusAfterRename.current);
      refocusAfterRename.current = null;
    }
  });

  const projectById = useMemo(() => {
    const map = new Map<string, ProjectRecord>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  const { recentChats, groupedChats, pinnedChats, pinnedPreview } = useMemo(() => {
    const editing = editingChatId ? editOrder.current : null;
    // Keep the actual focused input in its original section while other
    // devices update recency. Re-sort as soon as rename ends.
    const rank = (id: string) => editing?.get(id)?.rank ?? Number.MAX_SAFE_INTEGER;
    const pinnedAt = (chat: ChatRecord) => editingChatId === chat.id && editing?.has(chat.id)
      ? editing.get(chat.id)!.pinnedAt : chat.pinnedAt;
    const pinned = chats.filter(chat => chat.userId === user.id && !chat.archivedAt && pinnedAt(chat) !== null &&
      pinnedAt(chat) !== undefined && !pendingChatDeletionIds.has(chat.id) && !deletedChatIds?.has(chat.id))
      .sort((a, b) => Number(pinnedAt(b)) - Number(pinnedAt(a)) || a.id.localeCompare(b.id));
    const pinnedIds = new Set(pinned.map(chat => chat.id));
    const preview = pinned.slice(0, 2);
    const priority = pinned.find(chat => chat.id === editingChatId) ?? pinned.find(chat => chat.id === activeChatId);
    if (priority && !preview.some(chat => chat.id === priority.id)) preview[1] = priority;
    const ordered = chats.filter(chat => !pinnedIds.has(chat.id) &&
      (!chat.archivedAt || activeChatStatus(chat) || chat.id === editingChatId)).sort((a, b) =>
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
      pinnedChats: pinned, pinnedPreview: preview,
      groupedChats: [
        { label: '今日', items: today },
        { label: '過去7日', items: week },
        { label: 'それ以前', items: older },
      ].filter((g) => g.items.length > 0),
    };
  }, [chats, activeChatId, editingChatId, user.id, pendingChatDeletionIds, deletedChatIds]);

  const beginRename = (chat: ChatRecord) => {
    const ordered = [...chats].sort((a, b) => b.lastMessageAt - a.lastMessageAt || b.createdAt - a.createdAt);
    editOrder.current = new Map(ordered.map((item, rank) => [item.id, { rank, lastMessageAt: item.lastMessageAt, pinnedAt: item.pinnedAt }]));
    setEditingChatId(chat.id);
    setEditTitle(chat.title);
  };

  const commitRename = (chatId: string) => {
    const clean = editTitle.trim();
    setEditingChatId(null);
    if (clean) onRenameChat(chatId, clean);
  };

  const openRowActions = (chatId: string, trigger: HTMLButtonElement, keyboard: boolean, preview = false) => {
    trigger.focus({ preventScroll: true });
    actionsBackdropPress.current = false;
    setChatActions({ chatId, ownerId: user.id, trigger, keyboard,
      preview: preview && !sharedBetaBackend ? { activeChatId } : undefined });
  };

  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey || event.shiftKey ||
          !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'k') return;
      const otherDialog = document.querySelector('dialog[open]:not(.history-search-dialog), [role="dialog"][aria-modal="true"]:not(.history-search-dialog)');
      if (otherDialog) return;
      event.preventDefault();
      if (searchOpen) document.querySelector<HTMLInputElement>('.history-search-dialog input')?.focus();
      else onOpenHistory();
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  }, [searchOpen, onOpenHistory]);

  const startHistoryPress = (event: React.PointerEvent<HTMLButtonElement>, chatId: string) => {
    if (event.isPrimary) heldRowClick.current = null;
    if (!nativeDrawer || !openMobile || searchOpen || event.pointerType !== 'touch' || !event.isPrimary ||
        event.button !== 0 || pendingChatDeletionIds.has(chatId)) return;
    cancelHistoryPress();
    const trigger = event.currentTarget;
    const { pointerId: id, clientX: x, clientY: y } = event;
    const controller = new AbortController();
    const doc = trigger.ownerDocument;
    const timer = window.setTimeout(() => {
      if (!trigger.isConnected || historyPress.current?.id !== id) return cancelHistoryPress();
      cancelHistoryPress();
      heldRowClick.current = trigger;
      actionsBackdropPress.current = false;
      setChatActions({ chatId, ownerId: user.id, trigger, keyboard: false, preview: sharedBetaBackend ? undefined : { activeChatId } });
    }, 480);
    const highlightTimer = window.setTimeout(() => {
      if (trigger.isConnected && historyPress.current?.id === id) trigger.dataset.historyHolding = 'true';
    }, 365);
    historyPress.current = { id, timer, highlightTimer, trigger, controller };
    const listen = { capture: true, signal: controller.signal };
    doc.addEventListener('pointerdown', e => {
      if (e.pointerId !== id) cancelHistoryPress();
    }, listen);
    doc.addEventListener('pointermove', e => {
      if (e.pointerId === id && Math.hypot(e.clientX - x, e.clientY - y) > 10) cancelHistoryPress();
    }, listen);
    const finish = (e: PointerEvent) => { if (e.pointerId === id) cancelHistoryPress(); };
    doc.addEventListener('pointerup', finish, listen);
    doc.addEventListener('pointercancel', finish, listen);
    doc.addEventListener('scroll', cancelHistoryPress, listen);
    window.addEventListener('blur', cancelHistoryPress, { signal: controller.signal });
  };

  const renderChat = (chat: ChatRecord) => {
    const isActive = chat.id === activeChatId;
    const isDeleting = pendingChatDeletionIds.has(chat.id);
    const runStatus = chat.activeRun?.status;
    const proj = chat.projectId ? projectById.get(chat.projectId) : null;

    return (
      <div
        key={chat.id}
        className={`chat-item ${isActive ? 'active' : ''} ${actionsChat?.id === chat.id && chatActions?.preview ? 'chat-item-previewed' : ''}`}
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
              if (e.key === 'Enter' || e.key === 'Escape') {
                if (rowMenuAvailable) refocusAfterRename.current = chat.id;
                if (e.key === 'Enter') commitRename(chat.id);
                else setEditingChatId(null);
              }
            }}
          />
        ) : (
          <>
            <button
              type="button"
              className="chat-item-main"
              aria-current={isActive ? 'page' : undefined}
              onPointerDown={event => startHistoryPress(event, chat.id)}
              onContextMenu={event => {
                if (nativeDrawer && (historyPress.current?.trigger === event.currentTarget ||
                    heldRowClick.current === event.currentTarget)) event.preventDefault();
              }}
              onKeyDown={event => {
                if (!rowMenuAvailable || isDeleting || event.repeat || event.nativeEvent.isComposing ||
                    !(event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) return;
                event.preventDefault();
                cancelHistoryPress();
                const menu = event.currentTarget.parentElement?.querySelector<HTMLButtonElement>('.chat-row-actions-trigger');
                if (nativeDrawer || menu) openRowActions(chat.id, nativeDrawer ? event.currentTarget : menu!, true, nativeDrawer);
              }}
              onClick={event => {
                if (event.detail > 0 && heldRowClick.current === event.currentTarget) {
                  heldRowClick.current = null;
                  event.preventDefault();
                  return;
                }
                if (actionsChat?.id === chat.id) return;
                onSelectChat(chat.id);
                onCloseMobile();
              }}
              onDoubleClick={nativeDrawer ? undefined : () => beginRename(chat)}
            >
              {runStatus === 'running' || runStatus === 'queued' ? (
                <span className="pulse-dot" title="実行中" />
              ) : runStatus === 'awaiting_permission' ? (
                <ShieldIcon size={13} className="warn-icon" />
              ) : null}
              <div className="chat-item-texts">
                <div className="chat-item-title truncate">{chat.title}</div>
                {chat.archivedAt && activeChatStatus(chat) && (
                  <small className="muted-xs">アーカイブ済み・{runStatus === 'awaiting_permission' ? '操作待ち' : runStatus === 'queued' ? '待機中' : '進行中'}</small>
                )}
                {proj && (
                  <div className="chat-item-proj truncate">
                    <ProjectBadge className="sidebar-chat-project-badge" appearance={proj.appearance} size={11}/> {proj.name}
                  </div>
                )}
              </div>
            </button>
            <button
              type="button"
              className="chat-row-actions-trigger"
              aria-label={`「${chat.title}」の操作`}
              aria-haspopup="dialog"
              aria-expanded={actionsChat?.id === chat.id}
              aria-controls={actionsChat?.id === chat.id ? chatActionsId : undefined}
              aria-disabled={isDeleting || undefined}
              aria-busy={isDeleting || undefined}
              data-chat-row-actions={chat.id}
              title={isDeleting ? '削除中…' : 'チャットの操作'}
              onClick={event => {
                if (!rowMenuAvailable || isDeleting) return;
                openRowActions(chat.id, event.currentTarget, event.detail === 0);
              }}
            >
              {isDeleting ? <span className="chat-row-actions-spinner" aria-hidden="true" /> :
                <svg aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
                  <circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" />
                </svg>}
            </button>
          </>
        )}
      </div>
    );
  };

  const newChatControl = (
    <button type="button" className="sidebar-nav-btn sidebar-new-chat-top" aria-label="新規チャット"
      onClick={() => { onNewChat(null); onCloseMobile(); }}>
      <ComposeIcon size={17} /><span>{nativeDrawer ? '新規' : '新規チャット'}</span>
    </button>
  );
  const searchControl = (
    <button type="button" className="sidebar-nav-btn sidebar-history-trigger" aria-label="履歴を検索"
      aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K"
      onClick={event => {
        event.currentTarget.focus({ preventScroll: true });
        onOpenHistory();
      }}>
      <span className="sidebar-nav-left"><SearchIcon size={17}/><span>履歴を検索</span></span>
      {desktopLayout && <kbd className="sidebar-search-shortcut" aria-hidden="true">{historyShortcutLabel()}</kbd>}
    </button>
  );
  const settingsControl = (
    <button type="button" className="sidebar-avatar-btn" onClick={onOpenSettings}
      data-settings-focus-return={nativeDrawer ? 'mobile-drawer' : 'desktop'} aria-label="設定を開く"
      title={`設定：${user.displayName}${agyProfile?.accountLabel ? `（${agyProfile.accountLabel}）` : ''}`}>
      {desktopLayout ? <span className="sidebar-profile-monogram" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="28" height="28" focusable="false" aria-hidden="true">
          <circle cx="16" cy="16" r="16" />
          <text x="16" y="16" dy=".36em" textAnchor="middle">{accountInitials(user.displayName)}</text>
        </svg>
      </span> : <SettingsIcon size={17} />}
      <span className="sidebar-account-label truncate">{user.displayName}</span>
      <span className={`avatar-status-badge ${agyProfile?.authStatus === 'authenticated' ? 'ok' : 'warn'}`} aria-hidden="true" />
    </button>
  );
  const archiveControl = (
    <button type="button" ref={archiveTrigger} className="sidebar-nav-btn sidebar-archive-button"
      aria-haspopup="dialog" aria-label="アーカイブ済みのチャット"
      onClick={event => {
        event.currentTarget.focus({preventScroll:true});
        setArchiveNotice(null);
        setArchiveBatchOpen(false);
        setArchiveOpen(true);
      }}>
      <ArchiveGlyph/><span>アーカイブ済みのチャット</span>
    </button>
  );
  const activeChatsControl = (
    <button type="button" className="sidebar-nav-btn sidebar-active-chats-button"
      aria-haspopup="dialog" aria-label="進行中のチャット" onClick={event => {
        event.currentTarget.focus({preventScroll:true});
        setActiveChatsOpen(true);
      }}>
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5"/><path d="M12 7v5h4" strokeLinecap="round"/>
      </svg>
      <span>進行中のチャット</span>
      {indexedChats.length > 0 && <small className="count-tag">{indexedChats.length}</small>}
    </button>
  );
  const libraryControl = (
    <button type="button" className="sidebar-nav-btn sidebar-library-button"
      aria-haspopup="dialog" aria-label="成果物ライブラリ" onClick={event => {
        event.currentTarget.focus({preventScroll:true});
        setLibraryOpen(true);
      }}>
      <FileIcon size={17}/><span>成果物ライブラリ</span>
    </button>
  );
  const openFromExplore = (action: () => void) => {
    onCloseMobile();
    action();
  };
  const closeDrawerIcon = <svg aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M5 9h14M5 15h8"/></svg>;

  return (
    <>
      {(nativeDrawer || openMobile) && <div className={`sidebar-backdrop${nativeDrawer ? ' sidebar-backdrop-native' : ''}`}
        data-open={openMobile} aria-hidden="true" onClick={onCloseMobile} />}
      <aside ref={sidebarRef} id="main-sidebar" aria-label="チャットのナビゲーション" className={`sidebar ${openMobile ? 'open' : ''}${nativeDrawer ? ' sidebar-native-drawer' : ''}`} data-desktop-collapsed={desktopCollapsed} inert={desktopLayout ? desktopCollapsed : nativeDrawer && !openMobile}>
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
                data-mobile-drawer-close
                aria-label="サイドバーを閉じる"
                aria-controls="main-sidebar"
                title="サイドバーを閉じる"
              >
                {nativeDrawer ? closeDrawerIcon : <SidebarPanelIcon size={19} />}
              </button>
            )}
          </div>
        </div>

        {!nativeDrawer && <>{newChatControl}{searchControl}{activeChatsControl}{archiveControl}{libraryControl}</>}
        {nativeDrawer && <div className="sidebar-native-search-bar">{searchControl}</div>}

        <div className="sidebar-scroll">
          {nativeDrawer && <div className="sidebar-dot-preview">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true" focusable="false">
              <circle cx="12" cy="12" r="8.5" stroke="currentColor" strokeWidth="1.7" />
              <circle cx="12" cy="12" r="4" fill="currentColor" />
            </svg>
            <span>Your dot</span>
            <span className="sidebar-dot-badge">Coming soon</span>
          </div>}
          {nativeDrawer && <section className="sidebar-explore">
            <button type="button" className="sidebar-nav-btn"
              aria-expanded={exploreOpen} aria-controls={exploreOpen ? exploreId : undefined}
              onClick={() => setExploreOpen(open => !open)}>
              <SparklesIcon size={17}/><span>機能を探す</span><ChevronIcon size={14} dir={exploreOpen ? 'up' : 'down'}/>
            </button>
            {exploreOpen && <div id={exploreId} className="sidebar-explore-content">
              <button type="button" className="sidebar-nav-btn" onClick={() => openFromExplore(onOpenProjects)}>
                <FolderIcon size={17}/><span>プロジェクト</span>
              </button>
              <button type="button" className="sidebar-nav-btn" onClick={() => openFromExplore(onOpenSkills)}>
                <SparklesIcon size={17}/><span>スキル管理</span>
              </button>
              {onOpenMcp && <button type="button" className="sidebar-nav-btn" onClick={() => openFromExplore(onOpenMcp)}>
                <PlugIcon size={17}/><span>MCP管理</span>
              </button>}
              {activeChatsControl}
              {archiveControl}
              {libraryControl}
            </div>}
          </section>}
          {!archiveOpen && archiveNotice && <p className="sidebar-archive-notice muted-xs" role={archiveNotice.failed ? 'alert' : 'status'}>{archiveNotice.text}</p>}
          {!pinnedOpen && pinNotice && <p className="sidebar-archive-notice muted-xs" role={pinNotice.failed ? 'alert' : 'status'}>{pinNotice.text}</p>}
          {pinnedChats.length > 0 && <section className="sidebar-section chat-group sidebar-pinned-chats" aria-labelledby="sidebar-pinned-label">
            <header>
              <h2 id="sidebar-pinned-label" className="chat-group-label"><PushpinIcon size={15} /> ピン留め</h2>
              {pinnedChats.length > 2 && <button ref={pinnedViewTrigger} type="button" className="btn btn-ghost btn-xs"
                aria-label={`ピン留めをすべて表示（${pinnedChats.length}件）`} aria-haspopup="dialog"
                onClick={event => {
                  event.currentTarget.focus({ preventScroll: true });
                  setPinNotice(null);
                  setPinnedOpen(true);
                }}>すべて {pinnedChats.length}件</button>}
            </header>
            {pinnedPreview.map(renderChat)}
          </section>}
          {recentChats.length > 0 && (
            <section className="sidebar-section chat-group sidebar-recent-chats" aria-labelledby="sidebar-recent-label">
              <h2 id="sidebar-recent-label" className="chat-group-label">最近のチャット</h2>
              {recentChats.map(renderChat)}
            </section>
          )}
          <div className="sidebar-section sidebar-global-controls">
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
                className={`icon-btn-sm sidebar-project-section-add${projects.length === 0 ? ' is-duplicated' : ''}`}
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
                  <span className="sidebar-project-empty-explainer">共有指示・資料をまとめる</span>
                  <span className="sidebar-project-empty-short">プロジェクトを作成</span>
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
                      <ProjectBadge className="sidebar-project-badge" appearance={p.appearance} size={15}/>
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
            {recentChats.length === 0 && pinnedChats.length === 0 ? (
              <div className="muted-xs" style={{ padding: '8px 10px' }}>
                {archivedChats.length ? '通常の履歴はありません' : '履歴はまだありません'}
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
          {nativeDrawer ? <>{newChatControl}<div className="sidebar-native-utilities">{settingsControl}</div></> : settingsControl}
        </div>
      </aside>
      {libraryOpen && <ArtifactLibraryDialog key={user.id} ownerId={user.id} onClose={() => setLibraryOpen(false)}
        onOpen={artifact => {
          if (artifact.userId !== user.id) return;
          setLibraryOpen(false);
          onCloseMobile();
          onOpenArtifact(artifact);
        }}/>}
      {activeChatsOpen && <ActiveChatList chats={indexedChats} connection={connection}
        onClose={() => setActiveChatsOpen(false)} onSelect={id => {
          setActiveChatsOpen(false);
          onSelectChat(id);
          onCloseMobile();
        }}/>}
      {pinnedOpen && <PinnedChatDialog
        chats={pinnedChats} busy={pinBusy} notice={pinNotice} onClose={closePinnedDialog}
        onOpen={chatId => { setPinnedOpen(false); onSelectChat(chatId); onCloseMobile(); }}
        onUnpin={chat => updatePin(chat, false)} />}
      {archiveOpen && <ModalDialog label={archiveBatchOpen ? 'まとめてアーカイブ' : 'アーカイブ済みのチャット'}
        size="modal-lg" onClose={closeArchive}>
        {archiveBatchOpen ? <BatchArchivePanel chats={archiveCandidates} onBack={closeArchive}
          onArchive={updateArchiveBatch}/> : <>
        <div className="modal-head">
          <h3 ref={archiveHeading} tabIndex={-1}>アーカイブ済みのチャット</h3>
          <button type="button" className="icon-btn" aria-label="閉じる" onClick={() => setArchiveOpen(false)}><CloseIcon size={18}/></button>
        </div>
        <div className="modal-body sidebar-archive">
          <p className="muted-sm">非表示にしたチャットです。内容や実行中の処理は変わりません。履歴検索からも開けます。</p>
          <button type="button" className="btn btn-secondary sidebar-archive-batch-trigger"
            disabled={!archiveCandidates.length || Boolean(archiveBusy)} onClick={() => setArchiveBatchOpen(true)}>まとめてアーカイブ</button>
          {archiveNotice && <p className="muted-xs" role={archiveNotice.failed ? 'alert' : 'status'}>{archiveNotice.text}</p>}
          {!archivedChats.length ? <p className="muted-sm">アーカイブ済みのチャットはありません。</p> : <ul>
            {archivedChats.map(chat => <li key={chat.id}>
              <button type="button" className="sidebar-archive-open" onClick={() => {
                setArchiveOpen(false);
                onSelectChat(chat.id);
                onCloseMobile();
              }}>
                <span className="truncate">{chat.title}</span>
                {chat.projectId && <small className="muted-xs truncate">{projectById.get(chat.projectId)?.name}</small>}
              </button>
              <button type="button" className="btn btn-secondary"
                aria-label={`「${chat.title}」を履歴に戻す`} disabled={Boolean(archiveBusy)} onClick={() => {
                  archiveHeading.current?.focus({preventScroll:true});
                  void updateArchive(chat, false);
                }}>履歴に戻す</button>
            </li>)}
          </ul>}
        </div>
        </>}
      </ModalDialog>}
      {actionsChat && chatActions && <dialog
        id={chatActionsId}
        ref={actionsDialogRef}
        className={`chat-row-actions-dialog${chatActions.preview ? ' chat-row-actions-preview-dialog' : ''}`}
        data-desktop={desktopLayout || undefined}
        aria-label={`「${actionsChat.title}」の操作`}
        onCancel={event => { event.preventDefault(); dismissChatActions(); }}
        onPointerDown={event => { actionsBackdropPress.current = event.currentTarget === event.target; }}
        onClick={event => {
          if (actionsBackdropPress.current && event.currentTarget === event.target) dismissChatActions();
          actionsBackdropPress.current = false;
        }}
      >
        {chatActions.preview && <div className="chat-row-preview-scrim" aria-hidden="true" />}
        <div className={chatActions.preview ? 'chat-row-preview-stack' : undefined}>
          {chatActions.preview && <RowPreview key={`${user.id}:${actionsChat.id}`} chatId={actionsChat.id} />}
          <div className="chat-row-actions-content" tabIndex={-1}>
            <button type="button" aria-label={`「${actionsChat.title}」の名前を変更`} onClick={() => {
              if (closingActions.current === actionsDialogRef.current) return;
              closeChatActions(false);
              beginRename(actionsChat);
            }}>
              <span>名前を変更</span><PencilIcon size={17} />
            </button>
            {!actionsChat.archivedAt && <button type="button"
              aria-label={actionsChat.pinnedAt == null ? `「${actionsChat.title}」をピン留め` : `「${actionsChat.title}」のピン留めを解除`}
              disabled={pinBusy} onClick={() => {
                if (closingActions.current === actionsDialogRef.current || !chatActions.trigger.isConnected || pinRequest.current) return;
                closeChatActions(false);
                focusHistoryFallback();
                void updatePin(actionsChat, actionsChat.pinnedAt == null);
              }}>
              <span>{actionsChat.pinnedAt == null ? 'ピン留め' : 'ピン留めを解除'}</span><PushpinIcon />
            </button>}
            <button type="button" aria-label={actionsChat.archivedAt
              ? `「${actionsChat.title}」を履歴に戻す`
              : `「${actionsChat.title}」をアーカイブ`}
              disabled={Boolean(archiveBusy)} onClick={() => {
                if (closingActions.current === actionsDialogRef.current || !chatActions.trigger.isConnected) return;
                const archived = !actionsChat.archivedAt;
                closeChatActions(false);
                (archiveTrigger.current ?? sidebarRef.current?.querySelector('button'))?.focus({preventScroll:true});
                void updateArchive(actionsChat, archived);
              }}>
              <span>{actionsChat.archivedAt ? '履歴に戻す' : 'アーカイブ'}</span><ArchiveGlyph/>
            </button>
            <button type="button" className="chat-row-actions-delete" aria-label={`「${actionsChat.title}」を削除`} onClick={() => {
              if (closingActions.current === actionsDialogRef.current || pendingChatDeletionIds.has(actionsChat.id) || !chatActions.trigger.isConnected) return;
              if (!confirmConversationDelete(actionsChat.title)) return;
              closeChatActions();
              onDeleteChat(actionsChat.id, chatActions.trigger);
            }}>
              <span>削除</span><TrashIcon size={17} />
            </button>
          </div>
        </div>
      </dialog>}
      {searchOpen && <HistorySearchDialog key={user.id} chats={chats} deletedChatIds={deletedChatIds} activeChatId={activeChatId} nativeDrawer={nativeDrawer}
        onClose={onCloseHistory} onSelect={chatId => {
          onCloseHistory();
          onSelectChat(chatId);
          onCloseMobile();
          if (openMobile) window.requestAnimationFrame(() => {
            document.querySelector<HTMLButtonElement>('.header-bar .mobile-only[aria-controls="main-sidebar"]')?.focus({ preventScroll: true });
          });
        }}/> }
    </>
  );
});
