import { useEffect, useState, type ReactNode } from 'react';

/** Visual echo of an existing accessible name, without another tab stop. */
export function DesktopComposerHint({ children, label, blocked, home }: {
  children: ReactNode;
  label: string;
  blocked: boolean;
  home: boolean;
}) {
  const [hover, setHover] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = !blocked && !dismissed && (hover || keyboardFocus);

  useEffect(() => {
    if (!visible) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setDismissed(true);
    };
    // Do not consume Escape. Open menus and the active composer keep their
    // existing handling, including restoration to the actual trigger.
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [visible]);

  return <div className="composer-hint-anchor" data-placement={home ? 'below' : 'above'}
    onPointerEnter={event => {
      if (event.pointerType !== 'mouse' || !matchMedia('(pointer:fine) and (hover:hover)').matches) return;
      setHover(true);
      setDismissed(false);
    }}
    onPointerLeave={() => setHover(false)}
    onFocus={event => {
      setKeyboardFocus(event.target.matches(':focus-visible') && matchMedia('(pointer:fine)').matches);
      setDismissed(false);
    }}
    onBlur={() => setKeyboardFocus(false)}
    onClick={event => {
      if (event.target instanceof Element && event.target.closest('button')) setDismissed(true);
    }}>
    {children}
    {visible && <div className="composer-hint-bridge" aria-hidden="true">
      <span className="composer-hint-label">{label}</span>
    </div>}
  </div>;
}
