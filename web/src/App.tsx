import { channelStorageKey, mountedBeta, reloadStorageKey, sharedBetaBackend, stableUiPath } from './utils/channel';
import { notifyEditRequestsChanged } from './api/workspace';
import React, { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, getCsrfToken } from './api/client';
import { SyncSocketClient, type WsConnectionStatus } from './api/ws';
import { AgyOnboarding } from './components/AgyOnboarding';
import { AuthScreen } from './components/AuthScreen';
import { useVisualViewport } from './hooks/useVisualViewport';
import { useStopRequests } from './hooks/useStopRequests';
import { useSharedBetaSession } from './hooks/useSharedBetaSession';
import { useWebAccent } from './hooks/useWebAccent';

import type { WorkspaceMode } from './components/ArtifactWorkspace/types';

const ArtifactWorkspace = React.lazy(() =>
  import('./components/ArtifactWorkspace').then((m) => ({ default: m.ArtifactWorkspace }))
);
import { ChatView } from './components/ChatView';
import { ConversationExport } from './components/ConversationExport';
import { makeChatExport } from './utils/chatExport';
import { MobileWorkspaceBar } from './components/MobileWorkspaceBar';
import { ModalDialog } from './components/ModalDialog';
import { RenderBoundary } from './components/RenderBoundary';
import { HeaderBar } from './components/HeaderBar';
import { confirmConversationDelete } from './utils/confirmConversationDelete';
import { copyPrivateChatLink } from './utils/privateChatLink';
import { DesktopModelSlot } from './components/EffortBar';
import { captureTranscriptFindAnchor, TranscriptFind } from './components/TranscriptFind';
import { ProjectModal } from './components/ProjectModal';
import { SettingsModal } from './components/SettingsModal';
import { Sidebar } from './components/Sidebar';
import './styles/chat-deletion-feedback.css';
import { SkillsModal } from './components/SkillsModal';
import { McpModal } from './components/McpModal';
import { triggerHaptic } from './utils/haptics';
import {
  ensurePushSubscribed,
  getActivePushSubscription,
  getDevicePushSyncStatus,
  hasDisplayedNotificationTag,
  isNotificationSupported,
  isPushSupported,
  showBrowserNotification,
  unsubscribePushOnDevice,
} from './utils/notifications';
import {
  clearAllViewerCaches,
  invalidateChatViewerCache,
  isStaleArtifactVersion,
  artifactVersionKey,
  notifyArtifactUpdated,
  seedChatArtifacts,
  setViewerCacheUser,
} from './utils/viewerCache';
import { hasComposerDraft as hasDraftContent, readComposerDraft, readComposerRecoveries, writeComposerRecord, writeComposerRecoveries } from './utils/composerDraftStorage';
import { newerMessage } from './utils/messageSnapshot';
import { isBuiltinReadinessCode } from './utils/builtinReadiness';
import { persistRecoveryAcknowledgement, wasRecoveryAcknowledged, type ComposerDraft, type RecoveredComposerDraft } from './utils/recoveredDraft';
import { readPendingPrompts, savePendingPrompts, SendOutcomeUnknownError, type PendingPrompt } from './utils/pendingPromptReceipt';
import type {
  AgyLoginFlowState,
  AgyProfile,
  ArtifactRecord,
  AttachmentRef,
  AvailableCommandItem,
  BootstrapResponse,
  BuiltinReadinessErrorInfo,
  ChatRecord,
  MessageActivity,
  MessageRecord,
  ParsedSessionOptions,
  PendingElicitationRecord,
  PendingPermissionRecord,
  ProjectRecord,
  QuotaSnapshotRecord,
  RunRecord,
  SandboxStatus,
  SessionRestoreErrorInfo,
  SkillsListResponse,
  SyncEventEnvelope,
  ToolCallItem,
  UserPreferences,
  WebUser,
  WsIncomingMessage,
} from './types';

function builtinReadinessFrom(error: unknown): BuiltinReadinessErrorInfo | null {
  return error instanceof ApiError && isBuiltinReadinessCode(error.code)
    ? { code: error.code, message: error.message }
    : null;
}

function applyThemeToDocument(theme: 'system' | 'light' | 'dark'): void {
  const prefersDark =
    typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const effective = theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = effective;
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    const tokens = getComputedStyle(document.documentElement);
    const canvas = tokens.getPropertyValue('--ios-canvas').trim() || tokens.getPropertyValue('--bg-canvas').trim();
    if (canvas) metaTheme.setAttribute('content', canvas);
  }
}

function mergeDeltaText(existing: string, offset: number, chunk: string): { next: string; gapDetected: boolean } {
  if (offset === existing.length) {
    return { next: existing + chunk, gapDetected: false };
  }
  if (offset < existing.length) {
    const end = offset + chunk.length;
    if (end <= existing.length) {
      return { next: existing, gapDetected: false };
    }
    return { next: existing + chunk.slice(existing.length - offset), gapDetected: false };
  }
  // If an intermediate delta was missed between snapshot HTTP & WS attach
  return { next: existing, gapDetected: true };
}

type LiveMessage = MessageRecord & { deltaGap?: true; optimisticPop?: true };

type ChatDeletionTarget = { ownerId: string; chatId: string; title: string };
type ChatDeletionAttempt = ChatDeletionTarget & { trigger: HTMLButtonElement; removed: boolean };
type ChatDeletionNotice = { ownerId: string; chatId: string; kind: 'info' | 'error' | 'uncertain'; text: string };

function ChatDeletionFeedback({ notice, pendingText, drawerOpen }: {
  notice: ChatDeletionNotice | null;
  pendingText: string | null;
  drawerOpen: boolean;
}) {
  const regionRef = useRef<HTMLDivElement>(null);
  const visible = Boolean(notice || pendingText);

  useLayoutEffect(() => {
    const region = regionRef.current;
    if (!visible || !region) return;
    const shell = region.closest('.app-shell');
    const header = shell?.querySelector('.header-bar');
    const drawer = shell?.querySelector('#main-sidebar');
    const drawerScroll = drawer?.querySelector('.sidebar-scroll');
    if (!header) return;

    const place = () => {
      const headerHeight = header.getBoundingClientRect().height;
      let drawerControlsHeight = 0;
      if (drawerOpen && drawer && drawerScroll && document.documentElement.dataset.layoutMode === 'mobile') {
        // Leave the drawer's top controls unobscured. Its footer lives after
        // the independently scrolling list and isn't part of the top inset.
        drawerControlsHeight = drawerScroll.getBoundingClientRect().top - drawer.getBoundingClientRect().top;
      }
      region.style.setProperty('--chat-deletion-header-height', `${Math.ceil(Math.max(headerHeight, drawerControlsHeight))}px`);
    };

    place();
    const observer = new ResizeObserver(place);
    observer.observe(header);
    if (drawerOpen && drawer && drawerScroll) {
      observer.observe(drawer);
      observer.observe(drawerScroll);
    }
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [visible, drawerOpen]);

  return (
    <div ref={regionRef} className="chat-deletion-feedback" aria-live="polite" aria-atomic="true">
      {visible && <div className="chat-deletion-feedback-surface"
        data-chat-deletion-feedback={notice?.kind ?? 'pending'}>
        {notice?.text}
        {notice && pendingText && <br />}
        {pendingText}
      </div>}
    </div>
  );
}

const chatDeletionKey = (ownerId: string, chatId: string) => JSON.stringify([ownerId, chatId]);

/** Delayed snapshots must not reverse newer sidebar metadata. Active work
 * is synchronized separately and must never be inferred from a settings write. */
function withCurrentChatMetadata(current: ChatRecord | undefined, next: ChatRecord): ChatRecord {
  if (!current || current.updatedAt <= next.updatedAt) return next;
  return { ...next, title: current.title, archivedAt: current.archivedAt, pinnedAt: current.pinnedAt, updatedAt: current.updatedAt };
}

function upsertMessage(messages: LiveMessage[], incoming: MessageRecord): LiveMessage[] {
  const idx = messages.findIndex(
    (message) =>
      message.id === incoming.id ||
      (incoming.clientMessageId !== null && message.clientMessageId === incoming.clientMessageId)
  );
  if (idx < 0) {
    return [...messages, incoming];
  }
  const existing = messages[idx];
  const merged: LiveMessage =
    existing.id === incoming.id
      ? newerMessage(existing, incoming)
      : incoming;
  if (existing.optimisticPop) {
    merged.optimisticPop = true;
  }
  const copy = [...messages];
  copy[idx] = merged;
  return copy;
}

const betaReleaseTag = typeof document !== 'undefined'
  ? document.querySelector<HTMLMetaElement>('meta[name="agy-beta-release"]')?.content
  : undefined;
const betaReleaseLabel = /^beta-v(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/.test(betaReleaseTag ?? '')
  ? `ベータ版 ${betaReleaseTag!.slice(5)}`
  : 'ベータ版';

const desktopSidebarCollapseKey = (ownerId: string) => channelStorageKey('agy:desktop-sidebar:collapse:' + ownerId);

function readDesktopSidebarCollapse(ownerId: string) {
  try { return localStorage.getItem(desktopSidebarCollapseKey(ownerId)) === '1'; }
  catch { return false; }
}

export const App: React.FC = () => {
  const [bootstrapping, setBootstrapping] = useState(true);
  const [bootstrapFailed, setBootstrapFailed] = useState(false);
  const [bootstrapAttempt, setBootstrapAttempt] = useState(0);
  const [bootstrapMeta, setBootstrapMeta] = useState<Pick<
    BootstrapResponse,
    'userCount' | 'allowPublicSignup' | 'agyMode' | 'adminBeta'
  >>({
    userCount: 0,
    allowPublicSignup: false,
    agyMode: 'real',
  });

  const [user, setUser] = useState<WebUser | null>(null);
  const webAccent = useWebAccent(user?.id);
  const [agyProfile, setAgyProfile] = useState<AgyProfile | null>(null);
  const [loginFlow, setLoginFlow] = useState<AgyLoginFlowState | null>(null);
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  const [sandboxStatus, setSandboxStatus] = useState<SandboxStatus | null>(null);

  const [chats, setChats] = useState<ChatRecord[]>([]);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [activeChatId, setActiveChatId] = useState<string | null>(null);
  const [findForChat, setFindForChat] = useState<string | null>(null);
  const transcriptStage = useRef<HTMLDivElement>(null);
  const [desktopModelSlot, setDesktopModelSlot] = useState<HTMLDivElement | null>(null);
  const findScroller = useCallback(() => transcriptStage.current?.querySelector<HTMLElement>('.messages-scroll') ?? null, []);
  const findAnchor = useRef<ReturnType<typeof captureTranscriptFindAnchor>>(null);
  useLayoutEffect(() => {
    findAnchor.current = null;
    setFindForChat(null);
  }, [activeChatId, user?.id]);
  const [draftProjectId, setDraftProjectId] = useState<string | null>(null);
  const [draftCreatedChat, setDraftCreatedChat] = useState<ChatRecord | null>(null);
  const [draftResetToken, setDraftResetToken] = useState(0);

  const [messages, setMessages] = useState<LiveMessage[]>([]);
  const [exportLoaded, setExportLoaded] = useState<{ ownerId: string; chatId: string } | null>(null);
  const [exportSnapshot, setExportSnapshot] = useState<{
    ownerId: string; chatId: string; snapshot: ReturnType<typeof makeChatExport>;
  } | null>(null);
  useLayoutEffect(() => setExportSnapshot(null), [user?.id, activeChatId]);

  const [artifacts, setArtifacts] = useState<ArtifactRecord[]>([]);
  const [pendingPermissions, setPendingPermissions] = useState<PendingPermissionRecord[]>([]);
  const [pendingElicitations, setPendingElicitations] = useState<PendingElicitationRecord[]>([]);
  const [activeRun, setActiveRun] = useState<RunRecord | null>(null);
  // Every native snapshot belongs to the chat that supplied it. Check
  // ownership during render, before a switch effect or network reply can run.
  const [nativeSession, setNativeSession] = useState<{ chatId: string; options: ParsedSessionOptions } | null>(null);
  const sessionOptions = nativeSession?.chatId === activeChatId ? nativeSession.options : null;
  const publishNativeOptions = useCallback((chatId: string, options: ParsedSessionOptions | null) => {
    setNativeSession(options ? { chatId, options } : null);
  }, []);
  const [userOptions, setUserOptions] = useState<ParsedSessionOptions | null>(null);
  const [contextUsage, setContextUsage] = useState<{ used: number; size: number } | null>(null);

  const [quota, setQuota] = useState<QuotaSnapshotRecord | null>(null);
  const [quotaRefreshing, setQuotaRefreshing] = useState(false);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [chatLoadError, setChatLoadError] = useState<string | null>(null);
  const [sessionRestoreErrorsByChat, setSessionRestoreErrorsByChat] = useState<
    Record<string, SessionRestoreErrorInfo>
  >({});
  const sessionRestoreErrorsByChatRef = useRef<Record<string, SessionRestoreErrorInfo>>({});
  sessionRestoreErrorsByChatRef.current = sessionRestoreErrorsByChat;
  const setSessionRestoreErrorForChat = useCallback(
    (targetChatId: string, info: SessionRestoreErrorInfo | null) => {
      if (!targetChatId) return;
      setSessionRestoreErrorsByChat((prev) => {
        if (!info) {
          if (!(targetChatId in prev)) return prev;
          const next = { ...prev };
          delete next[targetChatId];
          return next;
        }
        return { ...prev, [targetChatId]: info };
      });
    },
    []
  );
  const [builtinReadinessErrorsByChat, setBuiltinReadinessErrorsByChat] = useState<
    Record<string, BuiltinReadinessErrorInfo>
  >({});
  const [userBuiltinReadinessError, setUserBuiltinReadinessError] = useState<BuiltinReadinessErrorInfo | null>(null);
  // The GET detail check and durable events share the same user sequence.
  // A new tab may replay historical failures after its live detail already
  // proved readiness; do not let those events reverse the newer result.
  const builtinReadinessUserSeqRef = useRef(new Map<string, number>());
  const builtinReadinessDetailChecksRef = useRef(new Map<string, number>());
  const builtinReadinessDetailOrdinalRef = useRef(0);
  const observeBuiltinReadinessEvent = useCallback((chatId: string, userSeq: number): boolean => {
    if (!Number.isSafeInteger(userSeq)) return true; // legacy sync transport
    const seen = builtinReadinessUserSeqRef.current.get(chatId) ?? -1;
    if (userSeq <= seen) return false;
    builtinReadinessUserSeqRef.current.set(chatId, userSeq);
    return true;
  }, []);
  const setBuiltinReadinessErrorForChat = useCallback(
    (chatId: string, info: BuiltinReadinessErrorInfo | null) => {
      if (info) setSessionRestoreErrorForChat(chatId, null);
      setBuiltinReadinessErrorsByChat((prev) => {
        if (!info) {
          if (!(chatId in prev)) return prev;
          const next = { ...prev };
          delete next[chatId];
          return next;
        }
        if (prev[chatId]?.code === info.code && prev[chatId]?.message === info.message) return prev;
        return { ...prev, [chatId]: info };
      });
    },
    [setSessionRestoreErrorForChat]
  );
  const [sessionRecoveryBusy, setSessionRecoveryBusy] = useState(false);
  type RecoveryQueues = Record<string, RecoveredComposerDraft[]>;
  const recoveredDraftSeqRef = useRef(0);
  const recoveryQueueStoreRef = useRef(new Map<string, RecoveryQueues>());
  const unsavedRecoveryChatsRef = useRef(new Map<string, Set<string>>());
  const [recoveredDraftsByOwner, setRecoveredDraftsByOwner] = useState<Record<string, RecoveryQueues>>({});
  const recoveredDraftsByChat = user ? recoveredDraftsByOwner[user.id] : undefined;
  const getRecoveryQueues = useCallback((ownerId: string) => {
    const current = recoveryQueueStoreRef.current.get(ownerId);
    if (current) return current;
    const loaded = readComposerRecoveries(ownerId);
    for (const items of Object.values(loaded)) {
      for (const item of items) recoveredDraftSeqRef.current = Math.max(recoveredDraftSeqRef.current, item.token);
    }
    recoveryQueueStoreRef.current.set(ownerId, loaded);
    return loaded;
  }, []);
  const publishRecoveryQueue = useCallback((ownerId: string, chatId: string, items: RecoveredComposerDraft[], saved: boolean) => {
    const unsaved = unsavedRecoveryChatsRef.current.get(ownerId) ?? new Set<string>();
    if (saved) unsaved.delete(chatId);
    else unsaved.add(chatId);
    if (unsaved.size) unsavedRecoveryChatsRef.current.set(ownerId, unsaved);
    else unsavedRecoveryChatsRef.current.delete(ownerId);
    const next = { ...getRecoveryQueues(ownerId) };
    if (items.length) next[chatId] = items;
    else delete next[chatId];
    recoveryQueueStoreRef.current.set(ownerId, next);
    setRecoveredDraftsByOwner((previous) => ({ ...previous, [ownerId]: next }));
  }, [getRecoveryQueues]);
  useEffect(() => {
    if (!user?.id) return;
    const ownerId = user.id;
    const queues = getRecoveryQueues(ownerId);
    setRecoveredDraftsByOwner((previous) => ({ ...previous, [ownerId]: queues }));
  }, [getRecoveryQueues, user?.id]);
  const deletedDraftChatsRef = useRef(new Map<string, ReadonlySet<string>>());
  const [deletedDraftChatsByOwner, setDeletedDraftChatsByOwner] = useState(deletedDraftChatsRef.current);
  const deletedDraftChats = user ? deletedDraftChatsByOwner.get(user.id) : undefined;
  const forgetDeletedChatDrafts = useCallback((chatId: string, ownerId = userIdRef.current) => {
    if (!ownerId) return;
    const saved = writeComposerRecord(ownerId, chatId, undefined, []);
    publishRecoveryQueue(ownerId, chatId, [], saved);
    const previous = deletedDraftChatsRef.current.get(ownerId);
    if (previous?.has(chatId)) return;
    const deleted = new Map(deletedDraftChatsRef.current).set(ownerId, new Set(previous).add(chatId));
    deletedDraftChatsRef.current = deleted;
    setDeletedDraftChatsByOwner(deleted);
  }, [publishRecoveryQueue]);
  const acceptOwnerChatList = useCallback((ownerId: string, records: ChatRecord[]) => {
    if (userIdRef.current !== ownerId || records.some(chat => chat.userId !== ownerId)) return;
    setChats(previous => {
      if (userIdRef.current !== ownerId) return previous;
      const removed = deletedDraftChatsRef.current.get(ownerId);
      // The list may have been read before the durable deletion arrived.
      const byId = new Map(previous.map(chat => [chat.id, chat]));
      return records.filter(chat => !removed?.has(chat.id))
        .map(chat => withCurrentChatMetadata(byId.get(chat.id), chat));
    });
  }, []);
  const queueRecoveredDraft = useCallback((ownerId: string, chatId: string, draft: ComposerDraft) => {
    if (deletedDraftChatsRef.current.get(ownerId)?.has(chatId) || !hasDraftContent(draft)) return;
    const waiting = getRecoveryQueues(ownerId)[chatId] ?? [];
    if (draft.recoveryEventId && waiting.some((item) => item.recoveryEventId === draft.recoveryEventId)) return;
    const next = [...waiting, { ...draft, chatId, token: ++recoveredDraftSeqRef.current }];
    publishRecoveryQueue(ownerId, chatId, next, writeComposerRecoveries(ownerId, chatId, next));
  }, [getRecoveryQueues, publishRecoveryQueue]);
  const consumeRecoveredDraft = useCallback((ownerId: string, chatId: string, token: number) => {
    const waiting = getRecoveryQueues(ownerId)[chatId];
    if (!waiting?.some((item) => item.token === token)) return;
    const next = waiting.filter((item) => item.token !== token);
    publishRecoveryQueue(ownerId, chatId, next, writeComposerRecoveries(ownerId, chatId, next));
  }, [getRecoveryQueues, publishRecoveryQueue]);
  const swapRecoveredDraft = useCallback((ownerId: string, chatId: string, token: number, draft: ComposerDraft): boolean => {
    const waiting = getRecoveryQueues(ownerId)[chatId] ?? [];
    const selected = waiting.find((item) => item.token === token);
    if (!selected || deletedDraftChatsRef.current.get(ownerId)?.has(chatId)) return false;
    const remaining = waiting.filter((item) => item.token !== token);
    if (hasDraftContent(draft)) remaining.push({ ...draft, chatId, token: ++recoveredDraftSeqRef.current });
    const adopted = { text: selected.text, attachments: selected.attachments, recoveryEventId: selected.recoveryEventId, projectId: selected.projectId };
    if (!writeComposerRecord(ownerId, chatId, adopted, remaining)) return false;
    publishRecoveryQueue(ownerId, chatId, remaining, true);
    if (chatId === '__new__' && userIdRef.current === ownerId) setDraftProjectId(adopted.projectId ?? null);
    return true;
  }, [getRecoveryQueues, publishRecoveryQueue]);
  const acknowledgedRecoveriesRef = useRef(new Map<string, Set<string>>());
  const acknowledgeRecovery = useCallback((ownerId: string, eventId: string | undefined) => {
    if (!eventId) return;
    const ids = acknowledgedRecoveriesRef.current.get(ownerId) ?? new Set<string>();
    if (ids.has(eventId)) return;
    ids.add(eventId);
    acknowledgedRecoveriesRef.current.set(ownerId, ids);
    persistRecoveryAcknowledgement(ownerId, eventId);
  }, []);

  const pendingSendStoreRef = useRef(new Map<string, PendingPrompt[]>());
  const sendingPromptIdsRef = useRef(new Set<string>());
  const unsavedPendingOwnersRef = useRef(new Set<string>());
  const [pendingSendsByOwner, setPendingSendsByOwner] = useState<Record<string, PendingPrompt[]>>({});
  const [sendingPromptCount, setSendingPromptCount] = useState(0);
  const publishPendingPrompts = useCallback((ownerId: string) => {
    const stored = pendingSendStoreRef.current.get(ownerId) ?? readPendingPrompts(ownerId);
    pendingSendStoreRef.current.set(ownerId, stored);
    const visible = stored.filter((item) => !sendingPromptIdsRef.current.has(item.clientMessageId));
    setPendingSendsByOwner((prev) => ({ ...prev, [ownerId]: visible }));
  }, []);
  const recordPendingPrompt = useCallback((ownerId: string, prompt: PendingPrompt, remove = false) => {
    const current = pendingSendStoreRef.current.get(ownerId) ?? readPendingPrompts(ownerId);
    const remaining = current.filter((item) => item.clientMessageId !== prompt.clientMessageId);
    const next = remove ? remaining : [...remaining, prompt];
    pendingSendStoreRef.current.set(ownerId, next);
    if (savePendingPrompts(ownerId, next) || next.length === 0) {
      unsavedPendingOwnersRef.current.delete(ownerId);
    } else {
      unsavedPendingOwnersRef.current.add(ownerId);
    }
  }, []);
  const markPendingPromptChatUnavailable = useCallback((ownerId: string, chatId: string) => {
    const existing = pendingSendStoreRef.current.get(ownerId) ?? readPendingPrompts(ownerId);
    const affected = existing.filter((item) => item.chatId === chatId && !item.chatUnavailable);
    if (!affected.length) return;
    for (const prompt of affected) recordPendingPrompt(ownerId, { ...prompt, chatUnavailable: true });
    publishPendingPrompts(ownerId);
  }, [publishPendingPrompts, recordPendingPrompt]);
  const dismissUnavailablePrompt = useCallback((clientMessageId: string) => {
    const ownerId = userIdRef.current;
    const item = ownerId && pendingSendStoreRef.current.get(ownerId)?.find((prompt) =>
      prompt.clientMessageId === clientMessageId && prompt.chatUnavailable);
    if (!ownerId || !item) return;
    acknowledgeRecovery(ownerId, item.recoveryEventId);
    recordPendingPrompt(ownerId, item, true);
    publishPendingPrompts(ownerId);
  }, [acknowledgeRecovery, publishPendingPrompts, recordPendingPrompt]);
  useEffect(() => {
    if (user?.id) publishPendingPrompts(user.id);
  }, [user?.id, publishPendingPrompts]);
  useEffect(() => {
    if (!user?.id) return;
    const ownerId = user.id;
    const recorded = pendingSendsByOwner[ownerId];
    if (!recorded?.length) return;
    const observedReceipts = recorded.filter((pending) => !pending.chatUnavailable && messages.some((message) =>
      message.userId === ownerId && message.chatId === pending.chatId && message.role === 'user' &&
      message.clientMessageId === pending.clientMessageId && !message.id.startsWith('optimistic-')));
    if (!observedReceipts.length) return;
    for (const receipt of observedReceipts) {
      acknowledgeRecovery(ownerId, receipt.recoveryEventId);
      recordPendingPrompt(ownerId, receipt, true);
    }
    publishPendingPrompts(ownerId);
  }, [acknowledgeRecovery, messages, pendingSendsByOwner, publishPendingPrompts, recordPendingPrompt, user?.id]);
  useEffect(() => {
    const warnIfUnsaved = (event: BeforeUnloadEvent) => {
      if (!user?.id || (!unsavedPendingOwnersRef.current.has(user.id) && !unsavedRecoveryChatsRef.current.has(user.id))) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warnIfUnsaved);
    return () => window.removeEventListener('beforeunload', warnIfUnsaved);
  }, [user?.id]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [optionErrors, setOptionErrors] = useState<ReadonlyMap<string, string>>(() => new Map());
  const optionScope = JSON.stringify([user?.id, activeChatId ?? null]);
  const setOptionError = useCallback((scope: string, message: string | null) => {
    setOptionErrors(previous => {
      if ((previous.get(scope) ?? null) === message) return previous;
      const next = new Map(previous);
      next.delete(scope);
      if (message) next.set(scope, message);
      if (next.size > 200) next.delete(next.keys().next().value!);
      return next;
    });
  }, []);

  const [pendingUpdateBuild, setPendingUpdateBuild] = useState<string | null>(null);
  const [pendingUpdateVersion, setPendingUpdateVersion] = useState<string | null>(null);
  const [appBuildInfo, setAppBuildInfo] = useState<{
    version: string;
    shortSha: string | null;
    buildId: string | null;
    builtAt: string | null;
  }>({
    version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0',
    shortSha:
      typeof __APP_COMMIT_SHA__ !== 'undefined' && __APP_COMMIT_SHA__ ? __APP_COMMIT_SHA__ : null,
    buildId: null,
    builtAt: null,
  });
  const [hasComposerDraft, setHasComposerDraft] = useState(false);
  const [hasProjectWork, setHasProjectWork] = useState(false);
  const [hasWorkspaceWork, setHasWorkspaceWork] = useState(false);

  const [wsStatus, setWsStatus] = useState<WsConnectionStatus>('disconnected');
  useLayoutEffect(() => {
    if (wsStatus !== 'connected') setExportSnapshot(null);
  }, [wsStatus]);
  const [wsClientId, setWsClientId] = useState<string>('local');
  const [sidebarMobileOpen, setSidebarMobileOpen] = useState(false);
  const [sidebarPreference, setSidebarPreference] = useState<{ ownerId: string; collapsed: boolean } | null>(null);
  const [historySearchOwnerId, setHistorySearchOwnerId] = useState<string | null>(null);
  const sidebarOwnerId = user?.id ?? null;
  const desktopSidebarCollapsed = useMemo(() => sidebarOwnerId !== null && (
    sidebarPreference?.ownerId === sidebarOwnerId ? sidebarPreference.collapsed : readDesktopSidebarCollapse(sidebarOwnerId)
  ), [sidebarOwnerId, sidebarPreference]);
  const historySearchOpen = sidebarOwnerId !== null && historySearchOwnerId === sidebarOwnerId;
  const [mobileHubOpen, setMobileHubOpen] = useState(false);
  const [mobileProjectsOpen, setMobileProjectsOpen] = useState(false);
  const handleMobileHubChange = useCallback((open: boolean) => {
    if (open) {
      // The tools surface hides the transcript. Retire Find rather than
      // mounting it again against an old numeric position on return.
      findAnchor.current = null;
      setFindForChat(null);
    }
    setMobileHubOpen(open);
  }, []);
  useLayoutEffect(() => { setMobileHubOpen(false); setMobileProjectsOpen(false); }, [user?.id]);
  useEffect(() => {
    if (!mobileHubOpen) return;
    const root = document.documentElement;
    const check = () => {
      if (root.dataset.layoutMode !== 'mobile' || root.dataset.deviceClass !== 'mobile-touch') {
        setMobileHubOpen(false);
      }
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(root, { attributes: true, attributeFilter: ['data-layout-mode', 'data-device-class'] });
    return () => observer.disconnect();
  }, [mobileHubOpen]);
  const sidebarMobileOpenRef = useRef(false);
  sidebarMobileOpenRef.current = sidebarMobileOpen;
  const deletingChatRef = useRef(new Map<string, ChatDeletionAttempt>());
  const [pendingChatDeletions, setPendingChatDeletions] = useState<ReadonlyMap<string, ChatDeletionTarget>>(new Map());
  const [chatDeletionNotice, setChatDeletionNotice] = useState<ChatDeletionNotice | null>(null);
  const ownerPendingChatDeletions = useMemo(() => [...pendingChatDeletions.values()]
    .filter(target => target.ownerId === user?.id), [pendingChatDeletions, user?.id]);
  const pendingChatDeletionIds = useMemo(() => new Set(ownerPendingChatDeletions.map(target => target.chatId)),
    [ownerPendingChatDeletions]);
  const stopShowingChatDeletion = useCallback((key: string) => {
    setPendingChatDeletions(previous => {
      if (!previous.has(key)) return previous;
      const next = new Map(previous);
      next.delete(key);
      return next;
    });
  }, []);
  useEffect(() => {
    if (!chatDeletionNotice) return;
    const timeout = window.setTimeout(() => {
      setChatDeletionNotice(current => current === chatDeletionNotice ? null : current);
    }, chatDeletionNotice.kind === 'info' ? 3500 : 7000);
    return () => window.clearTimeout(timeout);
  }, [chatDeletionNotice]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [skillsModalScope, setSkillsModalScope] = useState<'global' | 'workspace' | null>(null);
  const [mcpModalMode, setMcpModalMode] = useState<'global' | 'chat' | null>(null);
  const [skillsState, setSkillsState] = useState<{
    ownerId: string;
    chatId: string | null;
    projectId: string | null;
    data: SkillsListResponse;
  } | null>(null);
  const skillsListRequest = useRef(0);
  const [externalDraftCommand, setExternalDraftCommand] = useState<{ slug: string; token: number } | null>(
    null
  );
  const [projectModalTarget, setProjectModalTarget] = useState<ProjectRecord | null | undefined>(
    undefined
  );
  const [viewerArtifact, setViewerArtifact] = useState<ArtifactRecord | null>(null);
  const [viewerInitialMode, setViewerInitialMode] = useState<WorkspaceMode>('view');

  const activeChatIdRef = useRef<string | null>(null);
  activeChatIdRef.current = activeChatId;
  const activeChatRef = useRef<ChatRecord | null>(null);
  const draftProjectIdRef = useRef<string | null>(null);
  draftProjectIdRef.current = draftProjectId;
  const chatsRef = useRef<ChatRecord[]>([]);
  chatsRef.current = chats;
  const messagesRef = useRef<LiveMessage[]>([]);
  messagesRef.current = messages;
  const activeRunRef = useRef<RunRecord | null>(null);
  activeRunRef.current = activeRun;
  const pendingPermissionsRef = useRef<PendingPermissionRecord[]>([]);
  pendingPermissionsRef.current = pendingPermissions;
  const pendingElicitationsRef = useRef<PendingElicitationRecord[]>([]);
  pendingElicitationsRef.current = pendingElicitations;
  const draftCreatedChatRef = useRef<ChatRecord | null>(null);
  draftCreatedChatRef.current = draftCreatedChat;
  const chatSwitchSeqRef = useRef<number>(0);
  const urlHydratedUserIdRef = useRef<string | null>(null);
  const effectiveProjectIdRef = useRef<string | null>(null);
  const selectedModelIdRef = useRef<string>('');
  const selectedEffortValueRef = useRef<string>('');
  const skipNextLoadChatIdRef = useRef<string | null>(null);
  const localNotifiedRunsRef = useRef<Set<string>>(new Set());
  const receivedPushTagsRef = useRef<Set<string>>(new Set());
  const pushServerSyncedRef = useRef<boolean>(false);
  const pushFallbackTimersRef = useRef<Map<string, number>>(new Map());

  const initialBuildIdRef = useRef<string | null>(null);
  const initialVersionRef = useRef<string>(appBuildInfo.version);
  const lastHealthCheckRef = useRef<number>(0);
  const quotaRef = useRef<QuotaSnapshotRecord | null>(null);
  quotaRef.current = quota;
  const quotaRefreshingRef = useRef<object | null>(null);
  const quotaScopeRef = useRef({ key: '' });
  const profileRevisionRef = useRef<{ ownerId: string; updatedAt: number } | null>(null);
  const localSavedModelRef = useRef<{ ownerId: string; modelId: string } | null>(null);
  const agyAuthRef = useRef(false);
  agyAuthRef.current = agyProfile?.authStatus === 'authenticated';
  const prevAgyAuthRef = useRef(false);
  const preferencesRef = useRef<UserPreferences | null>(null);
  preferencesRef.current = preferences;
  const lastObservedChatRevision = useRef(new Map<string, number>());
  const observedNativeConfig = useRef(new Map<string, ParsedSessionOptions>());
  const acceptPreferences = useCallback((next: UserPreferences) => {
    if (preferencesRef.current?.userId === next.userId && preferencesRef.current.updatedAt > next.updatedAt) return false;
    preferencesRef.current = next;
    setPreferences(next);
    return true;
  }, []);

  const userIdRef = useRef<string | null>(null);
  userIdRef.current = user?.id ?? null;
  const getCurrentOwner = useCallback(() => userIdRef.current, []);
  const stopRequests = useStopRequests(getCurrentOwner);
  const clearStopRequests = stopRequests.clear;
  const confirmStoppedRun = stopRequests.finish;
  const reconcileStoppedRun = stopRequests.reconcile;


  const wsRef = useRef<SyncSocketClient | null>(null);
  const reconnectSharedBetaSocket = useCallback(() => {
    const client = wsRef.current;
    client?.stop();
    client?.start();
  }, []);
  const sharedBetaSession = useSharedBetaSession(user?.id ?? null, reconnectSharedBetaSocket);
  const isReplayingHelloRef = useRef(false);

  const syncPushSubscription = useCallback(async (forceVerify = false) => {
    if (!userIdRef.current || !preferencesRef.current?.notifyOnResponse) {
      pushServerSyncedRef.current = false;
      wsRef.current?.setPushEndpoint(null);
      return;
    }
    if (!isNotificationSupported() || Notification.permission !== 'granted' || !isPushSupported()) {
      pushServerSyncedRef.current = false;
      wsRef.current?.setPushEndpoint(null);
      return;
    }
    try {
      if (forceVerify) {
        const status = await getDevicePushSyncStatus();
        if (status.registeredOnServer) {
          pushServerSyncedRef.current = true;
          wsRef.current?.setPushEndpoint(status.endpoint);
          return;
        }
      }
      const res = await ensurePushSubscribed();
      pushServerSyncedRef.current = res.subscribed;
      wsRef.current?.setPushEndpoint(res.subscribed ? (res.endpoint ?? null) : null);
    } catch {
      pushServerSyncedRef.current = false;
    }
  }, []);

  const notifyDesktopWithPushFallback = useCallback(
    (params: {
      dedupKey: string;
      tag: string;
      title: string;
      body: string;
      chatId: string;
      createdAt: number;
    }) => {
      if (isReplayingHelloRef.current) return;
      if (!preferencesRef.current?.notifyOnResponse) return;
      if (Date.now() - params.createdAt >= 30_000) return;
      if (!isNotificationSupported() || Notification.permission !== 'granted') return;
      if (localNotifiedRunsRef.current.has(params.dedupKey)) return;

      // Never show OS/browser notifications while the app itself is open and visible
      if (document.visibilityState === 'visible') return;

      if (localNotifiedRunsRef.current.size > 200) {
        localNotifiedRunsRef.current.clear();
      }
      localNotifiedRunsRef.current.add(params.dedupKey);

      const triggerLocal = () => {
        if (document.visibilityState === 'visible') return;
        void showBrowserNotification({
          title: params.title,
          body: params.body,
          tag: params.tag,
          chatId: params.chatId,
        });
      };

      if (!isPushSupported() || !pushServerSyncedRef.current) {
        triggerLocal();
        return;
      }

      if (receivedPushTagsRef.current.has(params.tag)) return;
      const existingTimer = pushFallbackTimersRef.current.get(params.tag);
      if (existingTimer !== undefined) {
        window.clearTimeout(existingTimer);
      }

      const timer = window.setTimeout(() => {
        pushFallbackTimersRef.current.delete(params.tag);
        if (receivedPushTagsRef.current.has(params.tag)) return;
        if (document.visibilityState === 'visible') return;
        void hasDisplayedNotificationTag(params.tag).then((shown) => {
          if (!shown && !receivedPushTagsRef.current.has(params.tag) && document.visibilityState !== 'visible') {
            triggerLocal();
          }
        });
      }, 1800);
      pushFallbackTimersRef.current.set(params.tag, timer);
    },
    []
  );

  const uploadingChatIdsRef = useRef(new Set<string>());
  const cleanupEmptyDraftChat = useCallback(() => {
    const draftChat = draftCreatedChatRef.current;
    if (!draftChat) return;
    draftCreatedChatRef.current = null;
    setDraftCreatedChat(null);
    const ownerId = userIdRef.current;
    if (uploadingChatIdsRef.current.has(draftChat.id) || (ownerId && readComposerDraft(ownerId, draftChat.id))) {
      // An attachment can materialize a chat before its first sent message.
      // Retain the server-side files and keep this draft reachable this session.
      setChats((prev) => prev.some((item) => item.id === draftChat.id) ? prev : [draftChat, ...prev]);
      return;
    }
    if (ownerId && pendingSendStoreRef.current.get(ownerId)?.some((item) => item.chatId === draftChat.id)) {
      return; // An unacknowledged turn still needs this exact owning chat for a safe replay.
    }
    if (
      activeChatIdRef.current !== draftChat.id ||
      (messagesRef.current.length === 0 && !activeRunRef.current)
    ) {
      invalidateChatViewerCache(draftChat.id);
      void api.deleteChat(draftChat.id).catch(() => {});
    }
  }, []);

  const notifyDetectedBuild = useCallback(
    (nextBuildId?: string | null, nextVersion?: string | null) => {
      if (!nextBuildId) return;
      if (!initialBuildIdRef.current) {
        initialBuildIdRef.current = nextBuildId;
        if (nextVersion) initialVersionRef.current = nextVersion;
        return;
      }
      if (nextBuildId !== initialBuildIdRef.current) {
        setPendingUpdateBuild((prev) => prev || nextBuildId);
        if (nextVersion && nextVersion !== initialVersionRef.current) {
          setPendingUpdateVersion((prev) => prev || nextVersion);
        }
      }
    },
    []
  );

  const applyAgyProfile = useCallback((profile: AgyProfile | null) => {
    const prior = profileRevisionRef.current;
    if (profile && prior?.ownerId === profile.userId && profile.updatedAt < prior.updatedAt) return;
    profileRevisionRef.current = profile ? { ownerId: profile.userId, updatedAt: profile.updatedAt } : null;
    const key = profile ? JSON.stringify([profile.userId, profile.authStatus, profile.authMethod, profile.accountLabel, profile.updatedAt]) : '';
    if (key !== quotaScopeRef.current.key) {
      quotaScopeRef.current = { key };
      quotaRefreshingRef.current = null;
      quotaRef.current = null;
      setQuota(null);
      setQuotaError(null);
      setQuotaRefreshing(false);
    }
    setAgyProfile(profile);
  }, []);

  const showQuota = useCallback((snapshot: QuotaSnapshotRecord | null) => {
    if (snapshot && (snapshot.userId !== userIdRef.current ||
      (quotaRef.current?.fetchedAt ?? 0) > snapshot.fetchedAt)) return;
    quotaRef.current = snapshot;
    setQuota(snapshot);
  }, []);

  const triggerQuotaRefresh = useCallback(async (auto: boolean, minAgeMs = 5 * 60 * 1000) => {
    const ownerId = userIdRef.current;
    if (!ownerId || !agyAuthRef.current || quotaRefreshingRef.current) return;
    const cur = quotaRef.current;
    if (auto && cur && cur.fetchedAt > 0 && cur.status === 'ok' && Date.now() - cur.fetchedAt < minAgeMs) return;
    const request = {};
    const scope = quotaScopeRef.current;
    const isCurrent = () => quotaRefreshingRef.current === request && quotaScopeRef.current === scope && userIdRef.current === ownerId;
    quotaRefreshingRef.current = request;
    setQuotaRefreshing(true);
    if (!auto) setQuotaError(null);
    try {
      const res = await api.refreshQuota(auto, auto ? minAgeMs : undefined);
      if (!isCurrent()) return;
      showQuota(res.quota);
      setQuotaError(res.quota.status === 'ok' ? null : res.quota.errorMessage ?? '利用枠を確認できませんでした。');
    } catch {
      if (isCurrent()) {
        setQuotaError('利用枠を更新できませんでした。通信を確認して再試行してください。');
      }
    } finally {
      if (quotaRefreshingRef.current === request) {
        quotaRefreshingRef.current = null;
        setQuotaRefreshing(false);
      }
    }
  }, [showQuota]);

  const loadSkillsList = useCallback(async (projectId?: string | null, chatId?: string | null) => {
    const ownerId = userIdRef.current;
    if (!ownerId) return;
    const scopeChat = chatId ?? null;
    const scopeProject = projectId ?? null;
    const request = ++skillsListRequest.current;
    try {
      const data = await api.listSkills({ projectId: scopeProject, chatId: scopeChat });
      if (request === skillsListRequest.current && userIdRef.current === ownerId &&
        activeChatIdRef.current === scopeChat && effectiveProjectIdRef.current === scopeProject &&
        data.chatId === scopeChat && data.projectId === scopeProject) {
        setSkillsState({ ownerId, chatId: scopeChat, projectId: scopeProject, data });
      }
    } catch {
      // ignore transient skill fetch failure
    }
  }, []);

  const loadWorkspaceLists = useCallback(async () => {
    const ownerId = userIdRef.current;
    if (!ownerId) return;
    const scope = quotaScopeRef.current;
    const [chatsRes, projRes, quotaRes] = await Promise.all([
      api.listChats(),
      api.listProjects(),
      api.getQuota(),
    ]);
    if (userIdRef.current !== ownerId || quotaRes.quota.userId !== ownerId ||
      chatsRes.chats.some(chat => chat.userId !== ownerId)) return;
    acceptOwnerChatList(ownerId, chatsRes.chats);
    setProjects(projRes.projects);
    if (scope === quotaScopeRef.current) showQuota(quotaRes.quota);
    if (
      agyAuthRef.current &&
      (!quotaRes.quota.fetchedAt || Date.now() - quotaRes.quota.fetchedAt >= 10_000)
    ) {
      void triggerQuotaRefresh(true, 10_000);
    }
  }, [acceptOwnerChatList, triggerQuotaRefresh, showQuota]);

  const loadChatDetail = useCallback(async (chatId: string) => {
    const ownerId = userIdRef.current;
    const requestedAt = Date.now();
    const priorNativeConfig = observedNativeConfig.current.get(chatId);
    const readinessCheck = ++builtinReadinessDetailOrdinalRef.current;
    builtinReadinessDetailChecksRef.current.set(chatId, readinessCheck);
    if (activeChatIdRef.current === chatId) {
      setChatLoadError(null);
    }
    let detail: Awaited<ReturnType<typeof api.getChat>>;
    try {
      detail = await api.getChat(chatId);
    } catch (err) {
      if (userIdRef.current !== ownerId) return;
      if (ownerId && err instanceof ApiError && err.status === 404 && err.code === 'NOT_FOUND') {
        markPendingPromptChatUnavailable(ownerId, chatId);
        forgetDeletedChatDrafts(chatId, ownerId);
      }
      if (activeChatIdRef.current === chatId) {
        setChatLoadError(
          err instanceof ApiError
            ? err.message
            : '会話履歴の読み込みに失敗しました。通信状態を確認して再試行してください。'
        );
      }
      return;
    }
    if (userIdRef.current !== ownerId || detail.chat.userId !== ownerId) return;
    const userSeq = detail.builtinReadinessUserSeq;
    const seen = builtinReadinessUserSeqRef.current.get(chatId) ?? -1;
    const checked = typeof userSeq === 'number' && Number.isSafeInteger(userSeq);
    if (builtinReadinessDetailChecksRef.current.get(chatId) === readinessCheck &&
      (checked ? userSeq >= seen : seen < 0)) {
      if (checked) builtinReadinessUserSeqRef.current.set(chatId, userSeq);
      setSessionRestoreErrorForChat(chatId, detail.sessionRestoreError ?? null);
      if (checked || detail.builtinReadinessError || detail.sessionOptions || detail.sessionRestoreError) {
        setBuiltinReadinessErrorForChat(chatId, detail.builtinReadinessError ?? null);
      }
    }
    if (activeChatIdRef.current !== chatId) return;
    if (ownerId) setExportLoaded({ ownerId, chatId });
    setChatLoadError(null);
    seedChatArtifacts(chatId, detail.artifacts);
    if (ownerId && detail.messages.length === 0 && readComposerDraft(ownerId, chatId)) {
      setChats((prev) => prev.some((item) => item.id === chatId) ? prev : [detail.chat, ...prev]);
    }
    setMessages((prev) => {
      if (prev.length === 0) return detail.messages;
      const prevById = new Map(prev.map((m) => [m.id, m]));
      const merged = detail.messages.map((incoming) => {
        const existing = prevById.get(incoming.id);
        if (!existing) return incoming;
        return newerMessage(existing, incoming);
      });
      const mergedIds = new Set(merged.map((m) => m.id));
      for (const existing of prev) {
        if (!mergedIds.has(existing.id) && existing.chatId === chatId && existing.updatedAt >= requestedAt) {
          merged.push(existing);
        }
      }
      return merged.sort((a, b) => a.createdAt - b.createdAt);
    });
    setArtifacts(prev => {
      const byId = new Map(prev.map(item => [item.id, item]));
      const incomingIds = new Set(detail.artifacts.map(item => item.id));
      const result = detail.artifacts.map(item => {
        const current = byId.get(item.id);
        return current && isStaleArtifactVersion(current, item) ? current : item;
      });
      for (const item of prev) {
        if (item.chatId === chatId && !incomingIds.has(item.id) && item.updatedAt >= requestedAt) result.push(item);
      }
      return result;
    });
    setViewerArtifact((cur) => {
      if (!cur || cur.chatId !== chatId) return cur;
      const latest = detail.artifacts.find((a) => a.id === cur.id);
      if (!latest) return cur;
      if (isStaleArtifactVersion(cur, latest) || artifactVersionKey(latest) === artifactVersionKey(cur)) return cur;
      return latest;
    });
    setPendingPermissions(detail.pendingPermissions);
    setPendingElicitations(detail.pendingElicitations ?? []);
    setActiveRun((cur) => {
      if (
        cur &&
        detail.activeRun &&
        cur.id === detail.activeRun.id &&
        (cur.status === 'running' || cur.status === 'awaiting_permission') &&
        detail.activeRun.status === 'queued'
      ) {
        return cur;
      }
      return detail.activeRun;
    });
    if (builtinReadinessDetailChecksRef.current.get(chatId) === readinessCheck &&
      observedNativeConfig.current.get(chatId) === priorNativeConfig) {
      publishNativeOptions(chatId, detail.sessionOptions);
    }
    if (
      detail.chat.contextSize !== null &&
      detail.chat.contextSize !== undefined &&
      detail.chat.contextSize > 0 &&
      detail.chat.contextUsed !== null &&
      detail.chat.contextUsed !== undefined
    ) {
      setContextUsage({ used: detail.chat.contextUsed, size: detail.chat.contextSize });
    } else {
      setContextUsage(null);
    }
    setChats((prev) =>
      prev.map((c) => (c.id === chatId ? { ...withCurrentChatMetadata(c, detail.chat), activeRun: detail.activeRun } : c))
    );
  }, [markPendingPromptChatUnavailable, setBuiltinReadinessErrorForChat, setSessionRestoreErrorForChat, forgetDeletedChatDrafts, publishNativeOptions]);

  // Isolate viewer caches strictly per authenticated WebUser
  useEffect(() => {
    setViewerCacheUser(user?.id ?? null);
  }, [user?.id]);

  useVisualViewport();

  // Apply the known presentation before the current surface paints.
  useLayoutEffect(() => {
    const theme = user && preferences?.userId === user.id ? preferences.theme : 'system';
    applyThemeToDocument(theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => {
      if (theme === 'system') {
        applyThemeToDocument('system');
      }
    };
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [user?.id, preferences?.userId, preferences?.theme]);

  // Initial bootstrap
  useEffect(() => {
    let active = true;
    const init = async () => {
      try {
        const betaCookie = sharedBetaBackend ? getCsrfToken() : null;
        const res = await api.bootstrap();
        if (!active) return;
        if (sharedBetaBackend && getCsrfToken() !== betaCookie) {
          window.location.replace('/');
          return;
        }
        if (!Number.isSafeInteger(res.userCount) || res.userCount < 0) throw new Error('INVALID_BOOTSTRAP');
        if (res.buildId) {
          initialBuildIdRef.current = res.buildId;
        }
        if (res.version) {
          initialVersionRef.current = res.version;
        }
        setAppBuildInfo((prev) => ({
          version: res.version || prev.version,
          shortSha: sharedBetaBackend ? prev.shortSha : (res.shortSha ?? prev.shortSha),
          buildId: res.buildId ?? prev.buildId,
          builtAt: res.builtAt ?? prev.builtAt,
        }));
        setBootstrapMeta({
          userCount: res.userCount,
          allowPublicSignup: res.allowPublicSignup,
          adminBeta: res.adminBeta,
          agyMode: res.agyMode,
        });
        if (res.authenticated && res.user && (!sharedBetaBackend || res.user.role === 'admin')) {
          setDraftProjectId(readComposerDraft(res.user.id, '__new__')?.projectId ?? null);
          setUser(res.user);
          applyAgyProfile(res.agyProfile);
          setPreferences(res.preferences);
          setLoginFlow(res.loginFlow);
          setSandboxStatus(res.sandbox ?? null);
        } else {
          setSandboxStatus(null);
        }
      } catch {
        if (active) setBootstrapFailed(true);
      } finally {
        if (active) setBootstrapping(false);
      }
    };
    void init();
    return () => {
      active = false;
    };
  }, [bootstrapAttempt, applyAgyProfile]);

  // Periodic + focus-based backend build check & PWA Service Worker update notification
  useEffect(() => {
    const onSwUpdate = () => {
      setPendingUpdateBuild((prev) => prev || 'sw-update');
    };
    window.addEventListener('agy:app-update-detected', onSwUpdate);

    const checkServerBuild = () => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastHealthCheckRef.current < 60_000) return;
      lastHealthCheckRef.current = now;
      void api
        .getHealth()
        .then((res) => {
          notifyDetectedBuild(res.buildId, res.version);
        })
        .catch(() => {});
    };

    const onVisibility = () => checkServerBuild();
    document.addEventListener('visibilitychange', onVisibility);
    const interval = window.setInterval(checkServerBuild, 5 * 60 * 1000);

    return () => {
      window.removeEventListener('agy:app-update-detected', onSwUpdate);
      document.removeEventListener('visibilitychange', onVisibility);
      clearInterval(interval);
    };
  }, [notifyDetectedBuild]);

  // Auto-reload safely when a new build is detected and no work is in progress
  const hasRecoveredDrafts = Object.values(recoveredDraftsByChat ?? {}).some((drafts) => drafts?.length);
  const hasUnsettledPrompt = sendingPromptCount > 0 || Boolean(user && (
    unsavedPendingOwnersRef.current.has(user.id) ||
    pendingSendsByOwner[user.id]?.some((prompt) => !prompt.chatUnavailable)
  ));
  const updateWaitReasons = [
    (hasComposerDraft || hasRecoveredDrafts) && '未送信の下書き',
    hasUnsettledPrompt && '送信結果の確認',
    ownerPendingChatDeletions.length > 0 && 'チャットの削除結果の確認',
    (hasProjectWork || hasWorkspaceWork) && '編集中のファイルやプロジェクト',
    activeRun && '処理中の回答',
    (settingsOpen || skillsModalScope || mcpModalMode) && '開いている設定',
  ].filter(Boolean).join('、');
  const isSafeToReload =
    Boolean(user) &&
    !hasComposerDraft &&
    !hasRecoveredDrafts &&
    !hasUnsettledPrompt &&
    ownerPendingChatDeletions.length === 0 &&
    !hasProjectWork &&
    !hasWorkspaceWork &&
    !settingsOpen &&
    !skillsModalScope &&
    !mcpModalMode &&
    !activeRun &&
    loginFlow?.status !== 'awaiting_url' &&
    loginFlow?.status !== 'awaiting_code' &&
    loginFlow?.status !== 'verifying';

  const canReloadNowRef = useRef(false);
  useLayoutEffect(() => {
    canReloadNowRef.current = isSafeToReload;
  }, [isSafeToReload]);

  useEffect(() => {
    if (!pendingUpdateBuild || !isSafeToReload) return;
    try {
      if (pendingUpdateBuild === 'sw-update') {
        const lastSwReload = Number(sessionStorage.getItem(reloadStorageKey('agy_last_sw_reload_ts')) || '0');
        if (Date.now() - lastSwReload < 30_000) return;
      } else if (sessionStorage.getItem(reloadStorageKey('agy_reloaded_build')) === pendingUpdateBuild) {
        return;
      }
    } catch {
      // continue if sessionStorage unavailable
    }

    const timer = window.setTimeout(() => {
      if (!canReloadNowRef.current) return;
      try {
        if (pendingUpdateBuild === 'sw-update') {
          sessionStorage.setItem(reloadStorageKey('agy_last_sw_reload_ts'), String(Date.now()));
        } else {
          sessionStorage.setItem(reloadStorageKey('agy_reloaded_build'), pendingUpdateBuild);
        }
      } catch {
        // ignore
      }
      window.location.reload();
    }, 900);

    return () => clearTimeout(timer);
  }, [pendingUpdateBuild, isSafeToReload]);

  // Load chats & projects when authenticated
  useEffect(() => {
    if (!user) return;
    void loadWorkspaceLists();
  }, [user?.id, loadWorkspaceLists]);

  // Open target chat from ?chatId=... query param or notification click events
  useEffect(() => {
    if (!user) {
      urlHydratedUserIdRef.current = null;
      return;
    }
    const params = new URLSearchParams(window.location.search);
    const targetChatId = params.get('chatId');
    urlHydratedUserIdRef.current = user.id;
    if (targetChatId) {
      chatSwitchSeqRef.current += 1;
      cleanupEmptyDraftChat();
      setDraftProjectId(null);
      setActiveChatId(targetChatId);
      setSidebarMobileOpen(false);
    }
  }, [user?.id, cleanupEmptyDraftChat]);

  // Keep selected chat reflected in URL (?chatId=...) so page reload restores it
  useEffect(() => {
    if (!user || urlHydratedUserIdRef.current !== user.id) return;
    const url = new URL(window.location.href);
    const desiredChatId = activeChatId;
    const currentParam = url.searchParams.get('chatId');
    if (desiredChatId) {
      if (currentParam !== desiredChatId) {
        url.searchParams.set('chatId', desiredChatId);
        window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } else if (currentParam !== null) {
      url.searchParams.delete('chatId');
      window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
    }
  }, [user?.id, activeChatId]);

  useEffect(() => {
    const onOpenChat = (e: Event) => {
      const chatId = (e as CustomEvent<{ chatId?: string }>).detail?.chatId;
      if (chatId) {
        chatSwitchSeqRef.current += 1;
        cleanupEmptyDraftChat();
        setDraftProjectId(null);
        setActiveChatId(chatId);
        setSidebarMobileOpen(false);
        setMobileHubOpen(false);
      }
    };
    window.addEventListener('agy:open-chat', onOpenChat);

    const onPopState = () => {
      if (!userIdRef.current) return;
      const params = new URLSearchParams(window.location.search);
      const nextChatId = params.get('chatId');
      chatSwitchSeqRef.current += 1;
      cleanupEmptyDraftChat();
      setDraftProjectId(null);
      setActiveChatId(nextChatId || null);
      setSidebarMobileOpen(false);
      setMobileHubOpen(false);
    };
    window.addEventListener('popstate', onPopState);

    const sw = !mountedBeta && typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    const onSwMessage = (event: MessageEvent) => {
      if (event.data && event.data.type === 'OPEN_CHAT' && typeof event.data.chatId === 'string') {
        chatSwitchSeqRef.current += 1;
        cleanupEmptyDraftChat();
        setDraftProjectId(null);
        setActiveChatId(event.data.chatId);
        setSidebarMobileOpen(false);
        setMobileHubOpen(false);
      } else if (event.data && event.data.type === 'PUSH_RECEIVED' && typeof event.data.tag === 'string') {
        if (receivedPushTagsRef.current.size > 200) {
          receivedPushTagsRef.current.clear();
        }
        receivedPushTagsRef.current.add(event.data.tag);
        const timer = pushFallbackTimersRef.current.get(event.data.tag);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          pushFallbackTimersRef.current.delete(event.data.tag);
        }
      } else if (event.data && event.data.type === 'PUSH_SUBSCRIPTION_CHANGED') {
        void syncPushSubscription(true);
      }
    };
    sw?.addEventListener('message', onSwMessage);

    return () => {
      window.removeEventListener('agy:open-chat', onOpenChat);
      window.removeEventListener('popstate', onPopState);
      sw?.removeEventListener('message', onSwMessage);
    };
  }, [cleanupEmptyDraftChat, syncPushSubscription]);

  // Automatically sync browser Push subscription if notifyOnResponse is ON and permission is already granted
  useEffect(() => {
    void syncPushSubscription(false);
    void getActivePushSubscription()
      .then((sub) => {
        wsRef.current?.setPushEndpoint(sub?.endpoint ?? null);
      })
      .catch(() => {});

    const sw = !mountedBeta && typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    const onControllerChange = () => {
      void syncPushSubscription(false);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && !pushServerSyncedRef.current) {
        void syncPushSubscription(false);
      }
    };
    const onEndpointChanged = (e: Event) => {
      const endpoint = (e as CustomEvent<string | null>).detail ?? null;
      wsRef.current?.setPushEndpoint(endpoint);
    };
    sw?.addEventListener('controllerchange', onControllerChange);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('agy:push-endpoint-changed', onEndpointChanged);
    return () => {
      sw?.removeEventListener('controllerchange', onControllerChange);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('agy:push-endpoint-changed', onEndpointChanged);
      for (const timer of pushFallbackTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      pushFallbackTimersRef.current.clear();
    };
  }, [user?.id, preferences?.notifyOnResponse, syncPushSubscription]);

  // Probe default model/effort options for welcome screen & run balanced visible quota refresh
  const isAgyAuthenticated = agyProfile?.authStatus === 'authenticated';
  useEffect(() => {
    const justAuthenticated = !prevAgyAuthRef.current && isAgyAuthenticated;
    prevAgyAuthRef.current = isAgyAuthenticated;

    if (!user || !isAgyAuthenticated) {
      setUserOptions(null);
      setUserBuiltinReadinessError(null);
      return;
    }

    let active = true;
    const ownerId = user.id;
    const scope = quotaScopeRef.current;
    const modelId = preferences?.defaultModelId ?? null;
    const isCurrent = () => active && userIdRef.current === ownerId &&
      quotaScopeRef.current === scope && (preferencesRef.current?.defaultModelId ?? null) === modelId;
    const reportUnverified = () => {
      const saved = localSavedModelRef.current;
      if (saved?.ownerId === ownerId && saved.modelId === modelId) {
        setOptionError(JSON.stringify([ownerId, null]), '既定のモデルを保存しました。利用できるか確認できませんでした。');
      }
    };
    void api.getAgyOptions(modelId).then((res) => {
      if (!isCurrent()) return;
      setUserBuiltinReadinessError(res.builtinReadinessError ?? null);
      if (res.sessionOptions) setUserOptions(res.sessionOptions);
      if (!res.builtinReadinessError && (!res.sessionOptions ||
        (modelId && res.sessionOptions.currentModelId !== modelId))) reportUnverified();
    }).catch((error: unknown) => {
      if (!isCurrent()) return;
      const readiness = builtinReadinessFrom(error);
      if (readiness) setUserBuiltinReadinessError(readiness);
      else reportUnverified();
    }).finally(() => {
      const saved = localSavedModelRef.current;
      if (isCurrent() && saved?.ownerId === ownerId && saved.modelId === modelId) localSavedModelRef.current = null;
    });

    if (justAuthenticated) {
      void triggerQuotaRefresh(true, 10_000);
    }

    const onVisibilityOrFocus = () => {
      if (document.visibilityState !== 'visible') return;
      void triggerQuotaRefresh(true, 20_000);
    };

    const interval = window.setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      void triggerQuotaRefresh(true, 55_000);
    }, 60_000);

    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    window.addEventListener('focus', onVisibilityOrFocus);
    return () => {
      active = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
    };
  }, [user?.id, isAgyAuthenticated, agyProfile?.updatedAt, preferences?.defaultModelId, triggerQuotaRefresh, setOptionError]);

  // Load detail when switching active chat
  useEffect(() => {
    if (!user || !activeChatId) {
      setMessages([]);
      setArtifacts([]);
      setPendingPermissions([]);
      setPendingElicitations([]);
      setActiveRun(null);
      setNativeSession(null);
      setContextUsage(null);
      return;
    }
    // The just-created draft destination starts with an empty, known history.
    if (skipNextLoadChatIdRef.current === activeChatId) {
      skipNextLoadChatIdRef.current = null;
      setExportLoaded({ ownerId: user.id, chatId: activeChatId });
      return;
    }
    setExportLoaded(null);
    setMessages([]);
    setArtifacts([]);
    setPendingPermissions([]);
    setPendingElicitations([]);
    setActiveRun(null);
    setContextUsage(null);
    void loadChatDetail(activeChatId);
  }, [user?.id, activeChatId, loadChatDetail]);

  const hasDeltaGap = messages.some((message) => message.deltaGap);
  useEffect(() => {
    if (!hasDeltaGap || !activeChatId) return;
    const timeout = window.setTimeout(() => {
      void loadChatDetail(activeChatId);
    }, 150);
    return () => window.clearTimeout(timeout);
  }, [hasDeltaGap, activeChatId, loadChatDetail]);

  const reconcileRemovedChat = useCallback((ownerId: string, chatId: string, wasAbsent = false) => {
    if (userIdRef.current !== ownerId) return;
    const key = chatDeletionKey(ownerId, chatId);
    const attempt = deletingChatRef.current.get(key);
    const firstObservedAttempt = attempt && !attempt.removed;
    if (attempt) attempt.removed = true;
    stopShowingChatDeletion(key);

    const deletingSelectedChat = activeChatIdRef.current === chatId;
    const closeHistory = Boolean(firstObservedAttempt && deletingSelectedChat && sidebarMobileOpenRef.current);
    const activeElement = document.activeElement;
    const restoreFocus = Boolean(firstObservedAttempt && (
      activeElement === attempt?.trigger ||
      (closeHistory && (activeElement === document.body || activeElement?.closest('#main-sidebar')))
    ));

    markPendingPromptChatUnavailable(ownerId, chatId);
    forgetDeletedChatDrafts(chatId, ownerId);
    setBuiltinReadinessErrorForChat(chatId, null);
    invalidateChatViewerCache(chatId);
    setViewerArtifact(current => current?.chatId === chatId ? null : current);
    setChats(previous => previous.filter(chat => chat.id !== chatId));
    setDraftCreatedChat(previous => previous?.id === chatId ? null : previous);
    if (deletingSelectedChat) {
      chatSwitchSeqRef.current += 1;
      activeChatIdRef.current = null;
      setActiveChatId(current => current === chatId ? null : current);
      if (closeHistory) setSidebarMobileOpen(false);
    }
    setChatDeletionNotice(current => {
      const settlesPreviousNotice = current?.ownerId === ownerId && current.chatId === chatId && current.kind !== 'info';
      if (!firstObservedAttempt && !settlesPreviousNotice) return current;
      return {
        ownerId, chatId, kind: 'info',
        text: wasAbsent ? 'このチャットはすでにありません。' : 'チャットが削除されました。',
      };
    });
    if (restoreFocus) {
      const expectedSelection = activeChatIdRef.current;
      window.requestAnimationFrame(() => {
        if (userIdRef.current !== ownerId || activeChatIdRef.current !== expectedSelection ||
            (document.activeElement !== document.body && document.activeElement !== activeElement)) return;
        const fromHeader = attempt?.trigger.classList.contains('header-chat-tools-trigger');
        const fallback = document.querySelector<HTMLElement>(closeHistory || fromHeader
          ? '.header-bar .mobile-only[aria-controls="main-sidebar"]'
          : '#main-sidebar .sidebar-new-chat-top');
        if (fallback?.getClientRects().length) fallback.focus({ preventScroll: true });
      });
    }
  }, [markPendingPromptChatUnavailable, forgetDeletedChatDrafts, setBuiltinReadinessErrorForChat, stopShowingChatDeletion]);

  const handleDurableEvent = useCallback((evt: SyncEventEnvelope) => {
    if (evt.userId !== userIdRef.current) return;
    const p = evt.payload;
    const curChatId = activeChatIdRef.current;

    const nativeOptions = (evt.type === 'chat.config_updated' || evt.type === 'chat.updated')
      ? p.sessionOptions as ParsedSessionOptions | undefined : undefined;
    if (nativeOptions && evt.chatId) {
      const projection = observedNativeConfig.current;
      projection.delete(evt.chatId);
      projection.set(evt.chatId, nativeOptions);
      if (projection.size > 200) projection.delete(projection.keys().next().value!);
    }
    switch (evt.type) {
      case 'agy.login_progress': {
        const flow = p.loginFlow as AgyLoginFlowState | undefined;
        if (flow) setLoginFlow(flow);
        break;
      }
      case 'agy.auth_changed': {
        const prof = p.profile as AgyProfile | undefined;
        if (prof) applyAgyProfile(prof);
        break;
      }
      case 'preferences.updated': {
        const prefs = p.preferences as UserPreferences | undefined;
        if (prefs?.userId === evt.userId) acceptPreferences(prefs);
        break;
      }
      case 'quota.updated': {
        const q = p.quota as QuotaSnapshotRecord | undefined;
        if (q) showQuota(q);
        break;
      }
      case 'project.created':
      case 'project.updated': {
        const proj = p.project as ProjectRecord | undefined;
        if (proj?.userId === evt.userId) {
          setProjects((prev) => {
            const idx = prev.findIndex((x) => x.id === proj.id);
            if (idx >= 0) {
              if (prev[idx].updatedAt > proj.updatedAt) return prev;
              const copy = [...prev];
              copy[idx] = proj;
              return copy;
            }
            return [proj, ...prev];
          });
        }
        break;
      }
      case 'project.deleted': {
        const projectId = p.projectId as string | undefined;
        if (projectId) {
          setProjects((prev) => prev.filter((x) => x.id !== projectId));
          setChats((prev) =>
            prev.map((c) => (c.projectId === projectId ? { ...c, projectId: null } : c))
          );
          if (draftProjectIdRef.current === projectId) {
            // Keep the original scope. POST /chats also rejects a stale project
            // so this draft can never be sent silently to an ordinary chat.
            setActionError('下書きのプロジェクトは削除されました。本文をコピーしてから別のチャットを開いてください。');
          }
        }
        break;
      }
      case 'chat.created': {
        // Un-sent 0-message chats stay out of sidebar history until the first message is sent.
        const readiness = p.builtinReadinessError as BuiltinReadinessErrorInfo | undefined;
        if (evt.chatId && readiness && isBuiltinReadinessCode(readiness.code) &&
          observeBuiltinReadinessEvent(evt.chatId, evt.userSeq)) {
          setBuiltinReadinessErrorForChat(evt.chatId, readiness);
        }
        break;
      }
      case 'chat.updated': {
        const chat = p.chat as ChatRecord | undefined;
        if (chat) {
          lastObservedChatRevision.current.set(chat.id, Math.max(lastObservedChatRevision.current.get(chat.id) ?? 0, chat.updatedAt));
          if (lastObservedChatRevision.current.size > 200) {
            lastObservedChatRevision.current.delete(lastObservedChatRevision.current.keys().next().value!);
          }
        }

        const opts = p.sessionOptions as ParsedSessionOptions | undefined;
        if (chat) {
          setChats((prev) => prev.map((c) => (c.id === chat.id ? { ...c, ...withCurrentChatMetadata(c, chat) } : c)));
          setDraftCreatedChat((prev) => (prev && prev.id === chat.id ? { ...prev, ...withCurrentChatMetadata(prev, chat) } : prev));
          if (evt.chatId === curChatId) {
            if (
              chat.contextSize !== null &&
              chat.contextSize !== undefined &&
              chat.contextSize > 0 &&
              chat.contextUsed !== null &&
              chat.contextUsed !== undefined
            ) {
              setContextUsage({ used: chat.contextUsed, size: chat.contextSize });
            } else if (chat.contextUsed === null && chat.contextSize === null) {
              setContextUsage(null);
            }
          }
        }
        if (opts && evt.chatId && evt.chatId === curChatId) {
          publishNativeOptions(evt.chatId, opts);
        }
        break;
      }
      case 'chat.config_updated': {
        const opts = p.sessionOptions as ParsedSessionOptions | undefined;
        if (p.builtinReady === true && opts && evt.chatId &&
          observeBuiltinReadinessEvent(evt.chatId, evt.userSeq)) {
          setBuiltinReadinessErrorForChat(evt.chatId, null);
        }
        if (opts && evt.chatId && evt.chatId === curChatId) {
          publishNativeOptions(evt.chatId, opts);
        }
        break;
      }
      case 'chat.commands_updated': {
        const nextCmds = p.availableCommands as AvailableCommandItem[] | undefined;
        const opts = p.sessionOptions as ParsedSessionOptions | undefined;
        if (evt.chatId && evt.chatId === curChatId) {
          const chatId = evt.chatId;
          if (opts) {
            publishNativeOptions(chatId, opts);
          } else if (nextCmds) {
            setNativeSession(prev => prev?.chatId === chatId
              ? { chatId, options: { ...prev.options, availableCommands: nextCmds } }
              : prev);
          }
        }
        break;
      }
      case 'skills.updated': {
        void loadSkillsList(effectiveProjectIdRef.current, curChatId);
        break;
      }
      case 'mcp.updated': {
        window.dispatchEvent(new CustomEvent('agy:mcp-updated', { detail: p }));
        break;
      }
      case 'chat.deleted': {
        const chatId = p.chatId as string | undefined;
        if (chatId) reconcileRemovedChat(evt.userId, chatId);
        break;
      }
      case 'message.created': {
        const msgs = (p.messages as MessageRecord[] | undefined) ?? [];
        const run = p.run as RunRecord | undefined;
        const chat = p.chat as ChatRecord | undefined;
        if (chat) {
          if (draftCreatedChatRef.current?.id === chat.id) {
            draftCreatedChatRef.current = null;
            setDraftCreatedChat(null);
          }
          setChats((prev) => {
            const existing = prev.find((c) => c.id === chat.id);
            const effectiveRun =
              existing?.activeRun &&
              (existing.activeRun.status === 'running' ||
                existing.activeRun.status === 'awaiting_permission') &&
              run?.status === 'queued'
                ? existing.activeRun
                : (run ?? null);
            const others = prev.filter((c) => c.id !== chat.id);
            return [{ ...withCurrentChatMetadata(existing, chat), activeRun: effectiveRun }, ...others];
          });
        }
        if (evt.chatId === curChatId) {
          setMessages((prev) => {
            let next = prev;
            for (const m of msgs) {
              next = upsertMessage(next, m);
            }
            return next;
          });
          if (run) {
            setActiveRun((cur) =>
              cur &&
              (cur.status === 'running' || cur.status === 'awaiting_permission') &&
              run.status === 'queued'
                ? cur
                : run
            );
          }
        }
        break;
      }
      case 'message.updated': {
        const msg = p.message as MessageRecord | undefined;
        if (msg && evt.chatId === curChatId) {
          setMessages((prev) => upsertMessage(prev, msg));
        }
        break;
      }
      case 'run.started': {
        const run = p.run as RunRecord | undefined;
        const msg = p.message as MessageRecord | undefined;
        if (run) {
          setChats((prev) =>
            prev.map((c) => (c.id === run.chatId ? { ...c, activeRun: run } : c))
          );
        }
        if (evt.chatId === curChatId) {
          if (run) setActiveRun(run);
          if (msg) {
            setMessages((prev) => upsertMessage(prev, msg));
          }
        }
        break;
      }
      case 'run.finished': {
        const run = p.run as RunRecord | undefined;
        const msg = p.message as MessageRecord | undefined;
        const nextActiveRun = (p.nextActiveRun as RunRecord | null | undefined) ?? null;
        if (run) {
          setChats((prev) =>
            prev.map((c) =>
              c.id === run.chatId && c.activeRun?.id === run.id
                ? { ...c, activeRun: nextActiveRun }
                : c
            )
          );
        }
        if (evt.chatId === curChatId) {
          if (run) {
            setActiveRun((cur) => (cur?.id === run.id ? nextActiveRun : cur));
            // A finished parent run can still own a descendant’s live approval.
            // Remove cards only on the corresponding permission.resolved event.
          }
          if (msg) {
            setMessages((prev) => upsertMessage(prev, msg));
          }
        }
        const errorCode = typeof p.errorCode === 'string' ? p.errorCode : null;
        if (evt.chatId && (isBuiltinReadinessCode(errorCode) || errorCode === 'SESSION_RESTORE_FAILED' || run?.status === 'completed') &&
          observeBuiltinReadinessEvent(evt.chatId, evt.userSeq)) {
          if (isBuiltinReadinessCode(errorCode)) {
            setBuiltinReadinessErrorForChat(evt.chatId, {
              code: errorCode,
              message: run?.errorMessage || msg?.errorMessage || '内蔵機能を準備できませんでした。',
            });
          } else {
            setBuiltinReadinessErrorForChat(evt.chatId, null);
            if (errorCode === 'SESSION_RESTORE_FAILED') {
              setSessionRestoreErrorForChat(evt.chatId, {
                sessionId: typeof p.failedSessionId === 'string' ? p.failedSessionId : '',
                message: run?.errorMessage || msg?.errorMessage || '既存セッションの復元に失敗しました。',
              });
            }
          }
        }
        const unsentInput = p.unsentInput as
          | { text?: string; attachments?: AttachmentRef[] }
          | undefined;
        if (
          unsentInput &&
          evt.chatId &&
          (errorCode === 'SESSION_RESTORE_FAILED' || errorCode === 'ATTACHMENT_PREPARE_FAILED' ||
            errorCode === 'WORKSPACE_RECOVERY_REQUIRED' || isBuiltinReadinessCode(errorCode))
        ) {
          const ownerId = evt.userId;
          const recoveryEventId = evt.eventId;
          const outstanding = pendingSendStoreRef.current.get(ownerId) ?? readPendingPrompts(ownerId);
          if (!recoveryEventId || (!acknowledgedRecoveriesRef.current.get(ownerId)?.has(recoveryEventId) &&
            !wasRecoveryAcknowledged(ownerId, recoveryEventId) &&
            readComposerDraft(ownerId, evt.chatId)?.recoveryEventId !== recoveryEventId &&
            !outstanding.some((item) => item.recoveryEventId === recoveryEventId))) {
            queueRecoveredDraft(ownerId, evt.chatId, {
              text: typeof unsentInput.text === 'string' ? unsentInput.text : '',
              attachments: Array.isArray(unsentInput.attachments) ? unsentInput.attachments : [],
              recoveryEventId,
            });
          }
        }

        const hapticOn = Boolean(preferencesRef.current?.hapticFeedback ?? true);
        const isForegroundLive =
          !isReplayingHelloRef.current &&
          document.visibilityState === 'visible' &&
          Math.abs(Date.now() - evt.createdAt) < 60_000;

        if (run) {
          confirmStoppedRun(run);
          if (isForegroundLive && run.status === 'cancelled') triggerHaptic('stop', hapticOn);
        }

        if (run && run.status !== 'cancelled') {
          const chatTitle =
            chatsRef.current.find((c) => c.id === run.chatId)?.title || 'Antigravity Chat';
          const preview = (msg?.contentText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          const body =
            run.status === 'error'
              ? run.errorMessage || '応答の生成中にエラーが発生しました。'
              : preview || '応答が完了しました。';
          const title = run.status === 'error' ? `エラーで終了 — ${chatTitle}` : chatTitle;

          notifyDesktopWithPushFallback({
            dedupKey: `run-${run.id}`,
            tag: `run-${run.id}`,
            title,
            body,
            chatId: run.chatId,
            createdAt: evt.createdAt,
          });
          void triggerQuotaRefresh(true, 5_000);
        }
        break;
      }
      case 'run.wakeup_finished': {
        const msg = p.message as MessageRecord | undefined;
        const wakeupStatus = p.status === 'error' ? 'error' : 'completed';
        const previewText = typeof p.previewText === 'string' ? p.previewText : '';
        const notificationTag =
          typeof p.notificationTag === 'string' && p.notificationTag
            ? p.notificationTag
            : `run-${evt.runId ?? evt.eventId}-wakeup`;

        if (msg && evt.chatId === curChatId) {
          setMessages((prev) => upsertMessage(prev, msg));
        }

        if (evt.chatId) {
          const chatTitle =
            chatsRef.current.find((c) => c.id === evt.chatId)?.title || 'Antigravity Chat';
          const preview = previewText.replace(/\s+/g, ' ').trim().slice(0, 120);
          const body =
            wakeupStatus === 'error'
              ? preview || 'バックグラウンド処理でエラーが発生しました。'
              : preview || '応答が完了しました。';
          const title = wakeupStatus === 'error' ? `エラーで終了 — ${chatTitle}` : chatTitle;

          notifyDesktopWithPushFallback({
            dedupKey: notificationTag,
            tag: notificationTag,
            title,
            body,
            chatId: evt.chatId,
            createdAt: evt.createdAt,
          });
        }
        void triggerQuotaRefresh(true, 5_000);
        break;
      }
      case 'permission.requested': {
        const perm = p.permission as PendingPermissionRecord | undefined;
        if (perm) {
          setChats((prev) =>
            prev.map((c) =>
              c.id === perm.chatId && c.activeRun?.id === perm.runId
                ? { ...c, activeRun: { ...c.activeRun, status: 'awaiting_permission' } }
                : c
            )
          );
          if (evt.chatId === curChatId) {
            if (!pendingPermissionsRef.current.some((x) => x.id === perm.id)) {
              pendingPermissionsRef.current = [...pendingPermissionsRef.current, perm];
            }
            setPendingPermissions((prev) =>
              prev.some((x) => x.id === perm.id) ? prev : [...prev, perm]
            );
            setActiveRun((cur) =>
              cur && cur.id === perm.runId ? { ...cur, status: 'awaiting_permission' } : cur
            );
          }

          const chatTitle =
            chatsRef.current.find((c) => c.id === perm.chatId)?.title || 'Antigravity Chat';
          const isQuestion = perm.toolCall.toolCallId.startsWith('interaction_');
          const toolLabel = (
            perm.toolCall.title || (isQuestion ? 'エージェントからの質問' : 'ツール実行の許可')
          )
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 90);
          notifyDesktopWithPushFallback({
            dedupKey: `perm-${perm.id}`,
            tag: `perm-${perm.id}`,
            title: `${isQuestion ? '質問待ち' : '確認待ち'} — ${chatTitle}`,
            body: isQuestion ? toolLabel : `${toolLabel} の承認が必要です。`,
            chatId: perm.chatId,
            createdAt: evt.createdAt,
          });
        }
        break;
      }
      case 'permission.resolved': {
        const perm = p.permission as PendingPermissionRecord | undefined;
        if (perm) {
          if (evt.chatId === curChatId) {
            pendingPermissionsRef.current = pendingPermissionsRef.current.filter(
              (x) => x.id !== perm.id
            );
            setPendingPermissions((prev) => prev.filter((x) => x.id !== perm.id));
          }
          const stillPendingForRun =
            Boolean(p.hasPendingForRun) ||
            (evt.chatId === curChatId &&
              (pendingPermissionsRef.current.some((x) => x.runId === perm.runId) ||
                pendingElicitationsRef.current.some((x) => x.runId === perm.runId)));
          if (p.resumeRun !== false && !stillPendingForRun) {
            setChats((prev) =>
              prev.map((c) =>
                c.id === perm.chatId &&
                c.activeRun?.id === perm.runId &&
                c.activeRun.status === 'awaiting_permission'
                  ? { ...c, activeRun: { ...c.activeRun, status: 'running' } }
                  : c
              )
            );
            if (evt.chatId === curChatId) {
              setActiveRun((cur) =>
                cur && cur.id === perm.runId && cur.status === 'awaiting_permission'
                  ? { ...cur, status: 'running' }
                  : cur
              );
            }
          }
        }
        break;
      }
      case 'elicitation.requested': {
        const elicit = p.elicitation as PendingElicitationRecord | undefined;
        if (elicit) {
          if (elicit.runId) {
            setChats((prev) =>
              prev.map((c) =>
                c.id === elicit.chatId && c.activeRun?.id === elicit.runId
                  ? { ...c, activeRun: { ...c.activeRun, status: 'awaiting_permission' } }
                  : c
              )
            );
          }
          if (evt.chatId === curChatId) {
            if (!pendingElicitationsRef.current.some((x) => x.id === elicit.id)) {
              pendingElicitationsRef.current = [...pendingElicitationsRef.current, elicit];
            }
            setPendingElicitations((prev) =>
              prev.some((x) => x.id === elicit.id) ? prev : [...prev, elicit]
            );
            if (elicit.runId) {
              setActiveRun((cur) =>
                cur && cur.id === elicit.runId ? { ...cur, status: 'awaiting_permission' } : cur
              );
            }
          }

          const chatTitle =
            chatsRef.current.find((c) => c.id === elicit.chatId)?.title || 'Antigravity Chat';
          const label = (elicit.message || 'エージェントからの質問')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 90);
          notifyDesktopWithPushFallback({
            dedupKey: `elicit-${elicit.id}`,
            tag: `elicit-${elicit.id}`,
            title: `質問待ち — ${chatTitle}`,
            body: label,
            chatId: elicit.chatId,
            createdAt: evt.createdAt,
          });
        }
        break;
      }
      case 'elicitation.completed': {
        const elicit = p.elicitation as PendingElicitationRecord | undefined;
        if (elicit && evt.chatId === curChatId) {
          pendingElicitationsRef.current = pendingElicitationsRef.current.map((x) =>
            x.id === elicit.id ? elicit : x
          );
          setPendingElicitations((prev) =>
            prev.map((x) => (x.id === elicit.id ? elicit : x))
          );
        }
        break;
      }
      case 'elicitation.resolved': {
        const elicit = p.elicitation as PendingElicitationRecord | undefined;
        if (elicit) {
          if (evt.chatId === curChatId) {
            pendingElicitationsRef.current = pendingElicitationsRef.current.filter(
              (x) => x.id !== elicit.id
            );
            setPendingElicitations((prev) => prev.filter((x) => x.id !== elicit.id));
          }
          const stillPendingForRun =
            Boolean(p.hasPendingForRun) ||
            (Boolean(elicit.runId) &&
              evt.chatId === curChatId &&
              (pendingPermissionsRef.current.some((x) => x.runId === elicit.runId) ||
                pendingElicitationsRef.current.some((x) => x.runId === elicit.runId)));
          if (p.resumeRun !== false && elicit.runId && !stillPendingForRun) {
            setChats((prev) =>
              prev.map((c) =>
                c.id === elicit.chatId &&
                c.activeRun?.id === elicit.runId &&
                c.activeRun.status === 'awaiting_permission'
                  ? { ...c, activeRun: { ...c.activeRun, status: 'running' } }
                  : c
              )
            );
            if (evt.chatId === curChatId) {
              setActiveRun((cur) =>
                cur && cur.id === elicit.runId && cur.status === 'awaiting_permission'
                  ? { ...cur, status: 'running' }
                  : cur
              );
            }
          }
        }
        break;
      }
      case 'edit_request.created':
      case 'edit_request.updated':
      case 'edit_request.deleted':
      case 'edit_request.reordered':
      case 'edit_request.batch_sent':
        if (evt.chatId) notifyEditRequestsChanged(evt.chatId);
        break;
      case 'artifact.created':
      case 'artifact.updated': {
        const art = p.artifact as ArtifactRecord | undefined;
        if (art) {
          notifyArtifactUpdated(art);
          setViewerArtifact((cur) => (cur?.id === art.id && !isStaleArtifactVersion(cur, art) ? art : cur));
        }
        if (art && art.scopeKind !== 'project' && evt.chatId === curChatId) {
          setArtifacts((prev) => {
            const idx = prev.findIndex((x) => x.id === art.id);
            if (idx >= 0) {
              if (isStaleArtifactVersion(prev[idx], art)) return prev;
              const copy = [...prev];
              copy[idx] = art;
              return copy;
            }
            return [art, ...prev];
          });
        }
        break;
      }
    }
  }, [queueRecoveredDraft, reconcileRemovedChat, triggerQuotaRefresh, loadSkillsList, notifyDesktopWithPushFallback, setBuiltinReadinessErrorForChat, setSessionRestoreErrorForChat, observeBuiltinReadinessEvent, confirmStoppedRun, showQuota, applyAgyProfile, acceptPreferences, publishNativeOptions]);

  const handleEphemeralEvent = useCallback(
    (evt: Extract<WsIncomingMessage, { kind: 'ephemeral' }>['event']) => {
      const curChatId = activeChatIdRef.current;
      const p = evt.payload;

      if (evt.type === 'run.queue_position') {
        const runId = p.runId as string | undefined;
        const pos = Number(p.queuePosition ?? 0);
        if (evt.chatId === curChatId && runId) {
          setActiveRun((cur) => (cur?.id === runId ? { ...cur, queuePosition: pos } : cur));
        }
        return;
      }

      if (evt.chatId !== curChatId) return;

      if (evt.type === 'chat.context_usage') {
        setContextUsage({ used: Number(p.used ?? 0), size: Number(p.size ?? 0) });
        return;
      }

      if (evt.type === 'run.delta') {
        const messageId = p.messageId as string;
        const field = p.field as 'content' | 'thoughts';
        const textKey = field === 'content' ? 'contentText' : 'thoughtsText';
        const offset = Number(p.offset ?? 0);
        const chunk = String(p.chunk ?? '');
        const activityIndex = typeof p.activityIndex === 'number' ? p.activityIndex : undefined;

        setMessages((prev) =>
          prev.map((m) => {
            if (m.id !== messageId) return m;
            const merged = mergeDeltaText(m[textKey], offset, chunk);
            const entries = m.activity ?? [];
            let activity = m.activity;
            if (activityIndex === entries.length) {
              activity = [...entries, { kind: field, offset }];
            }
            if (m.deltaGap || merged.gapDetected || (activityIndex !== undefined && activityIndex > entries.length)) {
              return m.deltaGap ? m : { ...m, deltaGap: true };
            }
            if (merged.next === m[textKey] && activity === m.activity) return m;
            return { ...m, [textKey]: merged.next, activity, status: 'streaming' };
          })
        );
        return;
      }

      if (evt.type === 'run.tool_update') {
        const messageId = p.messageId as string;
        const toolCalls = (p.toolCalls as ToolCallItem[] | undefined) ?? [];
        const activity = p.activity as MessageActivity[] | undefined;
        setMessages((prev) =>
          prev.map((m) => (m.id === messageId ? { ...m, toolCalls, activity: activity ?? m.activity } : m))
        );
      }
    },
    []
  );

  // Manage live WebSocket lifecycle cleanly per authenticated user
  useEffect(() => {
    if (!user) {
      wsRef.current?.stop();
      wsRef.current = null;
      setWsClientId('local');
      return;
    }

    const expectedOwnerId = user.id;
    const onAuthLost = () => {
      if (userIdRef.current !== expectedOwnerId) return;
      userIdRef.current = null;
      wsRef.current?.stop();
      setPreferences(null);
      setPendingElicitations([]);
      setSettingsOpen(false);
      clearStopRequests();
      clearAllViewerCaches();
      setViewerArtifact(null);
      setWsClientId('local');
      setUser(null);
      setOptionErrors(new Map());
      builtinReadinessUserSeqRef.current.clear();
      builtinReadinessDetailChecksRef.current.clear();
      setBuiltinReadinessErrorsByChat({});
      setUserBuiltinReadinessError(null);
      applyAgyProfile(null);
      setSandboxStatus(null);
      setUserOptions(null);
      setNativeSession(null);
      setQuota(null);
      setSkillsState(null);
      setSkillsModalScope(null);
      setMcpModalMode(null);
      draftCreatedChatRef.current = null;
      setDraftCreatedChat(null);
      setDraftProjectId(null);
      setActiveChatId(null);
      setMessages([]);
      setArtifacts([]);
      setPendingPermissions([]);
      setActiveRun(null);
      setContextUsage(null);
      setChats([]);
      setProjects([]);
    };
    const client = new SyncSocketClient({
      onStatusChange: setWsStatus,
      onHello: (msg) => {
        if (msg.userId !== expectedOwnerId || userIdRef.current !== expectedOwnerId) {
          client.stop();
          onAuthLost();
          return;
        }
        notifyDetectedBuild(msg.buildId, msg.version);
        void syncPushSubscription(true);
      },
      onResync: async (signal) => {
        let chatId = activeChatIdRef.current;
        let snapshot = await api.getSyncSnapshot(chatId, signal);
        // A chat switch during the request requires a snapshot of the newly selected chat.
        while (!signal.aborted && chatId !== activeChatIdRef.current) {
          chatId = activeChatIdRef.current;
          snapshot = await api.getSyncSnapshot(chatId, signal);
        }
        if (signal.aborted || userIdRef.current !== expectedOwnerId) throw new Error('SYNC_ABORTED');
        if (snapshot.preferences.userId !== expectedOwnerId ||
          (snapshot.agyProfile && snapshot.agyProfile.userId !== expectedOwnerId)) {
          onAuthLost();
          throw new Error('SYNC_OWNER_CHANGED');
        }
        acceptOwnerChatList(expectedOwnerId, snapshot.chats);
        setProjects(snapshot.projects);
        applyAgyProfile(snapshot.agyProfile);
        acceptPreferences(snapshot.preferences);
        setLoginFlow(snapshot.loginFlow);
        showQuota(snapshot.quota);
        const byChat = new Map<string, ArtifactRecord[]>();
        for (const artifact of snapshot.artifacts) {
          if (!artifact.chatId) continue;
          const group = byChat.get(artifact.chatId) ?? [];
          group.push(artifact);
          byChat.set(artifact.chatId, group);
        }
        for (const chat of snapshot.chats) {
          if (chat.userId !== expectedOwnerId || deletedDraftChatsRef.current.get(expectedOwnerId)?.has(chat.id)) continue;
          invalidateChatViewerCache(chat.id);
          seedChatArtifacts(chat.id, byChat.get(chat.id) ?? []);
        }
        setViewerArtifact((cur) =>
          cur ? (snapshot.artifacts.find((item) => item.id === cur.id) ?? (cur.scopeKind === 'project' ? cur : null)) : cur
        );
        if (chatId) {
          notifyEditRequestsChanged(chatId);
        }
        const detail = snapshot.activeChatDetail;
        if (detail && chatId === detail.chat.id) {
          if (detail.chat.userId === expectedOwnerId) setExportLoaded({ ownerId: expectedOwnerId, chatId });
          if (detail.builtinReadinessError !== undefined) {
            setBuiltinReadinessErrorForChat(chatId, detail.builtinReadinessError ?? null);
          }
          setChatLoadError(null);
          setMessages(detail.messages);
          setArtifacts(detail.artifacts);
          setPendingPermissions(detail.pendingPermissions);
          setPendingElicitations(detail.pendingElicitations);
          setActiveRun(detail.activeRun);
          void reconcileStoppedRun(chatId);
          publishNativeOptions(chatId, snapshot.sessionOptions);
          const { contextUsed, contextSize } = detail.chat;
          setContextUsage(contextUsed != null && contextSize != null && contextSize > 0
            ? { used: contextUsed, size: contextSize } : null);
        } else if (chatId) {
          setActiveChatId(null);
          setMessages([]);
          setArtifacts([]);
          setPendingPermissions([]);
          setPendingElicitations([]);
          setActiveRun(null);
          setNativeSession(null);
          setContextUsage(null);
        }
        void loadSkillsList(effectiveProjectIdRef.current, chatId);
        return snapshot;
      },
      onDurableEvent: (event, replay) => {
        isReplayingHelloRef.current = replay;
        try { handleDurableEvent(event); } finally { isReplayingHelloRef.current = false; }
      },
      onEphemeralEvent: (event) => {
        if (userIdRef.current === expectedOwnerId) handleEphemeralEvent(event);
      },
      onAuthLost,
    });
    wsRef.current = client;
    setWsClientId(client.getClientId());
    client.start();
    void getActivePushSubscription()
      .then((sub) => {
        if (wsRef.current === client) {
          client.setPushEndpoint(sub?.endpoint ?? null);
        }
      })
      .catch(() => {});

    return () => {
      client.stop();
      if (wsRef.current === client) wsRef.current = null;
    };
  }, [user?.id, loadSkillsList, handleDurableEvent, handleEphemeralEvent, publishNativeOptions, notifyDetectedBuild, setBuiltinReadinessErrorForChat, clearStopRequests, showQuota, applyAgyProfile, reconcileStoppedRun, acceptPreferences, acceptOwnerChatList]);

  const recentStop = activeChatId ? stopRequests.notices.get(activeChatId) : undefined;
  const stopSettled = recentStop &&
    (recentStop.phase === 'cancelled' || recentStop.phase === 'completed' || recentStop.phase === 'ended');
  const hasLaterReply = stopSettled && messages.some((message) =>
    message.chatId === activeChatId && message.role === 'assistant' && message.runId &&
    message.runId !== recentStop.runId && message.createdAt > recentStop.runCreatedAt
  );
  // Keep uncertain outcomes actionable, but do not put a confirmed stop
  // notice below a later response (even if an older response arrives late).
  const visibleStopNotice = recentStop && (!activeRun || activeRun.id === recentStop.runId) && !hasLaterReply
    ? recentStop : undefined;

  const savedChat = useMemo(() => chats.find(c => c.id === activeChatId), [chats, activeChatId]);
  const activeChat = savedChat ?? (draftCreatedChat?.id === activeChatId ? draftCreatedChat : null);
  activeChatRef.current = activeChat;
  const effectiveProjectId = activeChat ? activeChat.projectId : draftProjectId;
  effectiveProjectIdRef.current = effectiveProjectId;
  const activeProject = useMemo(
    () => (effectiveProjectId ? projects.find((p) => p.id === effectiveProjectId) ?? null : null),
    [effectiveProjectId, projects]
  );

  useEffect(() => {
    if (!user) {
      setSkillsState(null);
      return;
    }
    void loadSkillsList(effectiveProjectId, activeChatId);
  }, [user?.id, effectiveProjectId, activeChatId, loadSkillsList]);

  // A draft's option probe isn't evidence of another native session's choices.
  const draftModel = preferences?.defaultModelId || userOptions?.currentModelId || '';
  const effectiveSessionOptions = activeChatId ? sessionOptions
    : userOptions && draftModel && draftModel !== userOptions.currentModelId
      ? { ...userOptions, configOptions: userOptions.configOptions.filter(
        option => option.id !== userOptions.effortOptionId && option.category !== 'thought_level') }
      : userOptions;
  const scopedSkills = skillsState && skillsState.ownerId === user?.id &&
    skillsState.chatId === activeChatId && skillsState.projectId === (effectiveProjectId ?? null)
    ? skillsState.data : null;
  const mergedAvailableCommands = React.useMemo<AvailableCommandItem[]>(() => {
    const rawSessionCmds = effectiveSessionOptions?.availableCommands ?? [];
    const acpCmds = rawSessionCmds.filter(c => c.source !== 'skill');
    const liveSkillCmds = scopedSkills?.commands ?? rawSessionCmds.filter(c => c.source === 'skill');
    const skillByExactName = new Map(liveSkillCmds.map(skill => [skill.name, skill]));

    const acpByExactName = new Map<string, AvailableCommandItem>();
    const acpLowerNames = new Set<string>();
    for (const cmd of acpCmds) {
      if (!acpByExactName.has(cmd.name)) {
        const skill = skillByExactName.get(cmd.name);
        // The native command keeps its identity and payload. A corroborating
        // skill in this scope adds only the badge used by the slash palette.
        acpByExactName.set(cmd.name, skill?.scope && skill.description.trim() === cmd.description.trim()
          ? { ...cmd, scope: skill.scope }
          : cmd);
      }
      acpLowerNames.add(cmd.name.toLowerCase());
    }
    const result: AvailableCommandItem[] = [...acpByExactName.values()];
    const addedSkillLowerNames = new Set<string>();
    for (const cmd of liveSkillCmds) {
      const key = cmd.name.toLowerCase();
      if (!acpLowerNames.has(key) && !addedSkillLowerNames.has(key)) {
        addedSkillLowerNames.add(key);
        result.push(cmd);
      }
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }, [effectiveSessionOptions?.availableCommands, scopedSkills]);

  const openAndTrackArtifact = useCallback((art: ArtifactRecord, options?: { initialMode?: WorkspaceMode }) => {
    notifyArtifactUpdated(art);
    setViewerInitialMode(options?.initialMode ?? 'view');
    setViewerArtifact(art);
    if (art.scopeKind === 'project' || (art.chatId && art.chatId !== activeChatIdRef.current)) {
      return;
    }
    setArtifacts((prev) => {
      const idx = prev.findIndex((x) => x.id === art.id);
      if (idx >= 0) {
        if (prev[idx].sha256 === art.sha256 && prev[idx].updatedAt === art.updatedAt && prev[idx].revision === art.revision) {
          return prev;
        }
        const copy = [...prev];
        copy[idx] = art;
        return copy;
      }
      return [art, ...prev];
    });
  }, []);

  const handleSaveUiAsArtifact = useCallback(
    async ({ format, filename, content }: { format: string; filename: string; content: string }) => {
      const chatId = activeChatIdRef.current;
      if (!chatId) return;
      const res = await api.createChatArtifact(chatId, {
        relPath: filename,
        content,
        declaredFormat: format as 'svg' | 'md' | 'txt' | 'csv' | 'json' | 'code',
        operationSummary: `Save interactive UI output as ${filename}`,
      });
      openAndTrackArtifact(res.artifact);
    },
    [openAndTrackArtifact]
  );

  const draftEffortOption = draftModel === userOptions?.currentModelId
    ? userOptions.configOptions.find(o => o.id === userOptions.effortOptionId || o.category === 'thought_level')
    : undefined;
  const defaultEffort = preferences?.defaultEffortValue ?? '';
  const draftEffort = draftEffortOption?.options.some(option => option.value === defaultEffort)
    ? defaultEffort
    : draftEffortOption?.currentValue || '';
  const nativeModel = sessionOptions?.currentModelId || '';
  const nativeEffort = sessionOptions?.currentEffortValue || '';
  // If native doesn't report a current value, identify the saved value as such.
  // It is display-only for an existing chat, never the basis for a native write.
  const selectedModelId = activeChatId ? nativeModel || activeChat?.modelId || '' : draftModel;
  const selectedEffortValue = activeChatId ? nativeEffort || activeChat?.effortValue || '' : draftEffort;
  const modelIsSavedOnly = Boolean(activeChatId && !nativeModel && selectedModelId);
  const effortIsSavedOnly = Boolean(activeChatId && !nativeEffort && selectedEffortValue);
  selectedModelIdRef.current = draftModel;
  selectedEffortValueRef.current = draftEffort;

  const handleStartDraftChat = useCallback((projectId: string | null = null) => {
    chatSwitchSeqRef.current += 1;
    cleanupEmptyDraftChat();
    activeChatIdRef.current = null;
    setActiveChatId(null);
    setDraftProjectId(projectId);
    setMessages([]);
    setArtifacts([]);
    setPendingPermissions([]);
    setActiveRun(null);
    setNativeSession(null);
    setContextUsage(null);
    setChatLoadError(null);
    setActionError(null);
    setDraftResetToken((t) => t + 1);
  }, [cleanupEmptyDraftChat]);

  const createDraftBackedChat = useCallback(async (expectedSwitchSeq?: number, onCreated?: (chatId: string) => void) => {
    const ownerId = userIdRef.current;
    const res = await api.createChat({
      projectId: draftProjectIdRef.current,
      modelId: selectedModelIdRef.current || null,
      effortValue: selectedEffortValueRef.current || null,
    });
    if (userIdRef.current !== ownerId) return res;
    onCreated?.(res.chat.id);
    if (res.builtinReadinessError) {
      setBuiltinReadinessErrorForChat(res.chat.id, res.builtinReadinessError);
    } else if (res.sessionOptions) {
      setUserBuiltinReadinessError(null);
    }
    if (expectedSwitchSeq === undefined || chatSwitchSeqRef.current === expectedSwitchSeq) {
      draftCreatedChatRef.current = res.chat;
      setDraftCreatedChat(res.chat);
      setDraftProjectId(null);
      publishNativeOptions(res.chat.id, res.sessionOptions);
      skipNextLoadChatIdRef.current = res.chat.id;
      activeChatIdRef.current = res.chat.id;
      setActiveChatId(res.chat.id);
    }
    return res;
  }, [setBuiltinReadinessErrorForChat, publishNativeOptions]);

  // Don't present a requested change as the applied model/effort. The
  // native response and saved preference own those two different scopes.
  const optionChangesRef = useRef(new Map<string, object>());
  const [pendingOptionScopes, setPendingOptionScopes] = useState<ReadonlySet<string>>(() => new Set());
  const changeOption = useCallback(async (change: { modelId: string } | { effortValue: string }) => {
    const ownerId = userIdRef.current;
    if (!ownerId) return;
    const chat = activeChatRef.current;
    // Different chats use different native sessions. Keep the single-flight
    // guard per conversation (and one distinct slot for account defaults).
    const scope = JSON.stringify([ownerId, chat?.id ?? null]);
    const changes = optionChangesRef.current;
    if (changes.has(scope)) {
      setOptionError(scope, 'この設定を変更中です。完了してから、もう一度お試しください。');
      return;
    }
    const token = {};
    const priorNativeConfig = chat ? observedNativeConfig.current.get(chat.id) : undefined;
    changes.set(scope, token);
    setPendingOptionScopes(new Set(changes.keys()));
    const stillOwner = () => userIdRef.current === ownerId && changes.get(scope) === token;
    setOptionError(scope, null);
    try {
      if (chat) {
        const res = await api.patchChat(chat.id, change);
        if (!stillOwner() || res.chat.userId !== ownerId ||
          res.chat.updatedAt < (lastObservedChatRevision.current.get(chat.id) ?? 0)) return;
        setChats((prev) => prev.map((c) => c.id === chat.id && c.updatedAt <= res.chat.updatedAt ? { ...c, ...withCurrentChatMetadata(c, res.chat) } : c));
        setDraftCreatedChat((prev) => prev?.id === chat.id ? { ...prev, ...res.chat } : prev);
        if (res.sessionOptions) setBuiltinReadinessErrorForChat(chat.id, null);
        const latestNativeConfig = observedNativeConfig.current.get(chat.id);
        // An ordered WebSocket update can overtake this HTTP response.
        const eventAdvanced = latestNativeConfig !== priorNativeConfig;
        if (activeChatIdRef.current === chat.id && !eventAdvanced && res.sessionOptions) publishNativeOptions(chat.id, res.sessionOptions);
        const acceptedOptions = eventAdvanced ? latestNativeConfig : res.sessionOptions;
        const isModel = 'modelId' in change;
        const applied = isModel ? acceptedOptions?.currentModelId : acceptedOptions?.currentEffortValue;
        const requested = isModel ? change.modelId : change.effortValue;
        if (applied !== requested) {
          setOptionError(scope, applied
            ? `Antigravity は指定した${isModel ? 'モデル' : '思考レベル'}に変更しませんでした。現在の設定を表示しています。`
            : `Antigravity から${isModel ? 'モデル' : '思考レベル'}の変更を確認できませんでした。`);
        }
        return;
      }
      const saved = await api.updatePreferences('modelId' in change
        ? { defaultModelId: change.modelId }
        : { defaultEffortValue: change.effortValue });
      if (!stillOwner() || saved.preferences.userId !== ownerId || !acceptPreferences(saved.preferences)) return;
      if ('modelId' in change && saved.preferences.defaultModelId) {
        localSavedModelRef.current = { ownerId, modelId: saved.preferences.defaultModelId };
      }
    } catch (error) {
      if (!stillOwner()) return;
      const readiness = builtinReadinessFrom(error);
      if (chat && readiness) setBuiltinReadinessErrorForChat(chat.id, readiness);
      else setOptionError(scope, error instanceof ApiError
        ? error.message
        : ('modelId' in change ? 'モデルの変更を保存できませんでした。' : '推論レベルの変更を保存できませんでした。'));
    } finally {
      if (changes.get(scope) === token) {
        changes.delete(scope);
        setPendingOptionScopes(new Set(changes.keys()));
      }
    }
  }, [setBuiltinReadinessErrorForChat, acceptPreferences, publishNativeOptions, setOptionError]);
  const handleChangeModelCb = useCallback((modelId: string) => changeOption({ modelId }), [changeOption]);
  const handleChangeEffortCb = useCallback((effortValue: string) => changeOption({ effortValue }), [changeOption]);

  const handleManualReloadUpdate = () => {
    if (!canReloadNowRef.current) {
      const confirmed = window.confirm(
        '未保存の下書き・添付・編集や処理中の作業が失われる可能性があります。今すぐ更新しますか？'
      );
      if (!confirmed) return;
    }
    if (pendingUpdateBuild) {
      try {
        if (pendingUpdateBuild === 'sw-update') {
          sessionStorage.setItem(reloadStorageKey('agy_last_sw_reload_ts'), String(Date.now()));
        } else {
          sessionStorage.setItem(reloadStorageKey('agy_reloaded_build'), pendingUpdateBuild);
        }
      } catch {
        // ignore
      }
    }
    window.location.reload();
  };

  const handleUploadFiles = useCallback(
    async (files: File[], onTarget: (chatId: string) => void): Promise<{ chatId: string; attachments: AttachmentRef[] }> => {
      const ownerId = userIdRef.current;
      if (!ownerId) throw new Error('ログインしてください。');
      let chatId = activeChatIdRef.current;
      let createdChat: ChatRecord | undefined;
      const bindUpload = (targetId: string) => {
        uploadingChatIdsRef.current.add(targetId);
        onTarget(targetId);
      };
      try {
        if (chatId) {
          bindUpload(chatId);
        } else {
          const switchSeq = chatSwitchSeqRef.current;
          const created = await createDraftBackedChat(switchSeq, bindUpload);
          createdChat = created.chat;
          chatId = created.chat.id;
        }
        if (userIdRef.current !== ownerId) throw new Error('ログイン状態が変更されました。');
        const { attachments } = await api.uploadChatAttachments(chatId, files);
        if (userIdRef.current !== ownerId) throw new Error('ログイン状態が変更されました。');
        return { chatId, attachments };
      } finally {
        if (chatId) uploadingChatIdsRef.current.delete(chatId);
        if (createdChat && userIdRef.current === ownerId && activeChatIdRef.current !== createdChat.id &&
          !deletedDraftChatsRef.current.get(ownerId)?.has(createdChat.id)) {
          const chat = createdChat;
          setChats((prev) => prev.some((item) => item.id === chat.id) ? prev : [chat, ...prev]);
        }
      }
    },
    [createDraftBackedChat]
  );

  const handleSendPrompt = useCallback(
    async (text: string, files: AttachmentRef[], retry?: PendingPrompt, recoveryEventId?: string, onTarget?: (chatId: string) => void): Promise<void> => {
      const ownerId = userIdRef.current;
      if (!ownerId) throw new Error('ログインしてください。');
      const switchSeq = chatSwitchSeqRef.current;
      const existingId = activeChatIdRef.current;
      if (optionChangesRef.current.has(JSON.stringify([ownerId, existingId ?? null]))) {
        throw new Error('モデル・思考レベルの変更が終わってから送信してください。');
      }
      if (retry) {
        const stored = pendingSendStoreRef.current.get(ownerId)?.find((item) =>
          item.clientMessageId === retry.clientMessageId && item.chatId === existingId);
        if (!stored || stored.chatUnavailable) return;
        text = stored.text;
        files = stored.attachments;
        recoveryEventId = stored.recoveryEventId;
      }
      const wasDraft = !existingId || draftCreatedChatRef.current?.id === existingId;
      const clientMessageId = retry?.clientMessageId ??
        (typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `cm-${Date.now()}-${Math.random().toString(36).slice(2)}`);
      if (sendingPromptIdsRef.current.has(clientMessageId)) return;
      const now = Date.now();
      const optimisticUserMsg: LiveMessage = {
        id: `optimistic-${clientMessageId}`,
        chatId: existingId ?? 'draft',
        userId: ownerId,
        clientMessageId,
        role: 'user',
        contentText: text,
        thoughtsText: '',
        toolCalls: [],
        attachments: files,
        artifactIds: [],
        status: 'completed',
        runId: null,
        errorMessage: null,
        createdAt: now,
        updatedAt: now,
        optimisticPop: true,
      };

      setMessages((prev) => prev.some((message) => message.clientMessageId === clientMessageId)
        ? prev
        : [...prev, optimisticUserMsg]);

      let chatId: string | null = existingId || null;
      let createdDestination: ChatRecord | undefined;
      let pending: PendingPrompt | undefined;
      let res: Awaited<ReturnType<typeof api.sendMessage>>;
      sendingPromptIdsRef.current.add(clientMessageId);
      setSendingPromptCount((count) => count + 1);
      try {
        if (!chatId) {
          const created = await createDraftBackedChat(switchSeq, onTarget);
          createdDestination = created.chat;
          chatId = created.chat.id;
          // Keep the created ChatUI chat for drafting but do not enqueue a turn
          // after this same request has established ACP cannot start.
          if (created.builtinReadinessError) {
            throw new ApiError(503, created.builtinReadinessError.code, created.builtinReadinessError.message);
          }
        }
        const targetChatId = chatId;
        pending = { chatId, clientMessageId, text, attachments: files, recoveryEventId };
        // Persist before crossing HTTP so a navigation/crash during the request cannot
        // silently mint a new id for an already accepted turn.
        recordPendingPrompt(ownerId, pending);
        const payload = { text, attachmentIds: files.map((file) => file.artifactId), clientMessageId };
        const getReceipt = async () => {
          if (userIdRef.current !== ownerId) return null;
          try {
            const result = await api.getPromptReceipt(targetChatId, clientMessageId);
            return result?.receipt?.userMessage.clientMessageId === clientMessageId ? result.receipt : null;
          } catch (error) {
            if (error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND') {
              markPendingPromptChatUnavailable(ownerId, targetChatId);
            }
            return null;
          }
        };
        const currentPrompt = () => pendingSendStoreRef.current.get(ownerId)?.find((item) =>
          item.clientMessageId === clientMessageId);
        const post = async () => {
          if (currentPrompt()?.chatUnavailable) throw new SendOutcomeUnknownError();
          if (userIdRef.current !== ownerId) throw new SendOutcomeUnknownError();
          const result = await api.sendMessage(targetChatId, payload);
          if (result?.userMessage?.clientMessageId !== clientMessageId || !result.assistantMessage || !result.run) {
            throw new TypeError('Message acceptance response was missing or invalid');
          }
          return result;
        };
        const existingReceipt = retry ? await getReceipt() : null;
        if (existingReceipt) {
          res = existingReceipt;
        } else {
          try {
            res = await post();
          } catch (error) {
            if (currentPrompt()?.chatUnavailable) throw new SendOutcomeUnknownError();
            const knownPreflightError = error instanceof ApiError &&
              (error.code === 'SESSION_RESTORE_FAILED' || isBuiltinReadinessCode(error.code));
            const uncertain = !(error instanceof ApiError) || (error.status >= 500 && !knownPreflightError);
            if (!retry && !uncertain) throw error;
            let replay;
            // Preserve the receipt key and surface the specific readiness issue
            // even when only a subsequent replay reveals it.
            let readiness = builtinReadinessFrom(error);
            if (!retry) {
              try {
                replay = await post();
              } catch (replayError) {
                readiness ??= builtinReadinessFrom(replayError);
                // A missing chat is authoritative about whether it can be replayed,
                // not about whether the original attempt was accepted before deletion.
                if (replayError instanceof ApiError && replayError.status === 404 && replayError.code === 'NOT_FOUND') {
                  markPendingPromptChatUnavailable(ownerId, targetChatId);
                }
              }
            }
            const receipt = replay ?? await getReceipt();
            if (!receipt) {
              if (readiness && userIdRef.current === ownerId && !currentPrompt()?.chatUnavailable) {
                setBuiltinReadinessErrorForChat(targetChatId, readiness);
              }
              if (retry && error instanceof ApiError) {
                if (error.status === 404 && error.code === 'NOT_FOUND') {
                  markPendingPromptChatUnavailable(ownerId, targetChatId);
                } else if ([
                  'SESSION_RESTORE_FAILED', 'AGY_AUTH_REQUIRED', 'ATTACHMENT_PREPARE_FAILED',
                ].includes(error.code)) {
                  const current = currentPrompt();
                  if (current && !current.chatUnavailable) {
                    recordPendingPrompt(ownerId, { ...current, retryFailureMessage: error.message });
                    if (error.code === 'SESSION_RESTORE_FAILED') {
                      const data = error.data as { sessionId?: string } | undefined;
                      const chat = chatsRef.current.find((item) => item.id === targetChatId);
                      setSessionRestoreErrorForChat(targetChatId, {
                        sessionId: data?.sessionId ?? chat?.acpSessionId ?? '',
                        message: error.message,
                      });
                    }
                  }
                }
              }
              throw new SendOutcomeUnknownError();
            }
            res = receipt;
          }
        }
        if (currentPrompt()?.chatUnavailable) throw new SendOutcomeUnknownError();
        acknowledgeRecovery(ownerId, pending.recoveryEventId);
        recordPendingPrompt(ownerId, pending, true);
        setSessionRestoreErrorForChat(chatId, null);
      } catch (err) {
        const errorChat = err instanceof ApiError ? (err.data as { chat?: ChatRecord } | undefined)?.chat : undefined;
        if (!chatId && errorChat?.id && errorChat.userId === ownerId && userIdRef.current === ownerId) {
          chatId = errorChat.id;
          createdDestination = errorChat;
          onTarget?.(chatId);
        }
        if (createdDestination && userIdRef.current === ownerId && activeChatIdRef.current !== createdDestination.id) {
          const chat = createdDestination;
          setChats((prev) => prev.some((item) => item.id === chat.id) ? prev : [chat, ...prev]);
        }
        if (pending && !(err instanceof SendOutcomeUnknownError)) {
          recordPendingPrompt(ownerId, pending, true);
        }
        // Do not erase a committed row that may already have arrived over WebSocket.
        setMessages((prev) => prev.filter((message) => message.id !== optimisticUserMsg.id));
        const readiness = builtinReadinessFrom(err);
        if (readiness && userIdRef.current === ownerId) {
          if (chatId) setBuiltinReadinessErrorForChat(chatId, readiness);
          else setUserBuiltinReadinessError(readiness);
        }
        if (err instanceof ApiError && err.code === 'SESSION_RESTORE_FAILED' && chatId) {
          setBuiltinReadinessErrorForChat(chatId, null);
          const data = err.data as { sessionId?: string } | undefined;
          const targetChat = chatsRef.current.find((c) => c.id === chatId);
          setSessionRestoreErrorForChat(chatId, {
            sessionId: data?.sessionId ?? targetChat?.acpSessionId ?? '',
            message: err.message,
          });
        }
        throw err;
      } finally {
        sendingPromptIdsRef.current.delete(clientMessageId);
        setSendingPromptCount((count) => count - 1);
        publishPendingPrompts(ownerId);
      }

      if (userIdRef.current !== ownerId) return;
      const draftSnap = draftCreatedChatRef.current;
      if (draftSnap?.id === chatId) {
        draftCreatedChatRef.current = null;
        setDraftCreatedChat(null);
      }
      const promotedChat = res.chat ?? (wasDraft && draftSnap?.id === chatId ? draftSnap : undefined);
      const effectiveRun = (current: RunRecord | null | undefined): RunRecord | null => {
        const incoming = res.run;
        const alreadySettled = incoming.status === 'completed' || incoming.status === 'cancelled' || incoming.status === 'error' ||
          messagesRef.current.some((message) => message.id === res.assistantMessage.id &&
            (message.status === 'completed' || message.status === 'cancelled' || message.status === 'error'));
        if (alreadySettled) return current?.id === incoming.id ? null : (current ?? null);
        // A native approval event can overtake the send response. The older
        // response must not replace the already observed pending decision.
        if (current?.id === incoming.id && current.status === 'awaiting_permission') return current;
        if (incoming.status === 'queued' &&
            (current?.status === 'running' || current?.status === 'awaiting_permission')) return current;
        return incoming;
      };
      if (promotedChat) {
        setChats((prev) => {
          const existing = prev.find((c) => c.id === promotedChat.id);
          return [
            { ...withCurrentChatMetadata(existing, promotedChat), activeRun: effectiveRun(existing?.activeRun) },
            ...prev.filter((c) => c.id !== promotedChat.id),
          ];
        });
      }

      if (activeChatIdRef.current === chatId) {
        setMessages((prev) => {
          let next = upsertMessage(prev, res.userMessage);
          next = upsertMessage(next, res.assistantMessage);
          return next;
        });
        setActiveRun(effectiveRun);
      }
      void triggerQuotaRefresh(true, 5_000);
    },
    [acknowledgeRecovery, createDraftBackedChat, publishPendingPrompts, recordPendingPrompt, triggerQuotaRefresh, setSessionRestoreErrorForChat, markPendingPromptChatUnavailable, setBuiltinReadinessErrorForChat]
  );

  const requestStop = stopRequests.request;
  const checkStop = stopRequests.check;
  const handleCancelRun = useCallback(async (runId: string) => {
    const run = activeRunRef.current;
    if (run && run.id === runId && run.chatId === activeChatIdRef.current) await requestStop(run);
  }, [requestStop]);
  const handleCheckStopStatus = useCallback((runId: string) => {
    const chatId = activeChatIdRef.current;
    if (chatId) void checkStop(chatId, runId);
  }, [checkStop]);

  const handleRetrySessionRestore = useCallback(async () => {
    const chatId = activeChatIdRef.current;
    const ownerId = userIdRef.current;
    if (!chatId || !ownerId) return;
    setSessionRecoveryBusy(true);
    try {
      const res = await api.retryChatSession(chatId);
      if (userIdRef.current !== ownerId) return;
      setBuiltinReadinessErrorForChat(chatId, null);
      setSessionRestoreErrorForChat(chatId, null);
      setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, ...withCurrentChatMetadata(c, res.chat) } : c)));
      setDraftCreatedChat((current) => current?.id === chatId ? { ...current, ...res.chat } : current);
      if (activeChatIdRef.current === chatId) {
        setActionError(null);
        publishNativeOptions(chatId, res.sessionOptions);
      }
    } catch (err) {
      if (userIdRef.current !== ownerId) return;
      const readiness = builtinReadinessFrom(err);
      if (readiness) {
        setBuiltinReadinessErrorForChat(chatId, readiness);
        if (activeChatIdRef.current === chatId) setActionError(null);
      } else if (err instanceof ApiError && err.code === 'SESSION_RESTORE_FAILED') {
        setBuiltinReadinessErrorForChat(chatId, null);
        const data = err.data as { sessionId?: string } | undefined;
        const targetChat = chatsRef.current.find((c) => c.id === chatId);
        setSessionRestoreErrorForChat(chatId, {
          sessionId: data?.sessionId ?? targetChat?.acpSessionId ?? '',
          message: err.message,
        });
      } else {
        // Auth expiry, built-in MCP failure, or network errors are NOT evidence of session loss;
        // do not offer history reset for them.
        setSessionRestoreErrorForChat(chatId, null);
        if (activeChatIdRef.current === chatId) {
          setActionError(
            err instanceof ApiError
              ? err.message
              : 'セッションの復元に失敗しました。通信状態を確認して再試行してください。'
          );
        }
      }
    } finally {
      setSessionRecoveryBusy(false);
    }
  }, [setBuiltinReadinessErrorForChat, setSessionRestoreErrorForChat, publishNativeOptions]);

  const handleRetryBuiltinReadiness = useCallback(async () => {
    if (activeChatIdRef.current) {
      await handleRetrySessionRestore();
      return;
    }
    const ownerId = userIdRef.current;
    setSessionRecoveryBusy(true);
    try {
      const res = await api.getAgyOptions(preferencesRef.current?.defaultModelId ?? null);
      if (userIdRef.current !== ownerId) return;
      if (res.builtinReadinessError || res.sessionOptions) {
        setUserBuiltinReadinessError(res.builtinReadinessError ?? null);
      }
      if (res.sessionOptions) {
        setUserOptions(res.sessionOptions);
        if (!activeChatIdRef.current) setActionError(null);
      }
    } catch (err) {
      if (userIdRef.current !== ownerId) return;
      const readiness = builtinReadinessFrom(err);
      if (readiness) setUserBuiltinReadinessError(readiness);
      if (!readiness && !activeChatIdRef.current) {
        setActionError(err instanceof ApiError ? err.message : '準備状況を確認できませんでした。');
      }
    } finally {
      setSessionRecoveryBusy(false);
    }
  }, [handleRetrySessionRestore]);

  const handleResetChatSession = useCallback(async () => {
    const chatId = activeChatIdRef.current;
    const ownerId = userIdRef.current;
    if (!chatId || !ownerId) return;
    const expectedSessionId = (
      sessionRestoreErrorsByChatRef.current[chatId]?.sessionId ||
      chatsRef.current.find((c) => c.id === chatId)?.acpSessionId ||
      ''
    ).trim();
    if (!expectedSessionId) {
      setActionError('リセット対象のセッションIDが特定できません。画面を更新して最新の状態を確認してください。');
      return;
    }
    setSessionRecoveryBusy(true);
    try {
      const res = await api.resetChatSession(chatId, expectedSessionId);
      if (userIdRef.current !== ownerId) return;
      setBuiltinReadinessErrorForChat(chatId, null);
      setSessionRestoreErrorForChat(chatId, null);
      setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, ...withCurrentChatMetadata(c, res.chat) } : c)));
      if (activeChatIdRef.current === chatId) {
        setActionError(null);
        publishNativeOptions(chatId, res.sessionOptions);
      }
    } catch (err) {
      if (userIdRef.current !== ownerId) return;
      const data =
        err instanceof ApiError
          ? (err.data as { sessionReset?: boolean; chat?: ChatRecord } | undefined)
          : undefined;
      const updatedChat = data?.chat;
      if (updatedChat) {
        setChats((prev) => prev.map((c) => (c.id === chatId ? { ...c, ...withCurrentChatMetadata(c, updatedChat) } : c)));
      }
      const readiness = builtinReadinessFrom(err);
      if (readiness) {
        setBuiltinReadinessErrorForChat(chatId, readiness);
        if (activeChatIdRef.current === chatId) setActionError(null);
        return;
      }
      if (err instanceof ApiError && (err.status === 409 || data?.sessionReset)) {
        setSessionRestoreErrorForChat(chatId, null);
      }
      if (activeChatIdRef.current === chatId) {
        setActionError(err instanceof ApiError ? err.message : '新しい会話への切り替えに失敗しました。');
      }
    } finally {
      setSessionRecoveryBusy(false);
    }
  }, [setBuiltinReadinessErrorForChat, setSessionRestoreErrorForChat, publishNativeOptions]);

  const handleSelectChat = useCallback(
    (id: string) => {
      const ownerId = userIdRef.current;
      if (ownerId && deletedDraftChatsRef.current.get(ownerId)?.has(id)) {
        setChatDeletionNotice({ ownerId, chatId: id, kind: 'info', text: 'このチャットはすでにありません。' });
        return;
      }
      chatSwitchSeqRef.current += 1;
      if (draftCreatedChatRef.current?.id !== id) {
        cleanupEmptyDraftChat();
      }
      setActionError(null);
      setChatLoadError(null);
      setDraftProjectId(null);
      activeChatIdRef.current = id;
      setActiveChatId(id);
    },
    [cleanupEmptyDraftChat]
  );

  const handleRenameChat = useCallback(async (chatId: string, title: string) => {
    const ownerId = userIdRef.current;
    if (!ownerId || deletingChatRef.current.has(chatDeletionKey(ownerId, chatId)) ||
        deletedDraftChatsRef.current.get(ownerId)?.has(chatId) ||
        !chatsRef.current.some(chat => chat.id === chatId && chat.userId === ownerId)) return false;
    const { chat } = await api.patchChat(chatId, { title });
    if (userIdRef.current !== ownerId || chat.userId !== ownerId || chat.id !== chatId ||
        deletedDraftChatsRef.current.get(ownerId)?.has(chatId)) return false;
    const acceptTitle = (current: ChatRecord) => current.id !== chatId ||
      Math.max(current.updatedAt, lastObservedChatRevision.current.get(chatId) ?? 0) > chat.updatedAt
      ? current : { ...current, title: chat.title, archivedAt: chat.archivedAt, pinnedAt: chat.pinnedAt, updatedAt: chat.updatedAt };
    setChats(prev => prev.map(acceptTitle));
    setDraftCreatedChat(prev => prev ? acceptTitle(prev) : prev);
    return true;
  }, []);

  const handleArchiveChat = useCallback(async (chatId: string, archived: boolean) => {
    const ownerId = userIdRef.current;
    if (!ownerId || deletingChatRef.current.has(chatDeletionKey(ownerId, chatId)) ||
        deletedDraftChatsRef.current.get(ownerId)?.has(chatId) ||
        !chatsRef.current.some(chat => chat.id === chatId && chat.userId === ownerId)) return false;
    const { chat } = await api.archiveChat(chatId, archived);
    if (userIdRef.current !== ownerId || chat.userId !== ownerId || chat.id !== chatId ||
        deletedDraftChatsRef.current.get(ownerId)?.has(chatId)) return false;
    setChats(prev => prev.map(current => current.id !== chatId ||
      Math.max(current.updatedAt, lastObservedChatRevision.current.get(chatId) ?? 0) > chat.updatedAt
      ? current : { ...current, title: chat.title, archivedAt: chat.archivedAt, pinnedAt: chat.pinnedAt, updatedAt: chat.updatedAt }));
    return true;
  }, []);

  const handleArchiveChats = useCallback(async (chatIds: readonly string[]) => {
    const ownerId = userIdRef.current;
    if (!ownerId || !chatIds.length) return false;
    const current = new Map(chatsRef.current.map(chat => [chat.id, chat]));
    const isCurrent = (id: string) => current.get(id)?.userId === ownerId &&
      !deletingChatRef.current.has(chatDeletionKey(ownerId, id)) &&
      !deletedDraftChatsRef.current.get(ownerId)?.has(id);
    if (!chatIds.every(isCurrent)) return false;
    const { chats: saved } = await api.archiveChats(chatIds);
    if (userIdRef.current !== ownerId || saved.length !== chatIds.length ||
        saved.some((chat, index) => chat.userId !== ownerId || chat.id !== chatIds[index] || !chat.archivedAt)) return false;
    const revisions = new Map(saved.map(chat => [chat.id, chat]));
    setChats(previous => previous.map(chat => {
      const next = revisions.get(chat.id);
      if (!next || chat.userId !== ownerId ||
          deletingChatRef.current.has(chatDeletionKey(ownerId, chat.id)) ||
          deletedDraftChatsRef.current.get(ownerId)?.has(chat.id) ||
          Math.max(chat.updatedAt, lastObservedChatRevision.current.get(chat.id) ?? 0) > next.updatedAt) return chat;
      return { ...chat, title: next.title, archivedAt: next.archivedAt, pinnedAt: next.pinnedAt, updatedAt: next.updatedAt };
    }));
    return true;
  }, []);

  const handlePinChat = useCallback(async (chatId: string, pinned: boolean) => {
    const ownerId = userIdRef.current;
    if (!ownerId || deletingChatRef.current.has(chatDeletionKey(ownerId, chatId)) ||
        deletedDraftChatsRef.current.get(ownerId)?.has(chatId) ||
        !chatsRef.current.some(chat => chat.id === chatId && chat.userId === ownerId)) return false;
    const { chat } = await api.pinChat(chatId, pinned);
    if (userIdRef.current !== ownerId || chat.userId !== ownerId || chat.id !== chatId ||
        deletedDraftChatsRef.current.get(ownerId)?.has(chatId)) return false;
    setChats(prev => prev.map(current => current.id !== chatId ||
      Math.max(current.updatedAt, lastObservedChatRevision.current.get(chatId) ?? 0) > chat.updatedAt
      ? current : { ...current, title: chat.title, archivedAt: chat.archivedAt, pinnedAt: chat.pinnedAt, updatedAt: chat.updatedAt }));
    return true;
  }, []);

  const handleDeleteChat = useCallback(async (chatId: string, trigger: HTMLButtonElement) => {
    const ownerId = userIdRef.current;
    if (!ownerId) return;
    const key = chatDeletionKey(ownerId, chatId);
    if (deletingChatRef.current.has(key)) return;
    const target = chatsRef.current.find(chat => chat.id === chatId);
    if (!target || deletedDraftChatsRef.current.get(ownerId)?.has(chatId)) {
      setChatDeletionNotice({ ownerId, chatId, kind: 'info', text: 'このチャットはすでにありません。' });
      return;
    }

    const pending: ChatDeletionTarget = { ownerId, chatId, title: target.title };
    const attempt: ChatDeletionAttempt = { ...pending, trigger, removed: false };
    deletingChatRef.current.set(key, attempt);
    canReloadNowRef.current = false;
    setPendingChatDeletions(previous => new Map(previous).set(key, pending));
    setChatDeletionNotice(null);
    try {
      const result = await api.deleteChat(chatId);
      if (result?.ok !== true) throw new Error('Deletion was not confirmed');
      reconcileRemovedChat(ownerId, chatId);
    } catch (error) {
      if (userIdRef.current !== ownerId || attempt.removed) return;
      const alreadyInProgress = error instanceof ApiError && error.status === 409 && error.code === 'CHAT_DELETING';
      if (error instanceof ApiError && error.status === 404 && error.code === 'NOT_FOUND') {
        reconcileRemovedChat(ownerId, chatId, true);
      } else if (error instanceof ApiError && (error.status === 403 || (error.status === 409 && !alreadyInProgress))) {
        setChatDeletionNotice({
          ownerId, chatId, kind: 'error',
          text: `「${attempt.title}」を削除できませんでした。履歴からもう一度お試しください。`,
        });
      } else {
        const unconfirmedText = `「${attempt.title}」の削除結果を確認できませんでした。履歴をご確認ください。`;
        setChatDeletionNotice({
          ownerId, chatId, kind: 'uncertain',
          text: alreadyInProgress ? `「${attempt.title}」は削除処理中です。` : unconfirmedText,
        });
        // A transport/5xx response can follow a committed removal. A single
        // read of the existing owner-scoped snapshot can settle absence without
        // sending another DELETE or asking AGY to prepare a session.
        const check = new AbortController();
        const timeout = window.setTimeout(() => check.abort(), 5000);
        try {
          // CHAT_DELETING is the server's existing same-target lock. Let
          // the earlier deletion announce its result before checking once.
          if (alreadyInProgress) await new Promise<void>(resolve => window.setTimeout(resolve, 2200));
          if (check.signal.aborted || attempt.removed || userIdRef.current !== ownerId) return;
          const snapshot = await api.getSyncSnapshot(chatId, check.signal);
          if (!check.signal.aborted && userIdRef.current === ownerId && !attempt.removed &&
              snapshot.preferences.userId === ownerId &&
              (!snapshot.agyProfile || snapshot.agyProfile.userId === ownerId) &&
              snapshot.activeChatDetail === null && snapshot.chats.every(chat => chat.userId === ownerId && chat.id !== chatId)) {
            reconcileRemovedChat(ownerId, chatId, true);
          }
        } catch {
          // Keep the outcome unconfirmed; a durable event can still settle it.
        } finally {
          window.clearTimeout(timeout);
        }
        if (alreadyInProgress && !attempt.removed && userIdRef.current === ownerId) {
          setChatDeletionNotice(current => current?.ownerId === ownerId && current.chatId === chatId
            ? { ...current, text: unconfirmedText }
            : current);
        }
      }
    } finally {
      deletingChatRef.current.delete(key);
      stopShowingChatDeletion(key);
    }
  }, [reconcileRemovedChat, stopShowingChatDeletion]);

  const handleSyncProject = useCallback(async () => {
    const curChat = activeChatRef.current;
    if (!curChat) return;
    let res: Awaited<ReturnType<typeof api.syncChatProject>>;
    try {
      res = await api.syncChatProject(curChat.id);
    } catch (err) {
      const readiness = builtinReadinessFrom(err);
      if (readiness) setBuiltinReadinessErrorForChat(curChat.id, readiness);
      throw err;
    }
    setChats((prev) => prev.map((c) => (c.id === curChat.id ? { ...c, ...withCurrentChatMetadata(c, res.chat) } : c)));
    setDraftCreatedChat((prev) =>
      prev && prev.id === curChat.id ? { ...prev, ...res.chat } : prev
    );
    await loadChatDetail(curChat.id);
  }, [loadChatDetail, setBuiltinReadinessErrorForChat]);

  const handlePermissionUpdated = useCallback((perm: PendingPermissionRecord) => {
    setPendingPermissions((prev) => prev.filter((x) => x.id !== perm.id));
  }, []);

  const handleElicitationUpdated = useCallback((elicit: PendingElicitationRecord) => {
    setPendingElicitations((prev) => prev.filter((x) => x.id !== elicit.id));
  }, []);

  const handleNewChatForProject = useCallback(
    (projId?: string | null) => {
      handleStartDraftChat(projId ?? null);
    },
    [handleStartDraftChat]
  );

  const handleHeaderNewChat = useCallback(() => {
    handleStartDraftChat(null);
  }, [handleStartDraftChat]);

  const handleCloseSidebarMobile = useCallback(() => setSidebarMobileOpen(false), []);
  const handleOpenSidebar = useCallback(() => setSidebarMobileOpen(true), []);
  const handleToggleDesktopSidebar = useCallback(() => {
    if (!sidebarOwnerId || userIdRef.current !== sidebarOwnerId) return;
    const collapsed = !desktopSidebarCollapsed;
    setSidebarPreference({ ownerId: sidebarOwnerId, collapsed });
    try { localStorage.setItem(desktopSidebarCollapseKey(sidebarOwnerId), collapsed ? '1' : '0'); }
    catch { /* The control still works without browser storage. */ }
  }, [sidebarOwnerId, desktopSidebarCollapsed]);
  const handleOpenHistory = useCallback(() => {
    if (sidebarOwnerId && userIdRef.current === sidebarOwnerId) setHistorySearchOwnerId(sidebarOwnerId);
  }, [sidebarOwnerId]);
  const handleCloseHistory = useCallback(() => setHistorySearchOwnerId(null), []);
  useLayoutEffect(() => {
    // Search belongs to this login visit: a different account or logout
    // must not keep it set to reopen when the old owner returns.
    setHistorySearchOwnerId(previous => previous === sidebarOwnerId ? previous : null);
  }, [sidebarOwnerId]);
  const handleOpenProjectModal = useCallback((proj: ProjectRecord | null) => setProjectModalTarget(proj), []);
  const handleOpenSkills = useCallback(() => setSkillsModalScope('global'), []);
  const handleOpenChatSkills = useCallback(() => setSkillsModalScope('workspace'), []);
  const handleOpenMcp = useCallback(() => setMcpModalMode('global'), []);
  const handleOpenChatMcp = useCallback(() => setMcpModalMode('chat'), []);
  const handleOpenSettings = useCallback(() => setSettingsOpen(true), []);
  const handleDesktopTheme = useCallback(async (theme: UserPreferences['theme']) => {
    const ownerId = userIdRef.current;
    if (!ownerId || preferencesRef.current?.userId !== ownerId) return;
    const { preferences: updated } = await api.updatePreferences({ theme });
    if (updated.userId === ownerId && userIdRef.current === ownerId) acceptPreferences(updated);
  }, [acceptPreferences]);
  const handleRefreshQuota = useCallback(() => {
    void triggerQuotaRefresh(false);
  }, [triggerQuotaRefresh]);
  const handleOpenQuotaPopover = useCallback(() => {
    void triggerQuotaRefresh(true, 10_000);
  }, [triggerQuotaRefresh]);
  const handleCloseViewer = useCallback(() => setViewerArtifact(null), []);
  const handleCopiedToProject = useCallback((updatedProj: ProjectRecord) => {
    if (updatedProj.userId !== userIdRef.current) return;
    setProjects((prev) => prev.map((p) => (p.id === updatedProj.id && p.updatedAt <= updatedProj.updatedAt ? updatedProj : p)));
  }, []);

  const handleLogout = async (allDevices = false) => {
    const ownerId = userIdRef.current;
    await unsubscribePushOnDevice().catch(() => {});
    if (userIdRef.current !== ownerId) return;
    try {
      if (allDevices) await api.logoutAll();
      else await api.logout();
    } catch (error) {
      // A known expired session can leave this screen, but does not prove
      // revocation of every other device.
      if (!(error instanceof ApiError) || error.status !== 401 || allDevices) {
        if (userIdRef.current === ownerId) void syncPushSubscription(true);
        throw error;
      }
    }
    // A socket revocation may already have returned to the login screen.
    // Never clear a different account that signed in while this request finished.
    if (userIdRef.current && userIdRef.current !== ownerId) return;
    clearStopRequests();
    wsRef.current?.stop();
    clearAllViewerCaches();
    setViewerArtifact(null);
    setWsClientId('local');
    setUser(null);
    setOptionErrors(new Map());
    builtinReadinessUserSeqRef.current.clear();
    builtinReadinessDetailChecksRef.current.clear();
    setBuiltinReadinessErrorsByChat({});
    setUserBuiltinReadinessError(null);
    applyAgyProfile(null);
    setSandboxStatus(null);
    setUserOptions(null);
    setNativeSession(null);
    setQuota(null);
    setSkillsState(null);
    setSkillsModalScope(null);
    setMcpModalMode(null);
    setHasComposerDraft(false);
    draftCreatedChatRef.current = null;
    setDraftCreatedChat(null);
    setDraftProjectId(null);
    setActiveChatId(null);
    setMessages([]);
    setArtifacts([]);
    setPendingPermissions([]);
    setPendingElicitations([]);
    setActiveRun(null);
    setContextUsage(null);
    setChats([]);
    setProjects([]);
    setSettingsOpen(false);
    setMobileHubOpen(false);
    if (mountedBeta) {
      window.location.assign('/');
      return;
    }
    const refreshed = await api.bootstrap().catch(() => null);
    if (refreshed && (!userIdRef.current || userIdRef.current === ownerId)) {
      setBootstrapMeta({
        userCount: refreshed.userCount,
        allowPublicSignup: refreshed.allowPublicSignup,
        adminBeta: refreshed.adminBeta,
        agyMode: refreshed.agyMode,
      });
    }
  };

  if (bootstrapping) {
    return (
      <div className="splash-shell">
        <div className="muted-sm">起動中...</div>
      </div>
    );
  }

  if (sharedBetaBackend && user && sharedBetaSession.failed) {
    return (
      <div className="auth-shell">
        <section className="auth-card" aria-labelledby="beta-verify-title">
          <h1 id="beta-verify-title">管理者セッションを確認できません</h1>
          <p className="muted-sm" role="status">通信を確認して、再試行してください。</p>
          <button type="button" className="btn btn-primary" onClick={sharedBetaSession.retry}>再試行</button>
          <a className="btn btn-secondary" href={stableUiPath(activeChatId)}>通常版に戻る</a>
        </section>
      </div>
    );
  }

  if (bootstrapFailed && !user) {
    return (
      <div className="auth-shell">
        <section className="auth-card" aria-labelledby="bootstrap-error-title">
          <div className="auth-brand"><h1 id="bootstrap-error-title">サーバーの状態を確認できません</h1></div>
          <p className="muted-sm" role="status">通信を確認して、再試行してください。</p>
          <button type="button" className="btn btn-primary" onClick={() => {
            setBootstrapFailed(false);
            setBootstrapping(true);
            setBootstrapAttempt((attempt) => attempt + 1);
          }}>再試行</button>
        </section>
      </div>
    );
  }

  if (mountedBeta && !user) {
    return (
      <div className="auth-shell">
        <section className="auth-card" aria-labelledby="beta-access-title">
          <h1 id="beta-access-title">ベータ版</h1>
          <p>通常版で管理者としてログインしてください。</p>
          <a className="btn btn-secondary" href="/">通常版に戻る</a>
        </section>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        userCount={bootstrapMeta.userCount}
        allowPublicSignup={bootstrapMeta.allowPublicSignup}
        adminBeta={bootstrapMeta.adminBeta}
        onAuthenticated={(payload) => {
          setDraftProjectId(readComposerDraft(payload.user.id, '__new__')?.projectId ?? null);
          setUser(payload.user);
          applyAgyProfile(payload.agyProfile);
          setPreferences(payload.preferences);
          setLoginFlow(payload.loginFlow);
          setSandboxStatus(payload.sandbox ?? null);
        }}
      />
    );
  }

  // Strictly enforce initial / unauthenticated Antigravity account binding before chat UI
  if (!agyProfile || agyProfile.authStatus !== 'authenticated') {
    return (
      <AgyOnboarding
        user={user}
        profile={agyProfile}
        loginFlow={loginFlow}
        agyMode={bootstrapMeta.agyMode}
        onUpdated={({ profile, loginFlow: nextFlow }) => {
          if (profile.userId !== userIdRef.current) return;
          applyAgyProfile(profile);
          if (nextFlow !== undefined) setLoginFlow(nextFlow);
        }}
        onLogout={() => handleLogout(false)}
      />
    );
  }

  const ownerDeletionNotice = chatDeletionNotice?.ownerId === user.id ? chatDeletionNotice : null;
  const otherPendingDeletions = ownerPendingChatDeletions.filter(target => target.chatId !== ownerDeletionNotice?.chatId);
  const pendingDeletionText = otherPendingDeletions.length > 1
    ? `${otherPendingDeletions.length}件のチャットを削除中…`
    : otherPendingDeletions.length === 1 ? `「${otherPendingDeletions[0].title}」を削除中…` : null;
  // The requested conversation owns its presentation while the actual route
  // hydrates. This flag never selects a session or provides a draft owner.
  const initialLinkedChatPending = urlHydratedUserIdRef.current !== user.id &&
    Boolean(new URLSearchParams(window.location.search).get('chatId'));

  const findOpen = Boolean(activeChat && activeChat.id === activeChatId && findForChat === activeChatId && !mobileHubOpen);
  const manageableThread = savedChat?.userId === user.id && !initialLinkedChatPending &&
    !pendingChatDeletionIds.has(savedChat.id) && !deletedDraftChats?.has(savedChat.id)
    ? savedChat : undefined;
  // Pin every operation to the history-backed current chat, then recheck
  // live selection and owner before sending. Drafts and stale menus cannot act.
  const liveManagedThread = () => manageableThread && user.id === userIdRef.current &&
    manageableThread.id === activeChatIdRef.current &&
    !deletingChatRef.current.has(chatDeletionKey(user.id, manageableThread.id)) &&
    !deletedDraftChatsRef.current.get(user.id)?.has(manageableThread.id)
    ? chatsRef.current.find(chat => chat.id === manageableThread.id && chat.userId === user.id)
    : undefined;

  const exportReady = Boolean(savedChat && savedChat.userId === user.id && !chatLoadError &&
    exportLoaded?.ownerId === user.id && exportLoaded.chatId === activeChatId && wsStatus === 'connected' &&
    activeChatId && !pendingChatDeletionIds?.has(activeChatId) && !deletedDraftChats?.has(activeChatId) &&
    !hasDeltaGap && !initialLinkedChatPending && messages.some(message => message.chatId === activeChatId &&
      message.userId === user.id && message.role !== 'system' && !message.id.startsWith('optimistic-')));


  return (
    <div className="app-shell">
      <ChatDeletionFeedback notice={ownerDeletionNotice} pendingText={pendingDeletionText} drawerOpen={sidebarMobileOpen} />
      <Sidebar
        openMobile={sidebarMobileOpen}
        desktopCollapsed={desktopSidebarCollapsed}
        historySearchOpen={historySearchOpen}
        onOpenHistory={handleOpenHistory}
        onCloseHistory={handleCloseHistory}
        user={user}
        agyProfile={agyProfile}
        chats={chats}
        projects={projects}
        activeChatId={activeChatId}
        connection={wsStatus}
        skillCount={scopedSkills?.commands.length ?? 0}
        onCloseMobile={handleCloseSidebarMobile}
        onNewChat={handleNewChatForProject}
        onSelectChat={handleSelectChat}
        onRenameChat={handleRenameChat}
        onArchiveChat={handleArchiveChat}
        onArchiveChats={handleArchiveChats}
        onPinChat={handlePinChat}
        onOpenProjects={() => { setSidebarMobileOpen(false); setMobileProjectsOpen(true); }}
        onOpenArtifact={openAndTrackArtifact}
        onDeleteChat={handleDeleteChat}
        pendingChatDeletionIds={pendingChatDeletionIds}
        deletedChatIds={deletedDraftChats}
        onOpenProjectModal={handleOpenProjectModal}
        onOpenSkills={handleOpenSkills}
        onOpenMcp={user.role === 'admin' ? handleOpenMcp : undefined}
        onOpenSettings={handleOpenSettings}
      />

      <main
        className="main-pane"
        data-workspace-page={mobileHubOpen ? 'tools' : undefined}
        data-transcript-header={activeChat && messages.length > 0 && !pendingUpdateBuild && !mountedBeta
          ? 'floating' : undefined}
      >
        <HeaderBar
          modelSlotRef={setDesktopModelSlot}
          desktopAccount={{ user, agyProfile, hasPreferences: preferences?.userId === user.id,
            onOpenSettings: handleOpenSettings, onChangeTheme: handleDesktopTheme, onLogout: () => handleLogout(false) }}
          hasSavedThread={Boolean(savedChat)}
          suspended={mobileHubOpen}
          activeChat={activeChat}
          toolsScope={activeChatId ? `chat:${activeChatId}` : `draft:${draftResetToken}`}
          selectedModelId={selectedModelId}
          modelIsSavedOnly={modelIsSavedOnly}
          quota={quota}
          quotaRefreshing={quotaRefreshing}
          quotaError={quotaError}
          wsStatus={wsStatus}
          onOpenSidebar={handleOpenSidebar}
          sidebarMobileOpen={sidebarMobileOpen}
          desktopSidebarCollapsed={desktopSidebarCollapsed}
          onToggleDesktopSidebar={handleToggleDesktopSidebar}
          onOpenHistory={handleOpenHistory}
          onNewChat={handleHeaderNewChat}
          conversationManagement={manageableThread && {
            scope: chatDeletionKey(user.id, manageableThread.id),
            title: manageableThread.title,
            archived: Boolean(manageableThread.archivedAt),
            onCopyLink: () => {
              const target = liveManagedThread();
              return target ? copyPrivateChatLink(target.id, () => Boolean(liveManagedThread())) : Promise.resolve(false);
            },
            onRename: title => {
              const target = liveManagedThread();
              return target ? handleRenameChat(target.id, title) : Promise.resolve(false);
            },
            onSetArchived: archived => {
              const target = liveManagedThread();
              return target ? handleArchiveChat(target.id, archived) : Promise.resolve(false);
            },
            onDelete: trigger => {
              const target = liveManagedThread();
              if (target && confirmConversationDelete(target.title) && liveManagedThread()) {
                void handleDeleteChat(target.id, trigger);
              }
            },
          }}
          onOpenTranscriptFind={activeChat && activeChat.id === activeChatId
            ? () => {
              // Opening Find can release ChatView's mobile reading anchor.
              // Capture the originating rail first, before either commit.
              findAnchor.current = captureTranscriptFindAnchor(findScroller());
              setFindForChat(activeChatId);
            } : undefined}
          transcriptFind={findOpen
            ? <TranscriptFind key={activeChatId} scroller={findScroller} initialAnchor={findAnchor.current}
                onClose={() => { findAnchor.current = null; setFindForChat(null); }} />
            : undefined}
          onExportChat={exportReady && activeChatId ? () => {
            if (activeChatId !== activeChatIdRef.current || user.id !== userIdRef.current ||
                deletedDraftChatsRef.current.get(user.id)?.has(activeChatId)) return;
            setExportSnapshot({ ownerId: user.id, chatId: activeChatId,
              snapshot: makeChatExport(messagesRef.current, user.id, activeChatId) });
          } : undefined}
          onOpenChatSkills={handleOpenChatSkills}
          onOpenChatMcp={user.role === 'admin' ? handleOpenChatMcp : undefined}
          onRefreshQuota={handleRefreshQuota}
          onOpenQuotaPopover={handleOpenQuotaPopover}
        />

        {mountedBeta && (
          <div className="update-banner" aria-label="現在はベータ版">
            <span>{betaReleaseLabel}</span>
            <a className="btn btn-secondary btn-xs" href={stableUiPath(activeChatId)}>通常版に戻る</a>
          </div>
        )}

        {pendingUpdateBuild && (
          <div className="update-banner" role="status">
            <span>
              {isSafeToReload
                ? `新しいバージョン${pendingUpdateVersion ? ` (v${pendingUpdateVersion})` : ''}を検知しました。自動的に最新画面へ更新します...`
                : `新しいバージョン${pendingUpdateVersion ? ` (v${pendingUpdateVersion})` : ''}が利用可能です。${updateWaitReasons ? '「' + updateWaitReasons + '」が終わるまで自動更新を待機します。' : '作業が終わるまで自動更新を待機します。'}`}
            </span>
            <button type="button" className="btn btn-secondary btn-xs" onClick={handleManualReloadUpdate}>
              今すぐ更新
            </button>
          </div>
        )}

        <DesktopModelSlot.Provider value={findOpen ? null : desktopModelSlot}>
        <div ref={transcriptStage} className="content-stage" inert={mobileHubOpen}>
          <ChatView
            chat={activeChat}
            transcriptFindOpen={findOpen}
            readAloudSuspended={mobileHubOpen || mobileProjectsOpen || Boolean(viewerArtifact)}
            composerChatId={activeChatId}
            draftOwnerId={user?.id}
            draftProjectId={draftProjectId}
            project={activeProject}
            messages={messages}
            artifacts={artifacts}
            pendingPermissions={pendingPermissions}
            pendingElicitations={pendingElicitations}
            activeRun={activeRun}
            sessionOptions={effectiveSessionOptions}
            availableCommands={mergedAvailableCommands}
            selectedModelId={selectedModelId}
            selectedEffortValue={selectedEffortValue}
            modelIsSavedOnly={modelIsSavedOnly}
            effortIsSavedOnly={effortIsSavedOnly}
            optionChangePending={pendingOptionScopes.has(optionScope)}
            optionChangeError={optionErrors.get(optionScope)}
            onDismissOptionChangeError={() => setOptionError(optionScope, null)}
            contextUsage={contextUsage}
            draftResetToken={draftResetToken}
            deletedDraftChats={deletedDraftChats}
            isDraftChat={Boolean(draftCreatedChat && activeChat?.id === draftCreatedChat.id)}
            initialLinkedChatPending={initialLinkedChatPending}
            chatLoadError={chatLoadError}
            sessionRestoreError={activeChatId ? (sessionRestoreErrorsByChat[activeChatId] ?? null) : null}
            builtinReadinessError={activeChatId ? (builtinReadinessErrorsByChat[activeChatId] ?? null) : userBuiltinReadinessError}
            onRetryBuiltinReadiness={handleRetryBuiltinReadiness}
            sessionRecoveryBusy={sessionRecoveryBusy}
            recoveredDrafts={recoveredDraftsByChat?.[activeChatId ?? '__new__'] ?? []}
            onQueueRecoveredDraft={(chatId, draft) => queueRecoveredDraft(user.id, chatId, draft)}
            onConsumeRecoveredDraft={(chatId, token) => consumeRecoveredDraft(user.id, chatId, token)}
            onSwapRecoveredDraft={(chatId, token, draft) => swapRecoveredDraft(user.id, chatId, token, draft)}
            onDiscardRecoveredDraft={(eventId) => acknowledgeRecovery(user.id, eventId)}
            actionError={actionError}
            clientId={wsClientId}
            hapticEnabled={preferences?.hapticFeedback ?? true}
            onChangeModel={handleChangeModelCb}
            onChangeEffort={handleChangeEffortCb}
            onDraftChange={setHasComposerDraft}
            onRetryLoadChat={activeChatId ? () => void loadChatDetail(activeChatId) : undefined}
            onRetrySessionRestore={activeChatId ? handleRetrySessionRestore : undefined}
            onResetChatSession={activeChatId ? handleResetChatSession : undefined}
            onDismissActionError={() => setActionError(null)}
            onSendPrompt={handleSendPrompt}
            pendingPrompts={user ? pendingSendsByOwner[user.id] : undefined}
            onOpenPendingPromptChat={handleSelectChat}
            onDismissUnavailablePrompt={dismissUnavailablePrompt}
            onUploadFiles={handleUploadFiles}
            onCancelRun={handleCancelRun}
            wsStatus={wsStatus}
            stopNotice={visibleStopNotice}
            onCheckStopStatus={handleCheckStopStatus}
            onSyncProject={handleSyncProject}
            onOpenArtifact={openAndTrackArtifact}
            onPermissionUpdated={handlePermissionUpdated}
            onElicitationUpdated={handleElicitationUpdated}
            onOpenSkills={handleOpenSkills}
            externalDraftCommand={externalDraftCommand}
            userId={user.id}
            onSaveUiAsArtifact={handleSaveUiAsArtifact}
          />

        </div>
        </DesktopModelSlot.Provider>
        <MobileWorkspaceBar
          hubOpen={mobileHubOpen}
          projectOpen={mobileProjectsOpen}
          onProjectChange={setMobileProjectsOpen}
          onHubChange={handleMobileHubChange}
          atHome={!activeChatId && !draftProjectId}
          projects={projects}
          onNewChat={handleHeaderNewChat}
          onNewProjectChat={handleNewChatForProject}
          onEditProject={handleOpenProjectModal}
          onNewProject={() => handleOpenProjectModal(null)}
          onOpenSettings={handleOpenSettings}
          onOpenSkills={handleOpenSkills}
          onOpenMcp={user.role === 'admin' ? handleOpenMcp : undefined}
        />
      </main>

      {exportSnapshot && exportReady && exportSnapshot.chatId === activeChatId && exportSnapshot.ownerId === user.id &&
        <ConversationExport snapshot={exportSnapshot.snapshot} onClose={() => setExportSnapshot(null)} />}
      {settingsOpen && preferences && (
        <SettingsModal
          user={user}
          agyProfile={agyProfile}
          loginFlow={loginFlow}
          preferences={preferences}
          agyMode={bootstrapMeta.agyMode}
          sandbox={sandboxStatus}
          appInfo={appBuildInfo}
          webAccent={webAccent.selected}
          onChangeWebAccent={webAccent.save}
          onClose={() => {
            // A request started in this dialog may finish after account switch.
            // Only its current owner can dismiss the active settings surface.
            if (user.id !== userIdRef.current) return;
            setSettingsOpen(false);
            // Native dialogs restore the original opener if it still exists.
            // A responsive navigation change can hide it while Settings is open.
            requestAnimationFrame(() => {
              if (user.id !== userIdRef.current || document.querySelector('dialog[open]')) return;
              const isVisible = (target: HTMLElement) => {
                const rect = target.getBoundingClientRect();
                return !target.closest('[inert]') && rect.width > 0 && rect.height > 0 &&
                  rect.right > 0 && rect.bottom > 0 && rect.left < window.innerWidth &&
                  rect.top < window.innerHeight && getComputedStyle(target).visibility === 'visible';
              };
              const focused = document.activeElement;
              if (focused instanceof HTMLElement && focused !== document.body &&
                  focused !== document.documentElement && isVisible(focused)) return;
              const targets = document.documentElement.dataset.layoutMode === 'mobile'
                ? ['mobile'] : ['desktop', 'desktop-account', 'desktop-sidebar'];
              const fallback = targets.map(key => document.querySelector<HTMLButtonElement>(
                '[data-settings-focus-return="' + key + '"]',
              )).find(target => target && !target.disabled && isVisible(target));
              fallback?.focus({ preventScroll: true });
            });
          }}
          onUpdatePreferences={(next) => { if (next.userId === userIdRef.current) acceptPreferences(next); }}
          onUpdateAgy={({ profile, loginFlow: nextFlow }) => {
            if (profile.userId !== userIdRef.current) return;
            applyAgyProfile(profile);
            if (nextFlow !== undefined) setLoginFlow(nextFlow);
          }}
          onLogout={handleLogout}
          onOpenMcp={user.role === 'admin' ? handleOpenMcp : undefined}
        />
      )}

      {mcpModalMode !== null && user.role === 'admin' && (
        <McpModal
          mode={mcpModalMode}
          chatId={mcpModalMode === 'chat' ? activeChatId : null}
          onClose={() => setMcpModalMode(null)}
        />
      )}

      {skillsModalScope !== null && (
        <SkillsModal
          activeChatId={activeChatId}
          activeProjectId={effectiveProjectId}
          projects={projects}
          lockedScope={skillsModalScope}
          onClose={() => setSkillsModalScope(null)}
          onSkillsChanged={() => {
            void loadSkillsList(effectiveProjectIdRef.current, activeChatIdRef.current);
          }}
          onInsertSlashCommand={(slug) => {
            setMobileHubOpen(false);
            setExternalDraftCommand({ slug, token: Date.now() });
          }}
        />
      )}

      {projectModalTarget !== undefined && (
        <ProjectModal
          project={projectModalTarget}
          onUnsavedWorkChange={setHasProjectWork}
          projects={projects}
          isAdmin={user.role === 'admin'}
          onClose={() => setProjectModalTarget(undefined)}
          onSaved={(saved) => {
            if (saved.userId !== userIdRef.current) return;
            setProjects((prev) => {
              const idx = prev.findIndex((p) => p.id === saved.id);
              if (idx >= 0) {
                if (prev[idx].updatedAt > saved.updatedAt) return prev;
                const copy = [...prev];
                copy[idx] = saved;
                return copy;
              }
              return projectModalTarget === null ? [saved, ...prev] : prev;
            });
          }}
          onDeleted={(projectId) => {
            setProjects((prev) => prev.filter((p) => p.id !== projectId));
          }}
          onStartChatInProject={(projectId) => {
            setMobileProjectsOpen(false);
            setMobileHubOpen(false);
            handleStartDraftChat(projectId);
          }}
          onSkillsChanged={() => {
            void loadSkillsList(effectiveProjectIdRef.current, activeChatIdRef.current);
          }}
          onOpenArtifact={openAndTrackArtifact}
        />
      )}

      {viewerArtifact && (
        <RenderBoundary
          key={viewerArtifact.id}
          fallback={
            <ModalDialog label="ビューアを開けませんでした" size="modal-md" onClose={handleCloseViewer}>
              <div className="modal-head"><h3>ビューアを開けませんでした</h3></div>
              <p role="status">チャットはそのまま使えます。画面を更新してから、ビューアを開き直してください。</p>
              <div className="row-actions">
                <button type="button" className="btn btn-secondary" onClick={handleCloseViewer}>閉じる</button>
                <button type="button" className="btn btn-primary" onClick={handleManualReloadUpdate}>今すぐ更新</button>
              </div>
            </ModalDialog>
          }
        >
          <Suspense
            fallback={
              <ModalDialog label="ビューアを読み込み中" size="modal-md" onClose={handleCloseViewer}>
                <div style={{ padding: 24, textAlign: 'center' }}>
                  <p role="status">ビューアを読込中...</p>
                  <button type="button" className="btn btn-secondary" onClick={handleCloseViewer}>閉じる</button>
                </div>
              </ModalDialog>
            }
          >
            <ArtifactWorkspace
              artifact={viewerArtifact}
              projects={projects}
              activeChatId={activeChatId}
              initialMode={viewerInitialMode}
              onUnsavedWorkChange={setHasWorkspaceWork}
              onClose={handleCloseViewer}
              onArtifactChanged={(updated) => openAndTrackArtifact(updated, { initialMode: viewerInitialMode })}
              onCopiedToProject={handleCopiedToProject}
              onOpenArtifact={openAndTrackArtifact}
            />
          </Suspense>
        </RenderBoundary>
      )}
    </div>
  );


};
