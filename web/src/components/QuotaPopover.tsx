import React from 'react';
import type { QuotaBucket, QuotaSnapshotRecord } from '../types';
import { CloseIcon, RefreshIcon } from './Icons';
import { quotaModelBuckets, quotaRemaining, quotaResetPassed, quotaSnapshotStale } from './quotaPresentation';
import './account-controls.css';

interface QuotaPopoverProps {
  id: string;
  quota: QuotaSnapshotRecord | null;
  selectedModelId: string;
  modelIsSavedOnly?: boolean;
  refreshing: boolean;
  errorMessage?: string | null;
  onRefresh: () => void;
  onClose: () => void;
}

function groupLabel(bucket: QuotaBucket): string {
  return bucket.group?.trim() || bucket.model;
}

function timestamp(value: string | number | null, now: number): string | null {
  if (value === null || value === 0) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const isToday = date.toDateString() === new Date(now).toDateString();
  return date.toLocaleString('ja-JP', {
    ...(isToday ? {} : { month: 'numeric', day: 'numeric' }),
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
}

export const QuotaPopover: React.FC<QuotaPopoverProps> = ({
  id, quota, selectedModelId, modelIsSavedOnly = false, refreshing, errorMessage, onRefresh, onClose,
}) => {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const matched = quotaModelBuckets(quota, selectedModelId);
  const matchByBucket = new Map(matched.map(({ bucket, scope }) => [bucket, scope]));
  const groups = new Map<string, QuotaBucket[]>();
  if (quota?.status === 'ok') for (const bucket of quota.buckets) {
    const name = groupLabel(bucket);
    const items = groups.get(name);
    if (items) items.push(bucket);
    else groups.set(name, [bucket]);
  }
  const grouped = [...groups].sort(([, a], [, b]) =>
    Number(b.some(bucket => matchByBucket.has(bucket))) - Number(a.some(bucket => matchByBucket.has(bucket))));
  const fetchedAt = timestamp(quota?.fetchedAt ?? null, now);
  const stale = Boolean(quota && (errorMessage || quotaSnapshotStale(quota, now)));
  const failure = errorMessage || (!grouped.length ? quota?.errorMessage : null);
  const scopeLabel = (scope: 'model' | 'shared') => modelIsSavedOnly
    ? (scope === 'shared' ? '保存値の共有枠' : '保存値の枠')
    : (scope === 'shared' ? '共有枠' : '選択中');

  return (
    <div id={id} className="popover-panel account-quota-panel" role="dialog" aria-label="利用枠とアカウント状態">
      <div className="popover-head">
        <div className="popover-head-text">
          <div className="popover-title">利用枠</div>
          {stale && grouped.length > 0 && <span className="quota-stale-note" role="status">
            前回の値{fetchedAt && <> · <time dateTime={new Date(quota!.fetchedAt).toISOString()}>{fetchedAt}</time></>}
          </span>}
        </div>
        <div className="row-actions">
          <button type="button" className="icon-btn-sm" onClick={onRefresh} disabled={refreshing}
            aria-label="利用枠を更新" title="更新">
            <RefreshIcon size={13} className={refreshing ? 'spin' : ''} />
          </button>
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="閉じる">
            <CloseIcon size={14} />
          </button>
        </div>
      </div>
      <div className="popover-body" aria-busy={refreshing || undefined}>
        {refreshing && <span className="quota-sr-only" role="status">更新中</span>}
        {modelIsSavedOnly && <p className="quota-unknown-note">
          保存値: {selectedModelId}（未確認）
        </p>}
        {failure && <div className="error-box quota-error" role="alert">{failure}</div>}
        {!grouped.length ? (
          !failure && <div className="quota-unavailable">{refreshing ? '取得中…' : '利用枠は未確認'}</div>
        ) : (
          <>
            {!modelIsSavedOnly && !matched.length && <p className="quota-unknown-note">選択モデルの枠は未確認</p>}
            <div className="quota-groups">
              {grouped.map(([name, buckets]) => {
                const firstScope = matchByBucket.get(buckets[0]);
                const groupScope = firstScope && buckets.every(bucket => matchByBucket.get(bucket) === firstScope) ? firstScope : undefined;
                return <div key={name} className="quota-group-card">
                  <div className="quota-group-head">
                    <div className="quota-group-title">{name}</div>
                    {groupScope && <span className="quota-scope-tag">{scopeLabel(groupScope)}</span>}
                  </div>
                  <div className="quota-group-bars">
                    {buckets.map((bucket, index) => {
                      const passed = quotaResetPassed(bucket, now);
                      const percent = passed ? null : quotaRemaining(bucket);
                      const resetAt = timestamp(bucket.resetAt, now);
                      const windowLabel = bucket.windowLabel?.trim() || bucket.model;
                      const scope = groupScope ? undefined : matchByBucket.get(bucket);
                      return <div key={`${bucket.model}-${index}`} className="quota-bar-row">
                        <div className="quota-item-head">
                          <span className="quota-window-label">{windowLabel !== name ? windowLabel : '残量'}</span>
                          {scope && <span className="quota-scope-tag">{scopeLabel(scope)}</span>}
                          <strong data-quota-value={percent === null ? 'unknown' : 'known'}
                            className={percent !== null && bucket.status === 'limited' ? 'quota-pct danger' : 'quota-pct'}>
                            {percent !== null ? `${percent}%` : passed ? '回復後未確認' : '未確認'}
                          </strong>
                        </div>
                        {percent !== null && <div className="quota-bar-track" aria-hidden="true">
                          <div className={`quota-bar-fill ${percent <= 15 ? 'low' : percent <= 40 ? 'mid' : 'high'}`}
                            style={{ width: `${percent}%` }} />
                        </div>}
                        {!passed && resetAt && <span className="quota-recovery">回復 <time dateTime={bucket.resetAt!}>{resetAt}</time></span>}
                      </div>;
                    })}
                  </div>
                </div>;
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
};
