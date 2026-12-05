import React from 'react';
import type { AgyProfile, QuotaBucket, QuotaSnapshotRecord } from '../types';
import { CloseIcon, RefreshIcon } from './Icons';
import { quotaModelBuckets, quotaRemaining, quotaResetPassed, quotaSnapshotStale } from './quotaPresentation';
import './account-controls.css';

interface QuotaPopoverProps {
  id: string;
  profile: AgyProfile | null;
  quota: QuotaSnapshotRecord | null;
  selectedModelId: string;
  refreshing: boolean;
  errorMessage?: string | null;
  onRefresh: () => void;
  onClose: () => void;
}

function groupLabel(bucket: QuotaBucket): string {
  return bucket.group?.trim() || bucket.model;
}

function timestamp(value: string | number | null): string | null {
  if (value === null || value === 0) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleString('ja-JP', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

export const QuotaPopover: React.FC<QuotaPopoverProps> = ({
  id, profile, quota, selectedModelId, refreshing, errorMessage, onRefresh, onClose,
}) => {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const grouped = React.useMemo(() => {
    const groups = new Map<string, QuotaBucket[]>();
    if (quota?.status === 'ok') for (const bucket of quota.buckets) {
      const name = groupLabel(bucket);
      const items = groups.get(name) ?? [];
      groups.set(name, [...items, bucket]);
    }
    return [...groups];
  }, [quota]);
  const matched = quotaModelBuckets(quota, selectedModelId);
  const matchByBucket = new Map(matched.map(({ bucket, scope }) => [bucket, scope]));
  const fetchedAt = timestamp(quota?.fetchedAt ?? null);
  const stale = Boolean(quota && (errorMessage || quotaSnapshotStale(quota, now)));

  return (
    <div id={id} className="popover-panel account-quota-panel" role="dialog" aria-label="利用枠とアカウント状態">
      <div className="popover-head">
        <div className="popover-head-text">
          <div className="popover-title">利用枠</div>
          <div className="popover-sub truncate">Antigravity{profile?.accountLabel ? ` · ${profile.accountLabel}` : ''}</div>
        </div>
        <div className="row-actions">
          <button type="button" className="icon-btn-sm" onClick={onRefresh} disabled={refreshing}
            aria-label="利用枠を更新" title="公式CLIで最新状態を取得">
            <RefreshIcon size={13} className={refreshing ? 'spin' : ''} />
          </button>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="閉じる">
            <CloseIcon size={14} />
          </button>
        </div>
      </div>
      <div className="popover-body">
        <div className="account-quota-summary">
          <p>選択中のモデル: <strong>{selectedModelId || '未確認'}</strong></p>
          {!matched.length && <p>選択モデルの利用枠は未確認です。下記はモデル個別の残量ではなく、Antigravity が報告した枠です。</p>}
          <p>取得時刻: {fetchedAt ? <time dateTime={new Date(quota!.fetchedAt).toISOString()}>{fetchedAt}（端末時刻）</time> : '未確認'}</p>
          {stale && grouped.length > 0 && <p>前回の取得結果です。現在の残量は未確認です。</p>}
          {refreshing && <p role="status">利用枠を更新中…</p>}
        </div>
        {errorMessage && <div className="error-box" role="alert">{errorMessage}</div>}
        {!grouped.length ? (
          <div className="quota-unavailable">
            <div className="quota-status-tag">利用枠は未確認</div>
            <p className="muted-xs">{quota?.errorMessage || '更新すると Antigravity に利用枠を確認します。'}</p>
          </div>
        ) : (
          <div className="quota-groups">
            {grouped.map(([name, buckets]) => (
              <div key={name} className="quota-group-card">
                <div className="quota-group-title">{name}</div>
                <div className="quota-group-bars">
                  {buckets.map((bucket, index) => {
                    const percent = quotaRemaining(bucket);
                    const resetAt = timestamp(bucket.resetAt);
                    const passed = quotaResetPassed(bucket, now);
                    return <div key={`${bucket.model}-${index}`} className="quota-bar-row">
                      <div className="quota-item-head">
                        <span className="quota-window-label">{bucket.windowLabel || bucket.model}</span>
                        <span className={bucket.status === 'limited' ? 'quota-pct danger' : 'quota-pct'}>
                          {percent !== null ? `${percent}%` : '未確認'}
                        </span>
                      </div>
                      <div className="account-quota-bucket-note">
                        {matchByBucket.get(bucket) === 'model' && <span>選択中のモデル</span>}
                        {matchByBucket.get(bucket) === 'shared' && <span>選択モデルが使う共有枠</span>}
                        {resetAt && <span>リセット{passed ? '（報告値・経過済み）' : '予定'}: <time dateTime={bucket.resetAt!}>{resetAt}</time></span>}
                        {!resetAt && <span>リセット時刻は未確認</span>}
                        {passed && <span>リセット後の残量は未確認です。</span>}
                      </div>
                      {percent !== null && <div className="quota-bar-track" aria-hidden="true">
                        <div className={`quota-bar-fill ${percent <= 15 ? 'low' : percent <= 40 ? 'mid' : 'high'}`}
                          style={{ width: `${percent}%` }} />
                      </div>}
                    </div>;
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
