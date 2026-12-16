import { useEffect, useId, useRef, useState } from 'react';
import type { AgyProfile, UserPreferences, WebUser } from '../types';
import { SettingsIcon } from './Icons';

type Props = {
  user: WebUser;
  agyProfile: AgyProfile | null;
  hasPreferences: boolean;
  onChangeTheme: (theme: UserPreferences['theme']) => Promise<void>;
  onOpenSettings: () => void;
  onLogout: () => Promise<void>;
  closeOtherMenus: () => void;
};

function useHeaderAppearance() {
  const read = () => {
    const root = document.documentElement;
    return { desktop: root.dataset.layoutMode === 'desktop', dark: root.dataset.theme === 'dark' };
  };
  const [current, setCurrent] = useState(read);
  useEffect(() => {
    const sync = () => {
      const next = read();
      setCurrent(prev => prev.desktop === next.desktop && prev.dark === next.dark ? prev : next);
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-layout-mode', 'data-theme'] });
    sync();
    return () => observer.disconnect();
  }, []);
  return current;
}

export function DesktopAccountControls({ user, agyProfile, hasPreferences, onChangeTheme, onOpenSettings, onLogout, closeOtherMenus }: Props) {
  const { desktop, dark } = useHeaderAppearance();
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const firstAction = useRef<HTMLButtonElement>(null);
  const id = useId();
  const [open, setOpen] = useState(false);
  const [operation, setOperation] = useState<'theme' | 'logout' | null>(null);
  const active = useRef(false);
  const [themeError, setThemeError] = useState('');
  const [accountError, setAccountError] = useState('');
  const current = active.current || Boolean(operation);
  const userInitial = Array.from(user.displayName.trim() || user.username || '?')[0].toLocaleUpperCase();

  useEffect(() => {
    if (!desktop && open) setOpen(false);
  }, [desktop, open]);

  useEffect(() => {
    if (!open || !desktop) return;
    const dismissOnOutside = (event: Event) => {
      if (event.target instanceof Node && !anchor.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOnOutside);
    document.addEventListener('focusin', dismissOnOutside);
    return () => {
      document.removeEventListener('pointerdown', dismissOnOutside);
      document.removeEventListener('focusin', dismissOnOutside);
    };
  }, [open, desktop]);

  if (!desktop) return null;
  const run = async (kind: 'theme' | 'logout') => {
    if (active.current) return;
    active.current = true;
    setOperation(kind);
    if (kind === 'theme') setThemeError('');
    else setAccountError('');
    try {
      if (kind === 'theme') await onChangeTheme(dark ? 'light' : 'dark');
      else await onLogout();
    } catch {
      if (kind === 'theme') setThemeError('外観を変更できませんでした。');
      else setAccountError('この端末からログアウトできませんでした。');
    } finally {
      active.current = false;
      setOperation(null);
    }
  };

  return <>
    <div className="desktop-theme-control">
      <button type="button" className="desktop-header-icon" aria-label={dark ? 'ライトモードに切り替え' : 'ダークモードに切り替え'}
        title={dark ? 'ライトモードに切り替え' : 'ダークモードに切り替え'} disabled={!hasPreferences}
        aria-disabled={current || undefined} aria-busy={operation === 'theme' || undefined}
        onClick={() => { setOpen(false); closeOtherMenus(); void run('theme'); }}>
        <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none"
          stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          {dark ? <><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19m0-14-1.4 1.4M6.4 17.6 5 19"/></>
            : <path d="M20.9 13.4A9 9 0 0 1 10.6 3.1 9 9 0 1 0 20.9 13.4Z"/>}
        </svg>
      </button>
      {themeError && <span className="desktop-account-receipt" role="alert">{themeError}</span>}
    </div>
    <div className="desktop-account-anchor" ref={anchor} onKeyDown={event => {
      if (event.key === 'Escape' && open) {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus({ preventScroll: true });
      }
    }}>
      <button type="button" className="desktop-header-icon desktop-header-profile" ref={trigger}
        aria-label="アカウントメニュー" aria-expanded={open} aria-controls={open ? id : undefined} title="アカウント"
        data-settings-focus-return="desktop-account"
        onClick={event => {
          closeOtherMenus();
          if (open) { setOpen(false); return; }
          setOpen(true);
          if (event.detail === 0) requestAnimationFrame(() => firstAction.current?.focus({ preventScroll: true }));
        }}>
        <span aria-hidden="true">{userInitial}</span>
      </button>
      {open && <div id={id} className="desktop-account-panel" role="group" aria-label="アカウント操作">
        <header>
          <strong>{user.displayName}</strong>
          <span>{user.username}</span>
          {agyProfile?.authStatus === 'authenticated' && agyProfile.accountLabel &&
            user.username !== agyProfile.accountLabel && <span title="Antigravity アカウント">{agyProfile.accountLabel}</span>}
        </header>
        <button type="button" ref={firstAction} aria-disabled={(!hasPreferences || current) || undefined}
          onClick={() => {
            if (!hasPreferences || active.current) return;
            trigger.current?.focus({ preventScroll: true });
            setOpen(false);
            onOpenSettings();
          }}><SettingsIcon size={17}/>設定</button>
        <button type="button" aria-disabled={current || undefined} aria-busy={operation === 'logout' || undefined}
          onClick={() => void run('logout')}>
          <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M11 4H5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h6m-1-8h10m-4-4 4 4-4 4"/></svg>
          この端末からログアウト
        </button>
        {accountError && <span className="desktop-account-error" role="alert">{accountError}</span>}
      </div>}
    </div>
  </>;
}
