import VoiceAttachment, { supportsVoiceAttachment } from './VoiceAttachment';
import { formatAnswerCopy } from '../utils/chatExport';
import { CHAT_TAIL_THRESHOLD_PX } from '../utils/transcriptScroll';
import { TranscriptAnchorContext, useTranscriptAnchor, type TranscriptAnchor } from '../hooks/useTranscriptAnchor';
import './composer.css';
import { animatePhoneSendHandoff, capturePhoneSendOrigin } from './phoneSendHandoff';
import './desktop-turn-reading.css';
import { splitMarkdownWithDeclarativeUi } from '../../../shared/rich-declarative-parser';
import { copyTextToClipboard } from '../utils/clipboard';
import { RenderBoundary } from './RenderBoundary';
import React, { lazy, Suspense, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ReturnToLatestButton } from './ReturnToLatestButton';
import { DesktopComposerHint } from './DesktopComposerHint';
import { DraftAttachmentTray, SentAttachment } from './DraftAttachmentTray';
import { AnswerCopyButton } from './AnswerCopyButton';
import { AnswerActions, MessageTextOptions } from './AnswerActions';
import { ConversationReadAloudScope, ConversationReadAloudPlayer } from './ConversationReadAloud';
import { AnswerFeedbackScope } from './AnswerFeedback';
import { ApiError, api } from '../api/client';
import { isBuiltinReadinessCode } from '../utils/builtinReadiness';
import { hasFocusedInlineAnswerInput } from '../hooks/useVisualViewport';
import { hasComposerDraft, readComposerDrafts, writeComposerDraft } from '../utils/composerDraftStorage';
import type { ComposerDraft, RecoveredComposerDraft } from '../utils/recoveredDraft';
import { SendOutcomeUnknownError, type PendingPrompt } from '../utils/pendingPromptReceipt';
import type {
  ArtifactRecord,
  AttachmentRef,
  AvailableCommandItem,
  BuiltinReadinessErrorInfo,
  ChatRecord,
  ElicitationContentValue,
  ElicitationEnumOption,
  ElicitationPropertySchema,
  MessageRecord,
  ParsedSessionOptions,
  PendingElicitationRecord,
  PendingPermissionRecord,
  ProjectRecord,
  RunRecord,
  SessionRestoreErrorInfo,
  ToolCallItem,
} from '../types';
import { getMessageActivity } from '../utils/messageActivity';
import { EffortBar } from './EffortBar';
import { DesktopPromptStarters } from './DesktopPromptStarters';
import {
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  ComposeIcon,
  CopyIcon,
  FileIcon,
  GaugeIcon,
  PencilIcon,
  PaperclipIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SendIcon,
  ShieldIcon,
  SlashIcon,
  SparklesIcon,
  StopIcon,
  TerminalIcon,
} from './Icons';
import {
  FileReferenceLink,
  MarkdownContent,
  type FileLinkProps,
  type InteractiveUiContext,
} from './MarkdownContent';

const LazyRichInlineBlock = lazy(() =>
  import('./shared-ui/RichInlineBlock').then((m) => ({ default: m.RichInlineBlock }))
);

function RichRendererCommitted({ onCommitted }: { onCommitted: () => void }) {
  useLayoutEffect(onCommitted, [onCommitted]);
  return null;
}

type ChatViewMessage = MessageRecord & { optimisticPop?: true };

type TurnReadingMode = 'desktop' | 'phone';
type DesktopTurnReading = {
  mode: TurnReadingMode;
  chatId: string | null;
  draftResetToken: number;
  createdChatId?: string;
  priorKeys: Set<string>;
  key?: string;
};

type PromptReadingLease = {
  abandon: () => void;
  bindDestination: (chatId: string) => void;
};

function isPhoneTurnReadingLayout() {
  const root = document.documentElement;
  return root.dataset.layoutMode === 'mobile' && root.dataset.deviceClass === 'mobile-touch' &&
    window.matchMedia('(min-width: 375px) and (max-width: 430px) and (orientation: portrait)').matches &&
    (window.visualViewport?.scale ?? 1) <= 1.02;
}

function canRestorePrompt(message: MessageRecord) {
  // The optimistic placeholder also uses status=completed, but it is not yet
  // a committed prompt and an uncertain send already has its own retry lane.
  return message.role === 'user' && message.status === 'completed' &&
    !message.id.startsWith('optimistic-') && Boolean(message.contentText.trim());
}

function getMessageKey(message: MessageRecord): string {
  return message.clientMessageId ? `cm:${message.clientMessageId}` : message.id;
}

export interface StopNotice {
  runId: string;
  wasQueued: boolean;
  phase: 'pending' | 'waiting' | 'unknown' | 'checking' | 'retry' | 'cancelled' | 'completed' | 'ended';
}

const STOP_FEEDBACK: Record<StopNotice['phase'], string> = {
  pending: '停止を要求中',
  waiting: '停止結果を待っています',
  unknown: '停止結果を確認できません',
  checking: '停止結果を確認中',
  retry: '停止されていません。もう一度操作できます',
  cancelled: '停止しました',
  completed: '停止の確認前に生成が完了しました',
  ended: '生成は終了しています',
};

interface ChatViewProps {
  transcriptFindOpen?: boolean;
  readAloudSuspended?: boolean;
  chat: ChatRecord | null;
  // Empty chats can be selected before they appear in the sidebar records.
  composerChatId: string | null;
  draftOwnerId?: string;
  draftProjectId?: string | null;
  project: ProjectRecord | null;
  messages: ChatViewMessage[];
  artifacts: ArtifactRecord[];
  pendingPermissions: PendingPermissionRecord[];
  pendingElicitations: PendingElicitationRecord[];
  activeRun: RunRecord | null;
  wsStatus?: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'synchronizing';
  stopNotice?: StopNotice;
  onCheckStopStatus?: (runId: string) => void;
  sessionOptions: ParsedSessionOptions | null;
  availableCommands?: AvailableCommandItem[];
  selectedModelId: string;
  selectedEffortValue: string;
  modelIsSavedOnly?: boolean;
  effortIsSavedOnly?: boolean;
  optionChangePending?: boolean;
  contextUsage?: { used: number; size: number } | null;
  draftResetToken?: number;
  deletedDraftChats?: ReadonlySet<string>;
  isDraftChat?: boolean;
  initialLinkedChatPending?: boolean;
  chatLoadError?: string | null;
  sessionRestoreError?: SessionRestoreErrorInfo | null;
  builtinReadinessError?: BuiltinReadinessErrorInfo | null;
  onRetryBuiltinReadiness?: () => Promise<void> | void;
  sessionRecoveryBusy?: boolean;
  recoveredDrafts?: RecoveredComposerDraft[];
  onConsumeRecoveredDraft?: (chatId: string, token: number) => void;
  onSwapRecoveredDraft?: (chatId: string, token: number, previous: ComposerDraft) => boolean;
  onDiscardRecoveredDraft?: (eventId: string) => void;
  onQueueRecoveredDraft?: (chatId: string, draft: ComposerDraft) => void;
  actionError?: string | null;
  optionChangeError?: string;
  onDismissOptionChangeError?: () => void;
  clientId: string;
  hapticEnabled?: boolean;
  onChangeModel: (modelId: string) => void | Promise<void>;
  onChangeEffort: (effortValue: string) => void | Promise<void>;
  onDraftChange?: (hasDraft: boolean) => void;
  onRetryLoadChat?: () => void;
  onRetrySessionRestore?: () => Promise<void> | void;
  onResetChatSession?: () => Promise<void> | void;
  onDismissActionError?: () => void;
  onSendPrompt: (text: string, files: AttachmentRef[], retry?: PendingPrompt, recoveryEventId?: string, onTarget?: (chatId: string) => void) => Promise<void>;
  pendingPrompts?: PendingPrompt[];
  onOpenPendingPromptChat?: (chatId: string) => void;
  onDismissUnavailablePrompt?: (clientMessageId: string) => void;
  onUploadFiles: (files: File[], onTarget: (chatId: string) => void) => Promise<{ chatId: string; attachments: AttachmentRef[] }>;
  onCancelRun: (runId: string) => Promise<void>;
  onSyncProject: () => Promise<void>;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onPermissionUpdated: (perm: PendingPermissionRecord) => void;
  onElicitationUpdated: (elicit: PendingElicitationRecord) => void;
  onOpenSkills?: () => void;
  externalDraftCommand?: { slug: string; token: number } | null;
  userId?: string;
  onSaveUiAsArtifact?: (args: {
    format: string;
    filename: string;
    content: string;
  }) => Promise<void> | void;
}

const READER_SCROLL_INTENT_MS = 350;
const DESKTOP_RETURN_TO_LATEST_MS = 240;
const PHONE_RETURN_TO_LATEST_MS = 360;
function readTranscriptScroll(el: HTMLElement) {
  return { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight };
}
function paintDesktopReadingEdges(el: HTMLElement, geometry?: ReturnType<typeof readTranscriptScroll>) {
  if (el.ownerDocument.documentElement.dataset.layoutMode !== 'desktop') return;
  const { top, height, viewport } = geometry ?? readTranscriptScroll(el);
  const above = top > 12;
  const below = height - top - viewport > 12;
  const edges = above && below ? 'top bottom' : above ? 'top' : below ? 'bottom' : '';
  if (el.dataset.readingEdges !== edges) el.dataset.readingEdges = edges;
}
function childCanScrollInDirection(target: EventTarget | null, rail: HTMLElement, upward = true) {
  for (let el = target instanceof HTMLElement ? target : target instanceof Element ? target.parentElement : null;
    el && el !== rail; el = el.parentElement) {
    const hasRoom = upward ? el.scrollTop > 0 : el.scrollHeight - el.clientHeight - el.scrollTop > 1;
    if (hasRoom && /^(auto|scroll|overlay)$/.test(window.getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

function readCopyViewport() {
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft ?? 0;
  const top = viewport?.offsetTop ?? 0;
  const right = left + (viewport?.width ?? window.innerWidth);
  const bottom = top + (viewport?.height ?? window.innerHeight);
  return { left, top, right, bottom, key: [left, top, right, bottom].join(':') };
}

interface TouchCopyReader {
  chatId: string | undefined;
  composerChatId: string | null;
  rail: HTMLElement;
  viewportKey: string;
  scrollTop: number | null;
  upwardInput: { top: number; height: number; viewportKey: string; viewport: number; at: number } | null;
  departedTail: boolean;
  lastReaderIntent: number;
  interveningReaderAction: boolean;
  resized: boolean;
}


// WebKit can deliver the scroll event, or its final PageUp position, after
// an expensive paint. A same-geometry movement is still the key's result;
// only allow concurrent content growth inside the usual input window.
function observeTouchCopyDeparture(reader: TouchCopyReader, current: ReturnType<typeof readTranscriptScroll>) {
  const input = reader.upwardInput;
  if (input && current.height - current.top - current.viewport > CHAT_TAIL_THRESHOLD_PX &&
      current.top < input.top - 1 && current.viewport === input.viewport &&
      readCopyViewport().key === input.viewportKey &&
      (current.height === input.height ||
        (current.height > input.height && performance.now() - input.at <= READER_SCROLL_INTENT_MS))) {
    reader.departedTail = true;
  }
}

interface LongPressMenuState {
  copy: () => Promise<void>;
  restore?: () => void;
  readPrompt?: () => string;
  messageKey: string;
  chatId: string | undefined;
  source: HTMLElement;
  alignEnd: boolean;
  isTouch: boolean;
}

function formatContextPercent(used: number, size: number): string {
  if (size <= 0 || used <= 0) return '0%';
  const raw = Math.min(100, (used / size) * 100);
  if (raw < 10) {
    return `${raw.toFixed(1)}%`;
  }
  return `${Math.round(raw)}%`;
}

function formatTokenCount(count: number): string {
  return new Intl.NumberFormat(undefined).format(Math.max(0, Math.round(count)));
}

const ContextUsageControl: React.FC<{
  contextUsage?: { used: number; size: number } | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  showTrigger: boolean;
  onCloseByEscape: () => void;
}> = React.memo(({ contextUsage, open, onOpenChange, showTrigger, onCloseByEscape }) => {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const hasData = Boolean(contextUsage && contextUsage.size > 0);
  const used = hasData ? Math.max(0, contextUsage!.used) : 0;
  const size = hasData ? contextUsage!.size : 0;
  const pct = hasData ? Math.min(100, Math.max(0, (used / size) * 100)) : 0;
  const pctLabel = hasData ? formatContextPercent(used, size) : '0%';
  const toneClass = !hasData
    ? 'is-empty'
    : pct >= 90
      ? 'is-danger'
      : pct >= 70
        ? 'is-warn'
        : 'is-normal';

  const radius = 8;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference * (1 - pct / 100);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const { target } = event;
      if (
        target instanceof Node &&
        !triggerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        onOpenChange(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        onOpenChange(false);
        onCloseByEscape();
      }
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onOpenChange, onCloseByEscape]);

  return (
    <>
      {showTrigger && <button
        ref={triggerRef}
        type="button"
        className={`context-ring-btn ${toneClass} ${open ? 'active' : ''}`}
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={
          hasData
            ? `コンテキスト利用量 ${pctLabel} (${formatTokenCount(used)} / ${formatTokenCount(size)})`
            : 'コンテキスト利用量（未計測）'
        }
        title={
          hasData
            ? `コンテキスト: ${pctLabel} (${formatTokenCount(used)} / ${formatTokenCount(size)})`
            : 'コンテキスト利用量を表示'
        }
      >
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <circle
            className="context-ring-track"
            cx="12"
            cy="12"
            r={radius}
            fill="none"
            strokeWidth="2.6"
          />
          <circle
            className="context-ring-fill"
            cx="12"
            cy="12"
            r={radius}
            fill="none"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={hasData ? dashOffset : circumference}
            transform="rotate(-90 12 12)"
          />
        </svg>
      </button>}

      {open && (
        <div ref={popoverRef} className="context-popover" role="dialog" aria-label="コンテキスト利用量">
          <div className="context-popover-head">
            <span className="context-popover-title">コンテキスト利用量</span>
            <span className={`context-popover-pct ${toneClass}`}>
              {hasData ? pctLabel : '—%'}
            </span>
          </div>

          <div className="context-popover-bar-track" aria-hidden="true">
            <div
              className={`context-popover-bar-fill ${toneClass}`}
              style={{ width: `${hasData ? Math.max(pct > 0 ? 2 : 0, pct) : 0}%` }}
            />
          </div>

          {hasData ? (
            <dl className="context-popover-stats">
              <div className="context-popover-row">
                <dt>使用率</dt>
                <dd>{pctLabel}</dd>
              </div>
              <div className="context-popover-row">
                <dt>利用コンテキスト</dt>
                <dd>{formatTokenCount(used)} tokens</dd>
              </div>
              <div className="context-popover-row">
                <dt>最大コンテキスト</dt>
                <dd>{formatTokenCount(size)} tokens</dd>
              </div>
            </dl>
          ) : (
            <div className="context-popover-empty">
              まだコンテキスト利用量が取得されていません。応答を受信するとここに表示されます。
            </div>
          )}
        </div>
      )}
    </>
  );
});

const EMPTY_PERMS: PendingPermissionRecord[] = [];
const EMPTY_ARTIFACTS: ArtifactRecord[] = [];
const EMPTY_SELECT_OPTIONS: NonNullable<ParsedSessionOptions['configOptions']>[number]['options'] = [];

function toolIsActive(tool: ToolCallItem): boolean {
  return tool.status === 'pending' || tool.status === 'in_progress' ||
    tool.subagentState === 'running' || tool.subagentState === 'requires_action';
}

function toolIcon(kind: ToolCallItem['kind']) {
  switch (kind) {
    case 'execute': return TerminalIcon;
    case 'edit': return ComposeIcon;
    case 'read': return FileIcon;
    case 'search': return SearchIcon;
    default: return SparklesIcon;
  }
}

function toolSummary(tools: ToolCallItem[]): string {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    let label: string;
    switch (tool.kind) {
      case 'edit': label = 'ファイル編集'; break;
      case 'execute': label = 'コマンド'; break;
      case 'read': label = '読み取り'; break;
      case 'search': label = '検索'; break;
      default: label = 'ツール実行';
    }
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => `${label} ${count}件`).join(' · ');
}

const ToolActivity: React.FC<FileLinkProps & { tools: ToolCallItem[]; onActivityToggle: TranscriptAnchor }> = ({ tools, onActivityToggle, ...fileLinks }) => {
  const [open, setOpen] = useState(false);
  const captureAnchor = useTranscriptAnchor(onActivityToggle);
  const active = tools.findLast(toolIsActive);
  const Icon = toolIcon(tools[0].kind);

  return (
    <details className="activity-tools" open={open}>
      <summary className="activity-summary" onClick={event => {
        event.preventDefault();
        captureAnchor(event.currentTarget);
        setOpen(!open);
      }}>
        <Icon size={15} />
        <span className="truncate" data-live-activity={active ? '' : undefined} title={active?.title}>
          {active ? `実行中 · ${active.subagentLabel || active.title}` : toolSummary(tools)}
        </span>
        <ChevronIcon size={13} dir="right" className="activity-chevron" />
      </summary>
      <ToolCallsList toolCalls={tools} onActivityToggle={onActivityToggle} {...fileLinks} />
    </details>
  );
};

function isSubagentTool(tc: ToolCallItem): boolean {
  if (tc.isSubagent) return true;
  return /subagent|invoke_subagent|define_subagent|manage_subagents|generate_image|image_gen|画像生成|サブエージェント/i.test(
    `${tc.name ?? ''} ${tc.title ?? ''}`
  );
}

function toolOutputStatus(tool: ToolCallItem): MessageRecord['status'] {
  return toolIsActive(tool) ? 'streaming' : 'completed';
}

const ToolLocations: React.FC<FileLinkProps & { locations: ToolCallItem['locations'] }> = ({ locations, ...fileLinks }) => {
  if (!locations?.length) return null;
  return (
    <div className="muted-xs">
      対象: {locations.map((location, index) => (
        <React.Fragment key={index}>
          {index > 0 && ', '}
          <FileReferenceLink reference={location.path} {...fileLinks} />
        </React.Fragment>
      ))}
    </div>
  );
};

const ToolCallsList: React.FC<FileLinkProps & { toolCalls: ToolCallItem[]; onActivityToggle: TranscriptAnchor }> = React.memo(({ toolCalls, onActivityToggle, ...fileLinks }) => {
  const captureAnchor = useTranscriptAnchor(onActivityToggle);
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  if (!toolCalls || toolCalls.length === 0) return null;

  return (
    <div className="owui-tools-list">
      {toolCalls.map((tc) => {
        const isOpen = Boolean(openIds[tc.toolCallId]);
        const subagent = isSubagentTool(tc);
        const messageStatus = toolOutputStatus(tc);
        const isRunning = messageStatus === 'streaming';
        const Icon = toolIcon(tc.kind);
        const isFailed = tc.status === 'failed';
        const displayTitle = tc.subagentLabel || tc.title;
        const hasDetails =
          Boolean(tc.locations && tc.locations.length > 0) ||
          Boolean(tc.contentText) ||
          Boolean(tc.subagentThoughtsText) ||
          Boolean(tc.subagentContentText) ||
          Boolean(tc.subagentToolCalls && tc.subagentToolCalls.length > 0) ||
          tc.rawInput !== undefined ||
          tc.rawOutput !== undefined;

        return (
          <div
            key={tc.toolCallId}
            className={`owui-tool-item ${isRunning ? 'is-running' : ''} ${isFailed ? 'is-failed' : ''}`}
          >
            <button
              type="button"
              className="owui-tool-head"
              disabled={!hasDetails}
              onClick={event => {
                captureAnchor(event.currentTarget);
                setOpenIds(prev => ({ ...prev, [tc.toolCallId]: !prev[tc.toolCallId] }));
              }}
              aria-expanded={hasDetails ? isOpen : undefined}
            >
              {isFailed ? (
                <CloseIcon size={13} className="owui-tool-icon-fail" />
              ) : (
                <Icon size={14} className="owui-tool-icon-ok" />
              )}
              {subagent && <span className="owui-subagent-tag">Subagent</span>}
              <span className="owui-tool-title truncate" data-live-activity={isRunning ? '' : undefined} title={displayTitle}>
                {isRunning ? `実行中: ${displayTitle}` : displayTitle}
              </span>
              {tc.subagentState && tc.subagentState !== 'idle' && (
                <span className="muted-xs" style={{ marginLeft: 6 }}>
                  ({tc.subagentState})
                </span>
              )}
              {tc.diffStats && (
                <span className="activity-diff" aria-label={`${tc.diffStats.added} 行追加、${tc.diffStats.removed} 行削除`}>
                  <span className="activity-diff-added">+{tc.diffStats.added}</span>
                  <span className="activity-diff-removed">−{tc.diffStats.removed}</span>
                </span>
              )}
              {isFailed && <span className="owui-tool-fail-label">失敗</span>}
              {hasDetails && (
                <ChevronIcon size={13} dir={isOpen ? 'down' : 'right'} className="owui-disclosure-chevron" />
              )}
            </button>
            {isOpen && hasDetails && (
              <div className="owui-tool-body">
                <ToolLocations locations={tc.locations} {...fileLinks} />
                {tc.contentText && (
                  <MarkdownContent content={tc.contentText} messageStatus={messageStatus} {...fileLinks} />
                )}
                {tc.subagentThoughtsText && (
                  <div style={{ marginTop: 6 }}>
                    <div className="muted-xs">Subagent Thoughts</div>
                    <MarkdownContent content={tc.subagentThoughtsText} messageStatus={messageStatus} {...fileLinks} />
                  </div>
                )}
                {tc.subagentToolCalls && tc.subagentToolCalls.length > 0 && (
                  <div style={{ marginTop: 6 }}>
                    <div className="muted-xs">Subagent Tools ({tc.subagentToolCalls.length})</div>
                    {tc.subagentToolCalls.map((stc) => (
                      <div key={stc.toolCallId} className="muted-xs" style={{ marginTop: 2 }}>
                        [{stc.status}] {stc.title}
                        <ToolLocations locations={stc.locations} {...fileLinks} />
                        {stc.contentText && (
                          <MarkdownContent content={stc.contentText} messageStatus={toolOutputStatus(stc)} {...fileLinks} />
                        )}
                      </div>
                    ))}
                  </div>
                )}
                {tc.subagentContentText && (
                  <div style={{ marginTop: 6 }}>
                    <div className="muted-xs">Subagent Output</div>
                    <MarkdownContent content={tc.subagentContentText} messageStatus={messageStatus} {...fileLinks} />
                  </div>
                )}
                {tc.rawInput !== undefined && (
                  <pre className="tool-json">{JSON.stringify(tc.rawInput, null, 2)}</pre>
                )}
                {tc.rawOutput !== undefined && (
                  <pre className="tool-json">{JSON.stringify(tc.rawOutput, null, 2)}</pre>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

const INTERACTION_RESULT_UNKNOWN = '処理結果を確認できません。接続と画面の状態を確認してください。';

function interactionFailureNotice(error: unknown): string {
  // A gateway may time out after forwarding the request to ChatUI.
  if (!(error instanceof ApiError) || error.status === 408 || error.status >= 500) {
    return INTERACTION_RESULT_UNKNOWN;
  }
  return error.message;
}

function approvalChoices(options: PendingPermissionRecord['options']) {
  if (options.length !== 3) return options;
  const allow = options.find(option => option.kind === 'allow_once');
  const reject = options.find(option => option.kind === 'reject_once');
  const always = options.find(option => option.kind === 'allow_always');
  return allow && reject && always ? [allow, reject, always] : options;
}

function splitApprovalSummary(rawInput: unknown) {
  if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) return { args: rawInput };
  const { toolSummary, ...rest } = rawInput as Record<string, unknown>;
  if (typeof toolSummary !== 'string' || !toolSummary.trim()) return { args: rawInput };
  return { summary: toolSummary, args: Object.keys(rest).length ? rest : undefined };
}

function PermissionArguments({ value }: { value: unknown }) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    if (entries.length) {
      return (
        <dl className="permission-arguments" aria-label="実行内容">
          {entries.map(([key, field]) => (
            <div key={key}>
              <dt dir="auto">{key || '""'}</dt>
              <dd dir="auto">{typeof field === 'string' && field.trim() ? field : JSON.stringify(field, null, 2)}</dd>
            </div>
          ))}
        </dl>
      );
    }
  }
  return <pre className="tool-json" aria-label="実行内容">{JSON.stringify(value, null, 2)}</pre>;
}

function ApprovalPreview({ content }: { content: NonNullable<PendingPermissionRecord['toolCall']['approvalContent']> }) {
  return (
    <div className="permission-preview" role="group" aria-label="実行前のプレビュー">
      <div className="muted-sm">実行前のプレビュー</div>
      {content.map((block, index) => {
        if (block.type === 'diff') {
          return (
            <section className="permission-edit-preview" key={index} aria-label={`変更箇所 ${index + 1}`}>
              <code className="muted-sm" dir="auto">{block.path}</code>
              <div className="muted-sm">変更前</div>
              <pre className="tool-json">{block.oldText ?? '（新規）'}</pre>
              <div className="muted-sm">変更後</div>
              <pre className="tool-json">{block.newText}</pre>
            </section>
          );
        }
        if (block.type === 'text') return <pre key={index} className="tool-json">{block.text}</pre>;
        return <div key={index} className="muted-sm">この内容はプレビューできません。</div>;
      })}
    </div>
  );
}

const PermissionCard: React.FC<{
  perm: PendingPermissionRecord;
  clientId: string;
  onResolved: (perm: PendingPermissionRecord) => void;
}> = React.memo(({ perm, clientId, onResolved }) => {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const isQuestion = perm.toolCall.toolCallId.startsWith('interaction_');
  // The permission options and any persistence they imply belong to ACP.
  const handleAction = async (optionId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.resolvePermission(perm.chatId, perm.id, { optionId, clientId });
      onResolved(res.permission);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_RESOLVED') {
        const already = (err.data as { permission?: PendingPermissionRecord } | undefined)?.permission;
        if (already) {
          onResolved(already);
        }
        setNotice('別の端末または直前の操作で既に処理されました。');
      } else {
        setNotice(interactionFailureNotice(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const missingChoices = perm.options.length === 0 && (
    <div className="question-notice" role="alert">
      AGYから選択肢が届いていません。実行中の応答は「生成を停止」で止められます。
    </div>
  );

  const preview = !!perm.toolCall.approvalContent?.length && <ApprovalPreview content={perm.toolCall.approvalContent} />;

  if (isQuestion) {
    return (
      <div className="question-card" role="region" aria-label="エージェントからの質問">
        <div className="question-head">
          <span className="question-badge" aria-hidden="true">?</span>
          <div className="question-head-text">
            <div className="question-title">エージェントからの質問</div>
          </div>
        </div>
        {perm.toolCall.title && (
          <div className="question-prompt-text">{perm.toolCall.title}</div>
        )}
        {preview}
        {perm.options.length > 0 && (
          <div className="question-options-list">
            {perm.options.map((opt) => (
              <button
                key={opt.optionId}
                type="button"
                disabled={busy}
                className={opt.kind.startsWith('reject') ? 'btn btn-secondary btn-sm' : 'btn btn-question-option'}
                onClick={() => void handleAction(opt.optionId)}
              >
                {opt.name}
              </button>
            ))}
          </div>
        )}
        {missingChoices}
        {notice && <div className="question-notice" role="alert">{notice}</div>}
      </div>
    );
  }

  const { summary, args } = splitApprovalSummary(perm.toolCall.rawInput);

  return (
    <div className="permission-card" role="region" aria-label="ツール実行の承認待ち">
      <div className="permission-head">
        <ShieldIcon size={16} className="warn-icon" />
        <div>
          <div className="permission-title">実行を許可しますか？</div>
          {summary !== undefined && <div className="permission-subject" dir="auto">{summary}</div>}
          {perm.toolCall.title && perm.toolCall.title !== summary && (
            <div className="permission-tool-title" dir="auto">{perm.toolCall.title}</div>
          )}
        </div>
      </div>

      {perm.toolCall.locations && perm.toolCall.locations.length > 0 && (
        <div className="permission-location-group">
          <div className="muted-sm">対象パス</div>
          <div className="permission-paths">
            {perm.toolCall.locations.map((loc, idx) => (
              <code key={idx} className="inline-code" dir="auto">
                {loc.path}
                {loc.line ? `:${loc.line}` : ''}
              </code>
            ))}
          </div>
        </div>
      )}

      {/* Raw arguments use the tool’s own schema; only native locations and preview blocks get dedicated presentation. */}
      {args !== undefined && <PermissionArguments value={args} />}
      {preview}

      {perm.options.length > 0 && <div className="permission-actions">
        {approvalChoices(perm.options).map((opt) => {
          const tone = opt.kind.startsWith('reject') ? 'btn-danger-outline'
            : opt.kind === 'allow_once' ? 'btn-primary' : 'btn-secondary';
          return (
            <button
              key={opt.optionId}
              type="button"
              disabled={busy}
              className={`btn btn-sm ${tone}`}
              onClick={() => void handleAction(opt.optionId)}
            >
              {opt.name}
            </button>
          );
        })}
      </div>}
      {missingChoices}
      {notice && <div className="question-notice" role="alert">{notice}</div>}
    </div>
  );
});

function normalizeElicitationChoices(
  prop: ElicitationPropertySchema
): Array<{ value: string; label: string; description?: string | null }> {
  if (prop.type === 'string') {
    const strProp = prop as Extract<ElicitationPropertySchema, { type: 'string' }>;
    if (Array.isArray(strProp.oneOf) && strProp.oneOf.length > 0) {
      return strProp.oneOf.map((o: ElicitationEnumOption) => ({
        value: o.const,
        label: o.title || o.const,
        description: o.description ?? null,
      }));
    }
    if (Array.isArray(strProp.enum) && strProp.enum.length > 0) {
      return strProp.enum.map((v) => ({ value: v, label: v }));
    }
  }
  if (prop.type === 'array') {
    const arrProp = prop as Extract<ElicitationPropertySchema, { type: 'array' }>;
    const items = arrProp.items as { anyOf?: ElicitationEnumOption[]; enum?: string[] } | undefined;
    if (items && Array.isArray(items.anyOf) && items.anyOf.length > 0) {
      return items.anyOf.map((o) => ({
        value: o.const,
        label: o.title || o.const,
        description: o.description ?? null,
      }));
    }
    if (items && Array.isArray(items.enum) && items.enum.length > 0) {
      return items.enum.map((v) => ({ value: v, label: v }));
    }
  }
  return [];
}

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const ElicitationCard: React.FC<{
  elicit: PendingElicitationRecord;
  clientId: string;
  onResolved: (elicit: PendingElicitationRecord) => void;
}> = React.memo(({ elicit, clientId, onResolved }) => {
  const schema = elicit.requestedSchema;
  const fieldEntries = useMemo(
    () => Object.entries(schema?.properties ?? {}),
    [schema]
  );
  const requiredSet = useMemo(
    () => new Set(schema?.required ?? []),
    [schema]
  );

  const [formValues, setFormValues] = useState<Record<string, string | boolean | string[]>>(() => {
    const init: Record<string, string | boolean | string[]> = {};
    for (const [key, prop] of Object.entries(elicit.requestedSchema?.properties ?? {})) {
      if (prop.type === 'boolean') {
        if (typeof prop.default === 'boolean') init[key] = prop.default;
      } else if (prop.type === 'array') {
        const hasEnumChoices = normalizeElicitationChoices(prop).length > 0;
        if (hasEnumChoices) {
          init[key] = Array.isArray(prop.default) ? prop.default.map(String) : [];
        } else {
          init[key] = Array.isArray(prop.default) ? prop.default.map(String).join('\n') : '';
        }
      } else if (prop.type === 'number' || prop.type === 'integer') {
        if (typeof prop.default === 'number' && Number.isFinite(prop.default)) {
          init[key] = String(prop.default);
        }
      } else if (prop.type === 'string') {
        if (typeof prop.default === 'string') {
          init[key] = prop.default;
        }
      }
    }
    return init;
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const submitAction = async (
    action: 'accept' | 'decline' | 'cancel',
    content?: Record<string, ElicitationContentValue> | null
  ) => {
    setBusy(true);
    setNotice(null);
    try {
      const res = await api.resolveElicitation(elicit.chatId, elicit.id, {
        action,
        ...(content !== undefined ? { content } : {}),
        clientId,
      });
      onResolved(res.elicitation);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ALREADY_RESOLVED') {
        const already = (err.data as { elicitation?: PendingElicitationRecord } | undefined)?.elicitation;
        if (already) {
          onResolved(already);
        } else {
          onResolved({ ...elicit, status: 'resolved' });
        }
        setNotice('別の端末または直前の操作で既に処理されました。');
      } else {
        setNotice(interactionFailureNotice(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const content: Record<string, ElicitationContentValue> = {};

    for (const [key, prop] of fieldEntries) {
      const label = (typeof prop.title === 'string' && prop.title) || key;
      const isReq = requiredSet.has(key);
      const rawVal = formValues[key];

      if (prop.type === 'boolean') {
        const hasExplicit = typeof rawVal === 'boolean';
        if (isReq && !hasExplicit) {
          setNotice(`「${label}」を選択してください。`);
          return;
        }
        if (hasExplicit) {
          content[key] = rawVal;
        }
        continue;
      }

      if (prop.type === 'array') {
        const arr = Array.isArray(rawVal)
          ? rawVal
          : typeof rawVal === 'string'
            ? rawVal
                .split(/\r?\n/)
                .map((s) => s.trim())
                .filter(Boolean)
            : [];
        const arrProp = prop as Extract<ElicitationPropertySchema, { type: 'array' }>;
        if (isReq && arr.length === 0) {
          setNotice(`「${label}」を1つ以上入力または選択してください。`);
          return;
        }
        if (arrProp.minItems != null && arr.length > 0 && arr.length < arrProp.minItems) {
          setNotice(`「${label}」は${arrProp.minItems}件以上にしてください。`);
          return;
        }
        if (arrProp.maxItems != null && arr.length > arrProp.maxItems) {
          setNotice(`「${label}」は${arrProp.maxItems}件以内にしてください。`);
          return;
        }
        if (arr.length > 0 || isReq) {
          content[key] = arr;
        }
        continue;
      }

      if (prop.type === 'number' || prop.type === 'integer') {
        const str = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (!str) {
          if (isReq) {
            setNotice(`「${label}」を入力してください。`);
            return;
          }
          continue;
        }
        const num = Number(str);
        if (!Number.isFinite(num)) {
          setNotice(`「${label}」には数値を入力してください。`);
          return;
        }
        if (prop.type === 'integer' && !Number.isInteger(num)) {
          setNotice(`「${label}」には整数を入力してください。`);
          return;
        }
        const numProp = prop as Extract<ElicitationPropertySchema, { type: 'number' | 'integer' }>;
        if (numProp.minimum != null && num < numProp.minimum) {
          setNotice(`「${label}」は ${numProp.minimum} 以上にしてください。`);
          return;
        }
        if (numProp.maximum != null && num > numProp.maximum) {
          setNotice(`「${label}」は ${numProp.maximum} 以下にしてください。`);
          return;
        }
        content[key] = num;
        continue;
      }

      const text = typeof rawVal === 'string' ? rawVal : '';
      const trimmed = text.trim();
      if (!trimmed) {
        if (isReq) {
          setNotice(`「${label}」を入力または選択してください。`);
          return;
        }
        continue;
      }
      const strProp = prop as Extract<ElicitationPropertySchema, { type: 'string' }>;
      if (strProp.minLength != null && text.length < strProp.minLength) {
        setNotice(`「${label}」は${strProp.minLength}文字以上で入力してください。`);
        return;
      }
      if (strProp.maxLength != null && text.length > strProp.maxLength) {
        setNotice(`「${label}」は${strProp.maxLength}文字以内で入力してください。`);
        return;
      }
      content[key] = text;
    }

    void submitAction('accept', content);
  };

  if (elicit.mode === 'url') {
    const safeUrl = isSafeHttpUrl(elicit.url) ? elicit.url : null;
    return (
      <div className="question-card" role="region" aria-label="エージェントからの外部連携リクエスト">
        <div className="question-head">
          <span className="question-badge" aria-hidden="true">?</span>
          <div className="question-head-text">
            <div className="question-title">エージェントからの確認リクエスト</div>
          </div>
        </div>
        {elicit.message && <div className="question-prompt-text">{elicit.message}</div>}
        {safeUrl ? (
          <div className="question-url-box">
            <a
              href={safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-primary btn-sm"
            >
              ページを開く
            </a>
            <code className="question-url-code">{safeUrl}</code>
          </div>
        ) : elicit.url ? (
          <div className="question-notice">安全でない URL 形式のためリンクを開けません。</div>
        ) : null}
        {elicit.urlCompleted && (
          <div className="question-notice">
            外部手順の完了通知を受信しました。内容を確認して「同意して続行」を押してください。
          </div>
        )}
        <div className="question-actions">
          <button
            type="button"
            disabled={busy}
            className="btn btn-secondary btn-sm"
            onClick={() => void submitAction('accept', null)}
          >
            同意して続行
          </button>
          <button
            type="button"
            disabled={busy}
            className="btn btn-ghost btn-sm"
            onClick={() => void submitAction('decline')}
          >
            スキップ
          </button>
          <button
            type="button"
            disabled={busy}
            className="btn btn-ghost btn-sm"
            onClick={() => void submitAction('cancel')}
          >
            キャンセル
          </button>
        </div>
        {notice && <div className="question-notice" role="alert">{notice}</div>}
      </div>
    );
  }

  return (
    <form className="question-card" onSubmit={handleFormSubmit} role="region" aria-label="エージェントからの質問">
      <div className="question-head">
        <span className="question-badge" aria-hidden="true">?</span>
        <div className="question-head-text">
          <div className="question-title">{schema?.title || 'エージェントからの質問'}</div>
          {schema?.description && <div className="muted-xs">{schema.description}</div>}
        </div>
      </div>
      {elicit.message && <div className="question-prompt-text">{elicit.message}</div>}

      {fieldEntries.length > 0 && (
        <div className="question-fields">
          {fieldEntries.map(([key, prop]) => {
            const label = (typeof prop.title === 'string' && prop.title) || key;
            const desc = typeof prop.description === 'string' ? prop.description : null;
            const isReq = requiredSet.has(key);
            const choices = normalizeElicitationChoices(prop);

            if (prop.type === 'string' && choices.length > 0) {
              const selected = typeof formValues[key] === 'string' ? (formValues[key] as string) : '';
              return (
                <fieldset key={key} className="question-field">
                  <legend className="question-field-label">
                    <span>{label}</span>
                    {isReq && <span className="question-required-mark">必須</span>}
                  </legend>
                  {desc && <div className="question-field-desc">{desc}</div>}
                  <div className="question-choices-stack">
                    {choices.map((opt) => {
                      const checked = selected === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={busy}
                          aria-pressed={checked}
                          className={`question-choice-card${checked ? ' is-selected' : ''}`}
                          onClick={() => {
                            setFormValues((prev) => {
                              const next = { ...prev };
                              if (checked && !isReq) {
                                delete next[key];
                              } else {
                                next[key] = opt.value;
                              }
                              return next;
                            });
                          }}
                        >
                          <span className={`question-choice-indicator is-radio${checked ? ' is-checked' : ''}`} aria-hidden="true" />
                          <span className="question-choice-body">
                            <span className="question-choice-title">{opt.label}</span>
                            {opt.description && (
                              <span className="question-choice-desc">{opt.description}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            }

            if (prop.type === 'array') {
              if (choices.length === 0) {
                const textVal = typeof formValues[key] === 'string' ? (formValues[key] as string) : '';
                return (
                  <div key={key} className="question-field">
                    <label className="question-field-label" htmlFor={`elicit-${elicit.id}-${key}`}>
                      <span>{label}</span>
                      {isReq && <span className="question-required-mark">必須</span>}
                    </label>
                    {desc && <div className="question-field-desc">{desc}</div>}
                    <textarea
                      id={`elicit-${elicit.id}-${key}`}
                      rows={3}
                      disabled={busy}
                      className="question-textarea"
                      placeholder="1行に1項目ずつ入力してください"
                      value={textVal}
                      onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                    />
                  </div>
                );
              }

              const selectedArr = Array.isArray(formValues[key]) ? (formValues[key] as string[]) : [];
              return (
                <fieldset key={key} className="question-field">
                  <legend className="question-field-label">
                    <span>{label}</span>
                    {isReq && <span className="question-required-mark">必須</span>}
                  </legend>
                  {desc && <div className="question-field-desc">{desc}</div>}
                  <div className="question-choices-stack">
                    {choices.map((opt) => {
                      const checked = selectedArr.includes(opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          disabled={busy}
                          aria-pressed={checked}
                          className={`question-choice-card${checked ? ' is-selected' : ''}`}
                          onClick={() => {
                            setFormValues((prev) => {
                              const cur = Array.isArray(prev[key]) ? (prev[key] as string[]) : [];
                              const nextArr = checked
                                ? cur.filter((v) => v !== opt.value)
                                : [...cur, opt.value];
                              return { ...prev, [key]: nextArr };
                            });
                          }}
                        >
                          <span className={`question-choice-indicator is-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
                            {checked ? <CheckIcon size={12} /> : null}
                          </span>
                          <span className="question-choice-body">
                            <span className="question-choice-title">{opt.label}</span>
                            {opt.description && (
                              <span className="question-choice-desc">{opt.description}</span>
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </fieldset>
              );
            }

            if (prop.type === 'boolean') {
              const checked = Boolean(formValues[key]);
              return (
                <div key={key} className="question-field">
                  <button
                    type="button"
                    disabled={busy}
                    role="switch"
                    aria-checked={checked}
                    className={`question-choice-card question-bool-card${checked ? ' is-selected' : ''}`}
                    onClick={() => setFormValues((prev) => ({ ...prev, [key]: !checked }))}
                  >
                    <span className={`question-choice-indicator is-check${checked ? ' is-checked' : ''}`} aria-hidden="true">
                      {checked ? <CheckIcon size={12} /> : null}
                    </span>
                    <span className="question-choice-body">
                      <span className="question-choice-title">
                        {label}
                        {isReq && <span className="question-required-mark" style={{ marginLeft: 6 }}>必須</span>}
                      </span>
                      {desc && <span className="question-choice-desc">{desc}</span>}
                    </span>
                  </button>
                </div>
              );
            }

            if (prop.type === 'number' || prop.type === 'integer') {
              const numProp = prop as Extract<ElicitationPropertySchema, { type: 'number' | 'integer' }>;
              const val = typeof formValues[key] === 'string' ? (formValues[key] as string) : '';
              return (
                <div key={key} className="question-field">
                  <label className="question-field-label" htmlFor={`elicit-${elicit.id}-${key}`}>
                    <span>{label}</span>
                    {isReq && <span className="question-required-mark">必須</span>}
                  </label>
                  {desc && <div className="question-field-desc">{desc}</div>}
                  <input
                    id={`elicit-${elicit.id}-${key}`}
                    type="number"
                    disabled={busy}
                    className="question-input"
                    step={prop.type === 'integer' ? 1 : 'any'}
                    min={numProp.minimum ?? undefined}
                    max={numProp.maximum ?? undefined}
                    value={val}
                    onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                </div>
              );
            }

            const strProp = prop as Extract<ElicitationPropertySchema, { type: 'string' }>;
            const val = typeof formValues[key] === 'string' ? (formValues[key] as string) : '';
            const useTextarea =
              !strProp.format &&
              ((strProp.maxLength != null && strProp.maxLength > 120) ||
                /detail|note|reason|custom|other|comment|memo|body|desc|free|text|説明|自由|補足|詳細|回答/i.test(key));
            const inputType =
              strProp.format === 'email'
                ? 'email'
                : strProp.format === 'uri'
                  ? 'url'
                  : strProp.format === 'date'
                    ? 'date'
                    : 'text';

            return (
              <div key={key} className="question-field">
                <label className="question-field-label" htmlFor={`elicit-${elicit.id}-${key}`}>
                  <span>{label}</span>
                  {isReq && <span className="question-required-mark">必須</span>}
                </label>
                {desc && <div className="question-field-desc">{desc}</div>}
                {useTextarea ? (
                  <textarea
                    id={`elicit-${elicit.id}-${key}`}
                    rows={3}
                    disabled={busy}
                    className="question-textarea"
                    placeholder={isReq ? '回答を入力...' : '自由記述（任意）'}
                    value={val}
                    onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                ) : (
                  <input
                    id={`elicit-${elicit.id}-${key}`}
                    type={inputType}
                    disabled={busy}
                    className="question-input"
                    placeholder={isReq ? '回答を入力...' : '入力（任意）'}
                    value={val}
                    onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <div className="question-actions">
        <button type="submit" disabled={busy} className="btn btn-primary btn-sm">
          回答を送信
        </button>
        <button
          type="button"
          disabled={busy}
          className="btn btn-secondary btn-sm"
          onClick={() => void submitAction('decline')}
        >
          スキップ
        </button>
        <button
          type="button"
          disabled={busy}
          className="btn btn-ghost btn-sm"
          onClick={() => void submitAction('cancel')}
        >
          キャンセル
        </button>
      </div>
      {notice && <div className="question-notice" role="alert">{notice}</div>}
    </form>
  );
});

// Controls may own their pointer gesture without being a native HTML control.
const NATIVE_MESSAGE_GESTURE_SELECTOR = 'button, a, input, textarea, select, summary, pre, code, img, [contenteditable], [role="button"], [data-message-gesture-owner]';

// A table that fits still behaves like message text. Scope native scrolling
// to explicit viewports and measure live overflow after rotation or reflow.
function hasOwnedMessageGesture(target: Element | null) {
  if (target?.closest(NATIVE_MESSAGE_GESTURE_SELECTOR)) return true;
  const viewport = target?.closest<HTMLElement>('[data-message-scroll-axes]');
  if (!viewport) return false;
  return viewport.scrollWidth > viewport.clientWidth + 1
    || viewport.dataset.messageScrollAxes === 'both' && viewport.scrollHeight > viewport.clientHeight + 1;
}

const MessageRow: React.FC<{
  msg: ChatViewMessage;
  chatId?: string;
  clientId: string;
  queuePosition: number | null;
  syncNotice?: string;
  msgPerms: PendingPermissionRecord[];
  msgElicitations: PendingElicitationRecord[];
  msgArtifacts: ArtifactRecord[];
  isCopyTarget: boolean;
  hapticEnabled: boolean;
  desktopLayout: boolean;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onOpenAttachment: (att: AttachmentRef) => void;
  onPermissionUpdated: (perm: PendingPermissionRecord) => void;
  onElicitationUpdated: (elicit: PendingElicitationRecord) => void;
  onResolveError: (msg: string) => void;
  onOpenLongPressMenu: (menu: LongPressMenuState) => void;
  onRestorePrompt: (chatId: string, messageKey: string) => void;
  onActivityToggle: TranscriptAnchor;
  holdLiveProgress: boolean;
  interactiveUi?: InteractiveUiContext;
}> = React.memo(
  ({
    msg,
    chatId,
    clientId,
    queuePosition,
    syncNotice,
    msgPerms,
    msgElicitations,
    msgArtifacts,
    isCopyTarget,
    hapticEnabled,
    desktopLayout,
    onOpenArtifact,
    onOpenAttachment,
    onPermissionUpdated,
    onElicitationUpdated,
    onResolveError,
    onOpenLongPressMenu,
    onRestorePrompt,
    onActivityToggle,
    holdLiveProgress,
    interactiveUi,
  }) => {
    const [messageCopyStatus, setMessageCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
    const messageCopyAttemptRef = useRef(0);
    const messageCopyTimerRef = useRef<number | undefined>(undefined);
    const [isTouchPress, setIsTouchPress] = useState(false);
    const longPressTimerRef = useRef<number | null>(null);
    const cleanupAdditionalTouchRef = useRef<(() => void) | null>(null);
    const longPressStartRef = useRef<{
      x: number;
      y: number;
      pointerId: number;
      isTouch: boolean;
    } | null>(null);
    const suppressContextUntilRef = useRef<number>(0);

    // The final text and run-finished event can be batched in one render.
    // Remember an observed live message here, even before it has any text.
    // A previously completed message loaded from history is never replayed.
    const observedStreamId = useRef<string | null>(null);
    useLayoutEffect(() => {
      if (msg.status === 'streaming') observedStreamId.current = msg.id;
    }, [msg.id, msg.status]);
    const streamedInView = msg.status === 'streaming' || observedStreamId.current === msg.id;
    const { blocks, answer, hasCurrentAnswer } = useMemo(() => getMessageActivity(msg), [msg]);
    const isWorking = msg.status === 'streaming' && !syncNotice &&
      (!hasCurrentAnswer || blocks.some(block => block.kind === 'tools' && block.tools.some(toolIsActive)));
    const failedTool = blocks.some(block => block.kind === 'tools' && block.tools.some(tool => tool.status === 'failed'));
    const [activityOpen, setActivityOpen] = useState(false);
    const [activityWasOpened, setActivityWasOpened] = useState(false);
    const captureActivityAnchor = useTranscriptAnchor(onActivityToggle);

    const latestProgress = useMemo(() => {
      if (msg.status !== 'streaming') return undefined;
      type TextBlock = Exclude<(typeof blocks)[number], { kind: 'tools' }>;
      const entry = blocks.findLast((block): block is TextBlock =>
        block.kind === 'commentary' || (block.kind === 'thoughts' && isWorking),
      );
      if (!entry) return undefined;
      // This is native progress text, not another place to mount an answer UI.
      return splitMarkdownWithDeclarativeUi(entry.text, { isStreaming: true })
        .every(segment => segment.kind === 'markdown') ? entry : undefined;
    }, [blocks, isWorking, msg.status]);
    const lastShownProgress = useRef(latestProgress);
    // Do not remove the paragraph a history reader is looking at just because
    // the first answer chunk (or terminal state) arrived below it.
    const shownProgress = !activityOpen
      ? (holdLiveProgress ? lastShownProgress.current ?? latestProgress : latestProgress)
      : undefined;
    useLayoutEffect(() => { lastShownProgress.current = shownProgress; }, [shownProgress]);
    const runningTool = isWorking ? msg.toolCalls.findLast(toolIsActive) : undefined;
    const workingTitle = runningTool?.subagentLabel || runningTool?.title;
    const activityLabel = isWorking ? (workingTitle ? '作業中 · ' + workingTitle : '作業中') : '作業の履歴';
    const messageKey = getMessageKey(msg);
    const isUserMessage = msg.role === 'user';
    const userBubbleRef = useRef<HTMLDivElement>(null);
    const phoneSendCandidate = isUserMessage && !!msg.optimisticPop && msg.attachments.length === 0;
    const startedAsOptimistic = useRef(msg.id.startsWith('optimistic-'));
    useLayoutEffect(() => {
      const bubble = userBubbleRef.current;
      if (!bubble || !phoneSendCandidate || !startedAsOptimistic.current) return;
      return animatePhoneSendHandoff(bubble, msg.contentText, msg.chatId);
    }, [messageKey, msg.contentText, msg.chatId, phoneSendCandidate]);

    const clearLongPress = useCallback(() => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      longPressStartRef.current = null;
      cleanupAdditionalTouchRef.current?.();
      cleanupAdditionalTouchRef.current = null;
    }, []);

    useLayoutEffect(() => {
      setIsTouchPress(false);
      return clearLongPress;
    }, [clearLongPress, chatId, messageKey]);

    const finishLongPress = useCallback(() => {
      clearLongPress();
      setIsTouchPress(false);
    }, [clearLongPress]);

    const copyText = isUserMessage ? msg.contentText : answer;
    const readCopyText = useCallback(() => isUserMessage || !interactiveUi ? copyText
      : formatAnswerCopy(copyText, msg.status === 'streaming'),
      [copyText, interactiveUi, isUserMessage, msg.status]);
    const committedCopy = useRef<{ chatId: string | undefined; messageKey: string; read: () => string } | null>(null);
    useLayoutEffect(() => {
      committedCopy.current = { chatId, messageKey, read: readCopyText };
      return () => { committedCopy.current = null; };
    }, [chatId, messageKey, readCopyText]);
    const readSameMessageCopy = useCallback((source: HTMLElement) => {
      const current = committedCopy.current;
      return source.isConnected && current && current.chatId === chatId && current.messageKey === messageKey
        ? current.read() : '';
    }, [chatId, messageKey]);

    useEffect(() => () => {
      messageCopyAttemptRef.current += 1;
      window.clearTimeout(messageCopyTimerRef.current);
    }, []);

    const copyMessage = useCallback(async (text: string) => {
      const attempt = ++messageCopyAttemptRef.current;
      window.clearTimeout(messageCopyTimerRef.current);
      setMessageCopyStatus('idle');
      const ok = await copyTextToClipboard(text);
      if (attempt !== messageCopyAttemptRef.current) return;
      setMessageCopyStatus(ok ? 'copied' : 'failed');
      if (ok) messageCopyTimerRef.current = window.setTimeout(() => setMessageCopyStatus('idle'), 1200);
    }, []);

    const copyStatusAnnouncement = (
      <span className="chat-shell-screen-reader-text" role="status" aria-atomic="true">
        {messageCopyStatus === 'copied' && (isUserMessage ? 'メッセージをコピーしました。' : '回答をコピーしました。')}
      </span>
    );
    const copyFailure = messageCopyStatus === 'failed' && (
      <div className="muted-xs" role="alert">
        {isUserMessage ? 'メッセージ' : '回答'}をクリップボードにコピーできませんでした。ブラウザの許可を確認するか、本文を選択してコピーしてください。
      </div>
    );

    const hasCopyText = Boolean(copyText.trim());
    const restore = useMemo(() => chatId && msg.chatId === chatId && canRestorePrompt(msg)
      ? () => onRestorePrompt(chatId, messageKey) : undefined, [chatId, msg, messageKey, onRestorePrompt]);
    const openPromptMenu = useCallback((source: HTMLElement, isTouch: boolean) => {
      if (!readSameMessageCopy(source).trim()) return;
      onOpenLongPressMenu({
        copy: async () => {
          const visibleCopy = readSameMessageCopy(source);
          if (visibleCopy.trim()) await copyMessage(visibleCopy);
        },
        restore,
        readPrompt: restore ? () => readSameMessageCopy(source) : undefined,
        chatId,
        messageKey,
        source,
        alignEnd: true,
        isTouch,
      });
    }, [chatId, copyMessage, messageKey, onOpenLongPressMenu, readSameMessageCopy, restore]);
    const longPressHandlers = useMemo(
      () => ({
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
          // A held mouse button can be the start of a native text selection.
          // Reserve the custom long-press menu for touch and pen gestures.
          const isTouch = e.pointerType === 'touch';
          if (!isUserMessage || !hasCopyText || e.pointerType === 'mouse' || (isTouch && !e.isPrimary)) return;
          const target = e.target instanceof Element ? e.target : null;
          if (hasOwnedMessageGesture(target)) {
            return;
          }
          clearLongPress();
          const source = e.currentTarget;
          const startX = e.clientX;
          const startY = e.clientY;
          const pointerId = e.pointerId;
          setIsTouchPress(isTouch);
          longPressStartRef.current = { x: startX, y: startY, pointerId, isTouch };
          if (isTouch) {
            // A second finger can land on a different row or an independent
            // widget. Observe it only while this first press can open Copy.
            const ownerDocument = source.ownerDocument;
            const additionalTouch = (event: PointerEvent) => {
              if (event.pointerType === 'touch' && event.pointerId !== pointerId) finishLongPress();
            };
            ownerDocument.addEventListener('pointerdown', additionalTouch, true);
            cleanupAdditionalTouchRef.current = () => ownerDocument.removeEventListener('pointerdown', additionalTouch, true);
          }
          longPressTimerRef.current = window.setTimeout(() => {
            finishLongPress();
            if (!readSameMessageCopy(source).trim()) return;
            const selection = window.getSelection();
            if (isTouch) {
              selection?.removeAllRanges();
            } else if (selection?.toString().trim()) {
              return;
            }
            suppressContextUntilRef.current = Date.now() + 500;
            openPromptMenu(source, isTouch);
          }, 420);
        },
        onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
          const start = longPressStartRef.current;
          if (!start || start.pointerId !== e.pointerId) return;
          if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) {
            finishLongPress();
          }
        },
        onPointerUp: finishLongPress,
        onPointerCancel: finishLongPress,
        onPointerLeave: finishLongPress,
        onContextMenu: (e: React.MouseEvent<HTMLElement>) => {
          const target = e.target instanceof Element ? e.target : null;
          if (!isUserMessage || !hasCopyText || hasOwnedMessageGesture(target)) return;
          const isTouchMenu =
            longPressStartRef.current?.isTouch ||
            ('pointerType' in e.nativeEvent && e.nativeEvent.pointerType === 'touch');
          if (isTouchMenu || Date.now() < suppressContextUntilRef.current) {
            e.preventDefault();
            return;
          }
          if (desktopLayout && !window.getSelection()?.toString().trim()) {
            e.preventDefault();
            openPromptMenu(e.currentTarget, false);
          }
        },
      }),
      [clearLongPress, desktopLayout, finishLongPress, hasCopyText, isUserMessage, openPromptMenu, readSameMessageCopy]
    );

    if (isUserMessage) {
      return (
        <div className="msg-row user" data-transcript-message={messageKey}>
          <div
            ref={userBubbleRef}
            tabIndex={restore ? 0 : undefined}
            aria-keyshortcuts={restore ? 'Shift+F10' : undefined}
            onKeyDown={event => {
              if (!restore || event.nativeEvent.isComposing || event.keyCode === 229 || event.repeat ||
                  !(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) return;
              if (event.target !== event.currentTarget && !(event.target instanceof Element && event.target.closest('.prompt-draft-trigger'))) return;
              event.preventDefault();
              openPromptMenu(event.currentTarget, false);
            }}
            className={`user-bubble${isTouchPress ? ' is-touch-copy-press' : ''}${msg.optimisticPop ? ' pop-in' : ''}${isCopyTarget ? ' is-copy-target' : ''}`}
            {...longPressHandlers}
          >
            {desktopLayout && restore && (
              <button type="button" className="prompt-draft-trigger" aria-label="本文を下書きに追加"
                title="本文を下書きに追加（送信しません）" onClick={restore}>
                <PencilIcon size={17} />
              </button>
            )}
            {msg.attachments.length > 0 && (
              <div className="att-chip-row">
                {msg.attachments.map((att) => (
                  <SentAttachment key={att.artifactId} attachment={att} onOpen={onOpenAttachment} />
                ))}
              </div>
            )}

            {msg.contentText && <div className="user-text" data-transcript-find-body>{msg.contentText}</div>}
            {copyStatusAnnouncement}
            {copyFailure}
            {msg.status === 'error' && (
              <div className="error-box" data-undelivered-message="true">
                <strong>未送信</strong>
                {msg.errorMessage && <div>{msg.errorMessage}</div>}
              </div>
            )}
          </div>
        </div>
      );
    }

    return (
      <div className="msg-row assistant" data-transcript-message={messageKey}>
        <div
          className="assistant-body"
        >
          {msg.status === 'queued' && (
            <div className="queue-status-pill">
              待機中
              {queuePosition !== null && queuePosition > 0 ? `（順番 #${queuePosition}）` : '...'}
            </div>
          )}

          {(blocks.length > 0 || shownProgress) && <div className="message-progress-region"
            data-quiet-preview={shownProgress && !failedTool && !syncNotice ? '' : undefined}>
          {blocks.length > 0 && (
            <details className="message-activity" open={activityOpen}>
              <summary className="activity-summary" onClick={(event) => {
                event.preventDefault();
                captureActivityAnchor(event.currentTarget);
                setActivityOpen(!activityOpen);
                if (!activityOpen) setActivityWasOpened(true);
              }}>
                <span className="activity-summary-label truncate" data-live-activity={isWorking ? '' : undefined}
                  title={workingTitle}>{activityLabel}</span>
                {failedTool && <span className="activity-failure-note">（失敗した操作あり）</span>}
                <ChevronIcon size={13} dir="right" className="activity-chevron" />
              </summary>
              {activityWasOpened && <div className="activity-timeline">
                {blocks.map((block) => {
                  if (block.kind === 'tools') {
                    return (
                      <ToolActivity
                        key={block.key}
                        tools={block.tools}
                        onActivityToggle={onActivityToggle}
                        chatId={chatId}
                        onOpenArtifact={onOpenArtifact}
                        onResolveError={onResolveError}
                      />
                    );
                  }
                  return (
                    <div key={block.key} className={block.kind === 'thoughts' ? 'activity-thoughts' : 'activity-commentary'}>
                      <MarkdownContent
                        content={block.text}
                        chatId={chatId}
                        messageStatus={msg.status}
                        onOpenArtifact={onOpenArtifact}
                        onResolveError={onResolveError}
                      />
                    </div>
                  );
                })}
              </div>}
            </details>
          )}

          {shownProgress && (
            <div className={`activity-${shownProgress.kind} activity-current-preview`}>
              <MarkdownContent content={shownProgress.text} chatId={chatId}
                messageStatus={msg.status} onOpenArtifact={onOpenArtifact} onResolveError={onResolveError} />
            </div>
          )}

          </div>}

          {msg.sessionMessages && msg.sessionMessages.length > 0 && (
            <div className="owui-tools-list" aria-label="セッション間メッセージ">
              {msg.sessionMessages.map((sm) => (
                <div key={sm.messageId} className="owui-tool-item">
                  <div className="owui-tool-body" style={{ display: 'block' }}>
                    <div className="muted-xs">
                      セッション間メッセージ{sm.senderSessionId ? ` (${sm.senderSessionId})` : ''}
                      {!sm.done ? ' [受信中]' : ''}
                    </div>
                    {sm.contentText && (
                      <MarkdownContent
                        content={sm.contentText}
                        chatId={chatId}
                        messageStatus={sm.done ? 'completed' : 'streaming'}
                        onOpenArtifact={onOpenArtifact}
                        onResolveError={onResolveError}
                      />
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {msgPerms.map((perm) => (
            <PermissionCard
              key={perm.id}
              perm={perm}
              clientId={clientId}
              onResolved={onPermissionUpdated}
            />
          ))}

          {msgElicitations.map((elicit) => (
            <ElicitationCard
              key={elicit.id}
              elicit={elicit}
              clientId={clientId}
              onResolved={onElicitationUpdated}
            />
          ))}

          {answer ? (
            <div className="assistant-markdown" data-transcript-find-body>
              <MarkdownContent
                content={answer}
                animateLiveParagraphs
                allowMermaidFullscreen
                chatId={chatId}
                messageStatus={msg.status}
                streamedInView={streamedInView}
                interactiveUi={interactiveUi}
                onOpenArtifact={onOpenArtifact}
                onResolveError={onResolveError}
              />
              {msg.status === 'streaming' && hasCurrentAnswer && !syncNotice && <span className="stream-cursor" />}
            </div>
          ) : msg.status === 'streaming' && blocks.length === 0 && !syncNotice ? (
            <span className="chat-stream-announcement" role="status">応答を生成中…</span>
          ) : null}

          {syncNotice && <div className="muted-sm" role="status">{syncNotice}</div>}
          {msg.status === 'cancelled' && (
            <div className="muted-sm" role="status">（生成がキャンセルされました）</div>
          )}
          {msg.errorMessage && <div className="error-box">{msg.errorMessage}</div>}

          {msg.artifactSyncWarnings && (
            <div className="error-box" role="status" aria-label="成果物の取り込みについて">
              {(msg.artifactSyncWarnings.paths.length > 0 || msg.artifactSyncWarnings.hasOtherFailures) && (
                <>
                  <div>一部の成果物を取り込めませんでした。</div>
                  {msg.artifactSyncWarnings.paths.length > 0 && (
                    <ul>{msg.artifactSyncWarnings.paths.map((name) => <li key={name}>{name}</li>)}</ul>
                  )}
                  {msg.artifactSyncWarnings.hasOtherFailures && msg.artifactSyncWarnings.paths.length > 0 && (
                    <div>名前が表示されていないファイルもあります。</div>
                  )}
                  <div>必要なファイルが見当たらない場合は、次のメッセージで再生成を依頼してください。</div>
                </>
              )}
              {((msg.artifactSyncWarnings.unattributedPaths?.length ?? 0) > 0 || msg.artifactSyncWarnings.hasOtherUnattributed) && (
                <>
                  <div>並行作業中に変更元を特定できなかったファイルは、この回答に紐づけていません。作業フォルダで確認できます。</div>
                  {(msg.artifactSyncWarnings.unattributedPaths?.length ?? 0) > 0 && (
                    <ul>{msg.artifactSyncWarnings.unattributedPaths!.map((name) => <li key={name}>{name}</li>)}</ul>
                  )}
                  {msg.artifactSyncWarnings.hasOtherUnattributed && <div>名前が表示されていないファイルもあります。</div>}
                </>
              )}
            </div>
          )}

          {msgArtifacts.length > 0 && (
            <div className="artifacts-bar">
              {msgArtifacts.map((art) => (
                <button
                  key={art.id}
                  type="button"
                  className="artifact-pill"
                  onClick={() => onOpenArtifact(art)}
                >
                  <FileIcon size={14} />
                  <span>{art.filename}</span>
                  {art.diffPatch && <span className="diff-tag">Diff</span>}
                </button>
              ))}
            </div>
          )}

          {hasCopyText && msg.status !== 'streaming' && msg.status !== 'queued' && (
            <div className="msg-actions" role="group" aria-label="回答の操作"
              data-live-footer={streamedInView && msg.status === 'completed' ? '' : undefined}
              data-chart-copy-defer={msg.status === 'completed' ? '' : undefined}>
              <AnswerCopyButton desktop={desktopLayout} status={messageCopyStatus}
                onCopy={() => {
                  const visibleCopy = readCopyText();
                  if (visibleCopy.trim()) void copyMessage(visibleCopy);
                }}
              />
              <AnswerActions key={messageKey} readText={readCopyText} messageId={msg.id} ownerId={msg.userId} chatId={msg.chatId}
                feedbackEnabled={msg.status === 'completed' && msg.chatId === chatId && !msg.id.startsWith('optimistic-')} />
              {copyFailure}
            </div>
          )}
          {copyStatusAnnouncement}
        </div>
      </div>
    );
  }
);

interface ChatComposerHandle {
  appendPrompt: (expectedChatId: string, text: string) => void;
  addFiles: (files: File[]) => void;
  showNotice: (msg: string) => void;
  focus: () => void;
}

interface PendingComposerUpload {
  startsInNew: boolean;
  adopted?: boolean;
  targetId?: string;
  detachedDraft?: ComposerDraft;
}

interface ChatComposerProps {
  ownerId?: string;
  draftProjectId?: string | null;
  chatId?: string;
  isDraftChat?: boolean;
  hasLoadedThreadHistory: boolean;
  showHomeStarters?: boolean;
  actionError?: string | null;
  optionChangeError?: string;
  onDismissOptionChangeError?: () => void;
  sessionRestoreError?: SessionRestoreErrorInfo | null;
  builtinReadinessError?: BuiltinReadinessErrorInfo | null;
  onRetryBuiltinReadiness?: () => Promise<void> | void;
  sessionRecoveryBusy?: boolean;
  recoveredDrafts?: RecoveredComposerDraft[];
  onConsumeRecoveredDraft?: (chatId: string, token: number) => void;
  onSwapRecoveredDraft?: (chatId: string, token: number, previous: ComposerDraft) => boolean;
  onDiscardRecoveredDraft?: (eventId: string) => void;
  onQueueRecoveredDraft?: (chatId: string, draft: ComposerDraft) => void;
  availableCommands: AvailableCommandItem[];
  modelOptions: NonNullable<ParsedSessionOptions['configOptions']>[number]['options'];
  currentModelValue: string;
  optionsModelId?: string | null;
  effortOptions: NonNullable<ParsedSessionOptions['configOptions']>[number]['options'];
  currentEffortValue: string;
  modelIsSavedOnly?: boolean;
  effortIsSavedOnly?: boolean;
  optionChangePending: boolean;
  contextUsage?: { used: number; size: number } | null;
  isRunBusy: boolean;
  activeRunId: string | null;
  activeRunQueued: boolean;
  allowDesktopEscapeStop: boolean;
  stopNotice?: StopNotice;
  onCheckStopStatus?: (runId: string) => void;
  draftResetToken: number;
  deletedDraftChats?: ReadonlySet<string>;
  externalDraftCommand?: { slug: string; token: number } | null;
  onChangeModel: (modelId: string) => void | Promise<void>;
  onChangeEffort: (effortValue: string) => void | Promise<void>;
  onDraftChange?: (hasDraft: boolean) => void;
  onRetrySessionRestore?: () => Promise<void> | void;
  onResetChatSession?: () => Promise<void> | void;
  onDismissActionError?: () => void;
  onSendPrompt: (text: string, files: AttachmentRef[], retry?: PendingPrompt, recoveryEventId?: string, onTarget?: (chatId: string) => void) => Promise<void>;
  pendingPrompts?: PendingPrompt[];
  onOpenPendingPromptChat?: (chatId: string) => void;
  onDismissUnavailablePrompt?: (clientMessageId: string) => void;
  onUploadFiles: (files: File[], onTarget: (chatId: string) => void) => Promise<{ chatId: string; attachments: AttachmentRef[] }>;
  onCancelRun: (runId: string) => Promise<void>;
  onOpenSkills?: () => void;
  jumpToLatest?: () => void;
  onPromptSubmitting?: (ordinary: boolean) => void | PromptReadingLease;
}

// Swift's String.count counts graphemes, not UTF-16 units. Stop at the
// threshold even for a large paste; avoid allocating a second full draft.
const draftGraphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter() : null;
function isLongMobileDraft(text: string) {
  if (text.length <= 180) return false;
  let count = 0;
  for (const _ of draftGraphemes?.segment(text) ?? text) {
    if (++count > 180) return true;
  }
  return false;
}

interface DesktopDraftMeasurement {
  wrap: boolean;
  contentHeight: number;
}

function measureDesktopDraft(
  input: HTMLTextAreaElement,
  form: HTMLFormElement,
  forceStack: boolean,
): DesktopDraftMeasurement {
  // Never shrink the live textarea for a measurement. WebKit can clamp the
  // transcript's scroll position during that intermediate flex layout even
  // when we restore the textarea before painting. The probe uses the same
  // width and CSS but does not participate in document layout or focus.
  const probe = document.createElement('div');
  probe.className = 'composer-box';
  probe.setAttribute('aria-hidden', 'true');
  probe.inert = true;
  probe.style.cssText = 'position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;overflow:hidden';
  probe.style.width = `${form.getBoundingClientRect().width}px`;
  const measuringInput = document.createElement('textarea');
  measuringInput.rows = 1;
  measuringInput.style.height = '0px';
  measuringInput.value = input.value;
  probe.append(measuringInput);
  const hardWrap = input.value.includes('\n');
  if (!forceStack && !hardWrap) {
    const toolbar = form.querySelector('.composer-toolbar')?.cloneNode(true) as HTMLElement | undefined;
    if (toolbar) {
      toolbar.querySelectorAll('.composer-editor-size, .context-popover, .chat-shell-composer-action-list').forEach(el => el.remove());
      toolbar.querySelectorAll('[id],[autofocus]').forEach(el => {
        el.removeAttribute('id');
        el.removeAttribute('autofocus');
      });
      probe.append(toolbar);
    }
  }
  document.body.append(probe);
  try {
    let wrap = hardWrap;
    if (!forceStack && !hardWrap) {
      probe.dataset.composerDensity = 'compact';
      const trailing = probe.querySelector<HTMLElement>('.composer-toolbar-right');
      const lineHeight = parseFloat(getComputedStyle(measuringInput).lineHeight);
      wrap = measuringInput.clientWidth < 96 || measuringInput.scrollHeight > Math.ceil(lineHeight) + 1 ||
        Boolean(trailing && trailing.scrollWidth > trailing.clientWidth + 1);
    }
    probe.dataset.composerDensity = form.dataset.composerDensity!;
    return { wrap, contentHeight: measuringInput.scrollHeight };
  } finally {
    probe.remove();
  }
}

const hasDesktopComposerLayout = () => document.documentElement.dataset.layoutMode === 'desktop';

function subscribeComposerLayout(callback: () => void) {
  const observer = new MutationObserver(callback);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout-mode'] });
  return () => observer.disconnect();
}

const ChatComposer = React.memo(
  React.forwardRef<ChatComposerHandle, ChatComposerProps>(
    (
      {
        chatId,
        ownerId,
        draftProjectId,
        isDraftChat = false,
        hasLoadedThreadHistory,
        showHomeStarters,
        actionError,
        optionChangeError,
        onDismissOptionChangeError,
        sessionRestoreError,
        builtinReadinessError,
        onRetryBuiltinReadiness,
        sessionRecoveryBusy = false,
        recoveredDrafts = [],
        onConsumeRecoveredDraft,
        onSwapRecoveredDraft,
        onDiscardRecoveredDraft,
        onQueueRecoveredDraft,
        availableCommands,
        modelOptions,
        currentModelValue,
        optionsModelId,
        effortOptions,
        currentEffortValue,
        modelIsSavedOnly,
        effortIsSavedOnly,
        optionChangePending,
        contextUsage,
        isRunBusy,
        activeRunId,
        activeRunQueued,
        allowDesktopEscapeStop,
        stopNotice,
        onCheckStopStatus,
        draftResetToken,
        deletedDraftChats,
        externalDraftCommand,
        onChangeModel,
        onChangeEffort,
        onDraftChange,
        onRetrySessionRestore,
        onResetChatSession,
        onDismissActionError,
        onSendPrompt,
        pendingPrompts,
        onOpenPendingPromptChat,
        onDismissUnavailablePrompt,
        onUploadFiles,
        onCancelRun,
        onOpenSkills,
        onPromptSubmitting,
        jumpToLatest,
      },
      ref
    ) => {
      const draftKey = chatId ?? '__new__';
      const [draftsByChat] = useState(() => ownerId ? readComposerDrafts(ownerId) : new Map<string, ComposerDraft>());
      const [inputText, setInputText] = useState(() => draftsByChat.get(draftKey)?.text ?? '');
      const [stagedAttachments, setStagedAttachments] = useState<AttachmentRef[]>(
        () => draftsByChat.get(draftKey)?.attachments ?? []
      );
      const [expandedEditorKey, setExpandedEditorKey] = useState<string | null>(null);
      const [uploading, setUploading] = useState(false);
      const [sending, setSending] = useState(false);
      const [composing, setComposing] = useState(false);
      const composingRef = useRef(false);
      const updateComposition = useCallback((next: boolean) => {
        composingRef.current = next;
        setComposing(next);
      }, []);
      const [retryingPrompt, setRetryingPrompt] = useState<string | null>(null);
      const [uiNotice, setUiNotice] = useState<string | null>(null);
      const [browsingSkills, setBrowsingSkills] = useState(false);
      const [slashDismissed, setSlashDismissed] = useState(false);
      const [slashActiveIdx, setSlashActiveIdx] = useState(0);
      const [contextOpen, setContextOpen] = useState(false);
      const pickerScope = chatId ?? `draft:${draftResetToken}`;
      const [openPickerScope, setOpenPickerScope] = useState<string | null>(null);
      const pickerAvailable = effortOptions.length > 0 || modelOptions.length > 0;
      const showPicker = pickerAvailable || Boolean(currentModelValue || currentEffortValue || chatId);
      const pickerOpen = pickerAvailable && openPickerScope === pickerScope;

      const fileInputRef = useRef<HTMLInputElement>(null);
      const photoInputRef = useRef<HTMLInputElement>(null);
      const cameraInputRef = useRef<HTMLInputElement>(null);
      const textareaRef = useRef<HTMLTextAreaElement>(null);
      const composerInnerRef = useRef<HTMLDivElement>(null);
      const slashListRef = useRef<HTMLDivElement>(null);
      const slashTriggerRef = useRef<HTMLButtonElement>(null);
      const composerActionsPanelRef = useRef<HTMLDivElement>(null);
      const composerActionsId = useId();
      const [composerActionsKey, setComposerActionsKey] = useState<string | null>(null);
      const slashPaletteRef = useRef<HTMLDivElement>(null);
      const prevDraftKeyRef = useRef<string>(draftKey);
      const prevDraftProjectIdRef = useRef(draftProjectId);
      const pendingDraftKeyRef = useRef<string | null>(null);
      const pendingSendDraftTokenRef = useRef<number | null>(null);
      const currentDraftKeyRef = useRef<string>(draftKey);
      currentDraftKeyRef.current = draftKey;
      const deletedDraftChatsRef = useRef(deletedDraftChats);
      deletedDraftChatsRef.current = deletedDraftChats;
      const inputTextRef = useRef(inputText);
      inputTextRef.current = inputText;
      const stagedAttachmentsRef = useRef(stagedAttachments);
      stagedAttachmentsRef.current = stagedAttachments;
      const recoveryEventIdRef = useRef(draftsByChat.get(draftKey)?.recoveryEventId);
      const draftsByChatRef = useRef(draftsByChat);
      const failedStorageKeysRef = useRef(new Set<string>());
      const pendingUploadRef = useRef<PendingComposerUpload | null>(null);

      const saveDraft = useCallback((targetKey: string, draft?: ComposerDraft) => {
        const next = draft && hasComposerDraft(draft) ? { ...draft, projectId: targetKey === '__new__' ? draft.projectId : undefined } : undefined;
        const previouslyPresent = draftsByChatRef.current.has(targetKey) || failedStorageKeysRef.current.has(targetKey);
        if (next) draftsByChatRef.current.set(targetKey, next);
        else draftsByChatRef.current.delete(targetKey);
        if (!ownerId || (!next && !previouslyPresent)) return;
        if (writeComposerDraft(ownerId, targetKey, next)) failedStorageKeysRef.current.delete(targetKey);
        else failedStorageKeysRef.current.add(targetKey);
      }, [ownerId]);
      const detachNewUploadDraft = useCallback(() => {
        const operation = pendingUploadRef.current;
        if (!operation?.startsInNew || operation.adopted || operation.detachedDraft) return false;
        const draft = {
          text: inputTextRef.current,
          attachments: stagedAttachmentsRef.current,
          recoveryEventId: recoveryEventIdRef.current,
          projectId: prevDraftProjectIdRef.current ?? undefined,
        };
        operation.detachedDraft = draft;
        saveDraft('__new__');
        if (operation.targetId) saveDraft(operation.targetId, draft);
        return true;
      }, [saveDraft]);
      useLayoutEffect(() => {
        const warnIfUnsafe = (event: BeforeUnloadEvent) => {
          if (!failedStorageKeysRef.current.size && !sending && !uploading) return;
          event.preventDefault();
          event.returnValue = '';
        };
        window.addEventListener('beforeunload', warnIfUnsafe);
        return () => window.removeEventListener('beforeunload', warnIfUnsafe);
      }, [sending, uploading]);
      useLayoutEffect(() => {
        const prevKey = prevDraftKeyRef.current;
        if (prevKey === draftKey) return;
        prevDraftKeyRef.current = draftKey;
        setContextOpen(false);

        // When a brand-new draft chat is materialized on file upload, preserve current draft under the new ID
        if (prevKey === '__new__' && isDraftChat && !pendingUploadRef.current?.detachedDraft) {
          setExpandedEditorKey(previous => previous === prevKey ? draftKey : previous);
          if (pendingUploadRef.current?.targetId === draftKey) pendingUploadRef.current.adopted = true;
          if (pendingDraftKeyRef.current === prevKey) pendingDraftKeyRef.current = draftKey;
          saveDraft('__new__');
          if (inputTextRef.current || stagedAttachmentsRef.current.length > 0) {
            saveDraft(draftKey, {
              text: inputTextRef.current,
              attachments: stagedAttachmentsRef.current,
              recoveryEventId: recoveryEventIdRef.current,
            });
          } else {
            // A failed first send may have already returned the ID and saved
            // its draft before React adopts that new chat.
            const saved = draftsByChatRef.current.get(draftKey);
            if (saved) {
              recoveryEventIdRef.current = saved.recoveryEventId;
              inputTextRef.current = saved.text;
              stagedAttachmentsRef.current = saved.attachments;
              setInputText(saved.text);
              setStagedAttachments(saved.attachments);
            }
          }
          return;
        }

        // An independent chat owns a different draft, even if WebKit
        // did not deliver compositionend when the old input was left.
        setExpandedEditorKey(null);
        if (composingRef.current) updateComposition(false);
        if (prevKey === '__new__' && detachNewUploadDraft()) {
          // The upload still owns this composer even before its chat ID is allocated.
        } else if (!deletedDraftChats?.has(prevKey) && (inputTextRef.current || stagedAttachmentsRef.current.length > 0)) {
          saveDraft(prevKey, {
            text: inputTextRef.current,
            attachments: stagedAttachmentsRef.current,
            recoveryEventId: recoveryEventIdRef.current,
            projectId: prevDraftProjectIdRef.current ?? undefined,
          });
        } else {
          saveDraft(prevKey);
        }

        const restored = draftsByChatRef.current.get(draftKey) ?? { text: '', attachments: [] };
        recoveryEventIdRef.current = restored.recoveryEventId;
        inputTextRef.current = restored.text;
        stagedAttachmentsRef.current = restored.attachments;
        setInputText(restored.text);
        setStagedAttachments(restored.attachments);
        setUiNotice(null);
        setSlashDismissed(false);
        setBrowsingSkills(false);
      }, [draftKey, isDraftChat, deletedDraftChats, detachNewUploadDraft, saveDraft, updateComposition]);

      const lastDraftResetToken = useRef(draftResetToken);
      const currentDraftResetTokenRef = useRef(draftResetToken);
      currentDraftResetTokenRef.current = draftResetToken;
      useLayoutEffect(() => {
        if (draftResetToken === lastDraftResetToken.current) return;
        lastDraftResetToken.current = draftResetToken;
        if (draftKey !== '__new__') return;
        setExpandedEditorKey(null);
        if (composingRef.current) updateComposition(false);
        detachNewUploadDraft();
        saveDraft('__new__');
        recoveryEventIdRef.current = undefined;
        inputTextRef.current = '';
        stagedAttachmentsRef.current = [];
        setInputText('');
        setStagedAttachments([]);
        setUiNotice(null);
        setContextOpen(false);
        setSlashDismissed(false);
        setBrowsingSkills(false);
        textareaRef.current?.focus();
      }, [draftResetToken, draftKey, detachNewUploadDraft, saveDraft, updateComposition]);

      useEffect(() => {
        if (!externalDraftCommand) return;
        const prefix = `/${externalDraftCommand.slug} `;
        setInputText((prev) => {
          const trimmed = prev.trimStart();
          if (!trimmed || trimmed.startsWith('/')) {
            return prefix;
          }
          return `${prefix}${trimmed}`;
        });
        setSlashDismissed(false);
        window.setTimeout(() => textareaRef.current?.focus(), 30);
      }, [externalDraftCommand?.token, externalDraftCommand?.slug]);

      const hasDraft = inputText.trim().length > 0 || stagedAttachments.length > 0;
      useLayoutEffect(() => {
        const activeDraft = inputTextRef.current.length > 0 || stagedAttachmentsRef.current.length > 0;
        if (draftKey === '__new__') prevDraftProjectIdRef.current = draftProjectId;
        if (!activeDraft) recoveryEventIdRef.current = undefined;
        for (const key of draftsByChatRef.current.keys()) {
          if (deletedDraftChats?.has(key)) saveDraft(key);
        }
        if (deletedDraftChats?.has(draftKey)) {
          recoveryEventIdRef.current = undefined;
          if (inputTextRef.current) {
            inputTextRef.current = '';
            setInputText('');
          }
          if (stagedAttachmentsRef.current.length) {
            stagedAttachmentsRef.current = [];
            setStagedAttachments([]);
          }
        } else {
          saveDraft(draftKey, {
            text: inputTextRef.current,
            attachments: stagedAttachmentsRef.current,
            recoveryEventId: recoveryEventIdRef.current,
            projectId: draftProjectId ?? undefined,
          });
        }
        const offChatDraft = Array.from(draftsByChatRef.current).some(
          ([key, draft]) => key !== draftKey && (draft.text.trim().length > 0 || draft.attachments.length > 0)
        );
        onDraftChange?.(activeDraft || offChatDraft || sending || uploading);
      }, [draftKey, draftProjectId, inputText, stagedAttachments, sending, uploading, deletedDraftChats, onDraftChange, saveDraft]);

      const handleFilesSelected = useCallback(
        async (files: File[], onTarget?: (chatId: string) => void) => {
          if (files.length === 0) return false;
          if (pendingUploadRef.current) {
            setUiNotice('添付処理が完了してから追加してください。');
            return false;
          }
          const startKey = currentDraftKeyRef.current;
          const operation: PendingComposerUpload = { startsInNew: startKey === '__new__' };
          pendingUploadRef.current = operation;
          setUploading(true);
          setUiNotice(null);
          try {
            const { chatId, attachments: uploaded } = await onUploadFiles(files, (chatId) => {
              operation.targetId = chatId;
              onTarget?.(chatId);
              if (operation.detachedDraft && !deletedDraftChatsRef.current?.has(chatId)) {
                saveDraft(chatId, operation.detachedDraft);
              }
            });
            if (deletedDraftChatsRef.current?.has(chatId)) return false;
            if (currentDraftKeyRef.current === chatId) {
              setStagedAttachments((prev) => [...prev, ...uploaded]);
            } else {
              const saved = draftsByChatRef.current.get(chatId) ??
                (operation.startsInNew && !operation.adopted && !operation.detachedDraft ? draftsByChatRef.current.get(startKey) : undefined) ??
                { text: '', attachments: [] };
              // If creation and upload both finish before React adopts the new
              // chat, its attachment references are already keyed by real ID.
              if (operation.startsInNew && !operation.adopted && currentDraftKeyRef.current === startKey && !operation.detachedDraft) {
                setStagedAttachments((prev) => [...prev, ...uploaded]);
              } else {
                saveDraft(chatId, { ...saved, attachments: [...saved.attachments, ...uploaded] });
              }
            }
            return uploaded.length > 0;
          } catch (err) {
            if (operation.detachedDraft && !operation.targetId && hasComposerDraft(operation.detachedDraft)) {
              if (currentDraftKeyRef.current !== startKey && !draftsByChatRef.current.has(startKey)) {
                saveDraft(startKey, operation.detachedDraft);
              } else {
                onQueueRecoveredDraft?.(startKey, operation.detachedDraft);
              }
            }
            setUiNotice(err instanceof ApiError ? err.message : 'ファイル添付に失敗しました。');
            return false;
          } finally {
            pendingUploadRef.current = null;
            setUploading(false);
          }
        },
        [onUploadFiles, onQueueRecoveredDraft, saveDraft]
      );

      useImperativeHandle(
        ref,
        () => ({
          addFiles: (files: File[]) => {
            void handleFilesSelected(files);
          },
          appendPrompt: (expectedChatId, text) => {
            if (currentDraftKeyRef.current !== expectedChatId || deletedDraftChatsRef.current?.has(expectedChatId)) return;
            if (pendingDraftKeyRef.current || pendingUploadRef.current || composingRef.current) {
              setUiNotice('入力・送信・添付の処理が終わってから、もう一度お試しください。');
              return;
            }
            const previous = inputTextRef.current;
            const next = previous ? previous + '\n\n' + text : text;
            // The send endpoint accepts at most 100,000 UTF-16 units. Do not
            // truncate an existing draft or create a draft it cannot send.
            if (next.length > 100_000) {
              setUiNotice('下書きが10万文字を超えるため、本文を追加できませんでした。');
              return;
            }
            inputTextRef.current = next;
            setInputText(next);
            setComposerActionsKey(null);
            setContextOpen(false);
            setBrowsingSkills(false);
            setSlashDismissed(true);
            setUiNotice('本文を下書きに追加しました。まだ送信されていません。');
            // Keep the native keyboard under the user's control on iPhone.
            // On desktop the added text is immediately editable.
            if (hasDesktopComposerLayout()) textareaRef.current?.focus({ preventScroll: true });
          },
          showNotice: (msg: string) => {
            setUiNotice(msg);
          },
          focus: () => {
            textareaRef.current?.focus();
          },
        }),
        [handleFilesSelected]
      );

      const slashMatch = /^\/([a-zA-Z0-9_-]*)$/.exec(inputText.normalize('NFKC'));
      const slashQuery = slashMatch && !browsingSkills ? slashMatch[1].toLowerCase() : '';
      // The quick effort picker can keep the textarea focused; it owns Tab
      // until it closes, so the hidden slash palette must not accept a command.
      const slashOpen = !contextOpen && !pickerOpen && (browsingSkills || (Boolean(slashMatch) && !slashDismissed));

      const closeSlash = useCallback(() => {
        setBrowsingSkills(false);
        setSlashDismissed(true);
      }, []);

      // Toolbar/palette focus does not go through the textarea's slash handler.
      // Keep focus and Escape local; let Tab leave without rewriting the draft.
      const belongsToSlash = (target: EventTarget | null) =>
        target instanceof Node &&
        (slashPaletteRef.current?.contains(target) || slashTriggerRef.current?.contains(target));
      const handleSlashBlur = (event: React.FocusEvent) => {
        const target = event.relatedTarget;
        // A native modal makes the palette inert and owns focus temporarily.
        // Keep the original node mounted so native close can restore it.
        if (target instanceof Element && target.closest('dialog[open]')) return;
        if (slashOpen && target && !belongsToSlash(target)) closeSlash();
      };
      const canHandleSlashKey = (event: React.KeyboardEvent) =>
        !event.defaultPrevented && !composingRef.current &&
        !event.nativeEvent.isComposing && event.keyCode !== 229;
      const focusSlashOption = (list: HTMLDivElement, item: HTMLButtonElement) => {
        const top = item.offsetTop;
        list.scrollTop = Math.max(top + item.offsetHeight - list.clientHeight, Math.min(list.scrollTop, top));
        item.focus({ preventScroll: true });
      };
      const handleSlashSurfaceKeyDown = (event: React.KeyboardEvent) => {
        if (!slashOpen || !canHandleSlashKey(event)) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          closeSlash();
          slashTriggerRef.current?.focus({ preventScroll: true });
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const list = slashListRef.current;
        const choices = list ? Array.from(list.querySelectorAll<HTMLButtonElement>('[role="option"]:not(:disabled)')) : [];
        const index = choices.findIndex(choice => choice === event.target);
        if (list && index >= 0) {
          const count = choices.length;
          const next = event.key === 'ArrowDown' ? (index + 1) % count
            : event.key === 'ArrowUp' ? (index + count - 1) % count
            : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : -1;
          if (next < 0) return;
          event.preventDefault();
          focusSlashOption(list, choices[next]);
        } else if (event.target === slashTriggerRef.current &&
            (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          const item = event.key === 'ArrowDown' ? choices[0] : choices[choices.length - 1];
          const fallback = slashPaletteRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
          if (list && item) {
            event.preventDefault();
            focusSlashOption(list, item);
          } else if (fallback) {
            event.preventDefault();
            fallback.focus({ preventScroll: true });
          }
        }
      };

      const handleContextOpenChange = useCallback((open: boolean) => {
        if (open) closeSlash();
        setContextOpen(open);
      }, [closeSlash]);

      const filteredCommands = useMemo(() => {
        if (!slashOpen) return [];
        const list = [...availableCommands];
        if (!slashQuery) return list;
        return list
          .filter(
            (cmd) =>
              cmd.name.toLowerCase().includes(slashQuery) ||
              cmd.description.toLowerCase().includes(slashQuery)
          )
          .sort((a, b) => {
            const aStarts = a.name.toLowerCase().startsWith(slashQuery) ? 0 : 1;
            const bStarts = b.name.toLowerCase().startsWith(slashQuery) ? 0 : 1;
            if (aStarts !== bStarts) return aStarts - bStarts;
            return a.name.localeCompare(b.name);
          });
      }, [slashOpen, slashQuery, availableCommands]);

      useEffect(() => {
        setSlashActiveIdx(0);
      }, [slashQuery, slashOpen]);

      useEffect(() => {
        if (!slashOpen) return;
        const onPointerDown = (e: PointerEvent) => {
          if (composerInnerRef.current && !composerInnerRef.current.contains(e.target as Node)) {
            closeSlash();
          }
        };
        window.addEventListener('pointerdown', onPointerDown);
        return () => window.removeEventListener('pointerdown', onPointerDown);
      }, [closeSlash, slashOpen]);

      const acceptSlashCommand = (cmd: AvailableCommandItem) => {
        const token = `/${cmd.name} `;
        setInputText(slashMatch ? token : `${token}${inputText}`);
        setBrowsingSkills(false);
        setSlashDismissed(false);
        window.setTimeout(() => textareaRef.current?.focus(), 10);
      };

      const upload = pendingUploadRef.current;
      const uploadingHere = uploading && Boolean(upload && (
        upload.targetId === draftKey || (draftKey === '__new__' && upload.startsInNew && !upload.adopted && !upload.detachedDraft)
      ));
      const configBusy = sending || uploadingHere || isRunBusy;
      const canSend = !(sending || composing || uploadingHere || optionChangePending || (!inputText.trim() && stagedAttachments.length === 0));
      const sameStop = Boolean(activeRunId && stopNotice?.runId === activeRunId);
      const canStopRun = isRunBusy && Boolean(activeRunId);
      // Keep the visual hold on the submitting chat only. The existing
      // cross-chat request lock and acceptance/stop behavior do not change.
      const showPendingSend = sending && !canStopRun && pendingDraftKeyRef.current === draftKey &&
        (draftKey !== '__new__' || pendingSendDraftTokenRef.current === draftResetToken);
      const stopLocked = sameStop && stopNotice?.phase !== 'retry';
      const stopLabel = activeRunQueued ? '待機を取り消す' : '生成を停止';
      const stopDisplayedRun = () => {
        if (canStopRun && activeRunId && !stopLocked) void onCancelRun(activeRunId);
      };

      const showStopOnly = canStopRun && !hasDraft && !sending;
      const isFollowupSendMode = isRunBusy && (hasDraft || sending);
      const sendLabel = optionChangePending ? 'モデル・思考レベルを変更中'
        : isFollowupSendMode ? 'フォローアップとして送信' : '送信';

      const handleSubmit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (composingRef.current || !canSend) return;

        const input = textareaRef.current;
        if (input && stagedAttachments.length === 0) {
          capturePhoneSendOrigin(input, inputText, chatId ?? 'draft');
        }
        // Dismiss the soft keyboard and show the submitted message
        textareaRef.current?.blur();
        if (
          typeof document !== 'undefined' &&
          document.activeElement instanceof HTMLElement &&
          composerInnerRef.current?.contains(document.activeElement)
        ) {
          document.activeElement.blur();
        }
        const promptReading = onPromptSubmitting?.(!isRunBusy && !recoveryEventIdRef.current);

        const submitDraftKey = currentDraftKeyRef.current;
        const submitDraftResetToken = currentDraftResetTokenRef.current;
        const submitProjectId = submitDraftKey === '__new__' ? draftProjectId ?? undefined : undefined;
        pendingDraftKeyRef.current = submitDraftKey;
        pendingSendDraftTokenRef.current = submitDraftResetToken;
        const toSendAttachments = stagedAttachments;
        const savedInput = inputText;
        const recoveryEventId = recoveryEventIdRef.current;
        recoveryEventIdRef.current = undefined;
        saveDraft(submitDraftKey);
        inputTextRef.current = '';
        stagedAttachmentsRef.current = [];
        setSending(true);
        setUiNotice(null);
        setExpandedEditorKey(null);
        setInputText('');
        setStagedAttachments([]);
        setComposerActionsKey(null);
        setContextOpen(false);
        setBrowsingSkills(false);
        setSlashDismissed(false);

        try {
          await onSendPrompt(savedInput, toSendAttachments, undefined, recoveryEventId, (chatId) => {
            pendingDraftKeyRef.current = chatId;
            promptReading?.bindDestination(chatId);
          });
        } catch (err) {
          promptReading?.abandon();
          if (err instanceof SendOutcomeUnknownError) return;
          const currentKey = currentDraftKeyRef.current;
          const recovered: ComposerDraft = { text: savedInput, attachments: toSendAttachments, recoveryEventId, projectId: submitProjectId };
          const failedKey = pendingDraftKeyRef.current ?? submitDraftKey;
          if (deletedDraftChatsRef.current?.has(failedKey)) return;
          if (failedKey === '__new__' && (currentKey !== failedKey ||
            currentDraftResetTokenRef.current !== submitDraftResetToken)) {
            onQueueRecoveredDraft?.('__new__', { ...recovered, requiresManualRestore: true });
          } else if (currentKey === failedKey) {
            if (inputTextRef.current.trim() || stagedAttachmentsRef.current.length > 0) {
              onQueueRecoveredDraft?.(currentKey, recovered);
            } else {
              recoveryEventIdRef.current = recovered.recoveryEventId;
              setInputText(recovered.text);
              setStagedAttachments(recovered.attachments);
            }
            // Readiness has its own chat-scoped banner and retry action.
            if (!(err instanceof ApiError && isBuiltinReadinessCode(err.code))) {
              setUiNotice(err instanceof ApiError ? err.message : 'メッセージ送信に失敗しました。');
            }
          } else if (draftsByChatRef.current.has(failedKey)) {
            onQueueRecoveredDraft?.(failedKey, recovered);
          } else {
            saveDraft(failedKey, recovered);
          }
        } finally {
          pendingDraftKeyRef.current = null;
          pendingSendDraftTokenRef.current = null;
          setSending(false);
        }
      };

      const retryUnconfirmedPrompt = async (prompt: PendingPrompt) => {
        if (retryingPrompt || sending || uploadingHere) return;
        setRetryingPrompt(prompt.clientMessageId);
        try {
          // This is a distinct action, not submission of whatever the composer now holds.
          await onSendPrompt(prompt.text, prompt.attachments, prompt);
        } catch (err) {
          if (!(err instanceof SendOutcomeUnknownError)) {
            setUiNotice(err instanceof ApiError ? err.message : '送信結果を確認できませんでした。');
          }
        } finally {
          setRetryingPrompt(null);
        }
      };

      const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
        const pickerSearchShortcut = pickerOpen && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';
        // Leave IME defaults alone, but do not route this shortcut to the
        // app's history overlay while the quick picker covers the composer.
        if (pickerSearchShortcut) e.stopPropagation();
        if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;

        // Return must not edit or send the covered draft.
        if (pickerOpen && (e.key === 'Enter' || pickerSearchShortcut)) {
          e.preventDefault();
          return;
        }

        if (composerActionsOpen && e.key === 'Escape') {
          e.preventDefault();
          setComposerActionsKey(null);
          return;
        }
        if (slashOpen) {
          if (e.key === 'Escape') {
            e.preventDefault();
            closeSlash();
            return;
          }
          if (filteredCommands.length > 0) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              const count = filteredCommands.length;
              const nextIdx = ((slashActiveIdx % count) + step + count) % count;
              const list = slashListRef.current;
              const item = list?.children[nextIdx];
              if (list && item instanceof HTMLElement) {
                const top = item.offsetTop;
                const bottom = top + item.offsetHeight;
                list.scrollTop = Math.max(bottom - list.clientHeight, Math.min(list.scrollTop, top));
              }
              setSlashActiveIdx(nextIdx);
              return;
            }
            if ((e.key === 'Tab' || (e.key === 'Enter' && (slashMatch || browsingSkills))) && !e.shiftKey) {
              e.preventDefault();
              const chosen = filteredCommands[slashActiveIdx] ?? filteredCommands[0];
              if (chosen) acceptSlashCommand(chosen);
              return;
            }
          }
        }

        if (e.key === 'Escape' && expandedEditorKey === draftKey &&
            document.documentElement.dataset.deviceClass === 'mobile-touch') {
          e.preventDefault();
          setExpandedEditorKey(null);
          return;
        }
        if (e.key === 'Escape') {
          // An explicit key in the desktop composer may use the same native
          // stop command as its button. Do not intercept an overlay, a queued
          // or permission-blocked turn, or an Escape from another surface.
          if (!desktopLayout || !allowDesktopEscapeStop || !canStopRun || stopLocked || sending ||
              contextOpen || pickerOpen || expandedEditorKey === draftKey || e.defaultPrevented || e.repeat ||
              e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
              document.activeElement !== e.currentTarget || e.currentTarget.selectionStart !== e.currentTarget.selectionEnd) return;
          const covered = Array.from(document.querySelectorAll<HTMLElement>(
            'dialog[open], [role="dialog"], [role="menu"], .transcript-find',
          )).some(surface => surface.getClientRects().length > 0 && getComputedStyle(surface).visibility !== 'hidden');
          if (covered) return;
          e.preventDefault();
          e.stopPropagation();
          stopDisplayedRun();
          return;
        }
        if (e.key !== 'Enter') return;
        const isMobileTouch = document.documentElement.dataset.deviceClass === 'mobile-touch';
        if (isMobileTouch) return;
        if (!e.shiftKey) {
          e.preventDefault();
          void handleSubmit();
        }
      };

      const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
        const files = Array.from(e.clipboardData.files ?? []);
        if (files.length > 0) {
          e.preventDefault();
          void handleFilesSelected(files);
        }
      };

      const matchingRecoveredDrafts = recoveredDrafts.filter(
        (item) => (item.chatId || '__draft__') === draftKey
      );
      const nextRecoveredDraft = matchingRecoveredDrafts[0] ?? null;

      const recoveryNeedsConfirmation = Boolean(nextRecoveredDraft && (
        nextRecoveredDraft.requiresManualRestore ||
        (draftKey === '__new__' && (nextRecoveredDraft.projectId ?? null) !== (draftProjectId ?? null))
      ));
      const lastAutoRecoveredTokenRef = useRef<number>(0);
      const [failedAdoptionToken, setFailedAdoptionToken] = useState<number | null>(null);
      const adoptRecovery = useCallback((selected: RecoveredComposerDraft, previous: ComposerDraft) => {
        if (onSwapRecoveredDraft && !onSwapRecoveredDraft(selected.chatId, selected.token, previous)) {
          setFailedAdoptionToken(selected.token);
          setUiNotice('下書きを保存できないため、入れ替えませんでした。本文をコピーして保管してください。');
          return;
        }
        if (!onSwapRecoveredDraft) {
          if (hasComposerDraft(previous)) onQueueRecoveredDraft?.(selected.chatId, previous);
          onConsumeRecoveredDraft?.(selected.chatId, selected.token);
        }
        setFailedAdoptionToken(null);
        setUiNotice(null);
        lastAutoRecoveredTokenRef.current = selected.token;
        recoveryEventIdRef.current = selected.recoveryEventId;
        inputTextRef.current = selected.text;
        stagedAttachmentsRef.current = selected.attachments;
        setInputText(selected.text);
        setStagedAttachments(selected.attachments);
      }, [onSwapRecoveredDraft, onQueueRecoveredDraft, onConsumeRecoveredDraft]);

      useEffect(() => {
        if (sending || uploadingHere || !nextRecoveredDraft || recoveryNeedsConfirmation ||
            nextRecoveredDraft.token === failedAdoptionToken ||
            nextRecoveredDraft.token === lastAutoRecoveredTokenRef.current) return;
        if (inputTextRef.current.trim() || stagedAttachmentsRef.current.length > 0) return;
        adoptRecovery(nextRecoveredDraft, { text: '', attachments: [] });
      }, [nextRecoveredDraft, recoveryNeedsConfirmation, failedAdoptionToken, draftKey, hasDraft, sending, uploadingHere, adoptRecovery]);

      const heldRecoveredDraft =
        !sending && !uploadingHere && nextRecoveredDraft &&
        nextRecoveredDraft.token !== lastAutoRecoveredTokenRef.current &&
        (recoveryNeedsConfirmation || nextRecoveredDraft.token === failedAdoptionToken || hasDraft)
          ? nextRecoveredDraft
          : null;
      const heldRecoveredCount = heldRecoveredDraft ? matchingRecoveredDrafts.length : 0;

      const handleRestoreHeldRecoveredDraft = () => {
        if (!heldRecoveredDraft) return;
        adoptRecovery(heldRecoveredDraft, {
          text: inputTextRef.current,
          attachments: stagedAttachmentsRef.current,
          recoveryEventId: recoveryEventIdRef.current,
          projectId: draftKey === '__new__' ? draftProjectId ?? undefined : undefined,
        });
      };

      const handleDiscardHeldRecoveredDraft = () => {
        if (!heldRecoveredDraft) return;
        if (heldRecoveredDraft.recoveryEventId) onDiscardRecoveredDraft?.(heldRecoveredDraft.recoveryEventId);
        lastAutoRecoveredTokenRef.current = heldRecoveredDraft.token;
        onConsumeRecoveredDraft?.(heldRecoveredDraft.chatId, heldRecoveredDraft.token);
      };

      const handleDiscardActiveRecovery = () => {
        if (!recoveryEventIdRef.current) return;
        onDiscardRecoveredDraft?.(recoveryEventIdRef.current);
        recoveryEventIdRef.current = undefined;
        saveDraft(draftKey);
        setInputText('');
        setStagedAttachments([]);
      };

      useEffect(() => {
        setOpenPickerScope(previous => previous === pickerScope && pickerAvailable ? previous : null);
      }, [pickerScope, pickerAvailable]);
      const setPickerOpen = useCallback((next: boolean) => {
        // Keyboard activation does not run the outside-pointer dismiss handlers.
        if (next) {
          closeSlash();
          setContextOpen(false);
        }
        setOpenPickerScope(next ? pickerScope : null);
      }, [closeSlash, pickerScope]);
      const closedPickerError = pickerOpen ? null : optionChangeError;
      const activeNotice = uiNotice || actionError;
      const isErrorNotice = !uiNotice && Boolean(actionError);

      const desktopLayout = useSyncExternalStore(subscribeComposerLayout, hasDesktopComposerLayout, () => false);
      const tallThreadEditing = desktopLayout && hasLoadedThreadHistory;
      const inputId = useId();
      const composerHelpId = useId();
      const contextMeasured = Boolean(contextUsage && contextUsage.size > 0);
      const returnFromContextEscape = useCallback(() => {
        // A pointer can open this read-only overlay without leaving the draft.
        // Restore the toolbar only when the editor was not already focused.
        if (!contextMeasured && document.activeElement !== textareaRef.current) {
          slashTriggerRef.current?.focus({ preventScroll: true });
        }
      }, [contextMeasured]);
      const composerActionsOpen = composerActionsKey === draftKey && !slashOpen && !contextOpen && !pickerOpen;
      useEffect(() => { setComposerActionsKey(null); }, [draftKey]);
      useEffect(() => {
        if (!composerActionsOpen) return;
        const dismiss = (event: PointerEvent) => {
          if (event.target instanceof Node && !slashTriggerRef.current?.contains(event.target) &&
            !composerActionsPanelRef.current?.contains(event.target)) setComposerActionsKey(null);
        };
        document.addEventListener('pointerdown', dismiss, true);
        return () => document.removeEventListener('pointerdown', dismiss, true);
      }, [composerActionsOpen]);
      const [desktopGeometry, setDesktopGeometry] = useState({ wrap: false, canExpand: false, expansionFits: false });
      const composerOverlayOpen = slashOpen || contextOpen || pickerOpen;
      const mobileMediaPicker = !desktopLayout && document.documentElement.dataset.deviceClass === 'mobile-touch';
      // A system picker can outlive the draft that opened it (history
      // navigation, cross-tab deletion, a project switch, or a new draft).
      const attachmentScope = useMemo(() => ({ ownerId, draftKey, draftProjectId, draftResetToken }),
        [ownerId, draftKey, draftProjectId, draftResetToken]);
      const liveAttachmentScope = useRef(attachmentScope);
      useLayoutEffect(() => { liveAttachmentScope.current = attachmentScope; }, [attachmentScope]);
      const [voiceScope, setVoiceScope] = useState<typeof attachmentScope>();
      const voiceUploadTarget = useRef<{ scope: typeof attachmentScope; chatId: string } | undefined>(undefined);
      const adoptedVoiceDraft = Boolean(voiceScope && isDraftChat && voiceScope.draftKey === '__new__' &&
        voiceUploadTarget.current?.scope === voiceScope && voiceUploadTarget.current.chatId === draftKey &&
        voiceScope.ownerId === ownerId && voiceScope.draftResetToken === draftResetToken);
      const voiceIsCurrent = Boolean(voiceScope && !deletedDraftChats?.has(draftKey) &&
        (voiceScope === attachmentScope || adoptedVoiceDraft));
      useLayoutEffect(() => {
        if (!voiceScope) return;
        if (!voiceIsCurrent) setVoiceScope(undefined);
        else if (adoptedVoiceDraft) {
          // Existing first-file flow creates an ID for this very draft. Keep
          // the recording available if the upload fails after that adoption.
          voiceUploadTarget.current = undefined;
          setVoiceScope(attachmentScope);
        }
      }, [voiceScope, voiceIsCurrent, adoptedVoiceDraft, attachmentScope]);
      const attachmentPickers = useRef(new WeakMap<HTMLInputElement, typeof attachmentScope>());
      const openNativeAttachmentPicker = (input: HTMLInputElement | null) => {
        if (!input) return;
        attachmentPickers.current.set(input, attachmentScope);
        setComposerActionsKey(null);
        if (document.activeElement !== textareaRef.current) slashTriggerRef.current?.focus({ preventScroll: true });
        input.click();
      };
      const onNativeAttachmentSelect = (event: React.ChangeEvent<HTMLInputElement>) => {
        const input = event.currentTarget;
        const original = attachmentPickers.current.get(input);
        attachmentPickers.current.delete(input);
        const files = Array.from(input.files ?? []);
        input.value = '';
        if (!files.length) return;
        if ((original && original !== attachmentScope) || (!original && input !== fileInputRef.current) ||
            deletedDraftChatsRef.current?.has(draftKey)) {
          setUiNotice('添付先が変わったため、ファイルを追加しませんでした。添付先を確認し、もう一度選択してください。');
          return;
        }
        void handleFilesSelected(files);
      };
      // These desktop overlays are already outside the row's normal layout.
      // A short draft need not move when one opens.
      const forceStackedComposer = stagedAttachments.length > 0;
      const [phoneRoom, setPhoneRoom] = useState(false);
      const phoneAllowsEditor = mobileMediaPicker && !forceStackedComposer && !composerOverlayOpen;
      const phoneCandidate = useMemo(() => phoneAllowsEditor && isLongMobileDraft(inputText),
        [phoneAllowsEditor, inputText]);
      const phoneCanExpand = phoneCandidate && phoneRoom;
      const editorExpanded = (desktopLayout ? desktopGeometry.expansionFits : phoneAllowsEditor) &&
        expandedEditorKey === draftKey;
      const [phoneTextFocused, setPhoneTextFocused] = useState(false);
      // A hardware keyboard may focus the editor without shrinking VisualViewport.
      // Switch the same editor to its typing layout, not a second textarea.
      const phoneThreadTyping = mobileMediaPicker && Boolean(chatId) && !isDraftChat && !uploadingHere && phoneTextFocused;
      const composerDensity = (desktopLayout
        ? forceStackedComposer || desktopGeometry.wrap || editorExpanded
        : hasDraft || composerOverlayOpen || phoneThreadTyping) ? 'expanded' : 'compact';

      useLayoutEffect(() => {
        setPhoneTextFocused(mobileMediaPicker && !uploadingHere && document.activeElement === textareaRef.current);
      }, [mobileMediaPicker, uploadingHere]);
      useLayoutEffect(() => setExpandedEditorKey(null), [desktopLayout]);
      useLayoutEffect(() => {
        if (!desktopLayout && !phoneAllowsEditor) setExpandedEditorKey(null);
      }, [desktopLayout, phoneAllowsEditor]);

      useLayoutEffect(() => {
        const el = textareaRef.current;
        const form = el?.form;
        if (!el || !form) return;
        const viewport = window.visualViewport;
        const trailing = form.querySelector<HTMLElement>('.composer-toolbar-right');
        const dock = form.closest<HTMLElement>('.composer-dock');
        const toolbar = form.querySelector<HTMLElement>('.composer-toolbar');
        const chatView = form.closest<HTMLElement>('.chat-view');
        const resizeTextarea = () => {
          const viewportHeight = viewport?.height ?? window.innerHeight;
          if (!desktopLayout) {
            const normalHeight = Math.min(180, Math.max(68, Math.floor(viewportHeight * 0.22)));
            // Expanded phone layout uses flex in the current visual viewport.
            // No portal or replacement textarea; keep native composition and selection.
            setPhoneRoom(viewportHeight >= 230);
            if (editorExpanded) {
              el.style.height = '';
            } else {
              el.style.height = 'auto';
              el.style.height = `${Math.min(el.scrollHeight, normalHeight)}px`;
            }
            return;
          }
          const { wrap, contentHeight } = measureDesktopDraft(el, form, forceStackedComposer);
          const normalHeight = Math.min(192, Math.max(48, Math.floor(viewportHeight - 230)));
          const welcome = chatView?.dataset.desktopSurface === 'home'
            ? chatView.querySelector<HTMLElement>('.welcome-empty') : null;
          // Reserve the full idle title, its surrounding padding and the
          // bottom spacing of the empty screen. Never tuck it behind chrome.
          const reserved = welcome ? Math.max(48, welcome.offsetHeight + 34 + Math.min(42, viewportHeight * .05)) : 48;
          const availableHeight = chatView && dock ? chatView.clientHeight - dock.offsetHeight + el.offsetHeight - reserved
            : viewportHeight - 140;
          // Explicit expansion in an existing chat can use more of a tall
          // window. Keep the home composition, short windows, and the
          // measured minimum reader strip unchanged.
          const threadGrowth = tallThreadEditing ? Math.max(0, viewportHeight - 560) / 4 : 0;
          const expandedHeight = Math.floor(Math.min(viewportHeight * .685 + threadGrowth, availableHeight));
          const expansionFits = expandedHeight >= normalHeight + 48;
          const canExpand = expansionFits && contentHeight >= normalHeight - 8;
          setDesktopGeometry(previous =>
            previous.wrap === wrap && previous.canExpand === canExpand && previous.expansionFits === expansionFits
              ? previous : { wrap, canExpand, expansionFits });
          const expanded = editorExpanded && expansionFits;
          el.style.height = `${expanded ? expandedHeight : Math.min(contentHeight, normalHeight)}px`;
          if (expanded && dock && toolbar) {
            // Keep the in-composer overlays above the existing controls,
            // even when the full expanded editor is close to the header.
            const inset = Math.ceil(dock.getBoundingClientRect().bottom - toolbar.getBoundingClientRect().top + 8);
            dock.style.setProperty('--desktop-editor-popover-bottom', `${inset}px`);
          } else {
            dock?.style.removeProperty('--desktop-editor-popover-bottom');
          }
        };
        resizeTextarea();
        // Sidebar/control widths and attachment/notice heights can change
        // the typing lane without a window resize.
        let frame: number | undefined;
        const seenSizes = new WeakMap<Element, string>();
        const sizeObserver = (desktopLayout || phoneCandidate) && typeof ResizeObserver !== 'undefined'
          ? new ResizeObserver(entries => {
            let changed = false;
            for (const entry of entries) {
              const size = entry.target === dock ? String(entry.contentRect.height) : String(entry.contentRect.width);
              if (seenSizes.get(entry.target) === size) continue;
              seenSizes.set(entry.target, size);
              changed = true;
            }
            if (!changed || frame !== undefined) return;
            frame = requestAnimationFrame(() => {
              frame = undefined;
              resizeTextarea();
            });
          })
          : null;
        sizeObserver?.observe(form, { box: 'border-box' });
        if (trailing) sizeObserver?.observe(trailing);
        if (dock) sizeObserver?.observe(dock);
        window.addEventListener('resize', resizeTextarea);
        viewport?.addEventListener('resize', resizeTextarea);
        return () => {
          sizeObserver?.disconnect();
          if (frame !== undefined) cancelAnimationFrame(frame);
          window.removeEventListener('resize', resizeTextarea);
          viewport?.removeEventListener('resize', resizeTextarea);
        };
      }, [inputText, desktopLayout, composerDensity, forceStackedComposer, editorExpanded, tallThreadEditing, phoneCandidate, phoneCanExpand]);

      useLayoutEffect(() => {
        if (!desktopLayout || !slashOpen || !browsingSkills || editorExpanded) return;
        const palette = slashPaletteRef.current;
        const dock = palette?.closest<HTMLElement>('.composer-dock');
        const view = dock?.closest<HTMLElement>('.chat-view');
        if (!palette || !dock || !view || view.dataset.desktopSurface !== 'home') return;
        const viewport = window.visualViewport;
        const fit = () => {
          // The above-dock palette ends 2px before the dock. Measure the
          // actual centered dock rather than budgeting the whole window.
          const available = Math.max(0, Math.floor(dock.getBoundingClientRect().top - (viewport?.offsetTop ?? 0) - 12));
          const size = `${available}px`;
          if (palette.style.getPropertyValue('--desktop-home-skills-height') === size) return;
          palette.style.setProperty('--desktop-home-skills-height', size);
          const list = slashListRef.current;
          const focused = document.activeElement;
          if (list && focused instanceof HTMLElement && list.contains(focused)) {
            const top = focused.offsetTop;
            list.scrollTop = Math.max(top + focused.offsetHeight - list.clientHeight, Math.min(list.scrollTop, top));
          }
        };
        fit();
        const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
        observer?.observe(dock, { box: 'border-box' });
        observer?.observe(view, { box: 'border-box' });
        window.addEventListener('resize', fit);
        viewport?.addEventListener('resize', fit);
        viewport?.addEventListener('scroll', fit);
        return () => {
          observer?.disconnect();
          window.removeEventListener('resize', fit);
          viewport?.removeEventListener('resize', fit);
          viewport?.removeEventListener('scroll', fit);
          palette.style.removeProperty('--desktop-home-skills-height');
        };
      }, [desktopLayout, slashOpen, browsingSkills, editorExpanded, draftKey]);

      return (
        <div className="composer-dock" data-phone-full-editor={!desktopLayout && editorExpanded || undefined}>
          {jumpToLatest && (desktopLayout || !editorExpanded) && <ReturnToLatestButton onClick={jumpToLatest} />}
          <div className="composer-inner" ref={composerInnerRef}>
            {stopNotice && (
              <div className="composer-notice composer-stop-state" role="status" data-stop-phase={stopNotice.phase}>
                <span>{stopNotice.wasQueued && stopNotice.phase === 'cancelled' ? '待機を取り消しました' : STOP_FEEDBACK[stopNotice.phase]}</span>
                {onCheckStopStatus && (stopNotice.phase === 'waiting' || stopNotice.phase === 'unknown') && (
                  <button type="button" className="chip-btn" onClick={() => onCheckStopStatus(stopNotice.runId)}>状態を確認</button>
                )}
              </div>
            )}
            {pendingPrompts?.map((prompt) => (
              <div key={prompt.clientMessageId} className="composer-notice" role="status"
                data-unconfirmed-prompt={prompt.clientMessageId}>
                {prompt.chatUnavailable ? (
                  <div style={{ width: '100%' }}>
                    <p>元のチャットが見つからないため、同じ依頼は再試行できません。</p>
                    {prompt.text && (
                      <textarea readOnly value={prompt.text} aria-label="再試行できない依頼の本文"
                        style={{ display: 'block', width: '100%', marginBottom: 6 }} />
                    )}
                    {prompt.attachments.length > 0 && (
                      <p>添付ファイル（復元できません）: {prompt.attachments.map((file) => file.filename).join('、')}</p>
                    )}
                    {prompt.text && (
                      <button type="button" className="btn btn-secondary btn-sm" onClick={async () => {
                        setUiNotice(await copyTextToClipboard(prompt.text) ? '依頼の本文をコピーしました。' : '本文を選択してコピーしてください。');
                      }}>本文をコピー</button>
                    )}
                    <button type="button" className="btn btn-secondary btn-sm"
                      onClick={() => onDismissUnavailablePrompt?.(prompt.clientMessageId)}>この依頼を破棄</button>
                  </div>
                ) : prompt.chatId === chatId ? (
                  <>
                    <span>
                      送信結果を確認できません。同じ依頼として再試行できます。
                      {prompt.text && ` 「${prompt.text.slice(0, 80)}」`}
                      {prompt.attachments.map((file) => ` [${file.filename}]`).join('')}
                      {prompt.retryFailureMessage && <strong style={{ display: 'block' }}>前回の再試行: {prompt.retryFailureMessage}</strong>}
                    </span>
                    <button type="button" className="btn btn-secondary btn-sm"
                      disabled={sending || uploadingHere || retryingPrompt !== null}
                      onClick={() => void retryUnconfirmedPrompt(prompt)}>
                      {retryingPrompt === prompt.clientMessageId ? '送信結果を確認中…' : '同じ依頼を再試行'}
                    </button>
                  </>
                ) : (
                  <button type="button" className="btn btn-secondary btn-sm"
                    onClick={() => onOpenPendingPromptChat?.(prompt.chatId)}>
                    送信結果を確認できないチャットを開く
                  </button>
                )}
              </div>
            ))}
            {hasDraft && recoveryEventIdRef.current && (
              <div className="composer-notice" data-active-recovered-draft="true">
                <span>未送信の依頼を復元しました。</span>
                <button type="button" className="btn btn-ghost btn-sm"
                  disabled={sending || uploading}
                  onClick={handleDiscardActiveRecovery}>
                  復元した依頼を破棄
                </button>
              </div>
            )}
            {heldRecoveredDraft && (
              <div
                className="composer-notice"
                role="status"
                data-held-recovered-draft="true"
                style={{ flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}
              >
                <span style={{ flex: '1 1 220px', minWidth: 0 }}>
                  送信できなかった前回の依頼（本文・添付ファイル）を別途保持しています
                  {heldRecoveredCount > 1 ? `（全 ${heldRecoveredCount} 件）` : ''}
                  。編集中の下書きとは自動合成していません。
                </span>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ whiteSpace: 'nowrap' }}
                    onClick={handleRestoreHeldRecoveredDraft}
                  >
                    前回の依頼を復元
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ whiteSpace: 'nowrap' }}
                    onClick={handleDiscardHeldRecoveredDraft}
                  >
                    破棄
                  </button>
                </div>
              </div>
            )}
            {builtinReadinessError && (
              <div className="composer-notice is-error" role="alert"
                data-builtin-readiness-error={builtinReadinessError.code}
                style={{ flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <span style={{ flex: '1 1 220px', minWidth: 0 }}>
                  {builtinReadinessError.message}
                </span>
                {onRetryBuiltinReadiness && (
                  <button type="button" className="btn btn-secondary btn-sm"
                    disabled={sessionRecoveryBusy || sending || uploading}
                    onClick={() => void onRetryBuiltinReadiness()}>
                    準備を再試行
                  </button>
                )}
              </div>
            )}
            {!builtinReadinessError && sessionRestoreError && (
              <div
                className="composer-notice is-error"
                role="alert"
                data-session-restore-error="true"
                style={{ flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}
              >
                <span style={{ flex: '1 1 220px', minWidth: 0 }}>
                  {sessionRestoreError.message}
                  {sessionRestoreError.sessionId ? `（セッションID: ${sessionRestoreError.sessionId}）` : ''}
                </span>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', flexShrink: 0 }}>
                  {onRetrySessionRestore && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={sessionRecoveryBusy}
                      onClick={() => void onRetrySessionRestore()}
                    >
                      復元を再試行
                    </button>
                  )}
                  {onResetChatSession && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={sessionRecoveryBusy}
                      onClick={() => void onResetChatSession()}
                    >
                      新しい会話に切り替え
                    </button>
                  )}
                </div>
              </div>
            )}
            <div role={isErrorNotice ? 'alert' : 'status'}>
              {activeNotice && activeNotice !== builtinReadinessError?.message && (
                <div className={`composer-notice ${isErrorNotice ? 'is-error' : ''}`}>
                  <span>{activeNotice}</span>
                  <button
                    type="button"
                    className="icon-btn-sm"
                    aria-label="通知を閉じる"
                    onClick={() => {
                      if (uiNotice) setUiNotice(null);
                      else onDismissActionError?.();
                    }}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
              )}
            </div>

            {closedPickerError && (
              <div className="composer-notice is-error" role="alert">
                <span>{closedPickerError}</span>
                <button
                  type="button"
                  className="icon-btn-sm"
                  aria-label="モデル・思考レベルの通知を閉じる"
                  onClick={onDismissOptionChangeError}
                >
                  <CloseIcon size={14} />
                </button>
              </div>
            )}

            {slashOpen && (
              <div className="slash-palette" id="composer-skills-menu" ref={slashPaletteRef}
                data-skills-entry={browsingSkills ? 'actions' : undefined}
                onKeyDown={handleSlashSurfaceKeyDown} onBlur={handleSlashBlur}>
                <div className="slash-palette-head">
                  <span className="row-actions">
                    <SparklesIcon size={13} />
                    <span>スキル / コマンド</span>
                  </span>
                  {onOpenSkills && (
                    <button
                      type="button"
                      className="chip-btn"
                      onClick={() => {
                        closeSlash();
                        onOpenSkills();
                      }}
                    >
                      スキル管理
                    </button>
                  )}
                </div>
                {filteredCommands.length === 0 ? (
                  <div className="slash-palette-empty">
                    <span>
                      {availableCommands.length === 0
                        ? '登録されたスキル・コマンドはまだありません'
                        : '一致するコマンドが見つかりません'}
                    </span>
                    {onOpenSkills && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => {
                          closeSlash();
                          onOpenSkills();
                        }}
                      >
                        スキルを作成・有効化
                      </button>
                    )}
                  </div>
                ) : (
                  <div
                    ref={slashListRef}
                    className="slash-palette-list"
                    role="listbox"
                    aria-label="スキル・スラッシュコマンド候補"
                  >
                    {filteredCommands.map((cmd, idx) => (
                      <button
                        key={`${cmd.name}-${cmd.scope ?? cmd.source ?? 'cmd'}`}
                        type="button"
                        role="option"
                        aria-selected={idx === slashActiveIdx}
                        className={`slash-palette-item ${idx === slashActiveIdx ? 'active' : ''}`}
                        onMouseEnter={() => setSlashActiveIdx(idx)}
                        onFocus={() => setSlashActiveIdx(idx)}
                        onClick={() => acceptSlashCommand(cmd)}
                      >
                        <div className="slash-item-top">
                          <span className="slash-item-name">/{cmd.name}</span>
                          <span className="slash-item-badge">
                            {cmd.scope === 'global'
                              ? 'グローバル'
                              : cmd.scope === 'project'
                                ? 'プロジェクト'
                                : cmd.scope === 'workspace'
                                  ? 'このチャット'
                                  : 'ACP'}
                          </span>
                        </div>
                        {cmd.description && (
                          <div className="slash-item-desc">{cmd.description}</div>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {voiceScope && voiceIsCurrent && (
              <VoiceAttachment onClose={() => setVoiceScope(undefined)} onAttach={file => {
                const scope = liveAttachmentScope.current;
                if (scope !== attachmentScope || deletedDraftChatsRef.current?.has(scope.draftKey) ||
                    pendingDraftKeyRef.current || pendingUploadRef.current || composingRef.current) return Promise.resolve(false);
                return handleFilesSelected([file], targetId => { voiceUploadTarget.current = { scope: voiceScope, chatId: targetId }; });
              }} />
            )}
            {mobileMediaPicker && (
              <>
                <input ref={cameraInputRef} type="file" accept="image/*" capture="environment"
                  hidden onChange={onNativeAttachmentSelect} />
                <input ref={photoInputRef} type="file" accept="image/*,video/*" multiple
                  hidden onChange={onNativeAttachmentSelect} />
              </>
            )}
            <form onSubmit={handleSubmit} className="composer-box" data-composer-density={composerDensity}
              data-composer-has-text={inputText.length > 0 || undefined}
              data-desktop-editor-expanded={(desktopLayout && editorExpanded) || undefined}
              data-phone-editor={!desktopLayout && (phoneCanExpand || editorExpanded) ? (editorExpanded ? 'expanded' : 'ready') : undefined}>
              <input ref={fileInputRef} type="file" multiple hidden onChange={onNativeAttachmentSelect} />
              <DraftAttachmentTray attachments={stagedAttachments}
                onRemove={id => setStagedAttachments(prev => prev.filter(attachment => attachment.artifactId !== id))} />

              <textarea
                ref={textareaRef}
                id={inputId}
                aria-label="メッセージ"
                aria-describedby={hasDraft || desktopLayout ? composerHelpId : undefined}
                rows={1}
                value={inputText}
                onFocus={() => { if (mobileMediaPicker) setPhoneTextFocused(true); }}
                onBlur={() => { if (mobileMediaPicker) setPhoneTextFocused(false); }}
                onChange={(e) => {
                  setInputText(e.target.value);
                  setComposerActionsKey(null);
                  setBrowsingSkills(false);
                  setContextOpen(false);
                  setSlashDismissed(false);
                }}
                onCompositionStart={() => updateComposition(true)}
                onCompositionEnd={() => updateComposition(false)}
                onKeyDown={handleKeyDown}
                onPaste={handlePaste}
                placeholder={
                  uploadingHere
                    ? 'ファイルをアップロード中...'
                    : isRunBusy
                      ? '続けて入力'
                      : document.documentElement.dataset.deviceClass === 'mobile-touch'
                        ? 'メッセージ'
                        : 'メッセージを入力'
                }
                disabled={uploadingHere}
              />

              <div className="composer-toolbar">
                <div className="composer-toolbar-left chat-shell-composer-actions"
                  onBlur={event => {
                    const target = event.relatedTarget;
                    // Native search temporarily owns focus; keep its underlying
                    // opener mounted so closing can return actual keyboard control.
                    if (!composerActionsOpen || !(target instanceof Element) || target.closest('dialog[open]')) return;
                    if (!event.currentTarget.contains(target)) setComposerActionsKey(null);
                  }}
                  onKeyDown={event => {
                    if (composerActionsOpen && event.key === 'Escape' && canHandleSlashKey(event)) {
                      event.preventDefault();
                      event.stopPropagation();
                      setComposerActionsKey(null);
                      slashTriggerRef.current?.focus({ preventScroll: true });
                    }
                  }}>
                  <DesktopComposerHint label="添付とスキル" home={!chatId}
                    blocked={!desktopLayout || composerActionsOpen || slashOpen || (contextOpen && !contextMeasured) || pickerOpen}>
                  <button type="button" ref={slashTriggerRef} className={`composer-icon-btn${composerActionsOpen || slashOpen || contextOpen && !contextMeasured ? ' active' : ''}`}
                    aria-label="添付とスキル"
                    aria-expanded={composerActionsOpen || slashOpen || contextOpen && !contextMeasured}
                    aria-controls={composerActionsOpen ? composerActionsId : slashOpen ? 'composer-skills-menu' : undefined}
                    onKeyDown={handleSlashSurfaceKeyDown} onBlur={handleSlashBlur}
                    onPointerDown={event => {
                      if (document.activeElement === textareaRef.current) event.preventDefault();
                    }}
                    onClick={() => {
                      if (slashOpen) closeSlash();
                      if (contextOpen) setContextOpen(false);
                      if (pickerOpen) setPickerOpen(false);
                      setComposerActionsKey(composerActionsOpen || slashOpen || contextOpen && !contextMeasured ? null : draftKey);
                    }}>
                    <PlusIcon size={19} />
                  </button>
                  </DesktopComposerHint>
                  {(composerActionsOpen || desktopLayout) && (
                    <div id={composerActionsId} ref={composerActionsPanelRef} className="chat-shell-composer-action-list"
                      role="group" aria-label="添付とスキル"
                      data-composer-actions-state={desktopLayout ? (composerActionsOpen ? 'open' : 'closed') : undefined}
                      inert={desktopLayout && !composerActionsOpen ? true : undefined}
                      aria-hidden={desktopLayout && !composerActionsOpen ? true : undefined}
                      onPointerDown={event => {
                        // Pointer activation keeps a currently focused draft,
                        // but keyboard activation still focuses the actual row.
                        if (document.activeElement === textareaRef.current) event.preventDefault();
                      }}>
                      {mobileMediaPicker && <>
                        <button className="composer-media-picker-action" type="button" disabled={uploading}
                          onClick={() => openNativeAttachmentPicker(cameraInputRef.current)}>
                          <span className="chat-shell-action-well" aria-hidden="true">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M5 7h3l2-2h4l2 2h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
                              <circle cx="12" cy="13" r="3.3" />
                            </svg>
                          </span>
                          カメラ
                        </button>
                        <button className="composer-media-picker-action" type="button" disabled={uploading}
                          onClick={() => openNativeAttachmentPicker(photoInputRef.current)}>
                          <span className="chat-shell-action-well" aria-hidden="true">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                              strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                              <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
                              <circle cx="9" cy="9.5" r="1.3" />
                              <path d="m4 17 4-3.5 3 2.5 5-5 4.5 4.5" />
                            </svg>
                          </span>
                          写真とビデオ
                        </button>
                      </>}
                      <button type="button" disabled={uploading} aria-label="ファイルを添付"
                        title="複数ファイル、画像ペースト・ドロップに対応"
                        onClick={() => openNativeAttachmentPicker(fileInputRef.current)}>
                        <FileIcon size={17} className="chat-shell-action-base-icon" />
                        <span className="chat-shell-action-well" aria-hidden="true"><PaperclipIcon size={18} /></span>
                        ファイルを添付
                      </button>
                      {supportsVoiceAttachment() && <button type="button" disabled={uploading || sending}
                        aria-label="録音を添付" aria-haspopup="dialog" onClick={() => {
                          if (deletedDraftChatsRef.current?.has(draftKey) || pendingDraftKeyRef.current || pendingUploadRef.current) return;
                          textareaRef.current?.blur();
                          slashTriggerRef.current?.focus({ preventScroll: true });
                          setComposerActionsKey(null);
                          voiceUploadTarget.current = undefined;
                          setVoiceScope(attachmentScope);
                        }}>
                        <span className="chat-shell-action-well" aria-hidden="true">
                          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                            <rect x="9" y="2" width="6" height="13" rx="3"/>
                            <path d="M5 10a7 7 0 0 0 14 0M12 17v4m-3 0h6"/>
                          </svg>
                        </span>
                        録音を添付
                      </button>}
                      <button type="button" aria-label="スキル・コマンド一覧"
                        onClick={() => {
                          setComposerActionsKey(null);
                          if (document.activeElement !== textareaRef.current) slashTriggerRef.current?.focus({ preventScroll: true });
                          setBrowsingSkills(true);
                        }}>
                        <SlashIcon size={16} className="chat-shell-action-base-icon" />
                        <span className="chat-shell-action-well" aria-hidden="true"><SparklesIcon size={18} /></span>
                        スキル・コマンド一覧
                      </button>
                      {!contextMeasured && <button type="button" aria-label="コンテキスト利用量（未計測）" onClick={() => {
                        setComposerActionsKey(null);
                        if (document.activeElement !== textareaRef.current) slashTriggerRef.current?.focus({ preventScroll: true });
                        handleContextOpenChange(true);
                      }}>
                        <span className="chat-shell-action-well" aria-hidden="true"><GaugeIcon size={18} /></span>
                        <span className="chat-shell-action-label">コンテキスト利用量 <small>未計測</small></span>
                      </button>}
                    </div>
                  )}
                </div>

                <div className="composer-toolbar-right">
                  {(desktopLayout ? desktopGeometry.canExpand || editorExpanded : phoneCanExpand || editorExpanded) && (
                    <button
                      type="button"
                      className="composer-icon-btn composer-editor-size"
                      aria-label={editorExpanded ? '入力欄を縮小' : '入力欄を拡大'}
                      title={editorExpanded ? '入力欄を縮小' : '入力欄を拡大'}
                      aria-controls={inputId}
                      aria-expanded={editorExpanded}
                      onPointerDown={event => {
                        if (document.activeElement === textareaRef.current) event.preventDefault();
                      }}
                      onClick={() => {
                        setExpandedEditorKey(editorExpanded ? null : draftKey);
                        textareaRef.current?.focus({ preventScroll: true });
                      }}
                    >
                      <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24"
                        fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                        <path d={editorExpanded
                          ? 'M4 4l6 6m0-5v5H5m15 10l-6-6m0 5v-5h5'
                          : 'M10 10L4 4m0 5V4h5m5 10l6 6m0-5v5h-5'} />
                      </svg>
                    </button>
                  )}
                  {showPicker && (
                    <EffortBar
                      key={pickerScope}
                      options={effortOptions}
                      value={currentEffortValue}
                      modelOptions={modelOptions}
                      selectedModelId={currentModelValue}
                      optionsModelId={optionsModelId}
                      modelIsSavedOnly={modelIsSavedOnly}
                      effortIsSavedOnly={effortIsSavedOnly}
                      disabled={configBusy}
                      scopeLabel={chatId ? undefined : '新規チャットの既定'}
                      open={pickerOpen}
                      composerRef={textareaRef}
                      composerComposingRef={composingRef}
                      onOpenChange={setPickerOpen}
                      changeError={optionChangeError}
                      onChange={onChangeEffort}
                      onChangeModel={onChangeModel}
                    />
                  )}

                  {(contextMeasured || contextOpen) && (
                    <ContextUsageControl contextUsage={contextUsage} open={contextOpen} showTrigger={contextMeasured}
                      onOpenChange={handleContextOpenChange} onCloseByEscape={returnFromContextEscape} />
                  )}

                  {canStopRun && activeRunId && (
                    <div className="haptic-btn-shell">
                      <button
                        type="button"
                        className="stop-btn"
                        onClick={stopDisplayedRun}
                        disabled={stopLocked}
                        title={desktopLayout && allowDesktopEscapeStop ? stopLabel + '（入力欄でEsc）' : stopLabel}
                        aria-label={stopLabel}
                        aria-keyshortcuts={desktopLayout && allowDesktopEscapeStop && !stopLocked ? 'Escape' : undefined}
                      >
                        <StopIcon size={14} />
                      </button>
                    </div>
                  )}

                  {!showStopOnly && (
                    <button
                      type="submit"
                      className={`send-btn ${isFollowupSendMode ? 'followup-btn' : ''}`}
                      data-empty-draft={!hasDraft || undefined}
                      data-send-pending={showPendingSend || undefined}
                      disabled={!canSend}
                      title={sendLabel}
                      aria-label={sendLabel}
                    >
                      {optionChangePending ? <span className="owui-tool-spinner" aria-hidden="true" /> : <SendIcon size={17} />}
                    </button>
                  )}
                </div>
              </div>
            </form>
            {desktopLayout && showHomeStarters && inputText.length === 0 && !hasDraft &&
              !activeNotice && !composerOverlayOpen && !composerActionsOpen &&
              !configBusy && !composing && !pendingPrompts?.length && !recoveredDrafts.length &&
              <DesktopPromptStarters onChoose={text => {
                if (inputTextRef.current.length || stagedAttachmentsRef.current.length ||
                  composingRef.current || pendingDraftKeyRef.current || pendingUploadRef.current) return;
                inputTextRef.current = text;
                setInputText(text);
                textareaRef.current?.focus({ preventScroll: true });
              }} />}

            {isFollowupSendMode && (
              <div className="composer-draft-scope">
                {activeRunQueued ? '先に送った依頼は取り消しません。' : '送信しても今の応答は止まりません。'}
              </div>
            )}
            {(hasDraft || desktopLayout) && <span id={composerHelpId} className="chat-shell-screen-reader-text">
              {hasDraft && '下書きはこのタブのみ。別端末には同期されません。'}
              {desktopLayout && 'Enterで送信、Shift+Enterで改行。'}
            </span>}
          </div>
        </div>
      );
    }
  )
);

const EMPTY_ELICITATIONS: PendingElicitationRecord[] = [];

// React also bubbles events from portals. Only accept unclaimed file
// drops within the physical conversation, never through a modal surface.
function isComposerFileDrag(event: React.DragEvent<HTMLDivElement>) {
  return !event.defaultPrevented && event.target instanceof Node && event.currentTarget.contains(event.target) &&
    event.dataTransfer.types.includes('Files') && !document.querySelector('dialog[open]');
}

export const ChatView: React.FC<ChatViewProps> = React.memo(({
  transcriptFindOpen = false,
  readAloudSuspended = false,
  chat,
  composerChatId,
  draftOwnerId,
  draftProjectId,
  project,
  messages,
  artifacts,
  pendingPermissions,
  pendingElicitations,
  activeRun,
  wsStatus = 'connected',
  stopNotice,
  onCheckStopStatus,
  sessionOptions,
  availableCommands = [],
  selectedModelId,
  selectedEffortValue,
  modelIsSavedOnly,
  effortIsSavedOnly,
  optionChangePending = false,
  contextUsage,
  draftResetToken = 0,
  deletedDraftChats,
  isDraftChat = false,
  initialLinkedChatPending = false,
  chatLoadError,
  sessionRestoreError,
  builtinReadinessError,
  onRetryBuiltinReadiness,
  sessionRecoveryBusy = false,
  recoveredDrafts,
  onConsumeRecoveredDraft,
  onSwapRecoveredDraft,
  onDiscardRecoveredDraft,
  onQueueRecoveredDraft,
  actionError,
  optionChangeError,
  onDismissOptionChangeError,
  clientId,
  hapticEnabled = true,
  onChangeModel,
  onChangeEffort,
  onDraftChange,
  onRetryLoadChat,
  onRetrySessionRestore,
  onResetChatSession,
  onDismissActionError,
  onSendPrompt,
  pendingPrompts,
  onOpenPendingPromptChat,
  onDismissUnavailablePrompt,
  onUploadFiles,
  onCancelRun,
  onSyncProject,
  onOpenArtifact,
  onPermissionUpdated,
  onElicitationUpdated,
  onOpenSkills,
  externalDraftCommand,
  userId,
  onSaveUiAsArtifact,
}) => {
  const desktopLayout = useSyncExternalStore(subscribeComposerLayout, hasDesktopComposerLayout, () => false);
  const openArtifactById = useCallback(
    (artifactId: string) => {
      const hit = artifacts.find((a) => a.id === artifactId);
      if (hit) {
        onOpenArtifact(hit);
        return;
      }
      void api
        .getArtifact(artifactId)
        .then((res) => onOpenArtifact(res.artifact))
        .catch(() => {});
    },
    [artifacts, onOpenArtifact]
  );
  const sendRichChatMessage = useCallback(
    async (text: string) => {
      await onSendPrompt(text, []);
    },
    [onSendPrompt]
  );
  const [syncingProj, setSyncingProj] = useState(false);
  const [projectSyncError, setProjectSyncError] = useState<{ chatId: string; message: string } | null>(null);
  const [longPressMenu, setLongPressMenu] = useState<LongPressMenuState | null>(null);
  const [promptInspection, setPromptInspection] = useState<{
    panel: 'select' | 'share'; text: string; chatId: string; ownerId: string; messageKey: string; source: HTMLElement;
  }>();
  const menuPointerDownRef = useRef(false);
  const releaseTouchCopyGuardRef = useRef<(() => void) | null>(null);
  const copyMenuRef = useRef<HTMLDivElement>(null);
  const touchCopyPauseRef = useRef(false);
  const touchCopyReaderRef = useRef<TouchCopyReader | null>(null);

  const chatViewRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesRailRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<ChatComposerHandle>(null);

  const [readingHistory, setReadingHistory] = useState(false);
  const [desktopTurnBelow, setDesktopTurnBelow] = useState(false);
  const desktopTurnReadingRef = useRef<DesktopTurnReading | null>(null);
  const desktopReadingViewRef = useRef({ chatId: composerChatId, draftResetToken });
  const desktopReadingFloorRef = useRef<{ top: number; mode: TurnReadingMode } | null>(null);
  const isNearBottomRef = useRef(true);
  const observedScrollRef = useRef<ReturnType<typeof readTranscriptScroll> | null>(null);
  const readerScrollIntentAt = useRef(-Infinity);
  const readerTouch = useRef<{ x: number; y: number } | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const latestJumpFrameRef = useRef<number | null>(null);
  const readerSettleTimerRef = useRef<number | null>(null);
  const prevScrollChatIdRef = useRef(composerChatId);

  const artifactsById = useMemo(() => {
    const map = new Map<string, ArtifactRecord>();
    for (const a of artifacts) map.set(a.id, a);
    return map;
  }, [artifacts]);

  const artifactsByIdRef = useRef(artifactsById);
  artifactsByIdRef.current = artifactsById;

  const prevMsgArtifactsCacheRef = useRef<Map<string, ArtifactRecord[]>>(new Map());
  const resolvedArtifactsByMsgId = useMemo(() => {
    const nextCache = new Map<string, ArtifactRecord[]>();
    for (const msg of messages) {
      const ids = msg.artifactIds;
      if (!ids || ids.length === 0) {
        nextCache.set(msg.id, EMPTY_ARTIFACTS);
        continue;
      }
      const list: ArtifactRecord[] = [];
      for (const id of ids) {
        const found = artifactsById.get(id);
        if (found) list.push(found);
      }
      if (list.length === 0) {
        nextCache.set(msg.id, EMPTY_ARTIFACTS);
        continue;
      }
      const prev = prevMsgArtifactsCacheRef.current.get(msg.id);
      if (prev && prev.length === list.length && prev.every((item, idx) => item === list[idx])) {
        nextCache.set(msg.id, prev);
      } else {
        nextCache.set(msg.id, list);
      }
    }
    prevMsgArtifactsCacheRef.current = nextCache;
    return nextCache;
  }, [messages, artifactsById]);

  const prevPermsCacheRef = useRef<Map<string, PendingPermissionRecord[]>>(new Map());
  const pendingPermsByRunId = useMemo(() => {
    const grouped = new Map<string, PendingPermissionRecord[]>();
    for (const p of pendingPermissions) {
      if (p.status !== 'pending') continue;
      let bucket = grouped.get(p.runId);
      if (!bucket) {
        bucket = [];
        grouped.set(p.runId, bucket);
      }
      bucket.push(p);
    }
    for (const [runId, nextList] of grouped.entries()) {
      const prev = prevPermsCacheRef.current.get(runId);
      if (prev && prev.length === nextList.length && prev.every((item, idx) => item === nextList[idx])) {
        grouped.set(runId, prev);
      }
    }
    prevPermsCacheRef.current = grouped;
    return grouped;
  }, [pendingPermissions]);

  const prevElicitationsCacheRef = useRef<Map<string, PendingElicitationRecord[]>>(new Map());
  const pendingElicitationsByRunId = useMemo(() => {
    const grouped = new Map<string, PendingElicitationRecord[]>();
    for (const e of pendingElicitations) {
      if (e.status !== 'pending' || !e.runId) continue;
      let bucket = grouped.get(e.runId);
      if (!bucket) {
        bucket = [];
        grouped.set(e.runId, bucket);
      }
      bucket.push(e);
    }
    for (const [runId, nextList] of grouped.entries()) {
      const prev = prevElicitationsCacheRef.current.get(runId);
      if (prev && prev.length === nextList.length && prev.every((item, idx) => item === nextList[idx])) {
        grouped.set(runId, prev);
      }
    }
    prevElicitationsCacheRef.current = grouped;
    return grouped;
  }, [pendingElicitations]);

  const renderedRunIds = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      if (m.runId) set.add(m.runId);
    }
    return set;
  }, [messages]);

  const unmatchedPermissions = useMemo(
    () => pendingPermissions.filter((p) => p.status === 'pending' && (!p.runId || !renderedRunIds.has(p.runId))),
    [pendingPermissions, renderedRunIds]
  );

  const unmatchedElicitations = useMemo(
    () => pendingElicitations.filter((e) => e.status === 'pending' && (!e.runId || !renderedRunIds.has(e.runId))),
    [pendingElicitations, renderedRunIds]
  );

  const cancelExplicitLatest = useCallback(() => {
    if (latestJumpFrameRef.current === null) return;
    window.cancelAnimationFrame(latestJumpFrameRef.current);
    latestJumpFrameRef.current = null;
  }, []);

  // The same scroll element is reused across chat changes. Revoke old
  // animation ownership on commit, before the first frame of the new chat.
  useLayoutEffect(() => cancelExplicitLatest, [composerChatId, cancelExplicitLatest]);

  const cancelPassiveTailFollow = useCallback(() => {
    if (scrollRafRef.current === null) return;
    window.cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = null;
  }, []);

  const transcriptFindRef = useRef(false);
  // A search can release a local phone anchor while its temporary spacer
  // still makes the reader look like they are following the natural tail.
  const phoneFindReadHoldRef = useRef<'search' | 'waiting-gap' | null>(null);
  const scheduleScrollToBottom = useCallback(() => {
    if (transcriptFindRef.current) return;
    if (phoneFindReadHoldRef.current === 'waiting-gap') {
      const el = messagesScrollRef.current;
      if (el && document.documentElement.dataset.viewportPinned !== 'true' &&
          el.scrollHeight - el.scrollTop - el.clientHeight > CHAT_TAIL_THRESHOLD_PX) {
        // There is a real away position now; normal reader state owns it.
        phoneFindReadHoldRef.current = null;
        isNearBottomRef.current = false;
        setReadingHistory(true);
      }
      return;
    }
    if (desktopTurnReadingRef.current || touchCopyPauseRef.current || !isNearBottomRef.current || readerSettleTimerRef.current !== null || latestJumpFrameRef.current !== null) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = messagesScrollRef.current;
      if (!el || el.closest('[inert]') || transcriptFindRef.current || phoneFindReadHoldRef.current === 'waiting-gap' || desktopTurnReadingRef.current || touchCopyPauseRef.current || !isNearBottomRef.current || readerSettleTimerRef.current !== null || latestJumpFrameRef.current !== null) return;
      const focused = el.ownerDocument.activeElement;
      const hasDesktopReaderFocus = el.ownerDocument.documentElement.dataset.layoutMode === 'desktop'
        && focused !== el && el.contains(focused);
      if (hasFocusedInlineAnswerInput(el) || hasDesktopReaderFocus) {
        // A desktop reader can Tab from a newly anchored turn into an
        // ordinary link while still near the tail. The anchor hands off,
        // but passive tail-follow must not move that focused control away.
        // Typing into an answer still has the existing mobile protection.
        if (el.scrollHeight - el.scrollTop - el.clientHeight > CHAT_TAIL_THRESHOLD_PX) {
          isNearBottomRef.current = false;
          setReadingHistory(true);
        }
        return;
      }
      el.scrollTop = el.scrollHeight;
      observedScrollRef.current = readTranscriptScroll(el);
    });
  }, []);

  const clearReaderIntent = useCallback(() => {
    readerScrollIntentAt.current = -Infinity;
    if (readerSettleTimerRef.current !== null) {
      window.clearTimeout(readerSettleTimerRef.current);
      readerSettleTimerRef.current = null;
    }
  }, []);

  const setDesktopReadingSpacer = useCallback((el: HTMLElement, height: number) => {
    const property = '--desktop-turn-reading-spacer';
    const previous = el.style.getPropertyValue(property);
    if (height <= 0) {
      if (previous) el.style.removeProperty(property);
      delete el.dataset.turnReadingSpacer;
    } else {
      el.dataset.turnReadingSpacer = '';
      const next = `${Math.ceil(height)}px`;
      if (previous !== next) el.style.setProperty(property, next);
    }
  }, []);

  const releaseDesktopTurnReading = useCallback((removeSpacer: boolean, reconcileReader = false) => {
    const el = messagesScrollRef.current;
    const wasReading = Boolean(desktopTurnReadingRef.current);
    desktopTurnReadingRef.current = null;
    if (wasReading) setDesktopTurnBelow(false);
    if (!el) return;
    delete el.dataset.desktopTurnReading;
    delete el.dataset.phoneTurnReading;
    if (removeSpacer || !el.style.getPropertyValue('--desktop-turn-reading-spacer')) {
      desktopReadingFloorRef.current = null;
      setDesktopReadingSpacer(el, 0);
    }
    if (wasReading) {
      const current = readTranscriptScroll(el);
      observedScrollRef.current = current;
      if (reconcileReader) {
        const atTail = current.height - current.viewport - current.top <= CHAT_TAIL_THRESHOLD_PX;
        isNearBottomRef.current = atTail;
        setReadingHistory(!atTail);
      }
    }
  }, [setDesktopReadingSpacer]);

  const paintDesktopTurnReading = useCallback(() => {
    if (transcriptFindRef.current) return;
    const turn = desktopTurnReadingRef.current;
    const el = messagesScrollRef.current;
    const rail = messagesRailRef.current;
    const floor = desktopReadingFloorRef.current;
    if ((!turn && floor === null) || !el || !rail || el.closest('[inert]')) return;
    const mode = turn?.mode ?? floor?.mode;
    const root = document.documentElement;
    if (mode === 'phone' ? !isPhoneTurnReadingLayout() : root.dataset.layoutMode !== 'desktop') {
      releaseDesktopTurnReading(true, true);
      return;
    }
    // Let the composer and visual viewport own geometry until the OS has
    // finished recovering from this send. Resize/viewport observers retry
    // with real bounds; never use a guessed keyboard-dismissal delay.
    if (mode === 'phone' && (root.dataset.keyboardOpen === 'true' || root.dataset.viewportPinned === 'true')) return;
    const focused = el.ownerDocument.activeElement;
    if (turn && focused !== el && el.contains(focused)) {
      releaseDesktopTurnReading(false, true);
      return;
    }
    const outer = el.getBoundingClientRect();
    const { paddingTop, paddingBottom } = getComputedStyle(el);
    const naturalTail = rail.getBoundingClientRect().bottom - outer.top + el.scrollTop + parseFloat(paddingBottom);
    if (!turn) {
      // The reader took over. While material arrives, consume any remaining
      // slack without pushing their current position or extending the real tail.
      if (floor === null) return;
      const remaining = Math.max(0, floor.top + el.clientHeight - naturalTail);
      setDesktopReadingSpacer(el, remaining);
      if (remaining === 0) desktopReadingFloorRef.current = null;
      return;
    }
    if (!turn.key) return;
    const row = rail.querySelector<HTMLElement>(`[data-transcript-message="${CSS.escape(turn.key)}"]`);
    if (!row) return;
    const inset = parseFloat(paddingTop);
    const header = mode === 'phone'
      ? el.closest('.main-pane')?.querySelector(':scope > .header-bar')?.getBoundingClientRect()
      : undefined;
    const readingLine = Math.max(outer.top, header?.height ? header.bottom : outer.top) + inset;
    const desiredTop = Math.max(0, row.getBoundingClientRect().top + el.scrollTop - readingLine);
    desktopReadingFloorRef.current = { top: desiredTop, mode: turn.mode };
    setDesktopReadingSpacer(el, Math.max(0, desiredTop + el.clientHeight - naturalTail));
    el.scrollTop = desiredTop;
    const current = readTranscriptScroll(el);
    observedScrollRef.current = current;
    setDesktopTurnBelow(current.height - current.top - current.viewport > CHAT_TAIL_THRESHOLD_PX);
  }, [releaseDesktopTurnReading, setDesktopReadingSpacer]);

  useLayoutEffect(() => {
    const turn = desktopTurnReadingRef.current;
    const previous = desktopReadingViewRef.current;
    const viewChanged = previous.chatId !== composerChatId || previous.draftResetToken !== draftResetToken;
    if (viewChanged) {
      phoneFindReadHoldRef.current = null;
      desktopReadingViewRef.current = { chatId: composerChatId, draftResetToken };
      // An identified local send may materialize its draft into a new chat.
      // Other navigation, including starting a new empty draft, revokes it.
      if (turn && turn.chatId === null && composerChatId !== null &&
          turn.createdChatId === composerChatId && turn.draftResetToken === draftResetToken) {
        turn.chatId = composerChatId;
      } else {
        releaseDesktopTurnReading(true);
        return;
      }
    }
    if (!turn || turn.chatId !== composerChatId) return;
    if (!turn.key) {
      const mine = messages.find(message => message.role === 'user' && message.optimisticPop &&
        !turn.priorKeys.has(getMessageKey(message)));
      if (mine) turn.key = getMessageKey(mine);
    }
    if (turn.key) {
      const index = messages.findIndex(message => getMessageKey(message) === turn.key);
      if (index < 0 || messages.slice(index + 1).some(message => message.role === 'user')) {
        releaseDesktopTurnReading(index < 0, true);
        return;
      }
    }
    paintDesktopTurnReading();
  }, [composerChatId, draftResetToken, messages, paintDesktopTurnReading, releaseDesktopTurnReading]);

  useLayoutEffect(() => {
    return () => releaseDesktopTurnReading(true);
  }, [releaseDesktopTurnReading]);

  const releaseDesktopForReader = useCallback((trusted = true) => {
    if (trusted && phoneFindReadHoldRef.current === 'waiting-gap') phoneFindReadHoldRef.current = null;
    const turn = desktopTurnReadingRef.current;
    if (!turn || (turn.mode === 'phone' && !trusted)) return;
    // Do not pull a short answer upward by removing the space while it is
    // required by the current position. Later input/geometry removes it.
    releaseDesktopTurnReading(false, true);
  }, [releaseDesktopTurnReading]);

  useLayoutEffect(() => {
    const wasOpen = transcriptFindRef.current;
    transcriptFindRef.current = transcriptFindOpen;
    if (transcriptFindOpen) {
      cancelExplicitLatest();
      cancelPassiveTailFollow();
      // A phone search is an explicit reader action, not a temporary
      // interruption that should re-anchor to the prompt after closing.
      if (desktopTurnReadingRef.current?.mode === 'phone') {
        phoneFindReadHoldRef.current = 'search';
        releaseDesktopForReader();
      }
    } else if (wasOpen && messagesScrollRef.current) {
      const wasPhoneReading = phoneFindReadHoldRef.current !== null;
      phoneFindReadHoldRef.current = null;
      const el = messagesScrollRef.current;
      if (el.closest('[inert]')) return;
      if (desktopTurnReadingRef.current) {
        paintDesktopTurnReading();
        return;
      }
      observedScrollRef.current = readTranscriptScroll(el);
      const atTail = el.scrollHeight - el.clientHeight - el.scrollTop <= CHAT_TAIL_THRESHOLD_PX;
      if (wasPhoneReading && atTail) phoneFindReadHoldRef.current = 'waiting-gap';
      isNearBottomRef.current = !wasPhoneReading && atTail;
      setReadingHistory(!atTail);
      scheduleScrollToBottom();
    }
  }, [transcriptFindOpen, cancelExplicitLatest, cancelPassiveTailFollow, paintDesktopTurnReading, releaseDesktopForReader,
    scheduleScrollToBottom]);

  const markReaderIntent = useCallback((rail: HTMLElement) => {
    cancelExplicitLatest();
    if (rail.scrollHeight <= rail.clientHeight) return;
    readerScrollIntentAt.current = performance.now();
    if (readerSettleTimerRef.current !== null) window.clearTimeout(readerSettleTimerRef.current);
    // Intent arrives before the browser's scroll event. A queued stream frame
    // must not write the tail back over a wheel/touch gesture at that boundary.
    // If no real departure is observed, follow resumes after the gesture ends.
    readerSettleTimerRef.current = window.setTimeout(() => {
      readerSettleTimerRef.current = null;
      scheduleScrollToBottom();
    }, READER_SCROLL_INTENT_MS);
  }, [cancelExplicitLatest, scheduleScrollToBottom]);

  const handleActivityToggle = useCallback((summary: HTMLElement) => {
    const el = messagesScrollRef.current;
    if (!el) return;
    cancelExplicitLatest();
    const top = summary.getBoundingClientRect().top;
    // An explicit disclosure interaction takes precedence over a queued
    // tail-follow frame (including ResizeObserver's post-layout frame).
    isNearBottomRef.current = false;
    return () => {
      if (!summary.isConnected || messagesScrollRef.current !== el) return;
      const topAfter = summary.getBoundingClientRect().top;
      el.scrollTop += topAfter - top;
      observedScrollRef.current = readTranscriptScroll(el);
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const atTail = distance <= CHAT_TAIL_THRESHOLD_PX;
      isNearBottomRef.current = atTail;
      setReadingHistory(!atTail);
    };
  }, [cancelExplicitLatest]);

  const interactiveUiContext = useMemo<InteractiveUiContext | undefined>(
    () =>
      chat?.id && userId
        ? {
            renderProgressiveChart: (document, preview) => (
              <Suspense fallback={null}>
                <RenderBoundary fallback={<div role="note">このインタラクティブUIを読み込めませんでした。</div>}>
                  <LazyRichInlineBlock document={document} userId={userId} chatId={chat.id}
                    progressiveChart={preview ? 'preview' : 'committed'} />
                </RenderBoundary>
              </Suspense>
            ),
            renderDocument: (document, chartRevisions, onCommitted) => (
              <Suspense
                fallback={onCommitted ? null : (
                  <span className="chat-stream-announcement" data-rich-loading="" role="status">表示を読み込み中…</span>
                )}
              >
                <RenderBoundary fallback={<div role="note">このインタラクティブUIを読み込めませんでした。</div>}>
                  <TranscriptAnchorContext.Provider value={handleActivityToggle}>
                    <LazyRichInlineBlock
                      document={document}
                      chartRevisions={chartRevisions}
                      userId={userId}
                      chatId={chat.id}
                      artifacts={artifacts}
                      onOpenArtifact={openArtifactById}
                      onSaveAsArtifact={onSaveUiAsArtifact}
                      onSendChatMessage={sendRichChatMessage}
                    />
                  </TranscriptAnchorContext.Provider>
                </RenderBoundary>
                {onCommitted && <RichRendererCommitted onCommitted={onCommitted} />}
              </Suspense>
            ),
          }
        : undefined,
    [chat?.id, userId, artifacts, openArtifactById, onSaveUiAsArtifact, sendRichChatMessage, handleActivityToggle]
  );

  const handlePromptSubmitting = useCallback(() => {
    phoneFindReadHoldRef.current = null;
    cancelExplicitLatest();
    clearReaderIntent();
    isNearBottomRef.current = true;
    setReadingHistory(false);
    const el = messagesScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      observedScrollRef.current = readTranscriptScroll(el);
    }
    scheduleScrollToBottom();
  }, [cancelExplicitLatest, clearReaderIntent, scheduleScrollToBottom]);

  const startPromptReading = useCallback((ordinary: boolean) => {
    const el = messagesScrollRef.current;
    const desktop = document.documentElement.dataset.layoutMode === 'desktop';
    // A drafted mobile composer can still submit while Find is visible
    // without a keyboard. Respect Find's current rail position in that case.
    if (!desktop && transcriptFindRef.current) return;
    phoneFindReadHoldRef.current = null;
    const repeatPhone = !desktop && isPhoneTurnReadingLayout() && !isDraftChat && composerChatId &&
      chat?.id === composerChatId &&
      // The local user row intentionally keeps its entrance marker across
      // its durable replacement. A real completed reply is the stronger
      // proof that this is a repeat rather than the first pending send.
      messages.some(message => message.role === 'user' && message.chatId === composerChatId) &&
      messages.some(message => message.role === 'assistant' && message.status === 'completed' &&
        message.chatId === composerChatId);
    if (!el || (!desktop && !repeatPhone) || !ordinary || (chat && chat.id !== composerChatId)) {
      releaseDesktopTurnReading(true);
      handlePromptSubmitting();
      return;
    }
    cancelExplicitLatest();
    cancelPassiveTailFollow();
    clearReaderIntent();
    isNearBottomRef.current = false;
    setReadingHistory(false);
    setDesktopTurnBelow(false);
    const mode: TurnReadingMode = desktop ? 'desktop' : 'phone';
    if (desktop) el.dataset.desktopTurnReading = '';
    else el.dataset.phoneTurnReading = '';
    const turn: DesktopTurnReading = { mode, chatId: composerChatId, draftResetToken,
      priorKeys: new Set(messages.map(getMessageKey)) };
    desktopTurnReadingRef.current = turn;
    return {
      bindDestination: (target: string) => {
        if (desktopTurnReadingRef.current === turn && turn.chatId === null) turn.createdChatId = target;
      },
      abandon: () => {
        if (desktopTurnReadingRef.current !== turn) return;
        releaseDesktopTurnReading(true);
        handlePromptSubmitting();
      },
    };
  }, [cancelExplicitLatest, cancelPassiveTailFollow, chat?.id, clearReaderIntent, composerChatId,
    draftResetToken, handlePromptSubmitting, isDraftChat, messages, releaseDesktopTurnReading]);

  const returnToLatest = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    phoneFindReadHoldRef.current = null;
    releaseDesktopTurnReading(false);
    el.focus({ preventScroll: true });
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const root = document.documentElement;
    const phonePortrait = window.matchMedia('(min-width: 375px) and (max-width: 430px) and (orientation: portrait)');
    const canAnimatePhone = () => root.dataset.layoutMode === 'mobile' &&
      root.dataset.deviceClass === 'mobile-touch' && root.dataset.viewportPinned !== 'true' && phonePortrait.matches;
    const desktop = root.dataset.layoutMode === 'desktop';
    if ((!desktop && !canAnimatePhone()) || reducedMotion.matches) {
      handlePromptSubmitting();
      return;
    }
    const duration = desktop ? DESKTOP_RETURN_TO_LATEST_MS : PHONE_RETURN_TO_LATEST_MS;
    if (latestJumpFrameRef.current !== null) return;
    clearReaderIntent();
    isNearBottomRef.current = false;
    const start = performance.now();
    const from = el.scrollTop;
    const step = (time: number) => {
      if (messagesScrollRef.current !== el || !el.isConnected) {
        latestJumpFrameRef.current = null;
        return;
      }
      if (!desktop && !canAnimatePhone()) {
        latestJumpFrameRef.current = null;
        // A layout clamp may have already fired while explicit motion owned
        // the rail. Reconcile this rail without forcing a different position.
        const current = readTranscriptScroll(el);
        observedScrollRef.current = current;
        const atTail = current.height - current.top - current.viewport <= CHAT_TAIL_THRESHOLD_PX;
        isNearBottomRef.current = atTail;
        setReadingHistory(!atTail);
        return;
      }
      const t = Math.max(0, Math.min(1, (time - start) / duration));
      const end = el.scrollHeight - el.clientHeight;
      // Use the current tail on each frame, including a responding transcript.
      // This is only the explicit arrow. Send and passive following stay immediate.
      if (t >= 1 || reducedMotion.matches || end <= from) {
        latestJumpFrameRef.current = null;
        handlePromptSubmitting();
        return;
      }
      const proposed = from + (end - from) * (1 - (1 - t) ** 3);
      // An accordion or renderer can shrink the transcript in flight. Apart
      // from the browser clamping to the new end, never travel back up.
      el.scrollTop = Math.min(end, Math.max(el.scrollTop, proposed));
      observedScrollRef.current = readTranscriptScroll(el);
      latestJumpFrameRef.current = window.requestAnimationFrame(step);
    };
    latestJumpFrameRef.current = window.requestAnimationFrame(step);
  }, [clearReaderIntent, handlePromptSubmitting, releaseDesktopTurnReading]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const previous = observedScrollRef.current;
    const current = readTranscriptScroll(el);
    observedScrollRef.current = current;
    paintDesktopReadingEdges(el, current);
    if (transcriptFindRef.current || phoneFindReadHoldRef.current === 'waiting-gap' ||
        latestJumpFrameRef.current !== null || desktopTurnReadingRef.current) return;
    let distance = current.height - current.top - current.viewport;
    const heldSpace = parseFloat(el.style.getPropertyValue('--desktop-turn-reading-spacer'));
    if (heldSpace > 0 && distance >= heldSpace) {
      // A departing reader has reached a real position; reclaim space only
      // when the browser will not have to clamp their current scrollTop.
      desktopReadingFloorRef.current = null;
      setDesktopReadingSpacer(el, 0);
      const updated = readTranscriptScroll(el);
      distance = updated.height - updated.top - updated.viewport;
      observedScrollRef.current = updated;
    }
    if (touchCopyPauseRef.current) {
      const reader = touchCopyReaderRef.current;
      if (reader?.rail === el) observeTouchCopyDeparture(reader, current);
      return;
    }
    if (distance <= CHAT_TAIL_THRESHOLD_PX && !(heldSpace > 0 && previous && current.top < previous.top - 1 &&
        performance.now() - readerScrollIntentAt.current <= READER_SCROLL_INTENT_MS)) {
      isNearBottomRef.current = true;
      setReadingHistory(false);
    } else if (isNearBottomRef.current && previous &&
      (current.height !== previous.height || current.viewport !== previous.viewport) &&
      performance.now() - readerScrollIntentAt.current > READER_SCROLL_INTENT_MS) {
      // A layout clamp can reduce scrollTop and then leave us away from the
      // bottom before WebKit delivers the scroll event. Layout isn't a gesture.
      scheduleScrollToBottom();
    } else if (previous && current.top < previous.top - 1) {
      isNearBottomRef.current = false;
      setReadingHistory(true);
    }
  }, [scheduleScrollToBottom, setDesktopReadingSpacer]);

  const lastMsg = messages[messages.length - 1];
  const lastMsgToolSummary = useMemo(
    () => (lastMsg?.toolCalls ?? []).map((t) => `${t.toolCallId}:${t.status}`).join('|'),
    [lastMsg?.toolCalls]
  );

  useEffect(() => {
    const chatChanged = prevScrollChatIdRef.current !== composerChatId;
    prevScrollChatIdRef.current = composerChatId;

    if (chatChanged) {
      setReadingHistory(false);
      isNearBottomRef.current = true;
      observedScrollRef.current = null;
      clearReaderIntent();
      readerTouch.current = null;
    }
    scheduleScrollToBottom();
  }, [
    composerChatId,
    messages.length,
    lastMsg?.role,
    lastMsg?.status,
    lastMsg?.contentText.length,
    lastMsg?.thoughtsText.length,
    lastMsg?.artifactIds.length,
    lastMsgToolSummary,
    pendingPermissions.length,
    pendingElicitations.length,
    clearReaderIntent,
    scheduleScrollToBottom,
  ]);

  useEffect(() => {
    const scrollEl = messagesScrollRef.current;
    const railEl = messagesRailRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;

    paintDesktopReadingEdges(scrollEl);
    const ro = new ResizeObserver(() => {
      paintDesktopReadingEdges(scrollEl);
      paintDesktopTurnReading();
      scheduleScrollToBottom();
    });
    ro.observe(scrollEl);
    if (railEl) ro.observe(railEl);

    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const onVvResize = () => {
      paintDesktopTurnReading();
      scheduleScrollToBottom();
    };
    vv?.addEventListener('resize', onVvResize);
    // useVisualViewport commits these flags in its own animation frame. An
    // immediate resize handler can still see the previous pinned state.
    const phoneViewportObserver = new MutationObserver(() => {
      if (desktopTurnReadingRef.current?.mode === 'phone') paintDesktopTurnReading();
    });
    phoneViewportObserver.observe(document.documentElement, {
      attributes: true, attributeFilter: ['data-keyboard-open', 'data-viewport-pinned'],
    });

    return () => {
      ro.disconnect();
      phoneViewportObserver.disconnect();
      vv?.removeEventListener('resize', onVvResize);
    };
  }, [paintDesktopTurnReading, scheduleScrollToBottom]);

  useEffect(() => {
    return () => {
      cancelPassiveTailFollow();
      cancelExplicitLatest();
      clearReaderIntent();
    };
  }, [cancelPassiveTailFollow, cancelExplicitLatest, clearReaderIntent]);

  const attachmentViewerScope = useMemo(() => ({ owner: draftOwnerId, chat: composerChatId }), [draftOwnerId, composerChatId]);
  const latestAttachmentViewerScope = useRef(attachmentViewerScope);
  latestAttachmentViewerScope.current = attachmentViewerScope;
  const openAttachmentRef = useCallback(
    (att: AttachmentRef) => {
      const found = artifactsByIdRef.current.get(att.artifactId);
      if (found) {
        onOpenArtifact(found);
        return;
      }
      const stillOpen = () => latestAttachmentViewerScope.current === attachmentViewerScope;
      void api
        .getArtifact(att.artifactId)
        .then((res) => { if (stillOpen()) onOpenArtifact(res.artifact); })
        .catch(() => {
          if (stillOpen()) composerRef.current?.showNotice('ファイルが見つかりませんでした。');
        });
    },
    [onOpenArtifact, attachmentViewerScope]
  );

  const handleResolveError = useCallback((message: string) => {
    composerRef.current?.showNotice(message);
  }, []);

  const handleRestorePrompt = useCallback((expectedChatId: string, key: string) => {
    if (expectedChatId !== chat?.id || expectedChatId !== composerChatId || !draftOwnerId) return;
    const prompt = messages.find(message => getMessageKey(message) === key);
    if (prompt && prompt.chatId === expectedChatId && prompt.userId === draftOwnerId && canRestorePrompt(prompt)) {
      composerRef.current?.appendPrompt(expectedChatId, prompt.contentText);
    }
  }, [chat?.id, composerChatId, draftOwnerId, messages]);

  // Resolve the command against the current committed render, not the old
  // message closure captured when the popup was first opened.
  const restorePromptRef = useRef(handleRestorePrompt);
  useLayoutEffect(() => { restorePromptRef.current = handleRestorePrompt; }, [handleRestorePrompt]);
  const restorePrompt = useCallback((expectedChatId: string, key: string) => {
    restorePromptRef.current(expectedChatId, key);
  }, []);

  useLayoutEffect(() => {
    if (!longPressMenu) return;
    if (longPressMenu.chatId !== chat?.id || !longPressMenu.source.isConnected ||
      !messages.some(message => getMessageKey(message) === longPressMenu.messageKey)) {
      setLongPressMenu(null);
    }
  }, [chat?.id, longPressMenu, messages]);

  const inspectablePrompt = promptInspection && promptInspection.chatId === composerChatId &&
    promptInspection.chatId === chat?.id && promptInspection.ownerId === draftOwnerId && promptInspection.source.isConnected &&
    messages.some(message => message.chatId === promptInspection.chatId && message.userId === promptInspection.ownerId &&
      getMessageKey(message) === promptInspection.messageKey && canRestorePrompt(message));
  useLayoutEffect(() => {
    if (promptInspection && !inspectablePrompt) setPromptInspection(undefined);
  }, [promptInspection, inspectablePrompt]);

  const openPromptInspection = (menu: LongPressMenuState, panel: 'select' | 'share') => {
    if (!draftOwnerId || !menu.chatId || menu.chatId !== composerChatId || menu.chatId !== chat?.id ||
        !menu.readPrompt || !menu.source.isConnected) return;
    const message = messages.find(message => getMessageKey(message) === menu.messageKey);
    if (!message || message.chatId !== menu.chatId || message.userId !== draftOwnerId || !canRestorePrompt(message)) return;
    const text = menu.readPrompt();
    if (!text.trim()) return;
    releaseTouchCopyGuardRef.current?.();
    menu.source.focus({ preventScroll: true });
    setLongPressMenu(null);
    setPromptInspection({ panel, text, chatId: menu.chatId, ownerId: draftOwnerId, messageKey: menu.messageKey, source: menu.source });
  };

  const noteTouchCopyReaderAction = (trusted: boolean, rail: HTMLElement, upward: boolean) => {
    const reader = touchCopyReaderRef.current;
    if (!trusted || reader?.rail !== rail) return;
    const geometry = readTranscriptScroll(rail);
    observeTouchCopyDeparture(reader, geometry);
    reader.interveningReaderAction = true;
    reader.upwardInput = upward
      ? { ...geometry, viewportKey: readCopyViewport().key, at: performance.now() }
      : null;
  };
  const restoreTouchCopyReader = useCallback((anchor: TouchCopyReader | null) => {
    if (!anchor?.resized || anchor.scrollTop === null || anchor.chatId !== chat?.id || anchor.composerChatId !== composerChatId ||
      anchor.rail !== messagesScrollRef.current || anchor.interveningReaderAction ||
      anchor.lastReaderIntent !== readerScrollIntentAt.current || readCopyViewport().key !== anchor.viewportKey) return;
    // Safari can nudge an old reading position after a viewport round trip
    // while this touch menu is holding follow. Do not carry that drift back
    // to the normal view or override an intervening deliberate scroll.
    if (Math.abs(anchor.rail.scrollTop - anchor.scrollTop) > 0.5) {
      anchor.rail.scrollTop = anchor.scrollTop;
      observedScrollRef.current = readTranscriptScroll(anchor.rail);
    }
  }, [chat?.id, composerChatId]);

  const isTouchCopyMenuOpen = longPressMenu?.isTouch === true;
  useLayoutEffect(() => {
    if (isTouchCopyMenuOpen || !touchCopyPauseRef.current) return;
    touchCopyPauseRef.current = false;
    const anchor = touchCopyReaderRef.current;
    touchCopyReaderRef.current = null;
    if (anchor && anchor.chatId === chat?.id && anchor.composerChatId === composerChatId &&
        anchor.rail === messagesScrollRef.current) {
      // Dismissal can beat delivery of the final native scroll event.
      const current = readTranscriptScroll(anchor.rail);
      observeTouchCopyDeparture(anchor, current);
      if (anchor.departedTail) {
        const atTail = current.height - current.top - current.viewport <= CHAT_TAIL_THRESHOLD_PX;
        isNearBottomRef.current = atTail;
        setReadingHistory(!atTail);
      }
    }
    restoreTouchCopyReader(anchor);
    // Resume the pre-existing follow intent, never treat a layout reflow
    // while the pane was modal as a deliberate scroll away from the tail.
    scheduleScrollToBottom();
  }, [chat?.id, composerChatId, isTouchCopyMenuOpen, longPressMenu, restoreTouchCopyReader, scheduleScrollToBottom]);

  useLayoutEffect(() => {
    if (!isTouchCopyMenuOpen) return;

    const root = document.documentElement;
    const preventNativeSelection = (event: Event) => event.preventDefault();
    const clearSelection = () => {
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed) selection.removeAllRanges();
    };
    const suppressOriginalRelease = (event: TouchEvent) => {
      if (!menuPointerDownRef.current) event.preventDefault();
    };

    // The browser can start selecting outside the message after the popup appears.
    root.classList.add('is-touch-copy-menu-open');
    clearSelection();
    document.addEventListener('selectstart', preventNativeSelection, true);
    document.addEventListener('contextmenu', preventNativeSelection, true);
    document.addEventListener('selectionchange', clearSelection);
    document.addEventListener('touchend', suppressOriginalRelease, { capture: true, passive: false });

    const release = () => {
      if (releaseTouchCopyGuardRef.current !== release) return;
      releaseTouchCopyGuardRef.current = null;
      root.classList.remove('is-touch-copy-menu-open');
      document.removeEventListener('selectstart', preventNativeSelection, true);
      document.removeEventListener('contextmenu', preventNativeSelection, true);
      document.removeEventListener('selectionchange', clearSelection);
      document.removeEventListener('touchend', suppressOriginalRelease, true);
    };

    releaseTouchCopyGuardRef.current = release;
    return release;
  }, [isTouchCopyMenuOpen]);

  useLayoutEffect(() => {
    const menu = copyMenuRef.current;
    const scroller = messagesScrollRef.current;
    if (!longPressMenu || !menu || !scroller) return;

    const { source, alignEnd, isTouch } = longPressMenu;
    const viewport = window.visualViewport;
    // On touch the action must stay where the user saw it, even if the
    // stream resizes or moves its message. Genuine viewport changes still
    // use the current transcript/viewport bounds to keep it reachable.
    const openingTouchRect = isTouch ? source.getBoundingClientRect() : null;
    let openingTouchPoint: { left: number; top: number } | null = null;
    const openingTouchFrame = isTouch ? { viewportKey: readCopyViewport().key, frame: scroller.getBoundingClientRect() } : null;
    let settledTouchFrame: { viewportKey: string; frame: DOMRect } | null = null;
    let touchGeometryFrame: number | null = null;
    const updatePosition = () => {
      const rect = openingTouchRect ?? source.getBoundingClientRect();
      const frame = scroller.getBoundingClientRect();
      const margin = 12;
      const { left: viewportLeft, top: viewportTop, right: viewportRight, bottom: viewportBottom, key: viewportKey } = readCopyViewport();
      const reader = touchCopyReaderRef.current;
      if (isTouch && reader?.rail === scroller) {
        if (viewportKey !== reader.viewportKey) reader.resized = true;
        else restoreTouchCopyReader(reader);
      }
      const left = alignEnd ? rect.right - menu.offsetWidth : rect.left;
      const gap = 8;
      const below = rect.bottom + gap;
      // Stop/Send can change the rail height without moving the viewport.
      // A new viewport notification can also arrive before the composer
      // commits the resized rail. Bound the action immediately, then latch
      // settled geometry for that viewport; returning to the original
      // rectangle reuses its original anchor even during that layout gap.
      const knownFrame = openingTouchFrame?.viewportKey === viewportKey
        ? openingTouchFrame : settledTouchFrame?.viewportKey === viewportKey ? settledTouchFrame : null;
      if (isTouch && !knownFrame && touchGeometryFrame === null) {
        touchGeometryFrame = window.requestAnimationFrame(() => {
          touchGeometryFrame = window.requestAnimationFrame(() => {
            touchGeometryFrame = null;
            if (readCopyViewport().key === viewportKey) {
              settledTouchFrame = { viewportKey, frame: scroller.getBoundingClientRect() };
            }
            updatePosition();
          });
        });
      }
      const bounds = knownFrame?.frame ?? frame;
      const minTop = Math.max(viewportTop, bounds.top) + margin;
      const lowerEdge = Math.min(viewportBottom, bounds.bottom) - margin;
      const heightLimit = Math.max(44, Math.floor(lowerEdge - minTop)) + 'px';
      if (menu.style.maxHeight !== heightLimit) menu.style.maxHeight = heightLimit;
      const maxTop = lowerEdge - menu.offsetHeight;
      const fitAbove = rect.top - menu.offsetHeight - gap;
      const top = below > maxTop && fitAbove >= minTop ? fitAbove : below;
      const maxLeft = viewportRight - menu.offsetWidth - margin;
      const clamp = (candidate: { left: number; top: number }) => ({
        left: Math.max(viewportLeft + margin, Math.min(candidate.left, maxLeft)),
        top: Math.max(minTop, Math.min(candidate.top, maxTop)),
      });
      // First placement can choose above or below the message. After that,
      // never flip sides due to a one-pixel constraint change: only clamp
      // the stable action location into the currently usable viewport.
      const placed = clamp(openingTouchPoint ?? { left, top });
      if (isTouch && openingTouchPoint === null) openingTouchPoint = placed;
      menu.style.left = `${placed.left}px`;
      menu.style.top = `${placed.top}px`;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLongPressMenu(null);
        if (!isTouch) (source.querySelector<HTMLButtonElement>('.prompt-draft-trigger') ?? source).focus({ preventScroll: true });
      }
    };

    updatePosition();
    if (!isTouch) menu.querySelector<HTMLButtonElement>('[role=menuitem]')?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updatePosition);
    if (!isTouch) observer?.observe(source);
    observer?.observe(scroller);
    observer?.observe(menu);
    if (!isTouch) scroller.addEventListener('scroll', updatePosition);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('keydown', onKeyDown);
    viewport?.addEventListener('resize', updatePosition);
    viewport?.addEventListener('scroll', updatePosition);
    return () => {
      observer?.disconnect();
      if (touchGeometryFrame !== null) window.cancelAnimationFrame(touchGeometryFrame);
      if (!isTouch) scroller.removeEventListener('scroll', updatePosition);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('keydown', onKeyDown);
      viewport?.removeEventListener('resize', updatePosition);
      viewport?.removeEventListener('scroll', updatePosition);
    };
  }, [longPressMenu, restoreTouchCopyReader]);

  const handleOpenLongPressMenu = useCallback((menu: LongPressMenuState) => {
    menuPointerDownRef.current = false;
    if (menu.isTouch) {
      if (desktopTurnReadingRef.current?.mode === 'phone') releaseDesktopForReader();
      // Revoke pending writes before this state change reaches layout.
      touchCopyPauseRef.current = true;
      const rail = messagesScrollRef.current;
      touchCopyReaderRef.current = rail ? {
        chatId: menu.chatId, composerChatId, rail, viewportKey: readCopyViewport().key,
        scrollTop: isNearBottomRef.current ? null : rail.scrollTop, upwardInput: null, departedTail: false,
        lastReaderIntent: readerScrollIntentAt.current, interveningReaderAction: false, resized: false,
      } : null;
      cancelPassiveTailFollow();
      cancelExplicitLatest();
    }
    setLongPressMenu(menu);
  }, [cancelPassiveTailFollow, cancelExplicitLatest, composerChatId, releaseDesktopForReader]);

  const modelOption = useMemo(
    () =>
      sessionOptions?.configOptions.find(
        (o) => o.id === sessionOptions.modelOptionId || o.category === 'model'
      ),
    [sessionOptions]
  );
  const effortOption = useMemo(
    () =>
      sessionOptions?.configOptions.find(
        (o) => o.id === sessionOptions.effortOptionId || o.category === 'thought_level'
      ),
    [sessionOptions]
  );
  const modelOptions = modelOption?.options ?? EMPTY_SELECT_OPTIONS;
  const effortOptions = effortOption?.options ?? EMPTY_SELECT_OPTIONS;

  const isRunBusy = Boolean(
    activeRun &&
      (activeRun.status === 'running' ||
        activeRun.status === 'queued' ||
        activeRun.status === 'awaiting_permission')
  );

  const isStaleProjectContext =
    Boolean(chat && project && project.contextVersion > chat.projectContextVersion);

  // A selected ID is set before its detail is loaded. Only a durable row
  // belonging to the current owner and visible chat qualifies for tall editing.
  const hasLoadedThreadHistory = Boolean(
    chat && chat.id === composerChatId && chat.userId === draftOwnerId &&
    !isDraftChat && !initialLinkedChatPending && !chatLoadError &&
    messages.some(message => !message.optimisticPop && message.chatId === chat.id && message.userId === chat.userId)
  );

  // This marker only selects the phone's idle presentation. A waiting
  // approval, stop/recovery notice or project must retain the full tool lane.
  const idleThreadComposer = hasLoadedThreadHistory && !chat?.projectId && !project &&
    !isRunBusy && !pendingPermissions.length && !pendingElicitations?.length && !pendingPrompts?.length &&
    !stopNotice && !sessionRestoreError && !builtinReadinessError && !sessionRecoveryBusy;

  const readAloudChatId = !readAloudSuspended && chat && chat.id === composerChatId && chat.userId === userId &&
    !isDraftChat && !initialLinkedChatPending && !chatLoadError && !deletedDraftChats?.has(chat.id) ? chat.id : undefined;

  return (
    <ConversationReadAloudScope ownerId={userId} chatId={readAloudChatId} messages={messages}>
    <div
      ref={chatViewRef}
      className="chat-view"
      data-desktop-surface={initialLinkedChatPending || (composerChatId && !isDraftChat) ? 'thread' : 'home'}
      data-idle-thread-composer={idleThreadComposer || undefined}
      onFocusCapture={event => {
        if (desktopTurnReadingRef.current?.mode === 'phone' && event.target instanceof Element &&
            event.target.matches('textarea, input, [contenteditable]') && event.target.closest('.composer-dock')) {
          releaseDesktopForReader();
        }
      }}
      onDragOver={(e) => {
        if (!isComposerFileDrag(e)) return;
        e.preventDefault();
        chatViewRef.current?.classList.add('drag-over');
      }}
      onDragLeave={(e) => {
        const related = e.relatedTarget as Node | null;
        if (!related || !e.currentTarget.contains(related)) {
          chatViewRef.current?.classList.remove('drag-over');
        }
      }}
      onDrop={(e) => {
        chatViewRef.current?.classList.remove('drag-over');
        if (!isComposerFileDrag(e)) return;
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files ?? []);
        if (files.length > 0) composerRef.current?.addFiles(files);
      }}
    >
      {isStaleProjectContext && (
        <div className="stale-banner">
          <div className="row-actions">
            <FolderIcon size={15} />
            <span>
              プロジェクト「{project?.name}」の共有指示または資料が更新されました（現在 Ver.{chat?.projectContextVersion} → 最新 Ver.{project?.contextVersion}）。
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            disabled={syncingProj}
            onClick={async () => {
              if (!chat) return;
              setSyncingProj(true);
              setProjectSyncError(null);
              try {
                await onSyncProject();
              } catch (error) {
                setProjectSyncError({
                  chatId: chat.id,
                  message: error instanceof Error ? error.message : 'このチャットを更新できませんでした。',
                });
              } finally {
                setSyncingProj(false);
              }
            }}
          >
            <RefreshIcon size={13} className={syncingProj ? 'spin' : ''} />
            <span>{syncingProj ? '更新中...' : 'このチャットを最新化'}</span>
          </button>
          {projectSyncError && projectSyncError.chatId === chat?.id && (
            <span role="alert">{projectSyncError.message}</span>
          )}
        </div>
      )}

      <ConversationReadAloudPlayer />
      <div
        ref={messagesScrollRef}
        className="messages-scroll"
        tabIndex={-1}
        onScroll={handleMessagesScroll}
        onFocusCapture={(event) => {
          if (event.target !== event.currentTarget) releaseDesktopForReader();
        }}
        onPointerDownCapture={(event) => {
          cancelExplicitLatest();
          if (event.target === event.currentTarget || (event.target instanceof Element &&
              event.target.closest('button, a, input, textarea, select, summary, [contenteditable]'))) {
            releaseDesktopForReader(event.nativeEvent.isTrusted);
          }
        }}
        onWheelCapture={(event) => {
          if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
          const nested = childCanScrollInDirection(event.target, event.currentTarget, event.deltaY < 0);
          const upward = event.deltaY < 0 && !nested;
          noteTouchCopyReaderAction(event.nativeEvent.isTrusted, event.currentTarget, upward);
          cancelExplicitLatest();
          if (!nested) releaseDesktopForReader(event.nativeEvent.isTrusted);
          if (upward) markReaderIntent(event.currentTarget);
        }}
        onTouchStartCapture={(event) => {
          const point = event.touches.length === 1 ? event.touches[0] : null;
          readerTouch.current = point ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchMoveCapture={(event) => {
          const prior = readerTouch.current;
          const point = event.touches.length === 1 ? event.touches[0] : null;
          if (prior && point) {
            const dx = Math.abs(point.clientX - prior.x);
            const dy = point.clientY - prior.y;
            if (Math.max(dx, Math.abs(dy)) <= 2) return;
            const towardEarlier = dy > dx;
            // When the reader moves down a live phone answer, its question
            // must no longer own re-anchoring on the next streamed chunk.
            const towardLaterDuringPhoneTurn = -dy > dx && desktopTurnReadingRef.current?.mode === 'phone';
            if ((towardEarlier || towardLaterDuringPhoneTurn) &&
                !childCanScrollInDirection(event.target, event.currentTarget, towardEarlier)) {
              releaseDesktopForReader(event.nativeEvent.isTrusted);
              if (towardEarlier) markReaderIntent(event.currentTarget);
            }
          }
          readerTouch.current = point ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchEndCapture={() => { readerTouch.current = null; }}
        onTouchCancelCapture={() => { readerTouch.current = null; }}
        onKeyDownCapture={(event) => {
          if (event.target !== event.currentTarget) return;
          const upward = ['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey);
          if (['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End', ' '].includes(event.key)) {
            noteTouchCopyReaderAction(event.nativeEvent.isTrusted, event.currentTarget, upward);
            releaseDesktopForReader(event.nativeEvent.isTrusted);
          }
          if (upward) {
            markReaderIntent(event.currentTarget);
          } else if (['ArrowDown', 'PageDown', 'End', 'Escape', ' '].includes(event.key)) {
            cancelExplicitLatest();
          }
        }}
      >
        <div ref={messagesRailRef} className="messages-rail">
          {chatLoadError && (
            <div className="error-box chat-load-error" role="alert">
              <span>{chatLoadError}</span>
              {onRetryLoadChat && (
                <button
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={onRetryLoadChat}
                >
                  再読み込み
                </button>
              )}
            </div>
          )}
          {messages.length === 0 ? (
            chatLoadError ? null : (
              <div className="welcome-empty" data-welcome-kind={project ? 'project' : 'chat'}>
                {project ? (
                  <>
                    <h2>{project.name}</h2>
                    {(project.description || project.files.length > 0) && (
                      <p className="muted-sm">
                        {project.description || `共有資料 (${project.files.length}件) が参照可能です。`}
                      </p>
                    )}
                  </>
                ) : <h2>今日は何をしますか？</h2>}
              </div>
            )
          ) : (
            <AnswerFeedbackScope ownerId={chat?.userId === draftOwnerId ? draftOwnerId : undefined} chatId={chat?.id}>
              {messages.map((msg) => (
                <MessageRow
                  key={getMessageKey(msg)}
                  msg={msg}
                  chatId={chat?.id}
                  clientId={clientId}
                  syncNotice={wsStatus !== 'connected' && msg.runId === activeRun?.id &&
                    (msg.status === 'streaming' || msg.status === 'queued')
                    ? (wsStatus === 'synchronizing' ? '同期中' : '通信待ち') : undefined}
                  queuePosition={
                    msg.status === 'queued' &&
                    activeRun?.id === msg.runId &&
                    activeRun.queuePosition > 0
                      ? activeRun.queuePosition
                      : null
                  }
                  msgPerms={msg.runId ? (pendingPermsByRunId.get(msg.runId) ?? EMPTY_PERMS) : EMPTY_PERMS}
                  msgElicitations={msg.runId ? (pendingElicitationsByRunId.get(msg.runId) ?? EMPTY_ELICITATIONS) : EMPTY_ELICITATIONS}
                  msgArtifacts={resolvedArtifactsByMsgId.get(msg.id) ?? EMPTY_ARTIFACTS}
                  isCopyTarget={longPressMenu?.messageKey === getMessageKey(msg)}
                  hapticEnabled={hapticEnabled}
                  desktopLayout={desktopLayout}
                  onOpenArtifact={onOpenArtifact}
                  onOpenAttachment={openAttachmentRef}
                  onPermissionUpdated={onPermissionUpdated}
                  onElicitationUpdated={onElicitationUpdated}
                  onResolveError={handleResolveError}
                  onActivityToggle={handleActivityToggle}
                  holdLiveProgress={readingHistory && msg === lastMsg}
                  onOpenLongPressMenu={handleOpenLongPressMenu}
                  onRestorePrompt={restorePrompt}
                  interactiveUi={interactiveUiContext}
                />
              ))}
            </AnswerFeedbackScope>
          )}
          {unmatchedPermissions.map((perm) => (
            <div key={perm.id} className="msg-row assistant">
              <div className="assistant-body">
                <PermissionCard perm={perm} clientId={clientId} onResolved={onPermissionUpdated} />
              </div>
            </div>
          ))}
          {unmatchedElicitations.map((elicit) => (
            <div key={elicit.id} className="msg-row assistant">
              <div className="assistant-body">
                <ElicitationCard elicit={elicit} clientId={clientId} onResolved={onElicitationUpdated} />
              </div>
            </div>
          ))}
        </div>
        <div aria-hidden="true" className="desktop-turn-reading-spacer" />
      </div>

      <ChatComposer
        key={draftOwnerId}
        ownerId={draftOwnerId}
        draftProjectId={draftProjectId}
        ref={composerRef}
        chatId={composerChatId ?? undefined}
        isDraftChat={isDraftChat}
        hasLoadedThreadHistory={hasLoadedThreadHistory}
        showHomeStarters={!initialLinkedChatPending && !composerChatId && !draftProjectId &&
          messages.length === 0 && !chatLoadError && !sessionRestoreError && !builtinReadinessError}
        actionError={actionError}
        optionChangeError={optionChangeError}
        onDismissOptionChangeError={onDismissOptionChangeError}
        sessionRestoreError={sessionRestoreError}
        builtinReadinessError={builtinReadinessError}
        onRetryBuiltinReadiness={onRetryBuiltinReadiness}
        sessionRecoveryBusy={sessionRecoveryBusy}
        recoveredDrafts={recoveredDrafts}
        onConsumeRecoveredDraft={onConsumeRecoveredDraft}
        onSwapRecoveredDraft={onSwapRecoveredDraft}
        onDiscardRecoveredDraft={onDiscardRecoveredDraft}
        onQueueRecoveredDraft={onQueueRecoveredDraft}
        availableCommands={availableCommands}
        modelOptions={modelOptions}
        currentModelValue={selectedModelId}
        optionsModelId={sessionOptions?.currentModelId}
        effortOptions={effortOptions}
        currentEffortValue={selectedEffortValue}
        modelIsSavedOnly={modelIsSavedOnly}
        effortIsSavedOnly={effortIsSavedOnly}
        optionChangePending={optionChangePending}
        contextUsage={contextUsage}
        isRunBusy={isRunBusy}
        activeRunId={activeRun?.id ?? null}
        activeRunQueued={activeRun?.status === 'queued'}
        allowDesktopEscapeStop={activeRun?.status === 'running' && activeRun.chatId === composerChatId &&
          !pendingPermissions.some(item => item.chatId === composerChatId && item.status === 'pending') &&
          !pendingElicitations.some(item => item.chatId === composerChatId && item.status === 'pending')}
        stopNotice={stopNotice}
        onCheckStopStatus={onCheckStopStatus}
        draftResetToken={draftResetToken}
        deletedDraftChats={deletedDraftChats}
        externalDraftCommand={externalDraftCommand}
        onChangeModel={onChangeModel}
        onChangeEffort={onChangeEffort}
        onDraftChange={onDraftChange}
        onRetrySessionRestore={onRetrySessionRestore}
        onResetChatSession={onResetChatSession}
        onDismissActionError={onDismissActionError}
        onSendPrompt={onSendPrompt}
        pendingPrompts={pendingPrompts}
        onOpenPendingPromptChat={onOpenPendingPromptChat}
        onDismissUnavailablePrompt={onDismissUnavailablePrompt}
        onUploadFiles={onUploadFiles}
        onCancelRun={onCancelRun}
        onOpenSkills={onOpenSkills}
        onPromptSubmitting={startPromptReading}
        jumpToLatest={readingHistory || desktopTurnBelow ? returnToLatest : undefined}
      />

      {promptInspection && inspectablePrompt && <MessageTextOptions subject="prompt" initial={promptInspection.panel}
        text={promptInspection.text} close={() => {
          const target = promptInspection.source;
          setPromptInspection(undefined);
          requestAnimationFrame(() => {
            if (target.isConnected && !target.closest('[inert]') && !document.querySelector('dialog[open]') &&
                (document.activeElement === document.body || document.activeElement === target)) target.focus({ preventScroll: true });
          });
        }} />}

      {longPressMenu && typeof document !== 'undefined' &&
        createPortal(
          <div
            role="presentation"
            onPointerDown={() => {
              menuPointerDownRef.current = true;
            }}
            onClickCapture={(e) => {
              // Releasing the original touch can click the menu now under the finger.
              if (e.detail > 0 && !menuPointerDownRef.current) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <div className="msg-context-backdrop" onClick={() => setLongPressMenu(null)} />
            <div ref={copyMenuRef} className="msg-context-menu" role="menu" aria-label="メッセージ操作"
              onKeyDown={event => {
                const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=menuitem]'));
                const index = items.findIndex(item => item === document.activeElement);
                if (event.key === 'Tab') {
                  setLongPressMenu(null);
                  return;
                }
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault();
                const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
                  : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
                items[nextIndex]?.focus();
              }}>
              <button
                type="button"
                role="menuitem"
                className="msg-context-item"
                onClick={() => {
                  const copy = longPressMenu.copy;
                  // The clipboard fallback selects its own textarea synchronously.
                  releaseTouchCopyGuardRef.current?.();
                  setLongPressMenu(null);
                  void copy();
                }}
              >
                <CopyIcon size={15} />
                <span>コピーする</span>
              </button>
              {longPressMenu.restore && <button type="button" role="menuitem" className="msg-context-item"
                onClick={() => {
                  releaseTouchCopyGuardRef.current?.();
                  setLongPressMenu(null);
                  longPressMenu.restore?.();
                }}>
                <PencilIcon size={16}/>
                <span>本文を下書きに追加</span>
              </button>}
              {longPressMenu.readPrompt && <>
                <button type="button" role="menuitem" className="msg-context-item"
                  onClick={() => openPromptInspection(longPressMenu, 'select')}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 7V4h18v3M12 4v16m-4 0h8" /></svg>
                  <span>テキストを選択</span>
                </button>
                <button type="button" role="menuitem" className="msg-context-item"
                  onClick={() => openPromptInspection(longPressMenu, 'share')}>
                  <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none"
                    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 9H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-2M12 14V2m-4 4 4-4 4 4" />
                  </svg>
                  <span>メッセージを共有</span>
                </button>
              </>}
            </div>
          </div>,
          document.body
        )}
    </div>
    </ConversationReadAloudScope>
  );
});
