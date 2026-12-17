import React from 'react';
import type { QuotaBucket, QuotaSnapshotRecord } from '../types';
import { CloseIcon, CopyIcon, ExternalLinkIcon, RefreshIcon } from './Icons';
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

const VERIFY_LINK_TTL_MS = 5 * 60_000;
const VERIFY_RETURN_URL = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';

function googleVerificationLink(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^https:\/\/accounts\.google\.com\/(?:v3\/)?signin\/continue\?/.test(raw) ||
      /[\u0000-\u0020\u007f]/.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://accounts.google.com' || url.username || url.password || url.hash ||
        !['/v3/signin/continue', '/signin/continue'].includes(url.pathname)) return null;
    const visited = new Set<string>();
    for (const [key, value] of url.searchParams) {
      if (visited.has(key)) return null;
      visited.add(key);
      if (key === 'plt' && value.trim() && value.length <= 4096) continue;
      if (key === 'continue' && value === VERIFY_RETURN_URL) continue;
      if ((key === 'sarp' || key === 'scc') && /^[01]$/.test(value)) continue;
      if (key === 'flowName' && value === 'GlifWebSignIn') continue;
      if (key === 'authuser' && /^\d{1,2}$/.test(value)) continue;
      if (key === 'hl' && /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,4}$/i.test(value)) continue;
      return null;
    }
    if (!visited.has('plt') || !visited.has('continue')) return null;
    return raw;
  } catch {
    return null;
  }
}

function AccountVerification({
  url, refreshing, refreshFailed, onRefresh,
}: { url: string | null; refreshing: boolean; refreshFailed: boolean; onRefresh: () => void }) {
  const [copyState, setCopyState] = React.useState<'idle' | 'copied' | 'manual'>('idle');
  const manualInput = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (copyState !== 'manual') return;
    manualInput.current?.focus();
    manualInput.current?.select();
  }, [copyState]);

  const copyLink = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopyState('copied');
    } catch {
      setCopyState('manual');
    }
  };

  return <section className="quota-verification" aria-label="Google アカウント確認">
    <p className="error-box quota-error" role="alert">Google アカウントの確認が必要です。</p>
    {url ? <>
      <p className="muted-sm">Google のページで確認し、戻って利用枠を更新してください。</p>
      <div className="quota-verification-actions">
        <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="btn btn-primary btn-sm">
          Googleで確認 <ExternalLinkIcon size={14} />
        </a>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyLink()}>
          <CopyIcon size={14} /> リンクをコピー
        </button>
      </div>
      {copyState === 'copied' && <p className="muted-sm" role="status">リンクをコピーしました。</p>}
      {copyState === 'manual' && <label className="field">
        <span>自動でコピーできません。リンクを選択してコピーしてください。</span>
        <input ref={manualInput} type="text" readOnly value={url} aria-label="Google 確認リンク"
          autoComplete="off" spellCheck={false} onFocus={event => event.currentTarget.select()} />
      </label>}
    </> : <p className="muted-sm">Google の確認リンクを取得できませんでした。利用枠を更新してください。</p>}
    {refreshFailed && <p className="muted-sm" role="status">利用枠を更新できませんでした。再試行してください。</p>}
    <button type="button" className="btn btn-secondary btn-sm" disabled={refreshing} onClick={onRefresh}>
      {refreshing && <RefreshIcon size={13} className="spin" />}
      {url ? '確認後に利用枠を更新' : '利用枠を更新'}
    </button>
  </section>;
}

export const QuotaPopover: React.FC<QuotaPopoverProps> = ({
  id, quota, selectedModelId, modelIsSavedOnly = false, refreshing, errorMessage, onRefresh, onClose,
}) => {
  const [now, setNow] = React.useState(Date.now);
  React.useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const verification = quota?.status !== 'ok' && quota?.accountAction?.kind === 'verify-account';
  const expiresAt = verification && quota?.fetchedAt ? quota.fetchedAt + VERIFY_LINK_TTL_MS : 0;
  React.useEffect(() => {
    if (!expiresAt) return;
    const remaining = expiresAt - Date.now();
    if (remaining <= 0 || remaining > VERIFY_LINK_TTL_MS) return;
    const timer = window.setTimeout(() => setNow(Date.now()), remaining + 1);
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
  const linkRemaining = expiresAt - Date.now();
  const verificationUrl = linkRemaining > 0 && linkRemaining <= VERIFY_LINK_TTL_MS
    ? googleVerificationLink(quota?.accountAction?.url) : null;

  const matched = modelIsSavedOnly ? [] : quotaModelBuckets(quota, selectedModelId);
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
  const scopeLabel = (scope: 'model' | 'shared') => scope === 'shared' ? '共有枠' : '選択中';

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
          {!verification && <button type="button" className="icon-btn-sm" onClick={onRefresh} disabled={refreshing}
            aria-label="利用枠を更新" title="更新">
            <RefreshIcon size={13} className={refreshing ? 'spin' : ''} />
          </button>}
          <button type="button" className="icon-btn-sm" onClick={onClose} aria-label="閉じる">
            <CloseIcon size={14} />
          </button>
        </div>
      </div>
      <div className="popover-body" aria-busy={refreshing || undefined}>
        {refreshing && <span className="quota-sr-only" role="status">更新中</span>}
        {verification
          ? <AccountVerification key={verificationUrl ?? 'no-link'} url={verificationUrl}
              refreshing={refreshing} refreshFailed={Boolean(errorMessage && errorMessage !== quota?.errorMessage)}
              onRefresh={onRefresh} />
          : failure && <div className="error-box quota-error" role="alert">{failure}</div>}
        {!grouped.length ? (
          !verification && !failure && <div className="quota-unavailable">利用枠は未確認</div>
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
                          <strong className={percent !== null && bucket.status === 'limited' ? 'quota-pct danger' : 'quota-pct'}>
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
