import React, { useRef, useState } from 'react';
import './account-controls.css';
import { BetaSwitchLink } from './BetaSwitchLink';
import { ApiError, api } from '../api/client';
import type { AgyLoginFlowState, AgyProfile, WebUser } from '../types';
import { CheckIcon, CloseIcon, CopyIcon, ExternalLinkIcon } from './Icons';

interface AgyOnboardingProps {
  user: WebUser;
  profile: AgyProfile | null;
  loginFlow: AgyLoginFlowState | null;
  agyMode: 'real' | 'mock';
  isModal?: boolean;
  betaAvailable?: boolean;
  onClose?: () => void;
  onUpdated: (payload: { profile: AgyProfile; loginFlow?: AgyLoginFlowState | null }) => void;
  onLogout?: () => Promise<void> | void;
}

export const AgyOnboarding: React.FC<AgyOnboardingProps> = ({
  user,
  profile,
  loginFlow,
  agyMode,
  isModal = false,
  betaAvailable = false,
  onClose,
  onUpdated,
  onLogout,
}) => {
  const [tab, setTab] = useState<'oauth' | 'apikey'>(() =>
    profile?.authMethod === 'gemini-api-key' ? 'apikey' : 'oauth'
  );
  const [accountLabel, setAccountLabel] = useState(profile?.accountLabel ?? '');
  const [authCode, setAuthCode] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [showLogs, setShowLogs] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const startingRef = useRef(false);

  const activeUrl = loginFlow?.authUrl ?? null;
  const flowStatus = loginFlow?.status ?? 'idle';
  const awaitingLink = flowStatus === 'starting' || flowStatus === 'awaiting_url'
    || (flowStatus === 'awaiting_code' && !activeUrl);
  const awaitingCode = flowStatus === 'awaiting_code' || flowStatus === 'verifying';
  const pendingOAuth = awaitingLink || awaitingCode;
  const visibleTab = pendingOAuth ? 'oauth' : tab;

  const handleStartOAuth = async () => {
    if (startingRef.current || awaitingLink || flowStatus === 'verifying') return;
    startingRef.current = true;
    setError(null);
    setBusy(true);
    try {
      const res = await api.startAgyLogin(accountLabel.trim() || null);
      onUpdated({ profile: res.profile, loginFlow: res.loginFlow });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '認証開始に失敗しました。');
    } finally {
      startingRef.current = false;
      setBusy(false);
    }
  };

  const handleSubmitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authCode.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.submitAgyCode(authCode.trim());
      onUpdated({ profile: res.profile, loginFlow: res.loginFlow });
      if (res.profile.authStatus === 'authenticated') {
        setAuthCode('');
        onClose?.();
      } else if (res.loginFlow.error) {
        setError(res.loginFlow.error);
      } else if (res.loginFlow.status === 'failed') {
        setError('認証に失敗しました。コードを確認してやり直してください。');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '認証コード送信に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelOAuth = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.cancelAgyLogin();
      onUpdated({ profile: res.profile, loginFlow: res.loginFlow });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '認証のキャンセルに失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleCopyUrl = async () => {
    if (!activeUrl) return;
    setCopiedUrl(false);
    setError(null);
    try {
      await navigator.clipboard.writeText(activeUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 1800);
    } catch {
      setError('URLをコピーできませんでした。「Google 認証ページを開く」から進めます。');
    }
  };

  const handleSubmitApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!apiKey.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.setAgyApiKey(apiKey.trim(), accountLabel.trim() || 'Gemini API Key');
      onUpdated({ profile: res.profile });
      setApiKey('');
      onClose?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'APIキー認証に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async () => {
    if (!onLogout || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onLogout();
    } catch {
      setError('この端末からログアウトできませんでした。通信を確認して再試行してください。');
    } finally {
      setBusy(false);
    }
  };

  const content = (
    <div className={isModal ? 'agy-panel modal-inner' : 'auth-card agy-onboarding-card'}>
      <div className="agy-header">
        <div>
          <div className="account-eyebrow">Webアカウント: {user.displayName}</div>
          <h2>Antigravity に接続</h2>
          <p className="muted-sm">
            チャットで使う Antigravity を、Google アカウントまたは Gemini API キーで認証します。
          </p>
          <p className="muted-xs">接続をやり直しても、このWebアカウントのチャット履歴は残ります。</p>
        </div>
        {isModal && onClose ? (
          <button type="button" className="icon-btn" onClick={onClose} aria-label="閉じる">
            <CloseIcon size={18} />
          </button>
        ) : (
          onLogout && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void handleLogout()} disabled={busy}>
              ログアウト
            </button>
          )
        )}
      </div>

      {!isModal && betaAvailable && <BetaSwitchLink className="btn btn-ghost btn-sm" />}

      <div className="segmented-tabs" role="tablist" aria-label="Antigravity 認証方式">
        <button
          type="button"
          role="tab"
          aria-selected={visibleTab === 'oauth'}
          disabled={busy}
          className={visibleTab === 'oauth' ? 'seg-btn active' : 'seg-btn'}
          onClick={() => {
            setTab('oauth');
            setError(null);
          }}
        >
          Google アカウント
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={visibleTab === 'apikey'}
          disabled={busy || pendingOAuth}
          className={visibleTab === 'apikey' ? 'seg-btn active' : 'seg-btn'}
          onClick={() => {
            setTab('apikey');
            setError(null);
          }}
        >
          Gemini API Key
        </button>
      </div>

      {visibleTab === 'oauth' ? (
        <div className="stack-gap">
          <label className="field">
            <span>アカウント識別メモ（任意・ヘッダー表示用）</span>
            <input
              type="text"
              value={accountLabel}
              disabled={busy || pendingOAuth}
              onChange={(e) => setAccountLabel(e.target.value)}
              placeholder="例: メインGoogle / サブアカウント"
            />
          </label>

          {awaitingLink ? (
            <div className="step-card account-oauth-wait">
              <p role="status">Google 認証リンクを準備しています…</p>
              <p className="muted-xs">同じ認証を続けています。リンクが表示されるまでお待ちください。</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={handleCancelOAuth} disabled={busy}>
                認証をキャンセル
              </button>
            </div>
          ) : !awaitingCode || !activeUrl ? (
            <div className="step-card">
              <button
                type="button"
                className="btn btn-primary"
                onClick={handleStartOAuth}
                disabled={busy}
              >
                {busy ? 'リンクを発行中…' : 'Google 認証リンクを発行'}
              </button>
            </div>
          ) : (
            <div className="stack-gap">
              <div className="step-card">
                <div className="step-title">手順 1: ブラウザでログインしてコードを取得</div>
                <p className="muted-sm">
                  Google にログインし、表示されたコードをコピーしてこの画面に戻ります。
                </p>
                <div className="url-box">
                  <a
                    href={activeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="url-link"
                  >
                    <span>Google 認証ページを開く</span>
                    <ExternalLinkIcon size={14} />
                  </a>
                  <div className="row-actions">
                    <button type="button" className="btn btn-secondary btn-sm" onClick={handleCopyUrl}>
                      {copiedUrl ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                      <span>{copiedUrl ? 'コピー完了' : 'URLをコピー'}</span>
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={handleStartOAuth} disabled={busy || flowStatus === 'verifying'}>
                      再発行
                    </button>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={handleCancelOAuth} disabled={busy}>
                      キャンセル
                    </button>
                  </div>
                </div>
              </div>

              <form onSubmit={handleSubmitCode} className="step-card">
                <div className="step-title">手順 2: 取得した認証コードを貼り付け</div>
                {agyMode === 'mock' && (
                  <p className="muted-sm">
                    テスト用モックモードでは任意の文字列（例: <code>user:alice@gmail.com</code>）で認証成功、<code>invalid</code> でエラーを検証できます。
                  </p>
                )}
                <div className="code-paste-row">
                  <input
                    type="text"
                    value={authCode}
                    onChange={(e) => setAuthCode(e.target.value)}
                    placeholder="4/0A... のような認証コードを貼り付け"
                    aria-label="認証コード"
                    autoComplete="off"
                    spellCheck={false}
                    disabled={busy || flowStatus === 'verifying'}
                    required
                  />
                  <button
                    type="submit"
                    className="btn btn-primary"
                    disabled={busy || flowStatus === 'verifying' || !authCode.trim()}
                  >
                    {busy || flowStatus === 'verifying' ? '検証中...' : '認証を完了する'}
                  </button>
                </div>
              </form>
            </div>
          )}

          {(loginFlow?.outputLines?.length ?? 0) > 0 && (
            <div className="disclosure">
              <button type="button" className="disclosure-btn" onClick={() => setShowLogs((v) => !v)}>
                {showLogs ? '▼ CLIログを隠す' : `▶ CLI出力ログ (${loginFlow!.outputLines.length}行)`}
              </button>
              {showLogs && (
                <pre className="cli-log-box">{loginFlow!.outputLines.join('\n')}</pre>
              )}
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={handleSubmitApiKey} className="stack-gap">
          <label className="field">
            <span>アカウント識別メモ（任意）</span>
            <input
              type="text"
              value={accountLabel}
              onChange={(e) => setAccountLabel(e.target.value)}
              placeholder="例: Gemini API Key (個人)"
            />
          </label>
          <label className="field">
            <span>GEMINI_API_KEY</span>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="AIza..."
              required
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={busy || !apiKey.trim()}>
            {busy ? '接続検証中...' : 'APIキーで認証'}
          </button>
        </form>
      )}

      {(error || (visibleTab === 'oauth' && profile?.lastError)) && (
        <div className="error-box" role="alert">
          {error || profile?.lastError}
        </div>
      )}
    </div>
  );

  if (isModal) return content;

  return <div className="auth-shell">{content}</div>;
};
