import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { WsConnectionStatus } from '../api/ws';
import type {
  ChatRecord,
  QuotaSnapshotRecord,
} from '../types';
import { ComposeIcon, GaugeIcon, PlugIcon, SearchIcon, SidebarPanelIcon, SparklesIcon } from './Icons';
import { QuotaPopover } from './QuotaPopover';
import type { TranscriptFind } from './TranscriptFind';
import { quotaModelBuckets, quotaRemaining, quotaResetPassed, quotaSnapshotStale } from './quotaPresentation';

const findReturnMedia = '(prefers-reduced-motion: no-preference) and (forced-colors: none)';

interface HeaderBarProps {
  suspended?: boolean;
  activeChat: ChatRecord | null;
  toolsScope: string;
  selectedModelId: string;
  modelIsSavedOnly?: boolean;
  quota: QuotaSnapshotRecord | null;
  quotaRefreshing: boolean;
  quotaError?: string | null;
  wsStatus: WsConnectionStatus;
  onOpenSidebar: () => void;
  onNewChat: () => void;
  onOpenTranscriptFind?: () => void;
  transcriptFind?: React.ReactNode;
  onOpenChatSkills?: () => void;
  onOpenChatMcp?: () => void;
  onRefreshQuota: () => void;
  onOpenQuotaPopover?: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = React.memo(({
  suspended = false,
  activeChat,
  toolsScope,
  selectedModelId,
  modelIsSavedOnly = false,
  quota,
  quotaRefreshing,
  quotaError,
  wsStatus,
  onOpenSidebar,
  onNewChat,
  onOpenTranscriptFind,
  transcriptFind,
  onOpenChatSkills,
  onOpenChatMcp,
  onRefreshQuota,
  onOpenQuotaPopover,
}) => {
  const headerRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const header = headerRef.current;
    const pane = header?.parentElement;
    if (!header || !pane) return;
    // Match the native header's rendered height, including device insets and
    // text resizing. Apply both sides of the offset without altering scroll state.
    const syncHeight = () => pane.style.setProperty(
      '--transcript-header-block-size', `${header.getBoundingClientRect().height}px`,
    );
    syncHeight();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncHeight) : null;
    observer?.observe(header, { box: 'border-box' });
    return () => {
      observer?.disconnect();
      pane.style.removeProperty('--transcript-header-block-size');
    };
  }, [wsStatus]);
  const wasFinding = useRef(false);
  const [quotaOpen, setQuotaOpen] = useState(false);
  const [toolsForChat, setToolsForChat] = useState<string | null>(null);
  const toolsOpen = !suspended && toolsForChat === toolsScope;
  const [findTransfer, setFindTransfer] = useState<{ scope: string; top: number; right: number; width: number } | null>(null);
  const departing = Boolean(!suspended && transcriptFind && findTransfer?.scope === toolsScope);
  const toolsId = React.useId();
  const toolsAnchor = useRef<HTMLDivElement>(null);
  const rightControls = useRef<HTMLDivElement>(null);
  const toolsTrigger = useRef<HTMLButtonElement>(null);
  const toolFocusScope = useRef(toolsScope);
  const [findReturnScope, setFindReturnScope] = useState<string | null>(null);
  const returningFind = Boolean(!suspended && !transcriptFind && findReturnScope === toolsScope);

  useLayoutEffect(() => {
    if (findReturnScope !== null && !returningFind) setFindReturnScope(null);
  }, [findReturnScope, returningFind]);

  useEffect(() => {
    if (!returningFind) return;
    const media = window.matchMedia(findReturnMedia);
    const clear = () => { if (!media.matches) setFindReturnScope(null); };
    clear();
    media.addEventListener('change', clear);
    return () => media.removeEventListener('change', clear);
  }, [returningFind]);

  // Explicit close is distinct from a capsule disappearing on navigation.
  // Keep the existing close/rail restoration in the same user action.
  const findSurface = React.isValidElement<React.ComponentProps<typeof TranscriptFind>>(transcriptFind)
    && typeof transcriptFind.props.onClose === 'function'
    ? React.cloneElement(transcriptFind, {
        onClose: () => {
          const { dataset } = document.documentElement;
          if (!suspended && dataset.layoutMode === 'mobile' && dataset.deviceClass === 'mobile-touch' &&
              window.matchMedia(findReturnMedia).matches) setFindReturnScope(toolsScope);
          transcriptFind.props.onClose();
        },
      })
    : transcriptFind;

  useLayoutEffect(() => {
    if (wasFinding.current && !transcriptFind && toolFocusScope.current === toolsScope && !suspended) {
      toolsTrigger.current?.focus({ preventScroll: true });
    }
    wasFinding.current = Boolean(transcriptFind);
    toolFocusScope.current = toolsScope;
  }, [transcriptFind, toolsScope, suspended]);

  useEffect(() => {
    // The disclosure belongs to a visit, not a saved preference for each chat.
    // Keyboard and notification navigation do not necessarily emit pointerdown.
    setToolsForChat(null);
  }, [toolsScope]);

  useEffect(() => {
    if (!toolsOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!toolsAnchor.current?.contains(event.target as Node)) setToolsForChat(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !toolsTrigger.current?.getClientRects().length) return;
      event.preventDefault();
      setToolsForChat(null);
      toolsTrigger.current?.focus({ preventScroll: true });
    };
    window.addEventListener('pointerdown', onPointer);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointer);
      window.removeEventListener('keydown', onKey);
    };
  }, [toolsOpen]);

  const chooseTool = (operation: () => void) => {
    if (toolsOpen && toolsTrigger.current?.getClientRects().length) {
      toolsTrigger.current.focus({ preventScroll: true });
    }
    setToolsForChat(null);
    operation();
  };

  useEffect(() => {
    if (!findTransfer) return;
    const timeout = window.setTimeout(() => setFindTransfer(null), 260);
    return () => window.clearTimeout(timeout);
  }, [findTransfer]);

  const openFindFromTools = (operation: () => void) => {
    const root = document.documentElement;
    const canBlend = toolsOpen && root.dataset.layoutMode === 'mobile' &&
      root.dataset.deviceClass === 'mobile-touch' &&
      window.matchMedia('(prefers-reduced-motion: no-preference) and (forced-colors: none)').matches;
    const header = canBlend ? headerRef.current?.getBoundingClientRect() : undefined;
    const outgoing = canBlend ? rightControls.current?.getBoundingClientRect() : undefined;
    // Focus must stay on the trusted tap, not an animation callback on iOS.
    // The old menu is only a visual layer; it immediately stops taking input.
    flushSync(() => {
      setFindTransfer(header && outgoing ? { scope: toolsScope, top: outgoing.top - header.top,
        right: header.right - outgoing.right, width: outgoing.width } : null);
      chooseTool(operation);
    });
  };

  const quotaAnchorRef = useRef<HTMLDivElement>(null);
  const quotaTriggerRef = useRef<HTMLButtonElement>(null);
  const quotaPanelId = React.useId();
  const [quotaTime, setQuotaTime] = useState(Date.now);

  useEffect(() => {
    if (!quota) return;
    const timer = window.setInterval(() => setQuotaTime(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [quota]);

  const closeQuota = () => {
    setQuotaOpen(false);
    quotaTriggerRef.current?.focus();
  };

  useEffect(() => {
    if (!quotaOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (quotaAnchorRef.current && !quotaAnchorRef.current.contains(e.target as Node)) {
        setQuotaOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setQuotaOpen(false);
        quotaTriggerRef.current?.focus();
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [quotaOpen]);

  const matchedBuckets = quotaModelBuckets(quota, selectedModelId);
  const single = matchedBuckets.length === 1 ? matchedBuckets[0] : null;
  const primaryPct = quota && single && !modelIsSavedOnly && !quotaRefreshing && !quotaError
      && !quotaSnapshotStale(quota, quotaTime) && !quotaResetPassed(single.bucket, quotaTime)
    ? quotaRemaining(single.bucket) : null;
  useLayoutEffect(() => {
    if (!suspended) return;
    setQuotaOpen(false);
    setToolsForChat(null);
  }, [suspended]);

  // Distinct time windows remain separate in the popover.
  const quotaPillText = primaryPct === null ? '利用枠'
    : single?.scope === 'shared' ? `共有枠 ${primaryPct}%` : `利用枠 ${primaryPct}%`;
  const syncText = wsStatus === 'reconnecting' ? '再接続中…'
    : wsStatus === 'synchronizing' ? '同期中…' : '接続中…';

  return (
    <header ref={headerRef} inert={suspended} className="header-bar chat-shell-header"
      data-find-transfer={departing || undefined} data-find-return={returningFind || undefined}
      onPointerDownCapture={returningFind ? () => setFindReturnScope(null) : undefined}
      onKeyDownCapture={returningFind ? () => setFindReturnScope(null) : undefined}>
      <div className="header-left">
        <button
          type="button"
          className="circle-icon-btn mobile-only"
          onClick={onOpenSidebar}
          data-settings-focus-return="mobile"
          aria-label="メニューを開く"
          aria-controls="main-sidebar"
          title="サイドバーを開く"
        >
          <svg className="chat-shell-ios-menu" aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24"
            fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M5 9h14M5 15h8" />
          </svg><SidebarPanelIcon className="chat-shell-panel" size={19} />
        </button>

        <div className="header-title-fallback truncate" title={activeChat?.title}>
          Antigravity
        </div>
      </div>

      {wsStatus !== 'connected' && (
        <span className="sync-badge warn header-connection-state" role="status" title={`リアルタイム: ${syncText}`}>
          {syncText}
        </span>
      )}

      {findSurface}
      <div ref={rightControls} className="header-right" hidden={Boolean(transcriptFind) && !departing}
        inert={Boolean(transcriptFind)} data-find-departing={departing || undefined}
        onAnimationEnd={returningFind ? event => {
          if (event.target === event.currentTarget && event.animationName === 'chat-find-right-shell-return') setFindReturnScope(null);
        } : undefined}
        style={departing && findTransfer ? { top: findTransfer.top, right: findTransfer.right, width: findTransfer.width } : undefined}>
        <div className="quota-anchor" ref={quotaAnchorRef}>
          <button
            type="button"
            ref={quotaTriggerRef}
            className={`pill-btn ${quotaOpen ? 'active' : ''}`}
            onClick={() => {
              setToolsForChat(null);
              setQuotaOpen((prev) => {
                const next = !prev;
                if (next) onOpenQuotaPopover?.();
                return next;
              });
            }}
            aria-expanded={quotaOpen}
            aria-haspopup="dialog"
            aria-controls={quotaOpen ? quotaPanelId : undefined}
            aria-label={primaryPct === null ? '利用枠'
              : single?.scope === 'shared' ? `選択モデルが使う共有枠の残り ${primaryPct}%`
                : `利用枠: 選択モデルの残り ${primaryPct}%`}
            title="アカウント別の利用枠を確認"
          >
            <GaugeIcon size={14} />
            <span className="chat-shell-quota-label">
              {primaryPct === null ? quotaPillText : <><span className="chat-shell-quota-kind">{single?.scope === 'shared' ? '共有枠 ' : '利用枠 '}</span>{primaryPct}%</>}
            </span>
          </button>

          {quotaOpen && (
            <QuotaPopover
              id={quotaPanelId}
              quota={quota}
              selectedModelId={selectedModelId}
              modelIsSavedOnly={modelIsSavedOnly}
              refreshing={quotaRefreshing}
              errorMessage={quotaError}
              onRefresh={onRefreshQuota}
              onClose={closeQuota}
            />
          )}
        </div>

        <div className="header-chat-tools-anchor" ref={toolsAnchor}>
            <button type="button" className="circle-icon-btn header-chat-tools-trigger" ref={toolsTrigger}
              aria-label="チャット操作" aria-controls={toolsId} aria-expanded={toolsOpen}
              onClick={() => {
                setQuotaOpen(false);
                setToolsForChat(toolsOpen ? null : toolsScope);
              }}>
              <svg aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
              </svg>
            </button>
          <div id={toolsId} className="header-chat-tools" data-open={toolsOpen} hidden={!toolsOpen && !departing}>
            {activeChat && <div className="header-chat-tool-context" title={activeChat.title}>{activeChat.title}</div>}
            <button type="button" className="circle-icon-btn header-tools-new-mobile"
              onClick={() => chooseTool(onNewChat)} aria-label="新しいチャット" title="新しいチャットを開始">
              <ComposeIcon size={17} /><span className="header-chat-tool-label">新しいチャット</span>
            </button>
            {onOpenTranscriptFind && (
              <button type="button" className="circle-icon-btn"
                aria-label="このチャット内を検索" onClick={() => openFindFromTools(onOpenTranscriptFind)}>
                <SearchIcon size={16} /><span className="header-chat-tool-label">チャット内を検索</span>
              </button>
            )}
            {onOpenChatSkills && (
              <button
                type="button"
                className="circle-icon-btn"
                onClick={() => chooseTool(onOpenChatSkills)}
                aria-label="このチャットのスキル"
                title="このチャットのスキル"
              >
                <SparklesIcon size={16} />
                <span className="header-chat-tool-label">スキル</span>
              </button>
            )}
            {onOpenChatMcp && (
              <button
                type="button"
                className="circle-icon-btn"
                onClick={() => chooseTool(onOpenChatMcp)}
                aria-label="このチャットのMCP（管理者）"
                title="このチャットのMCP（管理者）"
              >
                <PlugIcon size={16} />
                <span className="header-chat-tool-label">MCP管理</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </header>
  );
});
