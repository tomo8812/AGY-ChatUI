import React, { useEffect, useRef, useState } from 'react';
import type { WsConnectionStatus } from '../api/ws';
import type {
  AgyProfile,
  ChatRecord,
  QuotaSnapshotRecord,
} from '../types';
import { ComposeIcon, GaugeIcon, PlugIcon, SidebarPanelIcon, SparklesIcon } from './Icons';
import { QuotaPopover } from './QuotaPopover';
import { quotaModelBuckets, quotaRemaining, quotaResetPassed, quotaSnapshotStale } from './quotaPresentation';

interface HeaderBarProps {
  activeChat: ChatRecord | null;
  selectedModelId: string;
  modelIsSavedOnly?: boolean;
  agyProfile: AgyProfile | null;
  quota: QuotaSnapshotRecord | null;
  quotaRefreshing: boolean;
  quotaError?: string | null;
  wsStatus: WsConnectionStatus;
  onOpenSidebar: () => void;
  onNewChat: () => void;
  onOpenChatSkills?: () => void;
  onOpenChatMcp?: () => void;
  onRefreshQuota: () => void;
  onOpenQuotaPopover?: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = React.memo(({
  activeChat,
  selectedModelId,
  modelIsSavedOnly = false,
  agyProfile,
  quota,
  quotaRefreshing,
  quotaError,
  wsStatus,
  onOpenSidebar,
  onNewChat,
  onOpenChatSkills,
  onOpenChatMcp,
  onRefreshQuota,
  onOpenQuotaPopover,
}) => {
  const [quotaOpen, setQuotaOpen] = useState(false);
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
  // Distinct time windows remain separate in the popover.
  const quotaPillText = primaryPct === null ? '利用枠'
    : single?.scope === 'shared' ? `共有枠 ${primaryPct}%` : `利用枠 ${primaryPct}%`;
  const syncText = wsStatus === 'reconnecting' ? '再接続中…'
    : wsStatus === 'synchronizing' ? '同期中…' : '接続中…';

  return (
    <header className="header-bar">
      <div className="header-left">
        <button
          type="button"
          className="circle-icon-btn mobile-only"
          onClick={onOpenSidebar}
          aria-label="メニューを開く"
          aria-controls="main-sidebar"
          title="サイドバーを開く"
        >
          <SidebarPanelIcon size={19} />
        </button>

        <div className="header-title-fallback truncate hide-xs">
          {activeChat ? activeChat.title : 'Antigravity'}
        </div>
      </div>

      <div className="header-center">
        {wsStatus !== 'connected' && (
          <span className="sync-badge warn" role="status" title={`リアルタイム: ${syncText}`}>
            {syncText}
          </span>
        )}

        <div className="quota-anchor" ref={quotaAnchorRef}>
          <button
            type="button"
            ref={quotaTriggerRef}
            className={`pill-btn ${quotaOpen ? 'active' : ''}`}
            onClick={() => {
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
            <span>{quotaPillText}</span>
            {primaryPct !== null && (
              <span className="pill-mini-bar" aria-hidden="true">
                <span
                  className={`pill-mini-fill ${primaryPct <= 15 ? 'low' : primaryPct <= 40 ? 'mid' : 'high'}`}
                  style={{ width: `${Math.max(0, Math.min(100, primaryPct))}%` }}
                />
              </span>
            )}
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
      </div>

      <div className="header-right">
        {onOpenChatSkills && (
          <button
            type="button"
            className="circle-icon-btn"
            onClick={onOpenChatSkills}
            aria-label="このチャットのスキル"
            title="このチャットのスキル"
          >
            <SparklesIcon size={16} />
          </button>
        )}
        {onOpenChatMcp && (
          <button
            type="button"
            className="circle-icon-btn"
            onClick={onOpenChatMcp}
            aria-label="このチャットのMCP（管理者）"
            title="このチャットのMCP（管理者）"
          >
            <PlugIcon size={16} />
          </button>
        )}
        <button
          type="button"
          className="circle-icon-btn"
          onClick={onNewChat}
          aria-label="新しいチャット"
          title="新しいチャットを開始"
        >
          <ComposeIcon size={17} />
        </button>
      </div>
    </header>
  );
});
