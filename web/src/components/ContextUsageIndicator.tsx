import { ShellButton } from './mobile/MobileShell';
import { HeaderPopup } from '../v87/chat.jsx';
import React, { useEffect, useId, useRef, useState } from 'react';

const tokenFormat = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 0 });

type ContextUsage = { used: number; size: number };

export function ContextUsageIndicator({ usage }: { usage?: ContextUsage | null }) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();

  const measured = usage && Number.isFinite(usage.used) && usage.used >= 0
    && Number.isFinite(usage.size) && usage.size > 0 ? usage : null;
  const percent = measured ? Math.min(100, (measured.used / measured.size) * 100) : 0;
  const label = !measured ? '—' : `${percent < 10 ? Math.round(percent * 10) / 10 : Math.round(percent)}%`;
  const counts = measured ? `${tokenFormat.format(measured.used)} / ${tokenFormat.format(measured.size)}` : '— / —';
  const tone = percent >= 90 ? 'danger' : percent >= 70 ? 'warn' : 'normal';

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !anchorRef.current?.contains(event.target)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="header-context-anchor" ref={anchorRef} onBlur={(event) => {
      if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
        setOpen(false);
      }
    }}>
      <ShellButton
        ref={triggerRef}
        type="button"
        className={`context-ring-btn is-${tone}`}
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? panelId : undefined}
        aria-label={measured ? `コンテキスト利用量 ${label}` : 'コンテキスト利用量（未計測）'}
      >
        <span className="context-ring-face" aria-hidden="true">
          <svg data-no-autosize="" width="36" height="36" viewBox="0 0 38 38" aria-hidden="true" focusable="false">
            <circle className="context-ring-track" cx="19" cy="19" r="16.5" fill="none" strokeWidth="2.25" />
            <circle
              className="context-ring-fill"
              cx="19"
              cy="19"
              r="16.5"
              fill="none"
              strokeWidth="2.25"
              strokeLinecap="round"
              pathLength="100"
              strokeDasharray="100"
              strokeDashoffset={100 - percent}
              strokeOpacity={percent > 0 ? 1 : 0}
              transform="rotate(-90 19 19)"
            />
          </svg>
          <span className="context-ring-value">{label}</span>
        </span>
      </ShellButton>
      {open && (
        <HeaderPopup
          id={panelId}
          ref={panelRef}
          className="context-popover"
          role="dialog"
          aria-label="コンテキスト利用量"
          aria-describedby={`${panelId}-count`}
          tabIndex={-1}
        >
          <span id={`${panelId}-count`}>{counts} トークン</span>
        </HeaderPopup>
      )}
    </div>
  );
}
