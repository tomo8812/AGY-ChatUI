import { useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { api, getCsrfToken } from '../api/client';
import { sharedBetaBackend } from '../utils/channel';

/**
 * HTML/assets are admin-gated by the stable server. A shell already rendered in
 * this tab must also hide while restoring or while checking a changed session.
 * Stable WebSocket revocation still handles the connected logout path.
 */
export function useSharedBetaSession(ownerId: string | null, reconnectSocket: () => void) {
  const [failed, setFailed] = useState(false);
  const retryCheck = useRef<() => void>(() => {});

  useLayoutEffect(() => {
    if (!sharedBetaBackend || !ownerId) return;
    const root = document.getElementById('root');
    if (!root) return;

    const priorVisibility = root.style.visibility;
    const priorInert = root.inert;
    let active = true;
    let revoked = false;
    let check: AbortController | null = null;
    let sessionCookie = getCsrfToken();
    let verifiedSessionCookie = sessionCookie;
    let savedFocus: HTMLElement | null = null;
    const hide = () => {
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && root.contains(focused)) savedFocus = focused;
      root.style.visibility = 'hidden';
      root.inert = true;
    };
    const show = (restoreFocus: boolean) => {
      root.style.visibility = priorVisibility;
      root.inert = priorInert;
      if (restoreFocus && savedFocus?.isConnected && document.activeElement === document.body) {
        savedFocus.focus({ preventScroll: true });
      }
      savedFocus = null;
    };
    const suspend = () => {
      check?.abort();
      check = null;
      hide();
    };

    const verify = () => {
      if (!active || revoked || check || document.visibilityState === 'hidden') return;
      hide();
      const cookieAtStart = getCsrfToken();
      sessionCookie = cookieAtStart;
      const request = new AbortController();
      check = request;
      const timeout = window.setTimeout(() => request.abort(), 8_000);
      const checkStillCurrent = () => active && check === request;
      void api.bootstrap(request.signal).then((result) => {
        if (!checkStillCurrent()) return;
        check = null;
        if (getCsrfToken() !== cookieAtStart) {
          verify();
          return;
        }
        if (!result.authenticated || result.user?.role !== 'admin' || result.user.id !== ownerId) {
          revoked = true;
          window.location.replace('/');
          return;
        }
        if (verifiedSessionCookie !== cookieAtStart) {
          verifiedSessionCookie = cookieAtStart;
          reconnectSocket();
        }
        flushSync(() => setFailed(false));
        show(true);
      }).catch(() => {
        if (!checkStillCurrent()) return;
        check = null;
        if (getCsrfToken() !== cookieAtStart) {
          verify();
          return;
        }
        flushSync(() => setFailed(true));
        show(false);
      }).finally(() => window.clearTimeout(timeout));
    };

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') suspend();
      else verify();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) verify();
    };
    const onCookieChange = () => {
      if (getCsrfToken() !== sessionCookie) verify();
    };

    retryCheck.current = verify;
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', suspend);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onCookieChange);
    const cookieStore = (window as Window & { cookieStore?: EventTarget }).cookieStore;
    cookieStore?.addEventListener('change', onCookieChange);
    // Older browsers do not send Cookie Store events. Do not poll the API:
    // only revalidate if this origin's readable session CSRF token changed.
    const cookieCheck = cookieStore ? null : window.setInterval(onCookieChange, 1_000);
    if (document.visibilityState === 'hidden') suspend();

    return () => {
      active = false;
      check?.abort();
      retryCheck.current = () => {};
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', suspend);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onCookieChange);
      cookieStore?.removeEventListener('change', onCookieChange);
      if (cookieCheck !== null) window.clearInterval(cookieCheck);
      show(false);
    };
  }, [ownerId, reconnectSocket]);

  return { failed, retry: () => retryCheck.current() };
}
