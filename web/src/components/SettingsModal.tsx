import { ModalDialog } from './ModalDialog';
import React, { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ApiError, api, type AgyAgentMode } from '../api/client';
import type {
  AgyLoginFlowState,
  AgyProfile,
  SandboxStatus,
  UserPreferences,
  WebUser,
} from '../types';
import {
  HAPTIC_META,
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
import { ChevronIcon, CloseIcon, GaugeIcon, PlugIcon, SettingsIcon } from './Icons';
import { ToggleSwitch } from './ToggleSwitch';
import { LocalVoiceSettings } from './LocalVoiceSettings';
import { webAccentChoices, type WebAccent } from '../hooks/useWebAccent';
import './account-controls.css';
import './settings-ios.css';
import './settings-web.css';

const AGENT_MODE_OPTIONS: { value: AgyAgentMode; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: '', label: 'Default' },
  { value: 'accept-edits', label: 'Accept Edits' },
  { value: 'plan', label: 'Plan' },
];

type SettingsPage = 'home' | 'appearance' | 'connect' | 'sessions' | 'about';

const SETTINGS_TITLES: Record<SettingsPage, string> = {
  home: '設定',
  appearance: '表示と通知',
  connect: 'Antigravity 連携',
  sessions: 'Webアカウントと端末',
  about: '診断・バージョン',
};

const WEB_SETTINGS_PAGES = [
  { page: 'appearance', icon: SettingsIcon },
  { page: 'connect', icon: PlugIcon },
  { page: 'sessions', icon: null },
  { page: 'about', icon: GaugeIcon },
] as const;

const isDesktopLayout = () => document.documentElement.dataset.layoutMode === 'desktop';
const hasNativeThemeShortcut = () => document.documentElement.dataset.layoutMode === 'mobile' &&
  document.documentElement.dataset.deviceClass === 'mobile-touch';
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const MOBILE_DISMISS_MS = 330;
const PANE_SLIDE_MS = 300;

// This attribute is paint-only; the native button still owns tap, focus,
// cancellation and the existing navigation click.
function clearSettingsHeaderPress(event: React.PointerEvent<HTMLButtonElement>) {
  const button = event.currentTarget;
  if (button.dataset.settingsHeaderPressed === String(event.pointerId)) delete button.dataset.settingsHeaderPressed;
}

const settingsHeaderPress = {
  onPointerDown(event: React.PointerEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    if (event.pointerType === 'touch' && event.isPrimary && event.button === 0 && !button.disabled) {
      button.dataset.settingsHeaderPressed = String(event.pointerId);
    }
  },
  onPointerMove(event: React.PointerEvent<HTMLButtonElement>) {
    const button = event.currentTarget;
    if (button.dataset.settingsHeaderPressed !== String(event.pointerId)) return;
    const rect = button.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) {
      clearSettingsHeaderPress(event);
    }
  },
  onPointerUp: clearSettingsHeaderPress,
  onPointerCancel: clearSettingsHeaderPress,
  onLostPointerCapture: clearSettingsHeaderPress,
  onPointerLeave: clearSettingsHeaderPress,
};

function canMoveMobileSettings() {
  const { layoutMode, deviceClass } = document.documentElement.dataset;
  return layoutMode === 'mobile' && deviceClass === 'mobile-touch' &&
    !window.matchMedia(REDUCED_MOTION).matches;
}

function subscribeLayoutMode(onChange: () => void) {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout-mode', 'data-device-class'] });
  return () => observer.disconnect();
}

interface PaneVisual {
  offset: number;
  opacity: number;
}

interface PaneMove {
  from: SettingsPage;
  to: SettingsPage;
  fromVisual: PaneVisual;
  toVisual: PaneVisual;
  back: boolean;
}

function SettingsPane({ id, active, leaving, exiting, activeRef, children }: {
  id: SettingsPage;
  active: boolean;
  leaving: boolean;
  exiting: boolean;
  activeRef: React.Ref<HTMLDivElement>;
  children: React.ReactNode;
}) {
  return (
    <div className={`modal-body settings-ios-pane${active ? ' settings-ios-body' : ''}`}
      ref={active ? activeRef : undefined}
      data-settings-page={id}
      data-settings-pane={active ? 'active' : leaving ? 'leaving' : undefined}
      hidden={!active && !leaving}
      inert={!active || exiting}
      aria-hidden={!active || undefined}>
      <div className="settings-ios-pages">{children}</div>
    </div>
  );
}

function WebAccentSettings({ selected, onChange }: { selected: WebAccent; onChange: (accent: WebAccent) => boolean }) {
  const groupId = useId();
  const explanationId = useId();
  const [error, setError] = useState(false);
  return <section className="settings-section settings-web-accent">
    <fieldset aria-describedby={explanationId}>
      <legend>アクセントカラー</legend>
      <p className="muted-xs" id={explanationId}>このブラウザーのデスクトップ表示にだけ適用されます。</p>
      <div className="settings-web-accent-choices">
        {webAccentChoices.map(({ id, label }) => <label key={id} data-web-accent-choice={id}>
          <input type="radio" name={groupId} value={id} checked={selected === id}
            onChange={() => setError(!onChange(id))} />
          <span className="settings-web-accent-swatch" aria-hidden="true" />
          <span>{label}</span>
        </label>)}
      </div>
    </fieldset>
    {error && <p className="error-box" role="alert">このブラウザーにアクセントカラーを保存できませんでした。</p>}
  </section>;
}

const THEMES = [
  { value: 'system', label: 'システム' },
  { value: 'light', label: 'ライト' },
  { value: 'dark', label: 'ダーク' },
] as const;

type ThemeAfterimage = {
  style: React.CSSProperties;
  rows: Array<{ label: string; selected: boolean; style: React.CSSProperties }>;
  scrollTop: number;
};

type ThemePickerPage = 'home' | 'appearance';
type PendingThemeAfterimage = {
  owner: string;
  page: ThemePickerPage;
  from: UserPreferences['theme'];
  target: UserPreferences['theme'];
  effectiveBefore: string | undefined;
  paneTop: number;
  visual: ThemeAfterimage;
};

function canPaintThemeAfterimage() {
  return canMoveMobileSettings() && !window.matchMedia('(forced-colors: active)').matches;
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
  webAccent: WebAccent;
  onChangeWebAccent: (accent: WebAccent) => boolean;
  onClose: () => void;
  onUpdatePreferences: (prefs: UserPreferences) => void;
  onUpdateAgy: (payload: { profile: AgyProfile; loginFlow?: AgyLoginFlowState | null }) => void;
  onLogout: (allDevices: boolean) => Promise<void> | void;
  onOpenMcp?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  user,
  agyProfile,
  loginFlow,
  preferences,
  agyMode,
  sandbox,
  appInfo,
  webAccent,
  onChangeWebAccent,
  onClose,
  onUpdatePreferences,
  onUpdateAgy,
  onLogout,
  onOpenMcp,
}) => {
  const desktop = useSyncExternalStore(subscribeLayoutMode, isDesktopLayout);
  const nativeThemeShortcut = useSyncExternalStore(subscribeLayoutMode, hasNativeThemeShortcut);
  const themeOptionsId = useId();
  const connectionLabelId = useId();
  const appearanceSummaryId = useId();
  const versionSummaryId = useId();
  const [page, setPage] = useState<SettingsPage>(() => desktop ? 'appearance' : 'home');
  const visiblePage = desktop && page === 'home' ? 'appearance' : page;
  const [themePickerPage, setThemePickerPage] = useState<ThemePickerPage | null>(null);
  const themeOpen = themePickerPage === visiblePage && (visiblePage !== 'home' || nativeThemeShortcut);
  const [themeSaving, setThemeSaving] = useState(false);
  const themeSave = useRef<symbol | null>(null);
  const [themeAfterimage, setThemeAfterimage] = useState<ThemeAfterimage | null>(null);
  const pendingThemeAfterimage = useRef<PendingThemeAfterimage | null>(null);
  const [exiting, setExiting] = useState(false);
  const [paneMove, setPaneMove] = useState<PaneMove | null>(null);
  const exitAnimation = useRef<Animation | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const liveHeader = useRef<HTMLElement>(null);
  const departingHeader = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const paneDeckRef = useRef<HTMLDivElement>(null);
  const homeScroll = useRef(0);
  const homeTrigger = useRef<HTMLButtonElement | null>(null);
  const pendingPageFocus = useRef(false);
  const themePickerRef = useRef<HTMLDivElement>(null);
  const themeTriggerRef = useRef<HTMLButtonElement>(null);
  const themeListRef = useRef<HTMLDivElement>(null);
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
  const [adminError, setAdminError] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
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
    patch: Pick<UserPreferences, 'theme'> | Pick<UserPreferences, 'hapticFeedback'>
  ) => {
    const setError = 'theme' in patch ? setThemeError : setHapticError;
    setError(null);
    try {
      const res = await api.updatePreferences(patch);
      onUpdatePreferences(res.preferences);
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '設定更新に失敗しました。');
      return false;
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
    setConnectError(null);
    try {
      const res = await api.disconnectAgy();
      onUpdateAgy({ profile: res.profile });
      onClose();
    } catch (err) {
      setConnectError(err instanceof ApiError ? err.message : '解除に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = async (allDevices: boolean) => {
    if (logoutMode) return;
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
    setAdminMsg(null);
    setAdminError(null);
    setBusy(true);
    try {
      const res = await api.register({ username: newUsername.trim(), password: newPassword });
      setAdminMsg(`ユーザー "${res.user.username}" を作成しました（初回ログイン時に各自のAntigravity認証が必要です）。`);
      setNewUsername('');
      setNewPassword('');
    } catch (err) {
      setAdminError(err instanceof ApiError ? err.message : 'ユーザー作成に失敗しました。');
    } finally {
      setBusy(false);
    }
  };

  const needsDeviceActivation =
    preferences.notifyOnResponse &&
    (!isNotificationSupported() || Notification.permission !== 'granted' || (isPushSupported() && !deviceSubscribed));

  const selectedAgentMode = AGENT_MODE_OPTIONS.find((option) => option.value === agentMode)?.value;
  const themeLabel = THEMES.find(({ value }) => value === preferences.theme)?.label ?? 'システム';
  const connectionSummary = agyProfile?.authStatus === 'authenticated' ? '認証済み'
    : agyProfile?.authStatus === 'pending_login' ? '認証中' : '未認証';
  const profileName = user.displayName.trim() || user.username;
  const initials = profileName.split(/\s+/).slice(0, 2).map(part => Array.from(part)[0]).join('').toLocaleUpperCase();
  const versionLabel = 'v' + (appInfo?.version ||
    (typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0'));
  const notificationSummary = !preferences.notifyOnResponse ? '応答通知 オフ'
    : needsDeviceActivation ? '応答通知 オン・この端末は未有効' : '応答通知 オン';

  const activePaneMove = !desktop && paneMove?.to === visiblePage ? paneMove : null;

  const navigate = (next: SettingsPage, origin?: HTMLButtonElement) => {
    if (logoutMode || exitAnimation.current || visiblePage === next) return;
    if (visiblePage === 'home') {
      homeScroll.current = scrollRef.current?.scrollTop ?? 0;
      homeTrigger.current = origin ?? null;
    }
    const deck = paneDeckRef.current;
    const activePane = scrollRef.current;
    if ((visiblePage === 'home' || next === 'home') && deck && activePane &&
        typeof activePane.animate === 'function' && canMoveMobileSettings()) {
      const back = next === 'home';
      const { left, width } = deck.getBoundingClientRect();
      const inFlight = deck.querySelector<HTMLElement>('[data-settings-page="' + next + '"]:not([hidden])');
      const read = (pane: HTMLElement): PaneVisual => ({
        offset: (pane.getBoundingClientRect().left - left) / Math.max(1, width),
        opacity: Number(getComputedStyle(pane).opacity),
      });
      // Capture both current positions before another move cancels their
      // animations. A quick back reverses the motion instead of jumping.
      setPaneMove({
        from: visiblePage, to: next, back,
        fromVisual: read(activePane),
        toVisual: inFlight ? read(inFlight) : back
          ? { offset: -.29, opacity: .68 } : { offset: 1, opacity: 1 },
      });
    } else setPaneMove(null);
    setThemePickerPage(null);
    pendingThemeAfterimage.current = null;
    setThemeAfterimage(null);
    pendingPageFocus.current = true;
    setPage(next);
  };

  useLayoutEffect(() => {
    // Start at the name of the settings hierarchy rather than highlighting X.
    headingRef.current?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    const motion = window.matchMedia(REDUCED_MOTION);
    const forced = window.matchMedia('(forced-colors: active)');
    const clearThemePaint = () => {
      pendingThemeAfterimage.current = null;
      setThemeAfterimage(null);
    };
    const finishForReducedMotion = () => {
      if (motion.matches) {
        exitAnimation.current?.finish();
        setPaneMove(null);
        clearThemePaint();
      }
    };
    motion.addEventListener('change', finishForReducedMotion);
    forced.addEventListener('change', clearThemePaint);
    return () => {
      motion.removeEventListener('change', finishForReducedMotion);
      forced.removeEventListener('change', clearThemePaint);
      pendingThemeAfterimage.current = null;
      const animation = exitAnimation.current;
      exitAnimation.current = null;
      animation?.cancel();
    };
  }, []);

  useLayoutEffect(() => {
    if (desktop) {
      setThemePickerPage(null);
      exitAnimation.current?.finish();
      setPaneMove(null);
      pendingThemeAfterimage.current = null;
      setThemeAfterimage(null);
    }
  }, [desktop]);

  useLayoutEffect(() => {
    if (!activePaneMove) return;
    const live = scrollRef.current;
    const leaving = paneDeckRef.current?.querySelector<HTMLElement>('[data-settings-pane="leaving"]');
    if (!live || !leaving) return;
    const options: KeyframeAnimationOptions = {
      duration: PANE_SLIDE_MS, easing: 'cubic-bezier(.3, .56, .22, 1)', fill: 'both',
    };
    const at = ({ offset, opacity }: PaneVisual) => ({ transform: 'translateX(' + offset * 100 + '%)', opacity });
    const leave = [
      at(activePaneMove.fromVisual),
      activePaneMove.back ? at({ offset: 1, opacity: 1 }) : at({ offset: -.29, opacity: .68 }),
    ];
    const enter = [at(activePaneMove.toVisual), at({ offset: 0, opacity: 1 })];
    const animations = [leaving.animate(leave, options), live.animate(enter, options)];
    // Keep the real active heading/actions (with the browser focus still
    // attached) on the same trajectory as their panel. The outgoing heading
    // is decorative, like a snapshot, with no controls or accessible names.
    if (liveHeader.current && departingHeader.current) {
      animations.push(departingHeader.current.animate(leave, options), liveHeader.current.animate(enter, options));
    }
    void Promise.all(animations.map(animation => animation.finished)).then(
      () => setPaneMove(current => current === activePaneMove ? null : current),
      () => { /* Cancelled by a reversal, viewport change or unmount. */ },
    );
    return () => animations.forEach(animation => animation.cancel());
  }, [activePaneMove]);

  useLayoutEffect(() => {
    if (desktop && page === 'home') setPage('appearance');
    if (!pendingPageFocus.current) {
      // Resize swaps the navigation controls, not the panel/form. Retain
      // focus inside the panel, or recover it if the focused control was removed.
      const dialog = headingRef.current?.closest('dialog');
      const focused = document.activeElement;
      if (dialog && (focused === dialog || !dialog.contains(focused))) {
        headingRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    pendingPageFocus.current = false;
    if (scrollRef.current) scrollRef.current.scrollTop = visiblePage === 'home' ? homeScroll.current : 0;
    if (visiblePage === 'home' && homeTrigger.current?.isConnected) {
      homeTrigger.current.focus({ preventScroll: true });
    } else {
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [desktop, page, visiblePage]);

  const closeTheme = () => {
    setThemePickerPage(null);
    themeTriggerRef.current?.focus({ preventScroll: true });
  };

  const openTheme = (scope: ThemePickerPage) => {
    if (themeSave.current || logoutMode || exiting || visiblePage !== scope) return;
    pendingThemeAfterimage.current = null;
    setThemeAfterimage(null);
    setThemePickerPage(scope);
  };

  useLayoutEffect(() => {
    if (!themeOpen && themePickerPage !== null) {
      setThemePickerPage(null);
      headingRef.current?.focus({ preventScroll: true });
    }
  }, [themeOpen, themePickerPage]);

  const chooseTheme = (value: UserPreferences['theme']) => {
    if (!themeOpen || themePickerPage === null || themeSave.current) return;
    pendingThemeAfterimage.current = null;
    if (value !== preferences.theme && themePickerRef.current && themeListRef.current && canPaintThemeAfterimage()) {
      const list = themeListRef.current;
      const base = themePickerRef.current.getBoundingClientRect();
      const { x, y, width, height } = list.getBoundingClientRect();
      if (width > 0 && height > 0) {
        // Freeze the fading layer in the current palette before the real
        // settings result repaints the document. It has no actual options.
        const css = getComputedStyle(list);
        const rows = Array.from(list.querySelectorAll('button')).map(row => {
          const color = getComputedStyle(row);
          return {
            label: row.lastElementChild?.textContent ?? '',
            selected: row.getAttribute('aria-selected') === 'true',
            style: { color: color.color, backgroundColor: color.backgroundColor, fontWeight: color.fontWeight },
          };
        });
        pendingThemeAfterimage.current = {
          owner: user.id, page: themePickerPage, from: preferences.theme, target: value,
          effectiveBefore: document.documentElement.dataset.theme, paneTop: scrollRef.current?.scrollTop ?? 0,
          visual: { rows, scrollTop: list.scrollTop,
            style: { left: x - base.x, top: y - base.y, width, height, boxShadow: css.boxShadow,
              backgroundColor: css.backgroundColor, borderColor: css.borderColor, color: css.color } },
        };
      }
    }
    closeTheme();
    if (value !== preferences.theme) {
      const pending = pendingThemeAfterimage.current;
      const token = Symbol();
      themeSave.current = token;
      setThemeSaving(true);
      void handlePrefChange({ theme: value }).then(ok => {
        if (!ok && pendingThemeAfterimage.current === pending) pendingThemeAfterimage.current = null;
      }).finally(() => {
        if (themeSave.current !== token) return;
        themeSave.current = null;
        setThemeSaving(false);
      });
    }
  };

  useLayoutEffect(() => {
    const pending = pendingThemeAfterimage.current;
    if (!pending) return;
    if (pending.owner !== user.id || visiblePage !== pending.page || exiting || themeOpen || !canPaintThemeAfterimage()) {
      pendingThemeAfterimage.current = null;
      return;
    }
    if (preferences.theme === pending.from) return;
    pendingThemeAfterimage.current = null;
    const nextEffective = preferences.theme === 'system'
      ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : preferences.theme;
    if (preferences.theme === pending.target && pending.effectiveBefore !== nextEffective &&
        Math.abs((scrollRef.current?.scrollTop ?? 0) - pending.paneTop) < 1) {
      // The local response or its real-time update already committed the
      // target preference. Paint the old palette in this same render, not
      // during the network wait. A slow save cannot spend the animation.
      setThemeAfterimage(pending.visual);
    }
  }, [preferences.theme, user.id, visiblePage, exiting, themeOpen]);

  useLayoutEffect(() => {
    if (!themeOpen) return;
    const list = themeListRef.current;
    const pane = scrollRef.current;
    if (themePickerPage === 'home' && list && pane) {
      const bounds = list.getBoundingClientRect();
      const clip = pane.getBoundingClientRect();
      if (bounds.bottom > clip.bottom || bounds.top < clip.top) {
        list.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      }
    }
    list?.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus({ preventScroll: true });
  }, [themeOpen, themePickerPage]);

  useEffect(() => {
    if (!themeOpen) return;
    const onOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !themePickerRef.current?.contains(event.target)) setThemePickerPage(null);
    };
    document.addEventListener('pointerdown', onOutside);
    return () => document.removeEventListener('pointerdown', onOutside);
  }, [themeOpen]);

  const onThemeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeTheme();
      return;
    }
    if (event.key === 'Tab') {
      // All choices are reachable with arrows. Let Tab keep its natural place
      // in the overall dialog rather than trapping it at the end of the list.
      closeTheme();
      return;
    }
    const choices = Array.from(themeListRef.current?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? []);
    const current = choices.indexOf(document.activeElement as HTMLButtonElement);
    let next: number;
    switch (event.key) {
      case 'ArrowDown': next = (current + 1) % choices.length; break;
      case 'ArrowUp': next = (current - 1 + choices.length) % choices.length; break;
      case 'Home': next = 0; break;
      case 'End': next = choices.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const option = choices[next];
    if (!option) return;
    option.focus({ preventScroll: true });
    option.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const backOrClose = () => {
    if (logoutMode || exitAnimation.current) return;
    pendingThemeAfterimage.current = null;
    setThemeAfterimage(null);
    if (themeOpen) closeTheme();
    else if (!desktop && page !== 'home') navigate('home');
    else {
      const heading = headingRef.current;
      const card = heading?.closest<HTMLElement>('.settings-ios');
      const dialog = card?.closest('dialog');
      if (!heading || !card || !dialog || !canMoveMobileSettings() || typeof card.animate !== 'function') {
        onClose();
        return;
      }

      // Reversing an opening sheet starts from its current position, not a
      // fully presented frame. Keep the native dialog modal until it exits.
      const rect = card.getBoundingClientRect();
      const from = Math.max(0, rect.top - dialog.getBoundingClientRect().top);
      const remaining = rect.height - from;
      if (remaining <= 1) {
        onClose();
        return;
      }
      const animation = card.animate([
        { transform: 'translateY(' + from + 'px)' },
        { transform: 'translateY(100%)' },
      ], {
        duration: Math.max(90, MOBILE_DISMISS_MS * remaining / rect.height),
        easing: 'cubic-bezier(.24, .07, .14, .7)',
        fill: 'forwards',
      });
      exitAnimation.current = animation;
      setExiting(true);
      heading.focus({ preventScroll: true });
      const finish = () => {
        if (exitAnimation.current !== animation) return;
        exitAnimation.current = null;
        onClose();
      };
      void animation.finished.then(finish, finish);
    }
  };

  const pane = (id: SettingsPage) => ({
    id, active: visiblePage === id, leaving: activePaneMove?.from === id,
    exiting, activeRef: scrollRef,
  });

  const renderThemePicker = (location: ThemePickerPage) => {
    const active = visiblePage === location;
    const root = location === 'home';
    const expanded = active && themeOpen;
    return <div className={root ? 'settings-ios-theme-picker settings-home-theme-picker' : 'settings-ios-theme-picker'}
      ref={active ? themePickerRef : undefined}>
      <button type="button" className={root ? 'settings-ios-theme-trigger settings-native-row' : 'settings-ios-theme-trigger'}
        ref={active ? themeTriggerRef : undefined}
        aria-label={(root ? '外観: ' : '外観テーマ: ') + themeLabel} aria-haspopup="listbox"
        aria-disabled={themeSaving || undefined} aria-busy={themeSaving || undefined}
        aria-expanded={expanded} aria-controls={expanded ? themeOptionsId : undefined}
        onClick={event => {
          if (themeSave.current) return;
          event.currentTarget.focus({ preventScroll: true });
          if (expanded) closeTheme(); else openTheme(location);
        }}
        onKeyDown={event => {
          if (!expanded && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            openTheme(location);
          }
        }}>
        {root && <span className="settings-ios-row-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor"
            strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
            <path className="settings-theme-moon" d="M20.7 13.6a8.7 8.7 0 0 1-10.3-10.3 8.7 8.7 0 1 0 10.3 10.3Z"/>
            <g className="settings-theme-sun">
              <circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19m0-14-1.4 1.4M6.4 17.6 5 19"/>
            </g>
          </svg>
        </span>}
        <span>{root ? '外観' : '外観テーマ'}</span>
        <span className="settings-ios-theme-value">{themeLabel}
          {!root && <span aria-hidden="true"><ChevronIcon size={14} /></span>}
        </span>
        {root && <span className="settings-ios-chevron" aria-hidden="true">
          <svg viewBox="0 0 12 16" width="12" height="16" fill="none" stroke="currentColor" strokeWidth="1.3"
            strokeLinecap="round" strokeLinejoin="round"><path d="M3 6l3-3 3 3m-6 4 3 3 3-3"/></svg>
        </span>}
      </button>
      {expanded && <div id={themeOptionsId} className="settings-ios-theme-options" role="listbox"
        aria-label="外観テーマの選択肢" ref={themeListRef} onKeyDown={onThemeKeyDown}>
        {THEMES.map(({ value, label }) => (
          <button key={value} type="button" role="option" tabIndex={-1} aria-selected={preferences.theme === value}
            onClick={() => chooseTheme(value)}>
            <span aria-hidden="true">{preferences.theme === value ? '✓' : ''}</span>
            <span>{label}</span>
          </button>
        ))}
      </div>}
      {active && themeAfterimage && !themeOpen && (
        <div className="settings-ios-theme-options settings-ios-theme-afterimage" style={themeAfterimage.style}
          aria-hidden="true" inert onAnimationEnd={event => {
            if (event.target === event.currentTarget) setThemeAfterimage(null);
          }}>
          <div style={{ transform: 'translateY(-' + themeAfterimage.scrollTop + 'px)' }}>
            {themeAfterimage.rows.map(row => (
              <span className="settings-ios-theme-visual-row" key={row.label} style={row.style}>
                <span>{row.selected ? '✓' : ''}</span><span>{row.label}</span>
              </span>
            ))}
          </div>
        </div>
      )}
    </div>;
  };

  return (
    <ModalDialog label="設定" size="modal-md settings-ios" onClose={backOrClose}>
      {desktop && (
        <aside className="settings-web-rail">
          <button type="button" className="settings-web-close" aria-label="閉じる"
            onClick={onClose} disabled={Boolean(logoutMode)}>
            <span aria-hidden="true"><CloseIcon size={18} /></span>
          </button>
          <nav className="settings-web-nav" aria-label="設定項目">
            {WEB_SETTINGS_PAGES.map(({ page: item, icon: Icon }) => (
              <button type="button" key={item} aria-current={visiblePage === item ? 'page' : undefined}
                disabled={Boolean(logoutMode)} onClick={() => navigate(item)}>
                <span aria-hidden="true">{Icon ? <Icon size={17} /> : (
                  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="8" r="3.5" /><path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1" />
                  </svg>
                )}</span>
                {SETTINGS_TITLES[item]}
              </button>
            ))}
          </nav>
        </aside>
      )}
      {activePaneMove && (
        <div ref={departingHeader} className="modal-head settings-ios-header settings-ios-header-ghost"
          data-settings-header-motion="leaving" data-settings-header-direction={activePaneMove.back ? 'back' : 'forward'}
          data-settings-root-header={activePaneMove.from === 'home' || undefined} aria-hidden="true" inert>
          <span className="settings-ios-header-button"><span>
            {activePaneMove.from === 'home' ? <CloseIcon size={18} /> : <ChevronIcon dir="left" size={18} />}
          </span></span>
          <h3>{SETTINGS_TITLES[activePaneMove.from]}</h3>
        </div>
      )}
      <header ref={liveHeader} className="modal-head settings-ios-header settings-ios-header-live"
        data-settings-header-motion={activePaneMove ? 'active' : undefined}
        data-settings-header-direction={activePaneMove ? activePaneMove.back ? 'back' : 'forward' : undefined}
        data-settings-root-header={!desktop && page === 'home' || undefined}
        data-settings-exiting={exiting ? '' : undefined}>
        {!desktop && (page === 'home' ? (
          <button type="button" className="settings-ios-header-button" {...settingsHeaderPress} onClick={backOrClose}
            disabled={Boolean(logoutMode) || exiting} aria-label="閉じる">
            <span aria-hidden="true"><CloseIcon size={18} /></span>
          </button>
        ) : (
          <button type="button" className="settings-ios-header-button" {...settingsHeaderPress} onClick={() => navigate('home')}
            disabled={Boolean(logoutMode) || exiting} aria-label="設定一覧に戻る">
            <span aria-hidden="true"><ChevronIcon dir="left" size={18} /></span>
          </button>
        ))}
        <h3 ref={headingRef} tabIndex={-1}>{SETTINGS_TITLES[visiblePage]}</h3>
      </header>

      <div className="settings-ios-pane-deck" ref={paneDeckRef}
        data-settings-pane-move={activePaneMove ? activePaneMove.back ? 'back' : 'forward' : undefined}>
        <SettingsPane {...pane('home')}>
          <div className="settings-ios-home">
            <section className="settings-home-profile" aria-label="プロフィール">
              <span className="settings-ios-avatar" aria-hidden="true">{initials || '?'}</span>
              <h4 dir="auto">{profileName}</h4>
              {profileName !== user.username && <p dir="auto">{user.username}</p>}
            </section>
            <nav className="settings-home-groups" aria-label="設定項目">
              <section className="settings-home-category" aria-label="アカウント">
                <h4 aria-hidden="true">アカウント</h4>
                <div className="settings-native-group">
                  <button type="button" className="settings-native-row settings-native-row-plain" aria-label={SETTINGS_TITLES.sessions}
                    onClick={event => navigate('sessions', event.currentTarget)}>
                    <span className="settings-ios-row-icon" aria-hidden="true">
                      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <circle cx="12" cy="8" r="3.5"/><path d="M5 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1"/>
                      </svg>
                    </span>
                    <span>{SETTINGS_TITLES.sessions}</span>
                    <span className="settings-ios-chevron" aria-hidden="true"><ChevronIcon dir="right" size={14} /></span>
                  </button>
                  <button type="button" className="settings-native-row" aria-label={SETTINGS_TITLES.connect}
                    aria-describedby={connectionLabelId} onClick={event => navigate('connect', event.currentTarget)}>
                    <span className="settings-ios-row-icon" aria-hidden="true"><PlugIcon size={17} /></span>
                    <span>{SETTINGS_TITLES.connect}</span>
                    <span className="settings-native-value" id={connectionLabelId} dir="auto">{connectionSummary}</span>
                    <span className="settings-ios-chevron" aria-hidden="true"><ChevronIcon dir="right" size={14} /></span>
                  </button>
                </div>
              </section>
              <section className="settings-home-category" aria-label="アプリ設定">
                <h4 aria-hidden="true">アプリ設定</h4>
                {nativeThemeShortcut && <div className="settings-native-group settings-home-theme-group">
                  {renderThemePicker('home')}
                  {themeError && <div className="error-box" role="alert">{themeError}</div>}
                </div>}
                <div className="settings-native-group">
                  <button type="button" className="settings-native-row settings-native-row-feature" aria-label={SETTINGS_TITLES.appearance}
                    aria-describedby={appearanceSummaryId} onClick={event => navigate('appearance', event.currentTarget)}>
                    <span className="settings-ios-row-icon" aria-hidden="true"><SettingsIcon size={19} /></span>
                    <span className="settings-ios-row-copy">
                      <strong>{SETTINGS_TITLES.appearance}</strong>
                      <small id={appearanceSummaryId}>外観 {themeLabel} · {notificationSummary}</small>
                    </span>
                    <span className="settings-ios-chevron" aria-hidden="true"><ChevronIcon dir="right" size={14} /></span>
                  </button>
                </div>
              </section>
              <section className="settings-home-category" aria-label="情報">
                <h4 aria-hidden="true">情報</h4>
                <div className="settings-native-group">
                  <button type="button" className="settings-native-row" aria-label={SETTINGS_TITLES.about}
                    aria-describedby={versionSummaryId} onClick={event => navigate('about', event.currentTarget)}>
                    <span className="settings-ios-row-icon" aria-hidden="true"><GaugeIcon size={18} /></span>
                    <span>{SETTINGS_TITLES.about}</span>
                    <span className="settings-native-value" id={versionSummaryId} dir="ltr">{versionLabel}</span>
                    <span className="settings-ios-chevron" aria-hidden="true"><ChevronIcon dir="right" size={14} /></span>
                  </button>
                </div>
              </section>
            </nav>
          </div>
        </SettingsPane>
        <SettingsPane {...pane('appearance')}>
          <section className="settings-ios-stack" aria-label={SETTINGS_TITLES.appearance}>
            <section className="settings-section settings-ios-theme">
              {renderThemePicker('appearance')}
              {themeError && <div className="error-box" role="alert">{themeError}</div>}
            </section>
            {desktop && <WebAccentSettings key={user.id} selected={webAccent} onChange={onChangeWebAccent} />}

            <div className="settings-ios-switch-group">
              <section className="settings-section settings-ios-switch-card">
                <ToggleSwitch
                  checked={preferences.notifyOnResponse}
                  disabled={notifBusy}
                  label="応答が終了したら通知する"
                  onChange={(next) => void handleToggleNotification(next)}
                />

                {preferences.notifyOnResponse && (
                  <div className="notif-meta-row">
                    <span className="muted-xs">
                      {deviceSubscribed
                        ? `この端末はサーバーにPush登録済み（登録端末: ${Math.max(1, subCount)}台）`
                        : isNotificationSupported() && Notification.permission === 'granted' && isPushSupported()
                          ? 'この端末のWeb Push登録が未完了です（「この端末で許可」を押してください）'
                          : isNotificationSupported() && Notification.permission === 'granted'
                            ? 'この端末のブラウザ通知が有効です（Web Push非対応）'
                            : 'この端末での通知許可が未完了です'}
                    </span>
                    <div className="row-actions">
                      {needsDeviceActivation && (
                        <button
                          type="button"
                          className="btn btn-secondary btn-xs"
                          onClick={() => void handleEnablePushOnThisDevice()}
                          disabled={notifBusy}
                        >
                          この端末で許可
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-secondary btn-xs"
                        onClick={() => void handleTestNotification()}
                        disabled={notifBusy}
                      >
                        テスト通知
                      </button>
                    </div>
                  </div>
                )}

                <div role="status">{notifStatusMsg && <div className="success-box">{notifStatusMsg}</div>}</div>
                {notifError && <div className="error-box" role="alert" style={{ marginTop: 8 }}>{notifError}</div>}
              </section>

              <section className="settings-section settings-ios-switch-card">
                <ToggleSwitch
                  checked={preferences.hapticFeedback}
                  label="触覚フィードバック"
                  ariaLabel="生成停止時に振動でフィードバックする"
                  description="生成を停止したとき"
                  onChange={(next) => void handlePrefChange({ hapticFeedback: next })}
                />
                {hapticError && <div className="error-box" role="alert" style={{ marginTop: 8 }}>{hapticError}</div>}

                {preferences.hapticFeedback && isVibrationApiSupported() && (
                  <details className="settings-ios-haptic-patterns">
                    <summary>振動パターンを試す</summary>
                    <div className="haptic-pattern-grid">
                      {HAPTIC_META.map((item) => (
                        <div key={item.type} className="haptic-pattern-row">
                          <div className="haptic-pattern-title">
                            <span>{item.label}</span>
                            <span className="haptic-pattern-badge">{item.patternLabel}</span>
                          </div>
                          <button type="button" className="btn btn-secondary btn-xs" onClick={() => triggerHaptic(item.type, true)}>
                            試す
                          </button>
                        </div>
                      ))}
                    </div>
                  </details>
                )}
              </section>
            </div>
            <LocalVoiceSettings key={user.id} ownerId={user.id} active={visiblePage === 'appearance' && !exiting} />
          </section>
        </SettingsPane>
        <SettingsPane {...pane('connect')}>
          <section className="settings-ios-stack" aria-label={SETTINGS_TITLES.connect}>
            <details className="settings-section">
              <summary>Antigravity アカウント連携</summary>
              <div className="settings-kv">
                <div>
                  <div className="kv-label">Antigravity の認証</div>
                  <div className="kv-value">
                    <span
                      className={`status-dot ${agyProfile?.authStatus === 'authenticated' ? 'ok' : 'warn'}`}
                    />
                    <span>
                      {agyProfile?.authStatus === 'authenticated' ? '認証済み' : '未認証'}
                      {agyProfile?.accountLabel ? ` — ${agyProfile.accountLabel}` : ''}
                    </span>
                  </div>
                  {agyProfile?.authMethod && (
                    <div className="muted-xs">方式: {agyProfile.authMethod === 'oauth-personal' ? 'Google アカウント'
                      : agyProfile.authMethod === 'gemini-api-key' ? 'Gemini API キー' : agyProfile.authMethod}</div>
                  )}
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => setShowReauth(true)}
                    disabled={busy}
                  >
                    アカウント切替 / 再認証
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger-outline btn-sm"
                    onClick={handleDisconnect}
                    disabled={busy}
                  >
                    連携解除
                  </button>
                </div>
              </div>
              {connectError && <div className="error-box" role="alert">{connectError}</div>}
            </details>

            <section className="settings-section settings-agent-mode">
              <h4><label htmlFor="agy-agent-mode">Antigravity エージェントモード</label></h4>
              <select
                id="agy-agent-mode"
                className="compact-select"
                value={selectedAgentMode ?? 'current'}
                disabled={agentModeLoading || agentModeSaving}
                aria-describedby="agy-agent-mode-hint"
                onChange={(e) => void handleAgentModeChange(e.target.value)}
              >
                {selectedAgentMode === undefined && (
                  <option value="current" disabled>
                    {agentMode === undefined
                      ? (agentModeLoading ? '読み込み中…' : '現在の値を取得できませんでした')
                      : (agentMode === null ? 'CLI の既定モード' : agentMode)}
                  </option>
                )}
                {AGENT_MODE_OPTIONS.map(({ value, label }) => (
                  <option key={value} value={value}>{label}</option>
                ))}
              </select>
              <div id="agy-agent-mode-hint" className="muted-xs">
                {agentMode === null && (
                  <div>プロファイルに明示指定がないため、Antigravity が実行モードを決めます。</div>
                )}
                <div>Antigravity が対応するモードは、新しい ACP セッションに反映されます。</div>
              </div>
              {agentModeError && <div className="error-box" role="alert">{agentModeError}</div>}
            </section>

            {user.role === 'admin' && onOpenMcp && (
              <section className="settings-section">
                <h4>MCP サーバー</h4>
                <p className="muted-xs" style={{ marginBottom: 10 }}>
                  チャットで利用する外部ツールやサーバーを接続・管理します。
                </p>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    onClose();
                    onOpenMcp();
                  }}
                >
                  MCP 設定を開く
                </button>
              </section>
            )}
          </section>
        </SettingsPane>
        <SettingsPane {...pane('sessions')}>
          <section className="settings-ios-stack" aria-label={SETTINGS_TITLES.sessions}>
            <details className="settings-section">
              <summary>Web セッション ({user.username})</summary>
              <p className="account-settings-hint">
                「ログアウト」はこの端末だけです。「全端末からログアウト」はこの端末と別の端末のWebセッションを終了します。Antigravity の連携やチャット履歴は解除しません。
              </p>
              <div className="row-actions">
                <button type="button" className="btn btn-secondary btn-sm" disabled={Boolean(logoutMode)}
                  onClick={() => void handleLogout(false)}>ログアウト</button>
                <button type="button" className="btn btn-danger-outline btn-sm" disabled={Boolean(logoutMode)}
                  onClick={() => void handleLogout(true)}>全端末からログアウト</button>
              </div>
              {logoutMode && <p role="status">{logoutMode === 'all' ? '全端末のログアウトを確認しています…' : 'この端末からログアウトしています…'}</p>}
              {logoutError && <div className="error-box" role="alert">{logoutError}</div>}
            </details>

            {user.role === 'admin' && (
              <details className="settings-section">
                <summary>ユーザー追加（管理者機能）</summary>
                <form onSubmit={handleAdminCreateUser} className="inline-admin-form">
                  <input
                    type="text"
                    value={newUsername}
                    onChange={(e) => setNewUsername(e.target.value)}
                    aria-label="新規ユーザー名"
                    placeholder="新規ユーザー名"
                    minLength={2}
                    required
                  />
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    aria-label="新規ユーザーのパスワード"
                    placeholder="パスワード (6文字+)"
                    minLength={6}
                    required
                  />
                  <button type="submit" className="btn btn-secondary btn-sm" disabled={busy}>
                    追加
                  </button>
                </form>
                {adminMsg && <div className="success-box">{adminMsg}</div>}
                {adminError && <div className="error-box" role="alert">{adminError}</div>}
              </details>
            )}
          </section>
        </SettingsPane>
        <SettingsPane {...pane('about')}>
          <section className="settings-ios-stack" aria-label={SETTINGS_TITLES.about}>
            {sandbox && (
              <details className="settings-section">
                <summary>実行環境サンドボックス</summary>
                <div className="settings-kv">
                  <div>
                    <div className="kv-value">
                      <span className={`status-dot ${sandbox.active ? 'ok' : 'warn'}`} />
                      <span>
                        {sandbox.active
                          ? '有効 — 作業フォルダとチャット別実行環境を隔離'
                          : sandbox.backend === 'mock'
                            ? 'モックモード（非隔離・未保証）'
                            : sandbox.mode === 'off'
                              ? '無効（非隔離・未保証）'
                              : '未有効化（非隔離・未保証）'}
                      </span>
                    </div>
                  </div>
                </div>
                {!sandbox.active && (
                  <div className="notif-meta-row">
                    <div className="muted-xs">
                      <div>
                        {sandbox.reason ??
                          '非隔離モードのため、共通ベースの読み取り専用保護およびチャット単位のパッケージ差分・プロセス隔離は保証されません。'}
                      </div>
                      {sandbox.remediation && (
                        <div style={{ marginTop: 4 }}>{sandbox.remediation}</div>
                      )}
                    </div>
                  </div>
                )}
              </details>
            )}

            <details className="settings-section">
              <summary>バージョン情報</summary>
              <div className="settings-kv">
                <div>
                  <div className="kv-value">
                    <span>{versionLabel}</span>
                    {(appInfo?.shortSha ||
                      (typeof __APP_COMMIT_SHA__ !== 'undefined' && __APP_COMMIT_SHA__)) && (
                      <span className="muted-xs" style={{ marginLeft: 8 }}>
                        ({appInfo?.shortSha || __APP_COMMIT_SHA__})
                      </span>
                    )}
                  </div>
                  <div className="muted-xs" style={{ marginTop: 2 }}>
                    {appInfo?.buildId ? `Build ID: ${appInfo.buildId}` : '開発ビルド'}
                    {appInfo?.builtAt
                      ? ` • ${new Date(appInfo.builtAt).toLocaleString('ja-JP')}`
                      : ''}
                  </div>
                </div>
              </div>
            </details>
          </section>
        </SettingsPane>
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
