import * as V87ChatKit from '../v87/chat.jsx';
import './activity.css';
import {currentActivity, historyLabel, splitToolInput, toolIsActive} from '../utils/activityStatus.js';
import { ComposerPane, ComposerSpinner, ComposerToolbar, ShellButton, ShellPopoverSurface } from './mobile/MobileShell';
import { AddMenu, bindPopup } from '../v87/chat.jsx';
import {usePopupPresence} from '../hooks/usePopupPresence';
import { MapChatComposer, MapChatLayout, MapChatMessage } from '../v87/map-chat.jsx';
import { combinedPicker } from '../utils/attachmentPicker';
import { nativeImageResolver } from './openui/authorizedImage';
import { TranscriptAnchorContext, useTranscriptAnchor, type TranscriptAnchor } from '../hooks/useTranscriptAnchor';
import './composer.css';
import './chat-attachments.css';
import {AttachmentImage,SentImageAttachments,isImageAttachment} from './ChatAttachmentImage';
import './shell-scroll.css';
import { ComposerSurface, ComposerTextArea, ComposerSendButton } from './ComposerSurface';
import { splitMarkdownWithDeclarativeUi } from '../../../shared/rich-declarative-parser';
import { copyTextToClipboard } from '../utils/clipboard';
import { RenderBoundary } from './RenderBoundary';
import React, { lazy, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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
import { EffortBar, useComposerPicker } from './EffortBar';
import {
  CheckIcon,
  ChevronIcon,
  CloseIcon,
  ComposeIcon,
  CopyIcon,
  FileIcon,
  FolderIcon,
  PlusIcon,
  RefreshIcon,
  SearchIcon,
  SendIcon,
  ShieldIcon,
  PaperclipIcon,
  PlugIcon,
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

type ChatViewMessage = MessageRecord & { optimisticPop?: true };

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

interface ComposerPlugin {
  name: string;
  displayName: string;
}

interface ChatViewProps {
  chat: ChatRecord | null;
  // Empty chats can be selected before they appear in the sidebar records.
  composerChatId: string | null;
  composerDraftBridge?: React.RefObject<((chatId:string,text:string)=>boolean)|null>;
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
  plugins: ComposerPlugin[];
  skillChoices: AvailableCommandItem[];
  catalogLoading?: boolean;
  catalogError?: boolean;
  onRetryCatalog?: () => void;
  optionsLoading?: boolean;
  draftResetToken?: number;
  deletedDraftChats?: ReadonlySet<string>;
  isDraftChat?: boolean;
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
  onSendPrompt: (text: string, files: AttachmentRef[], retry?: PendingPrompt, recoveryEventId?: string, onTarget?: (chatId: string) => void, expectedScope?: {userId:string;chatId:string}) => Promise<void>;
  pendingPrompts?: PendingPrompt[];
  onOpenPendingPromptChat?: (chatId: string) => void;
  onDismissUnavailablePrompt?: (clientMessageId: string) => void;
  onUploadFiles: (files: File[], onTarget: (chatId: string) => void) => Promise<{ chatId: string; attachments: AttachmentRef[] }>;
  onCancelRun: (runId: string) => Promise<void>;
  onSyncProject: () => Promise<void>;
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onPermissionUpdated: (perm: PendingPermissionRecord) => void;
  onElicitationUpdated: (elicit: PendingElicitationRecord) => void;
  userId?: string;
  onSaveUiAsArtifact?: (args: {
    format: string;
    filename: string;
    content: string;
  }) => Promise<void> | void;
}

const CHAT_TAIL_THRESHOLD_PX = 24;
const READER_SCROLL_INTENT_MS = 350;
function readTranscriptScroll(el: HTMLElement) {
  return { top: el.scrollTop, height: el.scrollHeight, viewport: el.clientHeight };
}
function childCanScrollUp(target: EventTarget | null, rail: HTMLElement) {
  for (let el = target instanceof HTMLElement ? target : target instanceof Element ? target.parentElement : null;
    el && el !== rail; el = el.parentElement) {
    if (el.scrollTop > 0 && /^(auto|scroll|overlay)$/.test(window.getComputedStyle(el).overflowY)) return true;
  }
  return false;
}

interface LongPressMenuState {
  copy: () => Promise<void>;
  messageKey: string;
  source: HTMLElement;
  alignEnd: boolean;
  isTouch: boolean;
}

const EMPTY_PERMS: PendingPermissionRecord[] = [];
const EMPTY_ARTIFACTS: ArtifactRecord[] = [];
const EMPTY_SELECT_OPTIONS: NonNullable<ParsedSessionOptions['configOptions']>[number]['options'] = [];

function toolIcon(kind: ToolCallItem['kind']) {
  switch (kind) {
    case 'execute': return TerminalIcon;
    case 'edit': return ComposeIcon;
    case 'read': return FileIcon;
    case 'search': return SearchIcon;
    default: return SparklesIcon;
  }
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
        const subagent = tc.isSubagent || Boolean(tc.subagentSessionId);
        const messageStatus = toolOutputStatus(tc);
        const isRunning = messageStatus === 'streaming';
        const Icon = toolIcon(tc.kind);
        const isFailed = tc.status === 'failed';
        const displayTitle = tc.subagentLabel || tc.title?.trim() || tc.name || 'ツール';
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
            <ShellButton mobileClassName="agy-shell-reading-row"
              type="button"
              className="owui-tool-head"
              disabled={!hasDetails}
              onClick={event => {
                captureAnchor(event.currentTarget);
                setOpenIds(prev => ({ ...prev, [tc.toolCallId]: !prev[tc.toolCallId] }));
              }}
              aria-expanded={hasDetails ? isOpen : undefined}
            >
              {isRunning ? (
                <V87ChatKit.LoadingIndicator size={16} className="owui-tool-spinner" aria-hidden="true" />
              ) : isFailed ? (
                <CloseIcon size={13} className="owui-tool-icon-fail" />
              ) : (
                <Icon size={14} className="owui-tool-icon-ok" />
              )}
              {subagent && <span className="owui-subagent-tag">Subagent</span>}
              <span className="owui-tool-title truncate" title={displayTitle}>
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
            </ShellButton>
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
    <V87ChatKit.Notice className="question-notice" role="alert">
      AGYから選択肢が届いていません。実行中の応答は「生成を停止」で止められます。
    </V87ChatKit.Notice>
  );

  const preview = !!perm.toolCall.approvalContent?.length && <ApprovalPreview content={perm.toolCall.approvalContent} />;

  if (isQuestion) {
    return (
      <div className="question-card" role="region" aria-label="エージェントからの質問">
        <div className="question-head">
          <V87ChatKit.Status className="question-badge" aria-hidden="true">?</V87ChatKit.Status>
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
              <ShellButton
                key={opt.optionId}
                type="button"
                disabled={busy}
                className={opt.kind.startsWith('reject') ? 'btn btn-secondary btn-sm' : 'btn btn-question-option'}
                onClick={() => void handleAction(opt.optionId)}
              >
                {opt.name}
              </ShellButton>
            ))}
          </div>
        )}
        {missingChoices}
        {notice && <V87ChatKit.Notice className="question-notice" role="alert">{notice}</V87ChatKit.Notice>}
      </div>
    );
  }

  const { summary, args } = splitToolInput(perm.toolCall.rawInput);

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
            <ShellButton
              key={opt.optionId}
              type="button"
              disabled={busy}
              className={`btn btn-sm ${tone}`}
              onClick={() => void handleAction(opt.optionId)}
            >
              {opt.name}
            </ShellButton>
          );
        })}
      </div>}
      {missingChoices}
      {notice && <V87ChatKit.Notice className="question-notice" role="alert">{notice}</V87ChatKit.Notice>}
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
          <V87ChatKit.Status className="question-badge" aria-hidden="true">?</V87ChatKit.Status>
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
          <ShellButton mobileVariant="secondary"
            type="button"
            disabled={busy}
            className="btn btn-secondary btn-sm"
            onClick={() => void submitAction('accept', null)}
          >
            同意して続行
          </ShellButton>
          <ShellButton
            type="button"
            disabled={busy}
            className="btn btn-ghost btn-sm"
            onClick={() => void submitAction('decline')}
          >
            スキップ
          </ShellButton>
          <ShellButton
            type="button"
            disabled={busy}
            className="btn btn-ghost btn-sm"
            onClick={() => void submitAction('cancel')}
          >
            キャンセル
          </ShellButton>
        </div>
        {notice && <V87ChatKit.Notice className="question-notice" role="alert">{notice}</V87ChatKit.Notice>}
      </div>
    );
  }

  return (
    <form className="question-card" onSubmit={handleFormSubmit} role="region" aria-label="エージェントからの質問">
      <div className="question-head">
        <V87ChatKit.Status className="question-badge" aria-hidden="true">?</V87ChatKit.Status>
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
                        <ShellButton mobileClassName="agy-shell-reading-row"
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
                        </ShellButton>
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
                    <V87ChatKit.Writing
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
                        <ShellButton mobileClassName="agy-shell-reading-row"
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
                        </ShellButton>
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
                  <ShellButton mobileClassName="agy-shell-reading-row"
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
                  </ShellButton>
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
                  <V87ChatKit.Field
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
                  <V87ChatKit.Writing
                    id={`elicit-${elicit.id}-${key}`}
                    rows={3}
                    disabled={busy}
                    className="question-textarea"
                    placeholder={isReq ? '回答を入力...' : '自由記述（任意）'}
                    value={val}
                    onChange={(e) => setFormValues((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                ) : (
                  <V87ChatKit.Field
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
        <ShellButton mobileVariant="primary" type="submit" disabled={busy} className="btn btn-primary btn-sm">
          回答を送信
        </ShellButton>
        <ShellButton mobileVariant="secondary"
          type="button"
          disabled={busy}
          className="btn btn-secondary btn-sm"
          onClick={() => void submitAction('decline')}
        >
          スキップ
        </ShellButton>
        <ShellButton
          type="button"
          disabled={busy}
          className="btn btn-ghost btn-sm"
          onClick={() => void submitAction('cancel')}
        >
          キャンセル
        </ShellButton>
      </div>
      {notice && <V87ChatKit.Notice className="question-notice" role="alert">{notice}</V87ChatKit.Notice>}
    </form>
  );
});

const NATIVE_MESSAGE_GESTURE_SELECTOR = 'button, a, input, textarea, select, summary, pre, code, img, [contenteditable]';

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
  onOpenArtifact: (artifact: ArtifactRecord) => void;
  onOpenAttachment: (att: AttachmentRef) => void;
  onPermissionUpdated: (perm: PendingPermissionRecord) => void;
  onElicitationUpdated: (elicit: PendingElicitationRecord) => void;
  onResolveError: (msg: string) => void;
  onOpenLongPressMenu: (menu: LongPressMenuState) => void;
  onActivityToggle: TranscriptAnchor;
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
    onOpenArtifact,
    onOpenAttachment,
    onPermissionUpdated,
    onElicitationUpdated,
    onResolveError,
    onOpenLongPressMenu,
    onActivityToggle,
    interactiveUi,
  }) => {
    const [messageCopyStatus, setMessageCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
    const messageCopyAttemptRef = useRef(0);
    const messageCopyTimerRef = useRef<number | undefined>(undefined);
    const [isTouchPress, setIsTouchPress] = useState(false);
    const longPressTimerRef = useRef<number | null>(null);
    const longPressStartRef = useRef<{
      x: number;
      y: number;
      pointerId: number;
      isTouch: boolean;
    } | null>(null);
    const suppressContextUntilRef = useRef<number>(0);

    const { blocks, answer, hasCurrentAnswer } = useMemo(() => getMessageActivity(msg), [msg]);
    const current = currentActivity(blocks, msg.status, hasCurrentAnswer);
    const activityLabel = syncNotice ? '作業の履歴' : current ?? historyLabel(msg);
    const [activityOpen, setActivityOpen] = useState(false);
    const [activityWasOpened, setActivityWasOpened] = useState(false);
    const captureActivityAnchor = useTranscriptAnchor(onActivityToggle);

    const messageKey = getMessageKey(msg);
    const isUserMessage = msg.role === 'user';

    const clearLongPress = useCallback(() => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current);
        longPressTimerRef.current = null;
      }
      longPressStartRef.current = null;
    }, []);

    useEffect(() => clearLongPress, [clearLongPress]);

    const finishLongPress = useCallback(() => {
      clearLongPress();
      setIsTouchPress(false);
    }, [clearLongPress]);

    const formatAssistantCopy = useCallback((text: string) => {
      if (!interactiveUi) return text;
      const parts = splitMarkdownWithDeclarativeUi(text, { isStreaming: msg.status === 'streaming' });
      if (parts.every(part => part.kind === 'markdown')) return parts.map(part => part.text).join('');
      return parts.map(part => {
        if (part.kind === 'markdown') return part.text;
        if (part.kind === 'component') return '\n\n［インタラクティブUI］\n\n';
        if (part.kind === 'ui') return part.chartRevisions ? '\n\n［グラフ］\n\n' : '\n\n［インタラクティブUI］\n\n';
        return '';
      }).join('').trim();
    }, [interactiveUi, msg.status]);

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
      if (ok) messageCopyTimerRef.current = window.setTimeout(() => setMessageCopyStatus('idle'), 1600);
    }, []);

    const copyFailure = messageCopyStatus === 'failed' && (
      <div className="muted-xs" role="alert">
        {isUserMessage ? 'メッセージ' : '回答'}をクリップボードにコピーできませんでした。ブラウザの許可を確認するか、本文を選択してコピーしてください。
      </div>
    );

    const createLongPressHandlers = useCallback(
      (textToCopy: string, transform?: (text: string) => string) => ({
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
          if (!textToCopy || (e.pointerType === 'mouse' && e.button !== 0)) return;
          const target = e.target instanceof Element ? e.target : null;
          if (target?.closest(NATIVE_MESSAGE_GESTURE_SELECTOR)) {
            return;
          }
          clearLongPress();
          const source = e.currentTarget;
          const startX = e.clientX;
          const startY = e.clientY;
          const isTouch = e.pointerType === 'touch';
          setIsTouchPress(isTouch);
          longPressStartRef.current = { x: startX, y: startY, pointerId: e.pointerId, isTouch };
          longPressTimerRef.current = window.setTimeout(() => {
            longPressTimerRef.current = null;
            longPressStartRef.current = null;
            setIsTouchPress(false);
            const selection = window.getSelection();
            if (isTouch) {
              selection?.removeAllRanges();
            } else if (selection?.toString().trim()) {
              return;
            }
            const visibleCopy = transform ? transform(textToCopy) : textToCopy;
            if (!visibleCopy) return;
            suppressContextUntilRef.current = Date.now() + 500;
            onOpenLongPressMenu({
              copy: () => copyMessage(visibleCopy),
              messageKey,
              source,
              alignEnd: isUserMessage,
              isTouch,
            });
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
          if (!textToCopy || target?.closest(NATIVE_MESSAGE_GESTURE_SELECTOR)) return;
          const isTouchMenu =
            longPressStartRef.current?.isTouch ||
            ('pointerType' in e.nativeEvent && e.nativeEvent.pointerType === 'touch');
          if (isTouchMenu || Date.now() < suppressContextUntilRef.current) e.preventDefault();
        },
      }),
      [clearLongPress, copyMessage, finishLongPress, hapticEnabled, isUserMessage, messageKey, onOpenLongPressMenu]
    );

    if (isUserMessage) {
      const userLongPress = createLongPressHandlers(msg.contentText);
      const images=msg.attachments.filter(isImageAttachment);
      const files=msg.attachments.filter(att=>!isImageAttachment(att));
      return (
        <div className="msg-row user">
          <div className={`user-message-stack${msg.optimisticPop?' pop-in':''}`}>
            <SentImageAttachments attachments={images} artifacts={msgArtifacts} onOpen={onOpenAttachment}/>
            {(files.length>0||msg.contentText||copyFailure||msg.status==='error')&&<div
              className={`user-bubble${isTouchPress ? ' is-touch-copy-press' : ''}${isCopyTarget ? ' is-copy-target' : ''}`}
              {...userLongPress}
            >
              {files.length>0&&<div className="att-chip-row">
                {files.map(att=><ShellButton key={att.artifactId} type="button" className="att-chip" onClick={()=>onOpenAttachment(att)}>
                  <FileIcon size={13}/><span>{att.filename}</span>
                </ShellButton>)}
              </div>}
              {msg.contentText&&<div className="user-text">{msg.contentText}</div>}
              {copyFailure}
              {msg.status==='error'&&<div className="error-box" data-undelivered-message="true">
                <strong>未送信</strong>{msg.errorMessage&&<div>{msg.errorMessage}</div>}
              </div>}
            </div>}
          </div>
        </div>
      );
    }

    const assistantText = answer || msg.contentText;
    const assistantLongPress = createLongPressHandlers(assistantText, formatAssistantCopy);

    return (
      <div className="msg-row assistant">
        <div
          className={`assistant-body${isTouchPress ? ' is-touch-copy-press' : ''}${isCopyTarget ? ' is-copy-target' : ''}`}
          {...assistantLongPress}
        >
          {msg.status === 'queued' && (
            <V87ChatKit.Status className="queue-status-pill">
              待機中
              {queuePosition !== null && queuePosition > 0 ? `（順番 #${queuePosition}）` : '...'}
            </V87ChatKit.Status>
          )}

          {blocks.length > 0 && (
            <details className="message-activity" open={activityOpen}>
              <summary className="activity-summary" onClick={(event) => {
                event.preventDefault();
                captureActivityAnchor(event.currentTarget);
                setActivityOpen(!activityOpen);
                if (!activityOpen) setActivityWasOpened(true);
              }}>
                <span dir="auto">{activityLabel}</span>
                <ChevronIcon size={13} dir="right" className="activity-chevron" />
              </summary>
              {activityWasOpened && <div className="activity-timeline">
                {blocks.map((block) => {
                  if (block.kind === 'tools') {
                    return (
                      <ToolCallsList
                        key={block.key}
                        toolCalls={block.tools}
                        onActivityToggle={onActivityToggle}
                        chatId={chatId}
                        onOpenArtifact={onOpenArtifact}
                        onResolveError={onResolveError}
                      />
                    );
                  }
                  return (
                    <MarkdownContent
                      key={block.key}
                      content={block.text}
                      chatId={chatId}
                      messageStatus={msg.status}
                      onOpenArtifact={onOpenArtifact}
                      onResolveError={onResolveError}
                    />
                  );
                })}
              </div>}
            </details>
          )}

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
            <div className="assistant-markdown">
              <MarkdownContent
                content={answer}
                chatId={chatId}
                messageStatus={msg.status}
                interactiveUi={interactiveUi}
                onOpenArtifact={onOpenArtifact}
                onResolveError={onResolveError}
              />
              {msg.status === 'streaming' && hasCurrentAnswer && !syncNotice && <span className="stream-cursor" />}
            </div>
          ) : msg.status === 'streaming' && blocks.length === 0 && !syncNotice ? (
            <div className="streaming-placeholder" role="status">
              <span className="pulse-dot" aria-hidden="true" /> 応答を生成中…
            </div>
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
                <ShellButton
                  key={art.id}
                  type="button"
                  className="artifact-pill"
                  onClick={() => onOpenArtifact(art)}
                >
                  <FileIcon size={14} />
                  <span>{art.filename}</span>
                  {art.diffPatch && <span className="diff-tag">Diff</span>}
                </ShellButton>
              ))}
            </div>
          )}

          {answer && msg.status !== 'streaming' && msg.status !== 'queued' && (
            <div className="msg-actions">
              <ShellButton
                type="button"
                className={`msg-action-icon-btn${messageCopyStatus === 'copied' ? ' copied' : ''}`}
                onClick={() => void copyMessage(formatAssistantCopy(answer))}
                aria-label="回答をコピー"
                title={messageCopyStatus === 'copied' ? 'コピー済' : '回答をコピー'}
              >
                {messageCopyStatus === 'copied' ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
              </ShellButton>
              {copyFailure}
            </div>
          )}
          {(!answer || msg.status === 'streaming' || msg.status === 'queued') && copyFailure}
        </div>
      </div>
    );
  }
);

interface ChatComposerHandle {
  addFiles: (files: File[]) => void;
  appendDraft: (text:string)=>boolean;
  showNotice: (msg: string) => void;
  focus: () => void;
}

interface PendingComposerUpload {
  startsInNew: boolean;
  adopted?: boolean;
  targetId?: string;
  detachedDraft?: ComposerDraft;
}

// Camera and Photos stay mounted but are hidden on desktop. Do not let
// arrow navigation or the menu entry point target a hidden control.
function visibleMenuButtons(menu: HTMLElement | null) {
  if (!menu) return [];
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    .filter(button => button.getClientRects().length > 0);
}

interface ChatComposerProps {
  ownerId?: string;
  draftProjectId?: string | null;
  chatId?: string;
  isDraftChat?: boolean;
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
  plugins: ComposerPlugin[];
  skillChoices: AvailableCommandItem[];
  catalogLoading?: boolean;
  catalogError?: boolean;
  onRetryCatalog?: () => void;
  optionsLoading?: boolean;
  isRunBusy: boolean;
  activeRunId: string | null;
  activeRunQueued: boolean;
  stopNotice?: StopNotice;
  onCheckStopStatus?: (runId: string) => void;
  draftResetToken: number;
  deletedDraftChats?: ReadonlySet<string>;
  onChangeModel: (modelId: string) => void | Promise<void>;
  onChangeEffort: (effortValue: string) => void | Promise<void>;
  onDraftChange?: (hasDraft: boolean) => void;
  onRetrySessionRestore?: () => Promise<void> | void;
  onResetChatSession?: () => Promise<void> | void;
  onDismissActionError?: () => void;
  onSendPrompt: (text: string, files: AttachmentRef[], retry?: PendingPrompt, recoveryEventId?: string, onTarget?: (chatId: string) => void, expectedScope?: {userId:string;chatId:string}) => Promise<void>;
  pendingPrompts?: PendingPrompt[];
  onOpenPendingPromptChat?: (chatId: string) => void;
  onDismissUnavailablePrompt?: (clientMessageId: string) => void;
  onUploadFiles: (files: File[], onTarget: (chatId: string) => void) => Promise<{ chatId: string; attachments: AttachmentRef[] }>;
  onCancelRun: (runId: string) => Promise<void>;
  jumpToLatest?: () => void;
  onPromptSubmitting?: () => void;
}

const ChatComposer = React.memo(
  React.forwardRef<ChatComposerHandle, ChatComposerProps>(
    (
      {
        chatId,
        ownerId,
        draftProjectId,
        isDraftChat = false,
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
        plugins,
        skillChoices,
        catalogLoading,
        catalogError,
        onRetryCatalog,
        optionsLoading,
        isRunBusy,
        activeRunId,
        activeRunQueued,
        stopNotice,
        onCheckStopStatus,
        draftResetToken,
        deletedDraftChats,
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
      const [uploading, setUploading] = useState(false);
      const [sending, setSending] = useState(false);
      const [retryingPrompt, setRetryingPrompt] = useState<string | null>(null);
      const [uiNotice, setUiNotice] = useState<string | null>(null);
      const [toolPanel, setToolPanel] = useState<'add' | 'plugins' | null>(null);
      const addButtonRef = useRef<HTMLButtonElement>(null);
      const toolPanelRef = useRef<HTMLDivElement>(null);
      const focusMenuRef = useRef(false);
      const [slashDismissed, setSlashDismissed] = useState(false);
      const [activeChoiceKey, setActiveChoiceKey] = useState<string | null>(null);
      const choiceKey = (choice: AvailableCommandItem | ComposerPlugin) => {
        const kind = 'displayName' in choice ? 'plugin' : choice.scope === 'global' || choice.source === 'skill' ? 'skill' : 'command';
        return kind + ':' + choice.name;
      };

      const fileInputRef = useRef<HTMLInputElement>(null);
      const textareaRef = useRef<HTMLTextAreaElement>(null);
      const composerInnerRef = useRef<HTMLDivElement>(null);
      const slashListRef = useRef<HTMLDivElement>(null);
      const prevDraftKeyRef = useRef<string>(draftKey);
      const prevDraftProjectIdRef = useRef(draftProjectId);
      const pendingDraftKeyRef = useRef<string | null>(null);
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
        setToolPanel(null);

        // When a brand-new draft chat is materialized on file upload, preserve current draft under the new ID
        if (prevKey === '__new__' && isDraftChat && !pendingUploadRef.current?.detachedDraft) {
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
        setToolPanel(null);
      }, [draftKey, isDraftChat, deletedDraftChats, detachNewUploadDraft, saveDraft]);

      const lastDraftResetToken = useRef(draftResetToken);
      const currentDraftResetTokenRef = useRef(draftResetToken);
      currentDraftResetTokenRef.current = draftResetToken;
      useLayoutEffect(() => {
        if (draftResetToken === lastDraftResetToken.current) return;
        lastDraftResetToken.current = draftResetToken;
        if (draftKey !== '__new__') return;
        detachNewUploadDraft();
        saveDraft('__new__');
        recoveryEventIdRef.current = undefined;
        inputTextRef.current = '';
        stagedAttachmentsRef.current = [];
        setInputText('');
        setStagedAttachments([]);
        setUiNotice(null);
        setSlashDismissed(false);
        setToolPanel(null);
        if (draftProjectId) {
          if (document.activeElement === textareaRef.current) textareaRef.current?.blur();
        } else {
          textareaRef.current?.focus({ preventScroll: true });
        }
      }, [draftResetToken, draftKey, draftProjectId, detachNewUploadDraft, saveDraft]);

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
        async (files: File[]) => {
          if (files.length === 0) return;
          if (pendingUploadRef.current) {
            setUiNotice('添付処理が完了してから追加してください。');
            return;
          }
          const startKey = currentDraftKeyRef.current;
          const operation: PendingComposerUpload = { startsInNew: startKey === '__new__' };
          pendingUploadRef.current = operation;
          setUploading(true);
          setUiNotice(null);
          try {
            const { chatId, attachments: uploaded } = await onUploadFiles(files, (chatId) => {
              operation.targetId = chatId;
              if (operation.detachedDraft && !deletedDraftChatsRef.current?.has(chatId)) {
                saveDraft(chatId, operation.detachedDraft);
              }
            });
            if (deletedDraftChatsRef.current?.has(chatId)) return;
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
          } catch (err) {
            if (operation.detachedDraft && !operation.targetId && hasComposerDraft(operation.detachedDraft)) {
              if (currentDraftKeyRef.current !== startKey && !draftsByChatRef.current.has(startKey)) {
                saveDraft(startKey, operation.detachedDraft);
              } else {
                onQueueRecoveredDraft?.(startKey, operation.detachedDraft);
              }
            }
            setUiNotice(err instanceof ApiError ? err.message : 'ファイル添付に失敗しました。');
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
          appendDraft: (text: string) => {
            if (!textareaRef.current || textareaRef.current.disabled) return false;
            const next = [inputTextRef.current, text].filter(Boolean).join('\n');
            inputTextRef.current = next;
            setInputText(next);
            setToolPanel(null);
            setSlashDismissed(false);
            return true;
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
      const mention = /(?:^|\s)([@＠]([^\s@＠]*))$/u.exec(inputText);
      const browsingSkills = toolPanel === 'plugins' || (!toolPanel && Boolean(mention) && !slashDismissed);
      const mentionQuery = mention?.[2].normalize('NFKC').toLowerCase() ?? '';
      const slashQuery = slashMatch && !browsingSkills ? slashMatch[1].toLowerCase() : '';
      const slashOpen = browsingSkills || (!toolPanel && Boolean(slashMatch) && !slashDismissed);
      const menuOpen = Boolean(toolPanel) || slashOpen;

      const closeTools = useCallback(() => {
        setToolPanel(null);
        setSlashDismissed(true);
      }, []);

      const openTools = (panel: 'add' | 'plugins', event: React.MouseEvent) => {
        // A keyboard invocation must move focus to the menu. A tap while typing
        // keeps the keyboard, draft selection and the original textarea intact.
        const rawDetail = (event as unknown as { detail?: number | { originalEvent?: { detail?: number } } })?.detail;
        const detail = typeof rawDetail === 'number' ? rawDetail : (rawDetail?.originalEvent?.detail ?? 1);
        focusMenuRef.current = detail === 0;
        setSlashDismissed(true);
        setToolPanel(panel);
      };

      const choices = useMemo(() => {
        if (!slashOpen) return [];
        if (browsingSkills) {
          const items = [...plugins, ...skillChoices];
          const matches = (name: string) => name.normalize('NFKC').toLowerCase().includes(mentionQuery);
          return mentionQuery
            ? items.filter(item => matches(item.name) || ('displayName' in item && matches(item.displayName)))
            : items;
        }
        if (!slashQuery) return availableCommands;
        return availableCommands
          .filter(cmd => cmd.name.toLowerCase().includes(slashQuery) ||
            cmd.description.toLowerCase().includes(slashQuery))
          .sort((a, b) => {
            const aStarts = a.name.toLowerCase().startsWith(slashQuery) ? 0 : 1;
            const bStarts = b.name.toLowerCase().startsWith(slashQuery) ? 0 : 1;
            return aStarts - bStarts || a.name.localeCompare(b.name);
          });
      }, [slashOpen, browsingSkills, plugins, skillChoices, availableCommands, slashQuery, mentionQuery]);

      const activeChoiceIndex = activeChoiceKey === null ? 0 : choices.findIndex(item => choiceKey(item) === activeChoiceKey);
      useLayoutEffect(() => {
        setActiveChoiceKey(null);
        if (toolPanel && focusMenuRef.current) {
          focusMenuRef.current = false;
          (visibleMenuButtons(toolPanelRef.current)[0]
            ?? toolPanelRef.current)?.focus({ preventScroll: true });
        }
      }, [slashQuery, slashOpen, toolPanel, mentionQuery]);

      useLayoutEffect(() => {
        if (slashOpen && activeChoiceKey === null && choices.length) setActiveChoiceKey(choiceKey(choices[0]));
      }, [slashOpen, activeChoiceKey, choices]);

      useEffect(() => {
        if (!menuOpen || toolPanel === 'add') return;
        const dismissOutside = (e: Event) => {
          const target = e.target as Node;
          if ((target as Element)?.closest?.('[data-radix-popper-content-wrapper]')) return;
          if (!toolPanelRef.current?.contains(target) && !addButtonRef.current?.contains(target) &&
              target !== textareaRef.current) closeTools();
        };
        const dismissOnEscape = (e: KeyboardEvent) => {
          if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
          e.preventDefault();
          if (toolPanelRef.current?.contains(document.activeElement)) {
            addButtonRef.current?.focus({ preventScroll: true });
          }
          closeTools();
        };
        window.addEventListener('pointerdown', dismissOutside);
        window.addEventListener('focusin', dismissOutside);
        window.addEventListener('keydown', dismissOnEscape);
        return () => {
          window.removeEventListener('pointerdown', dismissOutside);
          window.removeEventListener('focusin', dismissOutside);
          window.removeEventListener('keydown', dismissOnEscape);
        };
      }, [closeTools, menuOpen, toolPanel]);

      const keepInputFocus = (event: React.PointerEvent) => {
        if (document.activeElement === textareaRef.current) event.preventDefault();
      };

      const navigateTools = (event: React.KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const buttons = visibleMenuButtons(event.currentTarget);
        if (!buttons.length) return;
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const i = buttons.findIndex(item => item === document.activeElement);
        const next = (i + direction + buttons.length) % buttons.length;
        buttons[next].focus();
      };

      const acceptChoice = (choice: AvailableCommandItem | ComposerPlugin) => {
        // MCP does not have a native slash command. Only stage a visible request;
        // selection never sends, enables tools or grants permissions.
        const prefix = 'displayName' in choice ? `${choice.name} を使用して ` : `/${choice.name} `;
        const body = mention ? inputText.slice(0, -mention[1].length) : inputText;
        setInputText(!browsingSkills && slashMatch ? prefix : prefix + body);
        if (toolPanelRef.current?.contains(document.activeElement)) {
          addButtonRef.current?.focus({ preventScroll: true });
        }
        closeTools();
      };

      const pickFile = (source: 'camera' | 'photos' | 'file') => {
        const input = fileInputRef.current;
        if (!input || uploading) return;
        closeTools();
        input.multiple = source !== 'camera';
        input.accept = source === 'file' ? '' : 'image/*';
        if (source === 'camera') input.setAttribute('capture', 'environment');
        else input.removeAttribute('capture');
        input.click();
      };

      const upload = pendingUploadRef.current;
      const uploadingHere = uploading && Boolean(upload && (
        upload.targetId === draftKey || (draftKey === '__new__' && upload.startsInNew && !upload.adopted && !upload.detachedDraft)
      ));
      const configBusy = sending || uploadingHere || isRunBusy;
      const canSend = !(sending || uploadingHere || optionChangePending || (!inputText.trim() && stagedAttachments.length === 0));
      const sameStop = Boolean(activeRunId && stopNotice?.runId === activeRunId);
      const canStopRun = isRunBusy && Boolean(activeRunId);
      const stopLocked = sameStop && stopNotice?.phase !== 'retry';
      const stopLabel = activeRunQueued ? '待機を取り消す' : '生成を停止';
      const showStopOnly = canStopRun && !hasDraft && !sending;
      const modelOptionsPending = optionsLoading && !optionChangePending;
      const isFollowupSendMode = isRunBusy && (hasDraft || sending);
      const sendLabel = optionChangePending ? 'モデル・思考レベルを変更中'
        : isFollowupSendMode ? 'フォローアップとして送信' : '送信';

      const handleSubmit = async (e?: React.FormEvent) => {
        e?.preventDefault();
        if (!canSend) return;

        // Dismiss the soft keyboard and show the submitted message
        textareaRef.current?.blur();
        if (
          typeof document !== 'undefined' &&
          document.activeElement instanceof HTMLElement &&
          composerInnerRef.current?.contains(document.activeElement)
        ) {
          document.activeElement.blur();
        }
        onPromptSubmitting?.();

        const submitDraftKey = currentDraftKeyRef.current;
        const submitDraftResetToken = currentDraftResetTokenRef.current;
        const submitProjectId = submitDraftKey === '__new__' ? draftProjectId ?? undefined : undefined;
        pendingDraftKeyRef.current = submitDraftKey;
        const toSendAttachments = stagedAttachments;
        const savedInput = inputText;
        const recoveryEventId = recoveryEventIdRef.current;
        recoveryEventIdRef.current = undefined;
        saveDraft(submitDraftKey);
        inputTextRef.current = '';
        stagedAttachmentsRef.current = [];
        setSending(true);
        setUiNotice(null);
        setInputText('');
        setStagedAttachments([]);
        setToolPanel(null);
        setSlashDismissed(false);

        try {
          await onSendPrompt(savedInput, toSendAttachments, undefined, recoveryEventId, (chatId) => {
            pendingDraftKeyRef.current = chatId;
          });
        } catch (err) {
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
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;

        if (toolPanel === 'add' && (e.key === 'Enter' || e.key === 'ArrowDown')) {
          e.preventDefault();
          visibleMenuButtons(toolPanelRef.current)[0]?.focus();
          return;
        }
        if (slashOpen) {
          if (browsingSkills && !choices.length && e.key === 'Enter') {
            e.preventDefault();
            closeTools();
            return;
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            closeTools();
            return;
          }
          if (choices.length > 0) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              const count = choices.length;
              const nextIdx = activeChoiceIndex < 0
                ? (step > 0 ? 0 : count - 1) : (activeChoiceIndex + step + count) % count;
              const list = slashListRef.current;
              const item = list?.children[nextIdx];
              if (list && item instanceof HTMLElement) {
                const top = item.offsetTop;
                const bottom = top + item.offsetHeight;
                list.scrollTop = Math.max(bottom - list.clientHeight, Math.min(list.scrollTop, top));
              }
              setActiveChoiceKey(choiceKey(choices[nextIdx]));
              return;
            }
            if ((e.key === 'Tab' || (e.key === 'Enter' && (slashMatch || browsingSkills))) && !e.shiftKey) {
              e.preventDefault();
              const chosen = choices[activeChoiceIndex];
              if (chosen) acceptChoice(chosen);
              return;
            }
          }
        }

        if (e.key !== 'Enter') return;
        if (slashOpen) {
          e.preventDefault();
          return; // A pending or empty suggestion menu must never send the draft.
        }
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

      const pickerScope = chatId ?? `draft:${draftResetToken}`;
      const pickerAvailable = effortOptions.length > 0 || modelOptions.length > 0;
      const showPicker = optionsLoading || pickerAvailable || Boolean(currentModelValue || currentEffortValue);
      const {open:pickerOpen,setOpen:setPickerOpen}=useComposerPicker(pickerScope,pickerAvailable);
      const closedPickerError = pickerOpen ? null : optionChangeError;
      const activeNotice = uiNotice || actionError;
      const isErrorNotice = !uiNotice && Boolean(actionError);

      return (
        <div
          className="composer-dock model-composer-dock"
          onPointerDown={event => {
            // On mobile a blur can collapse the empty composer between press
            // and release, moving the notice or jump button out from under the tap.
            if (document.documentElement.dataset.layoutMode === 'mobile' &&
                document.activeElement?.matches('.composer-box textarea, .effort-trigger-btn, .composer-icon-btn:focus-visible') &&
                event.target instanceof Element &&
                event.target.closest('.composer-notice button, .composer-jump-latest')) {
              event.preventDefault();
            }
          }}
        >
          {jumpToLatest && (
            <ShellButton type="button" className="composer-jump-latest" onClick={jumpToLatest}>
              <span aria-hidden="true">↓</span> 最新へ
            </ShellButton>
          )}
          <div className="composer-inner" ref={composerInnerRef}>
            {stopNotice && (
              <div className="composer-notice composer-stop-state" role="status" data-stop-phase={stopNotice.phase}>
                <span>{stopNotice.wasQueued && stopNotice.phase === 'cancelled' ? '待機を取り消しました' : STOP_FEEDBACK[stopNotice.phase]}</span>
                {onCheckStopStatus && (stopNotice.phase === 'waiting' || stopNotice.phase === 'unknown') && (
                  <ShellButton type="button" className="chip-btn" onClick={() => onCheckStopStatus(stopNotice.runId)}>状態を確認</ShellButton>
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
                      <V87ChatKit.Writing readOnly value={prompt.text} aria-label="再試行できない依頼の本文"
                        style={{ display: 'block', width: '100%', marginBottom: 6 }} />
                    )}
                    {prompt.attachments.length > 0 && (
                      <p>添付ファイル（復元できません）: {prompt.attachments.map((file) => file.filename).join('、')}</p>
                    )}
                    {prompt.text && (
                      <ShellButton type="button" className="btn btn-secondary btn-sm" onClick={async () => {
                        setUiNotice(await copyTextToClipboard(prompt.text) ? '依頼の本文をコピーしました。' : '本文を選択してコピーしてください。');
                      }}>本文をコピー</ShellButton>
                    )}
                    <ShellButton type="button" className="btn btn-secondary btn-sm"
                      onClick={() => onDismissUnavailablePrompt?.(prompt.clientMessageId)}>この依頼を破棄</ShellButton>
                  </div>
                ) : prompt.chatId === chatId ? (
                  <>
                    <span>
                      送信結果を確認できません。同じ依頼として再試行できます。
                      {prompt.text && ` 「${prompt.text.slice(0, 80)}」`}
                      {prompt.attachments.map((file) => ` [${file.filename}]`).join('')}
                      {prompt.retryFailureMessage && <strong style={{ display: 'block' }}>前回の再試行: {prompt.retryFailureMessage}</strong>}
                    </span>
                    <ShellButton type="button" className="btn btn-secondary btn-sm"
                      disabled={sending || uploadingHere || retryingPrompt !== null}
                      onClick={() => void retryUnconfirmedPrompt(prompt)}>
                      {retryingPrompt === prompt.clientMessageId ? '送信結果を確認中…' : '同じ依頼を再試行'}
                    </ShellButton>
                  </>
                ) : (
                  <ShellButton type="button" className="btn btn-secondary btn-sm"
                    onClick={() => onOpenPendingPromptChat?.(prompt.chatId)}>
                    送信結果を確認できないチャットを開く
                  </ShellButton>
                )}
              </div>
            ))}
            {hasDraft && recoveryEventIdRef.current && (
              <div className="composer-notice" data-active-recovered-draft="true">
                <span>未送信の依頼を復元しました。</span>
                <ShellButton type="button" className="btn btn-ghost btn-sm"
                  disabled={sending || uploading}
                  onClick={handleDiscardActiveRecovery}>
                  復元した依頼を破棄
                </ShellButton>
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
                  <ShellButton
                    type="button"
                    className="btn btn-secondary btn-sm"
                    style={{ whiteSpace: 'nowrap' }}
                    onClick={handleRestoreHeldRecoveredDraft}
                  >
                    前回の依頼を復元
                  </ShellButton>
                  <ShellButton
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ whiteSpace: 'nowrap' }}
                    onClick={handleDiscardHeldRecoveredDraft}
                  >
                    破棄
                  </ShellButton>
                </div>
              </div>
            )}
            {builtinReadinessError && (
              <V87ChatKit.Notice className="composer-notice is-error" role="alert"
                data-builtin-readiness-error={builtinReadinessError.code}
                style={{ flexWrap: 'wrap', gap: '8px', alignItems: 'center' }}>
                <span style={{ flex: '1 1 220px', minWidth: 0 }}>
                  {builtinReadinessError.message}
                </span>
                {onRetryBuiltinReadiness && (
                  <ShellButton type="button" className="btn btn-secondary btn-sm"
                    disabled={sessionRecoveryBusy || sending || uploading}
                    onClick={() => void onRetryBuiltinReadiness()}>
                    準備を再試行
                  </ShellButton>
                )}
              </V87ChatKit.Notice>
            )}
            {!builtinReadinessError && sessionRestoreError && (
              <V87ChatKit.Notice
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
                    <ShellButton
                      type="button"
                      className="btn btn-secondary btn-sm"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={sessionRecoveryBusy}
                      onClick={() => void onRetrySessionRestore()}
                    >
                      復元を再試行
                    </ShellButton>
                  )}
                  {onResetChatSession && (
                    <ShellButton
                      type="button"
                      className="btn btn-primary btn-sm"
                      style={{ whiteSpace: 'nowrap' }}
                      disabled={sessionRecoveryBusy}
                      onClick={() => void onResetChatSession()}
                    >
                      新しい会話に切り替え
                    </ShellButton>
                  )}
                </div>
              </V87ChatKit.Notice>
            )}
            <div role={isErrorNotice ? 'alert' : 'status'}>
              {activeNotice && activeNotice !== builtinReadinessError?.message && (
                <div className={`composer-notice ${isErrorNotice ? 'is-error' : ''}`}>
                  <span>{activeNotice}</span>
                  <ShellButton
                    type="button"
                    className="icon-btn-sm"
                    aria-label="通知を閉じる"
                    onClick={() => {
                      if (uiNotice) setUiNotice(null);
                      else onDismissActionError?.();
                    }}
                  >
                    <CloseIcon size={14} />
                  </ShellButton>
                </div>
              )}
            </div>

            {closedPickerError && (
              <V87ChatKit.Notice className="composer-notice is-error" role="alert">
                <span>{closedPickerError}</span>
                <ShellButton
                  type="button"
                  className="icon-btn-sm"
                  aria-label="モデル・思考レベルの通知を閉じる"
                  onClick={onDismissOptionChangeError}
                >
                  <CloseIcon size={14} />
                </ShellButton>
              </V87ChatKit.Notice>
            )}

            {slashOpen && (
              <div ref={toolPanelRef} className="slash-palette composer-choices" id="composer-skills-menu"
                tabIndex={-1} onKeyDown={navigateTools}>
                {choices.length === 0 ? (
                  (!browsingSkills || (!catalogLoading && !catalogError)) && (
                    <V87ChatKit.EmptyMessage className="slash-palette-empty" role="status">
                      {browsingSkills && !mentionQuery ? '利用できるプラグインやスキルはありません' : '一致するコマンドはありません'}
                    </V87ChatKit.EmptyMessage>
                  )
                ) : (
                  <div ref={slashListRef} className="slash-palette-list" role="listbox"
                    aria-label={browsingSkills ? 'プラグインとスキル' : 'スキル・スラッシュコマンド候補'}>
                    {choices.map((choice, idx) => {
                      const plugin = 'displayName' in choice;
                      const skill = !plugin && (choice.scope === 'global' || choice.source === 'skill');
                      const kind = plugin ? 'プラグイン' : skill ? 'スキル' : 'コマンド';
                      const label = plugin ? choice.displayName : browsingSkills ? choice.name : `/${choice.name}`;
                      const Icon = plugin ? PlugIcon : skill ? SparklesIcon : TerminalIcon;
                      return (
                        <ShellButton key={choiceKey(choice)} type="button" role="option"
                          aria-label={`${kind} ${label}`} aria-selected={idx === activeChoiceIndex}
                          className={`slash-palette-item ${idx === activeChoiceIndex ? 'active' : ''}`}
                          onFocus={() => setActiveChoiceKey(choiceKey(choice))}
                          onMouseEnter={() => setActiveChoiceKey(choiceKey(choice))}
                          onPointerDown={keepInputFocus}
                          onClick={() => acceptChoice(choice)}>
                          <Icon size={21} />
                          <span className="choice-name">{label}</span>
                          <span className="choice-kind">{kind}</span>
                        </ShellButton>
                      );
                    })}
                  </div>
                )}
                {browsingSkills && catalogLoading && <V87ChatKit.EmptyMessage className="slash-palette-empty" role="status">候補を読み込み中…</V87ChatKit.EmptyMessage>}
                {browsingSkills && catalogError && (
                  <V87ChatKit.EmptyMessage className="slash-palette-empty" role="status">
                    一部の候補を取得できませんでした
                    {onRetryCatalog && <ShellButton type="button" className="btn btn-secondary btn-sm"
                      onPointerDown={keepInputFocus} onClick={() => onRetryCatalog()}>再試行</ShellButton>}
                  </V87ChatKit.EmptyMessage>
                )}
              </div>
            )}

            <ComposerSurface onSubmit={handleSubmit}
              data-collapsible={!showPicker && !hasDraft && !isRunBusy && !uploadingHere && !pickerOpen && !browsingSkills}>
              <V87ChatKit.Field
                ref={fileInputRef}
                type="file"
                multiple
                hidden
                onChange={(e) => {
                  const list = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  void handleFilesSelected(list);
                }}
              />

              {stagedAttachments.length > 0 && (
                <div className="att-chip-row staged" role="group" aria-label="送信前の添付ファイル">
                  {stagedAttachments.map((att) => isImageAttachment(att)?(
                    <div key={att.artifactId} className="staged-image-item staged-item">
                      <AttachmentImage attachment={att}/>
                      <ShellButton type="button" className="staged-image-remove"
                        aria-label={`${att.filename} を添付から除外`}
                        onClick={()=>setStagedAttachments(prev=>prev.filter(a=>a.artifactId!==att.artifactId))}><CloseIcon size={14}/></ShellButton>
                    </div>
                  ):(
                    <div key={att.artifactId} className="att-chip staged-item">
                      <FileIcon size={13} />
                      <span title={att.filename}>{att.filename}</span>
                      <ShellButton
                        type="button"
                        className="icon-btn-sm"
                        onClick={() =>
                          setStagedAttachments((prev) =>
                            prev.filter((a) => a.artifactId !== att.artifactId)
                          )
                        }
                        aria-label={`${att.filename} を添付から除外`}
                      >
                        <CloseIcon size={12} />
                      </ShellButton>
                    </div>
                  ))}
                </div>
              )}

              <ComposerTextArea
                ref={textareaRef}
                aria-label="メッセージ"
                rows={1}
                value={toolPanel === 'plugins' && inputText === '' ? '@' : inputText}
                onChange={(e) => {
                  setInputText(e.target.value);
                  setToolPanel(null);
                  setSlashDismissed(false);
                }}
                onKeyDown={handleKeyDown}
                onClick={() => { if (toolPanel === 'add') closeTools(); }}
                onPaste={handlePaste}
                placeholder={
                  uploadingHere
                    ? 'ファイルをアップロード中...'
                    : isRunBusy
                      ? '続けて入力'
                      : '質問してみましょう'
                }
                disabled={uploadingHere}
              />

              <ComposerToolbar>
                <div className="composer-toolbar-left">
                  <AddMenu
                    menuRef={toolPanelRef}
                    opened={toolPanel === 'add'}
                    open={() => openTools('add', { detail: 0 } as React.MouseEvent)}
                    close={() => setToolPanel(prev => (prev === 'add' ? null : prev))}
                    items={[
                      <ShellButton key="camera" type="button" className="composer-mobile-action" disabled={uploading} onClick={() => pickFile('camera')}>
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                          <path d="M8 6 9.5 3h5L16 6h3a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H5a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z" />
                          <circle cx="12" cy="13" r="4" />
                        </svg>
                        カメラ
                      </ShellButton>,
                      ...(!combinedPicker ? [
                        <ShellButton key="photos" type="button" className="composer-mobile-action" disabled={uploading} onClick={() => pickFile('photos')}>
                          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                            <rect x="3" y="3" width="18" height="18" rx="4" />
                            <circle cx="15.5" cy="8.5" r="1.9" /><path d="m3 16 4-3.5a3 3 0 0 1 4 0l8 8" />
                          </svg>
                          写真
                        </ShellButton>,
                      ] : []),
                      <ShellButton key="file" type="button" disabled={uploading} aria-label={combinedPicker ? '写真・ファイルを添付' : 'ファイルを添付'} onClick={() => pickFile('file')}>
                        <PaperclipIcon size={22} />
                        {combinedPicker ? '写真・ファイル' : 'ファイル'}
                      </ShellButton>,
                      <ShellButton key="plugins" type="button" onClick={(event: React.MouseEvent) => openTools('plugins', event)}>
                        <PlugIcon size={22} />
                        プラグイン
                      </ShellButton>,
                    ]}
                    trigger={
                      <ShellButton
                        type="button"
                        ref={addButtonRef}
                        className={`composer-icon-btn ${toolPanel ? 'active' : ''}`}
                        onPointerDown={event => event.preventDefault()}
                        onClick={event => toolPanel ? closeTools() : openTools('add', event)}
                        aria-label="追加"
                        aria-expanded={Boolean(toolPanel)}
                        aria-controls={toolPanel === 'add' ? 'composer-add-menu' : browsingSkills ? 'composer-skills-menu' : undefined}
                      >
                        <PlusIcon size={24} />
                      </ShellButton>
                    }
                  />
                  {showPicker && (
                    <EffortBar
                      key={pickerScope}
                      loading={optionsLoading}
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
                      onOpenChange={setPickerOpen}
                      changeError={optionChangeError}
                      onChange={onChangeEffort}
                      onChangeModel={onChangeModel}
                    />
                  )}
                </div>
                <ComposerPane className="composer-toolbar-right">
                  {canStopRun && activeRunId && (
                    <div className="haptic-btn-shell">
                      <ShellButton
                        type="button"
                        className="stop-btn"
                        onClick={() => void onCancelRun(activeRunId)}
                        disabled={stopLocked}
                        title={stopLabel}
                        aria-label={stopLabel}
                      >
                        <StopIcon size={25} />
                      </ShellButton>
                    </div>
                  )}

                  {!showStopOnly && (
                    <ComposerSendButton
                      type="submit"
                      className={`${isFollowupSendMode ? ' followup-btn' : ''}${modelOptionsPending ? ' is-model-loading' : ''}`}
                      disabled={!canSend}
                      loading={modelOptionsPending}
                      aria-busy={modelOptionsPending || undefined}
                      title={sendLabel}
                      aria-label={sendLabel}
                    >
                      {modelOptionsPending ? null : optionChangePending ? (
                        <ComposerSpinner />
                      ) : (
                        <SendIcon size={24} />
                      )}
                    </ComposerSendButton>
                  )}
                </ComposerPane>
              </ComposerToolbar>
            </ComposerSurface>
            <span className="composer-loading-status" role="status">
              {modelOptionsPending ? 'モデルを読み込み中' : ''}
            </span>

            {isFollowupSendMode && (
              <div className="composer-draft-scope">
                <span>{activeRunQueued ? '先に送った依頼は取り消しません。' : '送信しても今の応答は止まりません。'}</span>
              </div>
            )}
          </div>
        </div>
      );
    }
  )
);

const EMPTY_ELICITATIONS: PendingElicitationRecord[] = [];

export const ChatView: React.FC<ChatViewProps> = React.memo(({
  chat,
  composerChatId,
  composerDraftBridge,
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
  plugins,
  skillChoices,
  catalogLoading,
  catalogError,
  onRetryCatalog,
  optionsLoading,
  draftResetToken = 0,
  deletedDraftChats,
  isDraftChat = false,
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
  userId,
  onSaveUiAsArtifact,
}) => {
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
  const menuPointerDownRef = useRef(false);
  const releaseTouchCopyGuardRef = useRef<(() => void) | null>(null);
  const copyMenuRef = useRef<HTMLDivElement>(null);
  const [retainedMenu,setRetainedMenu]=useState<{scope:typeof composerChatId;menu:LongPressMenuState}|null>(null);
  const activeMenu=retainedMenu&&retainedMenu.scope===composerChatId?longPressMenu:null;
  const menuPresent=usePopupPresence(copyMenuRef,!!activeMenu);
  useLayoutEffect(()=>{if(retainedMenu?.scope!==composerChatId||!menuPresent)setRetainedMenu(null)},[retainedMenu,menuPresent,composerChatId]);
  const renderedMenu=retainedMenu&&retainedMenu.scope===composerChatId&&retainedMenu.menu.source.isConnected?retainedMenu.menu:null;

  const chatViewRef = useRef<HTMLDivElement>(null);
  const messagesScrollRef = useRef<HTMLDivElement | null>(null);
  const messagesRailRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<ChatComposerHandle>(null);
  useLayoutEffect(()=>{
    if(!composerDraftBridge)return;
    const append=(chatId:string,text:string)=>chatId===composerChatId
      ? composerRef.current?.appendDraft(text)??false : false;
    composerDraftBridge.current=append;
    return ()=>{if(composerDraftBridge.current===append)composerDraftBridge.current=null;};
  },[composerDraftBridge,composerChatId]);

  const [readingHistory, setReadingHistory] = useState(false);
  const isNearBottomRef = useRef(true);
  // Distinguish the scroll position from ownership: reaching the tail does not
  // surrender a reader-controlled viewport. Only an explicit navigation does.
  const readerOwnsViewportRef = useRef(false);
  const jumpFrame=useRef<number|null>(null);
  const cancelJump=useCallback(()=>{if(jumpFrame.current!==null){cancelAnimationFrame(jumpFrame.current);jumpFrame.current=null}},[]);
  const claimReaderViewport = useCallback(() => { cancelJump();readerOwnsViewportRef.current = true; }, [cancelJump]);
  const observedScrollRef = useRef<ReturnType<typeof readTranscriptScroll> | null>(null);
  const readerScrollIntentAt = useRef(-Infinity);
  const readerTouch = useRef<{ x: number; y: number } | null>(null);
  const scrollRafRef = useRef<number | null>(null);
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

  const scheduleScrollToBottom = useCallback(() => {
    if(jumpFrame.current!==null)return;
    if (!isNearBottomRef.current && !readerOwnsViewportRef.current) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = window.requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = messagesScrollRef.current;
      if (!el||jumpFrame.current!==null) return;
      // A gesture can occur after this frame was scheduled. Recheck the
      // owner before any scroll write, but still keep the jump control current.
      if (readerOwnsViewportRef.current) {
        observedScrollRef.current = readTranscriptScroll(el);
        const atTail = el.scrollHeight - el.scrollTop - el.clientHeight <= CHAT_TAIL_THRESHOLD_PX;
        isNearBottomRef.current = atTail;
        setReadingHistory(!atTail);
        return;
      }
      if (!isNearBottomRef.current) return;
      if (hasFocusedInlineAnswerInput(el)) {
        // Content arriving below the focused field can move the tail away
        // without a scroll event. Keep that field anchored and expose the
        // same explicit way back as when the reader scrolls up voluntarily.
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

  const handleComposerHomeHeight = useCallback((height: number) => {
    const view = chatViewRef.current;
    if (!view) return;
    const value = `${height}px`;
    if (view.style.getPropertyValue('--chat-composer-height') === value) return;
    view.style.setProperty('--chat-composer-height', value);
    scheduleScrollToBottom();
  }, [scheduleScrollToBottom]);

  const handleActivityToggle = useCallback((summary: HTMLElement) => {
    const el = messagesScrollRef.current;
    if (!el) return;
    claimReaderViewport();
    return () => {
      if (!summary.isConnected || messagesScrollRef.current !== el) return;
      observedScrollRef.current = readTranscriptScroll(el);
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
      const atTail = distance <= CHAT_TAIL_THRESHOLD_PX;
      isNearBottomRef.current = atTail;
      setReadingHistory(!atTail);
    };
  }, [claimReaderViewport]);

  const interactiveUiContext = useMemo<InteractiveUiContext | undefined>(
    () =>
      chat?.id && userId
        ? {
            nativeActionHost: {scope: JSON.stringify([userId,chat.id]),send:(text:string)=>onSendPrompt(text,[],undefined,undefined,undefined,{userId,chatId:chat.id}),resolveImage:nativeImageResolver(artifacts,userId,chat.id)},
            renderDocument: (document, chartRevisions) => (
              <RenderBoundary fallback={<div role="note">このインタラクティブUIを読み込めませんでした。</div>}>
                <Suspense
                  fallback={
                    <div className="rich-inline-pending" role="status">
                      UIを読み込み中...
                    </div>
                  }
                >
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
                </Suspense>
              </RenderBoundary>
            ),
          }
        : undefined,
    [chat?.id, userId, artifacts, openArtifactById, onSaveUiAsArtifact, sendRichChatMessage, onSendPrompt, handleActivityToggle]
  );

  const handlePromptSubmitting = useCallback(() => {
    cancelJump();
    readerOwnsViewportRef.current = false;
    readerScrollIntentAt.current = -Infinity;
    isNearBottomRef.current = true;
    setReadingHistory(false);
    const el = messagesScrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      observedScrollRef.current = readTranscriptScroll(el);
    }
    scheduleScrollToBottom();
  }, [scheduleScrollToBottom,cancelJump]);

  const jumpToLatest=useCallback(()=>{
    cancelJump();
    const el=messagesScrollRef.current;
    if(!el||matchMedia('(prefers-reduced-motion: reduce)').matches){handlePromptSubmitting();return}
    readerOwnsViewportRef.current=false;readerScrollIntentAt.current=-Infinity;
    const start=el.scrollTop,began=performance.now();
    const frame=(now:number)=>{
      if(!el.isConnected){jumpFrame.current=null;return}
      const t=Math.min(1,(now-began)/260),eased=1-Math.pow(1-t,3);
      el.scrollTop=start+(Math.max(0,el.scrollHeight-el.clientHeight)-start)*eased;
      observedScrollRef.current=readTranscriptScroll(el);
      if(t<1)jumpFrame.current=requestAnimationFrame(frame);
      else{jumpFrame.current=null;isNearBottomRef.current=true;setReadingHistory(false);scheduleScrollToBottom();}
    };
    jumpFrame.current=requestAnimationFrame(frame);
  },[cancelJump,handlePromptSubmitting,scheduleScrollToBottom]);

  const handleMessagesScroll = useCallback(() => {
    const el = messagesScrollRef.current;
    if (!el) return;
    const previous = observedScrollRef.current;
    const current = readTranscriptScroll(el);
    observedScrollRef.current = current;
    const distance = current.height - current.top - current.viewport;
    if (distance <= CHAT_TAIL_THRESHOLD_PX) {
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
  }, [scheduleScrollToBottom]);

  const lastMsg = messages[messages.length - 1];
  const lastMsgToolSummary = useMemo(
    () => (lastMsg?.toolCalls ?? []).map((t) => `${t.toolCallId}:${t.status}`).join('|'),
    [lastMsg?.toolCalls]
  );

  useEffect(() => {
    const chatChanged = prevScrollChatIdRef.current !== composerChatId;
    prevScrollChatIdRef.current = composerChatId;

    if (chatChanged) {
      cancelJump();
      readerOwnsViewportRef.current = false;
      setReadingHistory(false);
      isNearBottomRef.current = true;
      observedScrollRef.current = null;
      readerScrollIntentAt.current = -Infinity;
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
    scheduleScrollToBottom,cancelJump,
  ]);

  useEffect(() => {
    const scrollEl = messagesScrollRef.current;
    const railEl = messagesRailRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;

    const ro = new ResizeObserver(() => {
      scheduleScrollToBottom();
    });
    ro.observe(scrollEl);
    if (railEl) ro.observe(railEl);

    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    const onVvResize = () => {
      scheduleScrollToBottom();
    };
    vv?.addEventListener('resize', onVvResize);

    return () => {
      ro.disconnect();
      vv?.removeEventListener('resize', onVvResize);
    };
  }, [scheduleScrollToBottom]);

  useEffect(() => {
    return () => {
      cancelJump();
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, []);

  const openAttachmentRef = useCallback(
    (att: AttachmentRef) => {
      const found = artifactsByIdRef.current.get(att.artifactId);
      if (found) {
        onOpenArtifact(found);
        return;
      }
      void api
        .getArtifact(att.artifactId)
        .then((res) => {
          onOpenArtifact(res.artifact);
        })
        .catch(() => {
          composerRef.current?.showNotice('ファイルが見つかりませんでした。');
        });
    },
    [onOpenArtifact]
  );

  const handleResolveError = useCallback((message: string) => {
    composerRef.current?.showNotice(message);
  }, []);

  useEffect(() => {
    setLongPressMenu(null);
  }, [chat?.id]);

  const isTouchCopyMenuOpen = longPressMenu?.isTouch === true;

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
    if (!renderedMenu || !menu || !scroller) return;

    const release = bindPopup(menu, renderedMenu.source, {
      align: renderedMenu.alignEnd ? 'end' : 'start',
      boundary: scroller,
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setLongPressMenu(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      release();
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [renderedMenu]);

  const handleOpenLongPressMenu = useCallback((menu: LongPressMenuState) => {
    menuPointerDownRef.current = false;
    setRetainedMenu({scope:composerChatId,menu});setLongPressMenu(menu);
  }, [composerChatId]);

  const modelOption = useMemo(
    () =>
      sessionOptions?.configOptions.find(
        (o) => o.id === sessionOptions.modelOptionId
      ),
    [sessionOptions]
  );
  const effortOption = useMemo(
    () =>
      sessionOptions?.configOptions.find(
        (o) => o.id === sessionOptions.effortOptionId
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

  return (
    <MapChatLayout
      chatViewRef={chatViewRef}
      scope={JSON.stringify([userId, chat?.id])}
      messages={messages}
      className="chat-view"
      onDragOver={(e: React.DragEvent) => {
        e.preventDefault();
        chatViewRef.current?.classList.add('drag-over');
      }}
      onDragLeave={(e: React.DragEvent) => {
        const related = e.relatedTarget as Node | null;
        if (!related || !e.currentTarget.contains(related)) {
          chatViewRef.current?.classList.remove('drag-over');
        }
      }}
      onDrop={(e: React.DragEvent) => {
        e.preventDefault();
        chatViewRef.current?.classList.remove('drag-over');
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
          <ShellButton mobileVariant="secondary"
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
          </ShellButton>
          {projectSyncError && projectSyncError.chatId === chat?.id && (
            <span role="alert">{projectSyncError.message}</span>
          )}
        </div>
      )}

      <div
        ref={messagesScrollRef}
        className="messages-scroll"
        tabIndex={-1}
        onScroll={handleMessagesScroll}
        onPointerDownCapture={claimReaderViewport}
        onClickCapture={claimReaderViewport}
        onWheelCapture={(event) => {
          claimReaderViewport();
          if (!event.ctrlKey && !event.shiftKey && event.deltaY < 0 && -event.deltaY > Math.abs(event.deltaX) &&
            !childCanScrollUp(event.target, event.currentTarget)) readerScrollIntentAt.current = performance.now();
        }}
        onTouchStartCapture={(event) => {
          claimReaderViewport();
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
            if (dy > dx && !childCanScrollUp(event.target, event.currentTarget)) {
              readerScrollIntentAt.current = performance.now();
            }
          }
          readerTouch.current = point ? { x: point.clientX, y: point.clientY } : null;
        }}
        onTouchEndCapture={() => { readerTouch.current = null; }}
        onTouchCancelCapture={() => { readerTouch.current = null; }}
        onKeyDownCapture={(event) => {
          claimReaderViewport();
          if (event.target === event.currentTarget &&
            (['ArrowUp', 'PageUp', 'Home'].includes(event.key) || (event.key === ' ' && event.shiftKey))) {
            readerScrollIntentAt.current = performance.now();
          }
        }}
      >
        <div ref={messagesRailRef} className="messages-rail">
          {chatLoadError && (
            <V87ChatKit.Notice className="error-box chat-load-error" role="alert">
              <span>{chatLoadError}</span>
              {onRetryLoadChat && (
                <ShellButton mobileVariant="secondary"
                  type="button"
                  className="btn btn-secondary btn-xs"
                  onClick={onRetryLoadChat}
                >
                  再読み込み
                </ShellButton>
              )}
            </V87ChatKit.Notice>
          )}
          {messages.length === 0 ? (
            chatLoadError ? null : (
              <div className="welcome-empty">
                {project ? (
                  <>
                    <h2>{project.name}</h2>
                    {(project.description || project.files.length > 0) && (
                      <p className="muted-sm">
                        {project.description || `共有資料 (${project.files.length}件) が参照可能です。`}
                      </p>
                    )}
                  </>
                ) : null}
              </div>
            )
          ) : (
            messages.map((msg) => (
              <MapChatMessage
                key={getMessageKey(msg)}
                id={msg.id}
                eligible={msg.role === 'assistant' && msg.userId === userId && msg.chatId === chat?.id}
              >
                <MessageRow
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
                  onOpenArtifact={onOpenArtifact}
                  onOpenAttachment={openAttachmentRef}
                  onPermissionUpdated={onPermissionUpdated}
                  onElicitationUpdated={onElicitationUpdated}
                  onResolveError={handleResolveError}
                  onActivityToggle={handleActivityToggle}
                  onOpenLongPressMenu={handleOpenLongPressMenu}
                  interactiveUi={msg.role==='assistant' && msg.userId===userId && msg.chatId===chat?.id ? interactiveUiContext : undefined}
                />
              </MapChatMessage>
            ))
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
      </div>

      <MapChatComposer onHomeHeightChange={handleComposerHomeHeight}>
        <ChatComposer
          key={draftOwnerId}
        ownerId={draftOwnerId}
        draftProjectId={draftProjectId}
        ref={composerRef}
        chatId={composerChatId ?? undefined}
        isDraftChat={isDraftChat}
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
        plugins={plugins}
        skillChoices={skillChoices}
        catalogLoading={catalogLoading}
        catalogError={catalogError}
        onRetryCatalog={onRetryCatalog}
        optionsLoading={optionsLoading}
        isRunBusy={isRunBusy}
        activeRunId={activeRun?.id ?? null}
        activeRunQueued={activeRun?.status === 'queued'}
        stopNotice={stopNotice}
        onCheckStopStatus={onCheckStopStatus}
        draftResetToken={draftResetToken}
        deletedDraftChats={deletedDraftChats}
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
        onPromptSubmitting={handlePromptSubmitting}
        jumpToLatest={readingHistory ? () => {
          jumpToLatest();
          messagesScrollRef.current?.focus({ preventScroll: true });
        } : undefined}
        />
      </MapChatComposer>

      {renderedMenu&&menuPresent&&typeof document !== 'undefined' &&
        createPortal(
          <div
            role="presentation" inert={!activeMenu} aria-hidden={!activeMenu||undefined}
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
            <div className="msg-context-backdrop" data-closing={!activeMenu||undefined} onClick={() => setLongPressMenu(null)} />
            <ShellPopoverSurface ref={copyMenuRef} className="msg-context-menu" role="menu" aria-label="メッセージ操作">
              <ShellButton
                type="button"
                role="menuitem"
                className="msg-context-item"
                onClick={() => {
                  if(!activeMenu)return;
                  const copy = activeMenu.copy;
                  // The clipboard fallback selects its own textarea synchronously.
                  releaseTouchCopyGuardRef.current?.();
                  setLongPressMenu(null);
                  void copy();
                }}
              >
                <CopyIcon size={15} />
                <span>コピーする</span>
              </ShellButton>
            </ShellPopoverSurface>
          </div>,
          document.body
        )}
    </MapChatLayout>
  );
});
