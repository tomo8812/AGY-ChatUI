import * as V87ChatKit from '../v87/chat.jsx';
import { ModalDialog, type ModalDialogHandle } from './ModalDialog';
import React, { useEffect, useRef, useState } from 'react';
import { ApiError, api, type AgyAgentMode } from '../api/client';
import type {
  AgyLoginFlowState,
  AgyProfile,
  SandboxStatus,
  UserPreferences,
  WebUser,
} from '../types';
import {
  isVibrationApiSupported,
  triggerHaptic,
} from '../utils/haptics';
import {
  ensurePushSubscribed,
  formatPushFailureReason,
  getActivePushSubscription,
  getDevicePushSyncStatus,
  isAppleMobileBrowser,
  isNotificationSupported,
  isPushSupported,
  isStandalonePwa,
  showBrowserNotification,
  unsubscribePushOnDevice,
} from '../utils/notifications';
import { AgyOnboarding } from './AgyOnboarding';
import { ChevronIcon, CloseIcon, PlugIcon, SettingsIcon, ShieldIcon, SparklesIcon, TerminalIcon } from './Icons';
import { SkillsSettings } from './SkillsModal';
import { McpSettings } from './McpModal';
import './settings.css';
import { ToggleSwitch } from './ToggleSwitch';
import { Action as Button, Group as List, Row as ListItem, Header as Navbar } from '../v87/chat.jsx';
import { useMobileLayout } from './mobile/MobileKonsta';
import { SettingsAction, SettingsField } from './mobile/SettingsChrome';
import { ScreenBackButton } from './mobile/MobileShell';
import type { CatalogBack } from './SettingsCatalog';

const AGENT_MODE_OPTIONS: { value: AgyAgentMode; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: '', label: 'Default' },
  { value: 'accept-edits', label: 'Accept Edits' },
  { value: 'plan', label: 'Plan' },
];

const categories = [
  { id: 'general', label: '一般', icon: SettingsIcon },
  { id: 'skills', label: 'スキル', icon: SparklesIcon },
  { id: 'mcp', label: 'MCP', icon: PlugIcon },
  { id: 'agy', label: 'Antigravity', icon: TerminalIcon },
  { id: 'account', label: 'アカウント', icon: ShieldIcon },
  { id: 'about', label: '情報', icon: AboutIcon },
] as const;
type Category = typeof categories[number]['id'];

function AboutIcon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none"
    stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 7.7v.1" />
  </svg>;
}

interface AppInfoMeta {
  version: string;
  shortSha?: string | null;
  buildId?: string | null;
  builtAt?: string | null;
}

interface SettingsModalProps {
  user: WebUser;
  agyProfile: AgyProfile | null;
  loginFlow: AgyLoginFlowState | null;
  preferences: UserPreferences;
  agyMode: 'real' | 'mock';
  sandbox: SandboxStatus | null;
  appInfo?: AppInfoMeta;
  onClose: () => void;
  onUpdatePreferences: (prefs: UserPreferences) => void;
  onUpdateAgy: (payload: { profile: AgyProfile; loginFlow?: AgyLoginFlowState | null }) => void;
  onLogout: (allDevices: boolean) => Promise<void> | void;
  onCatalogChanged: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  user,
  agyProfile,
  loginFlow,
  preferences,
  agyMode,
  sandbox,
  appInfo,
  onClose,
  onUpdatePreferences,
  onUpdateAgy,
  onLogout,
  onCatalogChanged,
}) => {
  const mobile = useMobileLayout();
  const [showReauth, setShowReauth] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logoutMode, setLogoutMode] = useState<'current' | 'all' | null>(null);
  const [logoutError, setLogoutError] = useState<string | null>(null);
  const logoutScope = useRef<WebUser['id'] | null>(null);
  useEffect(() => {
    logoutScope.current = user.id;
    return () => { logoutScope.current = null; };
  }, [user.id]);
  const [notifBusy, setNotifBusy] = useState(false);
  const [deviceSubscribed, setDeviceSubscribed] = useState<boolean>(false);
  const [subCount, setSubCount] = useState<number>(0);
  const [notifStatusMsg, setNotifStatusMsg] = useState<string | null>(null);
  const [themeError, setThemeError] = useState<string | null>(null);
  const [notifError, setNotifError] = useState<string | null>(null);
  const [hapticError, setHapticError] = useState<string | null>(null);
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [adminMsg, setAdminMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentMode, setAgentMode] = useState<string | null | undefined>(undefined);
  const [agentModeLoading, setAgentModeLoading] = useState(true);
  const [agentModeSaving, setAgentModeSaving] = useState(false);
  const [agentModeError, setAgentModeError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void api.getAgyAgentMode().then(
      (res) => {
        if (active) {
          setAgentMode(res.agentMode);
          setAgentModeLoading(false);
        }
      },
      (err) => {
        if (active) {
          setAgentModeError(err instanceof ApiError ? err.message : 'エージェントモードの読み込みに失敗しました。');
          setAgentModeLoading(false);
        }
      }
    );
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    void getDevicePushSyncStatus().then(async (status) => {
      if (!active) return;
      setSubCount(status.subscriptionCount);
      if (
        !status.registeredOnServer &&
        preferences.notifyOnResponse &&
        isNotificationSupported() &&
        Notification.permission === 'granted' &&
        isPushSupported()
      ) {
        const res = await ensurePushSubscribed();
        if (!active) return;
        setDeviceSubscribed(res.subscribed);
        if (typeof res.subscriptionCount === 'number') setSubCount(res.subscriptionCount);
      } else {
        setDeviceSubscribed(status.registeredOnServer);
      }
    });
    return () => {
      active = false;
    };
  }, [preferences.notifyOnResponse]);

  const handleAgentModeChange = async (value: string) => {
    const option = AGENT_MODE_OPTIONS.find((item) => item.value === value);
    if (!option) return;
    setAgentModeSaving(true);
    setAgentModeError(null);
    try {
      const res = await api.updateAgyAgentMode(option.value);
      setAgentMode(res.agentMode);
    } catch (err) {
      setAgentModeError(err instanceof ApiError ? err.message : 'エージェントモードの保存に失敗しました。');
      if (err instanceof ApiError && err.status === 409) {
        const current = await api.getAgyAgentMode().catch(() => null);
        if (current) setAgentMode(current.agentMode);
      }
    } finally {
      setAgentModeSaving(false);
    }
  };

  const handlePrefChange = async (
    patch: Partial<
      Pick<UserPreferences, 'theme' | 'notifyOnResponse' | 'hapticFeedback'>
    >
  ) => {
    if ('theme' in patch) setThemeError(null);
    if ('hapticFeedback' in patch) setHapticError(null);
    try {
      const res = await api.updatePreferences(patch);
      onUpdatePreferences(res.preferences);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : '設定更新に失敗しました。';
      if ('theme' in patch) setThemeError(msg);
      else if ('hapticFeedback' in patch) setHapticError(msg);
      else setError(msg);
    }
  };

  const handleToggleNotification = async (next: boolean) => {
    setNotifError(null);
    setNotifStatusMsg(null);

    if (!next) {
      setNotifBusy(true);
      try {
        const res = await api.updatePreferences({ notifyOnResponse: false });
        onUpdatePreferences(res.preferences);
        await unsubscribePushOnDevice();
        setDeviceSubscribed(false);
        const cfg = await api.getNotificationConfig().catch(() => null);
        if (cfg) setSubCount(cfg.subscriptionCount);
      } catch (err) {
        setNotifError(err instanceof ApiError ? err.message : '通知設定の更新に失敗しました。');
      } finally {
        setNotifBusy(false);
      }
      return;
    }

    if (!isNotificationSupported()) {
      if (isAppleMobileBrowser() && !isStandalonePwa()) {
        setNotifError(
          'iPhone/iPadで通知を受け取るには、Safariの共有ボタンから「ホーム画面に追加」し、ホーム画面のアイコンから開いた状態でオンにしてください。'
        );
      } else {
        setNotifError(
          'この環境では通知APIが利用できません。HTTPS（Tailscale Serve）または localhost でアクセスしてください。'
        );
      }
      return;
    }

    if (Notification.permission === 'denied') {
      setNotifError(
        'ブラウザ側で通知がブロックされています。ブラウザまたはOSのサイト設定から通知を「許可」に変更してください。'
      );
      return;
    }

    if (Notification.permission === 'default') {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setNotifError('通知が許可されなかったため、オンにできませんでした。');
        return;
      }
    }

    setNotifBusy(true);
    try {
      const res = await api.updatePreferences({ notifyOnResponse: true });
      onUpdatePreferences(res.preferences);

      const pushRes = await ensurePushSubscribed();
      setDeviceSubscribed(pushRes.subscribed);
      if (typeof pushRes.subscriptionCount === 'number') {
        setSubCount(pushRes.subscriptionCount);
      }
      if (pushRes.subscribed) {
        setNotifStatusMsg('通知を有効にしました（バックグラウンドでもWeb Pushを受信できます）。');
      } else if (isPushSupported()) {
        setNotifError(
          `設定は有効にしましたが、この端末のバックグラウンドWeb Push登録に失敗しました: ${formatPushFailureReason(pushRes.reason)}`
        );
      } else {
        setNotifStatusMsg('通知を有効にしました（アプリ・ブラウザを開いている間の応答完了を通知します）。');
      }
    } catch (err) {
      setNotifError(err instanceof ApiError ? err.message : '通知設定の更新に失敗しました。');
    } finally {
      setNotifBusy(false);
    }
  };

  const handleEnablePushOnThisDevice = async () => {
    setNotifError(null);
    setNotifStatusMsg(null);
    if (!isNotificationSupported()) {
      if (isAppleMobileBrowser() && !isStandalonePwa()) {
        setNotifError('iPhone/iPadでは「ホーム画面に追加」したPWAから有効化してください。');
      } else {
        setNotifError('このブラウザでは通知がサポートされていません。');
      }
      return;
    }
    if (Notification.permission === 'default') {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        setNotifError('通知が許可されませんでした。');
        return;
      }
    } else if (Notification.permission === 'denied') {
      setNotifError('ブラウザ側で通知がブロックされています。サイト設定から許可してください。');
      return;
    }

    setNotifBusy(true);
    try {
      const pushRes = await ensurePushSubscribed();
      setDeviceSubscribed(pushRes.subscribed);
      if (typeof pushRes.subscriptionCount === 'number') {
        setSubCount(pushRes.subscriptionCount);
      }
      if (pushRes.subscribed) {
        setNotifStatusMsg('この端末をWeb Push通知に登録しました。');
      } else if (isPushSupported()) {
        setNotifError(formatPushFailureReason(pushRes.reason));
      } else {
        setNotifStatusMsg('この端末でのブラウザ通知を有効にしました。');
      }
    } finally {
      setNotifBusy(false);
    }
  };

  const handleTestNotification = async () => {
    setNotifError(null);
    setNotifStatusMsg(null);
    setNotifBusy(true);
    try {
      if (isNotificationSupported() && Notification.permission === 'default') {
        await Notification.requestPermission();
      }
      if (!isNotificationSupported() || Notification.permission !== 'granted') {
        setNotifError('通知権限が許可されていません。先に「この端末で許可」から許可してください。');
        return;
      }

      if (isPushSupported()) {
        const pushRes = await ensurePushSubscribed();
        setDeviceSubscribed(pushRes.subscribed);
        if (typeof pushRes.subscriptionCount === 'number') {
          setSubCount(pushRes.subscriptionCount);
        }
        if (!pushRes.subscribed) {
          setNotifError(formatPushFailureReason(pushRes.reason));
          return;
        }

        const sub = await getActivePushSubscription();
        const res = await api.sendTestPush(sub?.endpoint);
        const statusAfter = await getDevicePushSyncStatus().catch(() => null);
        if (statusAfter) {
          setDeviceSubscribed(statusAfter.registeredOnServer);
          setSubCount(statusAfter.subscriptionCount);
        }

        if (res.currentDeviceSent) {
          setNotifStatusMsg(
            `この端末へWeb Pushテスト通知を送信しました（配信成功: ${res.sent}/${res.total}台）。`
          );
        } else {
          const detail =
            res.currentDeviceError ||
            res.lastError ||
            'この端末のPush配信に失敗しました。いったん通知をオフにしてオンにし直してください。';
          setNotifError(`この端末へのWeb Pushテスト送信に失敗しました: ${detail}`);
        }
        return;
      }

      // Environment without PushManager (local Notification API only)
      const shown = await showBrowserNotification({
        title: 'Antigravity Chat',
        body: 'テスト通知：応答が完了するとこのように通知が届きます。',
        tag: `test-${Date.now()}`,
      });
      if (shown) {
        setNotifStatusMsg(
          'ローカルテスト通知を表示しました（※この環境はWeb Push非対応のため、アプリ/ブラウザを開いている間のみ通知されます）。'
        );
      } else {
        setNotifError('通知を表示できませんでした。ブラウザの通知設定を確認してください。');
      }
    } catch (err) {
      setNotifError(err instanceof ApiError ? err.message : 'テスト通知の送信に失敗しました。');
    } finally {
      setNotifBusy(false);
    }
  };

  const handleDisconnect = async () => {
    if (!window.confirm('このWebアカウントに紐づく Antigravity 認証を解除しますか？（チャット履歴は保持されます）')) {
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api.disconnectAgy();
      onUpdateAgy({ profile: res.profile });
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '解除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async (allDevices: boolean) => {
    if (busy || logoutMode) return;
    setLogoutError(null);
    setLogoutMode(allDevices ? 'all' : 'current');
    try {
      await onLogout(allDevices);
      if (logoutScope.current === user.id) onClose();
    } catch (err) {
      if (logoutScope.current !== user.id) return;
      const details = err instanceof Error ? ` ${err.message}` : '';
      setLogoutError((allDevices
        ? '全端末のログアウトを確認できませんでした。'
        : 'この端末からログアウトできませんでした。') + details);
    } finally {
      if (logoutScope.current === user.id) setLogoutMode(null);
    }
  };

  const handleAdminCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || logoutMode) return;
    setAdminMsg(null);
    setError(null);
    setBusy(true);
    try {
      const res = await api.register({ username: newUsername.trim(), password: newPassword });
      setAdminMsg(`ユーザー "${res.user.username}" を作成しました。`);
      setNewUsername('');
      setNewPassword('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'ユーザー作成に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const needsDeviceActivation =
    preferences.notifyOnResponse &&
    (!isNotificationSupported() || Notification.permission !== 'granted' || (isPushSupported() && !deviceSubscribed));

  const selectedAgentMode = AGENT_MODE_OPTIONS.find((option) => option.value === agentMode)?.value;
  const [page, setPage] = useState<Category | null>(null);
  const [openedCatalogs, setOpenedCatalogs] = useState({ skills: false, mcp: false });
  const [catalogBacks,setCatalogBacks]=useState<{skills:CatalogBack|null;mcp:CatalogBack|null}>({skills:null,mcp:null});
  const setSkillsBack=React.useCallback((back:CatalogBack|null)=>setCatalogBacks(value=>value.skills===back?value:{...value,skills:back}),[]);
  const setMcpBack=React.useCallback((back:CatalogBack|null)=>setCatalogBacks(value=>value.mcp===back?value:{...value,mcp:back}),[]);
  const backRef=useRef<HTMLButtonElement>(null);
  const previousEditor=useRef<Category|null>(null);
  const focusBackPending=useRef(false);
  const content = useRef<HTMLElement>(null);
  const pages = categories.filter(tab => user.role === 'admin' || (tab.id !== 'skills' && tab.id !== 'mcp'));
  const current = pages.find(tab => tab.id === page) ?? categories[0];
  const nav = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef<Category | null>(null);
  const pageMotion=useRef<Animation|null>(null);
  React.useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
    if (page) {
      heading.current?.focus({ preventScroll: true });
    } else if (previous.current) {
      nav.current?.querySelector<HTMLButtonElement>(`[data-category="${previous.current}"]`)?.focus();
    }
    if(previous.current!==page){
      const el=mobile?(page?content.current:nav.current):content.current;
      pageMotion.current?.cancel();pageMotion.current=null;
      if(el?.animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        pageMotion.current=el.animate([{opacity:.25,transform:mobile?`translateX(${page?12:-12}px)`:'translateY(4px)'},{opacity:1,transform:'none'}],{duration:180,easing:'ease-out'});
      }
    }
    previous.current = page;
  }, [page,mobile]);
  React.useLayoutEffect(()=>()=>pageMotion.current?.cancel(),[]);

  const selectPage = (next: Category | null) => {
    if (logoutMode || busy) return;
    if (next === page) return;
    setPage(next);
    if (next === 'skills' || next === 'mcp') {
      setOpenedCatalogs(current => current[next] ? current : { ...current, [next]: true });
    }
    setError(null);
    setAdminMsg(null);
    setNewPassword('');
  };
  const editorBack=current.id===page&&(page==='skills'||page==='mcp')?catalogBacks[page]:null;
  const editorCategory=editorBack?page:null;
  const backDisabled=busy||Boolean(logoutMode)||Boolean(editorBack?.disabled);
  const backLabel=editorBack?.label??(mobile&&page?'設定に戻る':null);
  React.useLayoutEffect(()=>{
    if(previousEditor.current!==editorCategory){
      previousEditor.current=editorCategory;
      focusBackPending.current=editorCategory!==null;
    }
    if(focusBackPending.current&&!backDisabled){
      focusBackPending.current=false;
      backRef.current?.focus({preventScroll:true});
    }
  },[editorCategory,backDisabled]);
  const backButton=backLabel&&<ScreenBackButton ref={backRef} label={backLabel}
    className={mobile?undefined:'icon-btn'} disabled={backDisabled} onClick={editorBack?editorBack.onBack:()=>selectPage(null)}/>;
  const isAdmin = user.role === 'admin';
  const version = appInfo?.version || (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0');
  const commit = appInfo?.shortSha || (typeof __APP_COMMIT_SHA__ !== 'undefined' && __APP_COMMIT_SHA__);

  const dialog=useRef<ModalDialogHandle>(null);
  const closeSettings=()=>dialog.current?.requestClose();
  return (
    <ModalDialog ref={dialog} label="設定" size="settings-window" beforeClose={()=>!logoutMode} onClose={onClose}>
      <div className="settings-shell" data-index={page === null}>
        {mobile ? (
          <Navbar component="header" className="agy-settings-navbar" centerTitle
            left={backButton}
            title={page ? <h3 tabIndex={-1} ref={heading} id="settings-current">{current.label}</h3> : <h2>設定</h2>}
            right={<Button type="button" clear rounded aria-label="閉じる" onClick={closeSettings}
              disabled={Boolean(logoutMode)}><CloseIcon size={19} /></Button>}
          />
        ) : <header className="settings-head">
          <h2>設定</h2>
          <div className="settings-detail-heading">{backButton}<h3 tabIndex={-1} ref={heading} id="settings-current">{current.label}</h3></div>
          <V87ChatKit.Action className="icon-btn settings-close" type="button" aria-label="閉じる" onClick={closeSettings}
            disabled={Boolean(logoutMode)}><CloseIcon size={19} /></V87ChatKit.Action>
        </header>}
        <nav className="settings-nav" aria-label="設定の項目" ref={nav}>
          {mobile ? (
            <List strong inset className="agy-settings-index">
              {pages.map(({ id, label, icon: Icon }) => (
                <ListItem key={id} title={label} media={<Icon size={19} />} link linkComponent="button"
                  contentClassName="agy-settings-list-button" innerClassName="agy-settings-list-inner" titleWrapClassName="agy-settings-list-title"
                  linkProps={{ type: 'button', 'data-category': id, disabled: busy || Boolean(logoutMode),
                    'aria-current': page === id ? 'page' : undefined, onClick: () => selectPage(id) }} />
              ))}
            </List>
          ) : pages.map(({ id, label, icon: Icon }) => (
            <V87ChatKit.Action type="button" key={id} data-category={id} disabled={busy || Boolean(logoutMode)}
              aria-current={current.id === id ? 'page' : undefined}
              onClick={() => selectPage(id)}>
              <Icon size={19} /><span>{label}</span><ChevronIcon dir="right" size={16} />
            </V87ChatKit.Action>
          ))}
        </nav>

        <section className="settings-content" ref={content} aria-labelledby="settings-current">
          {current.id === 'general' && (
            <div className="preference-group">
              <SettingsField explicit layout="row" heading={<label htmlFor="settings-theme">外観</label>}>
                <V87ChatKit.Choice id="settings-theme" className="compact-select" value={preferences.theme}
                  onChange={e => void handlePrefChange({ theme: e.target.value as UserPreferences['theme'] })}>
                  <option value="system">システム</option>
                  <option value="light">ライト</option>
                  <option value="dark">ダーク</option>
                </V87ChatKit.Choice>
              </SettingsField>
              {themeError && <V87ChatKit.Notice className="error-box" role="alert">{themeError}</V87ChatKit.Notice>}
              <SettingsField explicit layout="row" heading={<label htmlFor="agy-agent-mode">エージェントモード</label>}>
                <V87ChatKit.Choice id="agy-agent-mode" aria-label="Antigravity エージェントモード" className="compact-select"
                  value={selectedAgentMode ?? 'current'} disabled={agentModeLoading || agentModeSaving}
                  onChange={e => void handleAgentModeChange(e.target.value)}>
                  {selectedAgentMode === undefined && (
                    <option value="current" disabled>
                      {agentMode === undefined ? (agentModeLoading ? '読み込み中…' : '取得失敗') : (agentMode ?? '既定')}
                    </option>
                  )}
                  {AGENT_MODE_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </V87ChatKit.Choice>
              </SettingsField>
              {agentModeError && <V87ChatKit.Notice className="error-box" role="alert">{agentModeError}</V87ChatKit.Notice>}
              <ToggleSwitch checked={preferences.notifyOnResponse} disabled={notifBusy} label="応答完了時に通知"
                onChange={next => void handleToggleNotification(next)} />
              {preferences.notifyOnResponse && (
                <div className="preference">
                  <span className="muted-xs">
                    {deviceSubscribed ? `登録済み · ${Math.max(1, subCount)}台` : needsDeviceActivation ? 'この端末は未登録' : 'ブラウザ通知'}
                  </span>
                  <div className="row-actions">
                    {needsDeviceActivation && (
                      <SettingsAction intent="secondary" className="btn btn-secondary btn-sm" type="button" disabled={notifBusy}
                        onClick={() => void handleEnablePushOnThisDevice()}>この端末で許可</SettingsAction>
                    )}
                    <SettingsAction intent="secondary" className="btn btn-secondary btn-sm" type="button" disabled={notifBusy}
                      onClick={() => void handleTestNotification()}>テスト通知</SettingsAction>
                  </div>
                </div>
              )}
              {notifStatusMsg && <div className="success-box" role="status">{notifStatusMsg}</div>}
              {notifError && <V87ChatKit.Notice className="error-box" role="alert">{notifError}</V87ChatKit.Notice>}
              <ToggleSwitch checked={preferences.hapticFeedback} label="生成停止時に振動"
                onChange={next => void handlePrefChange({ hapticFeedback: next })} />
              {preferences.hapticFeedback && isVibrationApiSupported() && (
                <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-sm" onClick={() => triggerHaptic('stop', true)}>振動を試す</SettingsAction>
              )}
              {hapticError && <V87ChatKit.Notice className="error-box" role="alert">{hapticError}</V87ChatKit.Notice>}
            </div>
          )}

          {isAdmin && openedCatalogs.skills && (
            <div hidden={current.id !== 'skills'}><SkillsSettings active={current.id==='skills'} onBackChange={setSkillsBack} onSkillsChanged={onCatalogChanged} /></div>
          )}
          {isAdmin && openedCatalogs.mcp && (
            <div hidden={current.id !== 'mcp'}><McpSettings active={current.id==='mcp'} onBackChange={setMcpBack} /></div>
          )}

          {current.id === 'agy' && (
            <>
              <div className="preference">
                <span>接続状態</span>
                <span><span className={`status-dot ${agyProfile?.authStatus === 'authenticated' ? 'ok' : 'warn'}`} />
                  {agyProfile?.authStatus === 'authenticated' ? '認証済み' : agyProfile?.authStatus === 'pending_login' ? '認証中' : '未認証'}
                </span>
              </div>
              {agyProfile?.accountLabel && <div className="preference"><span>アカウント</span><span>{agyProfile.accountLabel}</span></div>}
              {agyProfile?.authMethod && <div className="preference">
                <span>認証方法</span><span>{agyProfile.authMethod === 'oauth-personal' ? 'Google アカウント'
                  : agyProfile.authMethod === 'gemini-api-key' ? 'Gemini API キー' : agyProfile.authMethod}</span>
              </div>}
              <div className="preference">
                <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-sm" onClick={() => setShowReauth(true)} disabled={busy}>
                  アカウント切替 / 再認証
                </SettingsAction>
                <SettingsAction intent="destructive" type="button" className="btn btn-danger-outline btn-sm" onClick={handleDisconnect} disabled={busy}>連携解除</SettingsAction>
              </div>
            </>
          )}

          {current.id === 'account' && (
            <>
              <div className="preference"><span>表示名</span><span>{user.displayName}</span></div>
              <div className="preference"><span>ユーザー名</span><span>{user.username}</span></div>
              <div className="preference">
                <span>この端末</span>
                <SettingsAction intent="secondary" type="button" className="btn btn-secondary btn-sm" disabled={busy || Boolean(logoutMode)}
                  onClick={() => void handleLogout(false)}>ログアウト</SettingsAction>
              </div>
              <div className="preference">
                <span>全端末</span>
                <SettingsAction intent="destructive" type="button" className="btn btn-danger-outline btn-sm" disabled={busy || Boolean(logoutMode)}
                  onClick={() => void handleLogout(true)}>全端末からログアウト</SettingsAction>
              </div>
              {logoutMode && <p role="status">{logoutMode === 'all' ? '全端末のログアウトを確認しています…' : 'ログアウト中…'}</p>}
              {logoutError && <V87ChatKit.Notice className="error-box" role="alert">{logoutError}</V87ChatKit.Notice>}
              {isAdmin && (
                <form onSubmit={handleAdminCreateUser} className="settings-signup">
                  <h4>ユーザーを追加</h4>
                  <V87ChatKit.Field type="text" disabled={busy || Boolean(logoutMode)} value={newUsername} autoComplete="off" onChange={e => setNewUsername(e.target.value)}
                    aria-label="新規ユーザー名" placeholder="ユーザー名" minLength={2} required />
                  <V87ChatKit.Field type="password" disabled={busy || Boolean(logoutMode)} value={newPassword} autoComplete="new-password" onChange={e => setNewPassword(e.target.value)}
                    aria-label="新規ユーザーのパスワード" placeholder="パスワード（6文字以上）" minLength={6} required />
                  <SettingsAction intent="secondary" type="submit" className="btn btn-secondary btn-sm" disabled={busy || Boolean(logoutMode)}>追加</SettingsAction>
                </form>
              )}
              {adminMsg && <div className="success-box" role="status">{adminMsg}</div>}
            </>
          )}

          {current.id === 'about' && (
            <>
              <div className="preference"><span>バージョン</span><span>v{version}{commit ? ` (${commit})` : ''}</span></div>
              {appInfo?.buildId && <div className="preference"><span>ビルド</span><span>{appInfo.buildId}</span></div>}
              {appInfo?.builtAt && <div className="preference"><span>ビルド日時</span><span>{new Date(appInfo.builtAt).toLocaleString('ja-JP')}</span></div>}
              {sandbox && (
                <>
                  <div className="preference">
                    <span>サンドボックス</span>
                    <span className={sandbox.active ? '' : 'sandbox-inactive'}>
                      {sandbox.active ? '有効' : sandbox.backend === 'mock' ? 'モック（非隔離）' : '無効（非隔離）'}
                    </span>
                  </div>
                  {!sandbox.active && <div className="muted-sm">{sandbox.reason} {sandbox.remediation}</div>}
                </>
              )}
            </>
          )}
          {error && <V87ChatKit.Notice className="error-box" role="alert">{error}</V87ChatKit.Notice>}
        </section>
      </div>
      {showReauth && (
        <ModalDialog label="Antigravity に接続" size="modal-md" onClose={() => setShowReauth(false)}>
          <AgyOnboarding
            user={user}
            profile={agyProfile}
            loginFlow={loginFlow}
            agyMode={agyMode}
            isModal
            onClose={() => setShowReauth(false)}
            onUpdated={(payload) => onUpdateAgy(payload)}
          />
        </ModalDialog>
      )}
    </ModalDialog>
  );
};
