import * as V87ChatKit from '../v87/chat.jsx';
import { SettingsField } from './mobile/SettingsChrome';
import { AdaptiveAction, AdaptiveSegment, AdaptiveSegments } from './mobile/AdaptiveControls';
import React, { useState } from 'react';
import { ApiError, api } from '../api/client';
import type { AgyLoginFlowState, AgyProfile, SandboxStatus, UserPreferences, WebUser } from '../types';
import { ShieldIcon } from './Icons';

interface AuthScreenProps {
  userCount: number;
  allowPublicSignup: boolean;
  onAuthenticated: (payload: {
    user: WebUser;
    agyProfile: AgyProfile;
    preferences: UserPreferences;
    loginFlow: AgyLoginFlowState;
    sandbox?: SandboxStatus | null;
  }) => void;
}

export const AuthScreen: React.FC<AuthScreenProps> = ({
  userCount,
  allowPublicSignup,
  onAuthenticated,
}) => {
  const isInitialSetup = userCount === 0;
  const [mode, setMode] = useState<'login' | 'register'>(isInitialSetup ? 'register' : 'login');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res =
        mode === 'register'
          ? await api.register({
              username: username.trim(),
              displayName: displayName.trim() || undefined,
              password,
            })
          : await api.login({ username: username.trim(), password });
      onAuthenticated(res);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('通信エラーが発生しました。');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <div className="auth-card">
        <div className="auth-brand">
          <div>
            <h1>Antigravity Chat</h1>
          </div>
        </div>

        {isInitialSetup && (
          <div className="info-banner">
            <ShieldIcon size={16} />
            <span>最初の管理者アカウントを作成してください。</span>
          </div>
        )}

        {!isInitialSetup && allowPublicSignup && (
          <AdaptiveSegments className="segmented-tabs" role="tablist" aria-label="認証モード">
            <AdaptiveSegment
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              className={mode === 'login' ? 'seg-btn active' : 'seg-btn'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
            >
              ログイン
            </AdaptiveSegment>
            <AdaptiveSegment
              type="button"
              role="tab"
              aria-selected={mode === 'register'}
              className={mode === 'register' ? 'seg-btn active' : 'seg-btn'}
              onClick={() => {
                setMode('register');
                setError(null);
              }}
            >
              新規アカウント登録
            </AdaptiveSegment>
          </AdaptiveSegments>
        )}

        <form onSubmit={handleSubmit} className="stack-form">
          <SettingsField heading={<span>ユーザー名（英数字・記号 _ . -）</span>}>
            <V87ChatKit.Field
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="例: tomo"
              autoComplete="username"
              autoCapitalize="none"
              required
              minLength={2}
            />
          </SettingsField>

          {mode === 'register' && (
            <SettingsField heading={<span>表示名（任意）</span>}>
              <V87ChatKit.Field
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="例: Tomo"
                autoComplete="name"
              />
            </SettingsField>
          )}

          <SettingsField heading={<span>パスワード{mode === 'register' ? '（6文字以上）' : ''}</span>}>
            <V87ChatKit.Field
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              required
              minLength={mode === 'register' ? 6 : 1}
            />
          </SettingsField>

          {error && (
            <V87ChatKit.Notice className="error-box" role="alert">
              {error}
            </V87ChatKit.Notice>
          )}

          <AdaptiveAction intent="primary" type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy
              ? '処理中...'
              : isInitialSetup
                ? '管理者アカウントを作成して次へ'
                : mode === 'register'
                  ? 'アカウントを作成して次へ'
                  : 'ログイン'}
          </AdaptiveAction>
        </form>

      </div>
    </div>
  );
};
