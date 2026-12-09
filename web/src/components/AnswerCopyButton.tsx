import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from './Icons';

const copyLabel = '回答をコピー';
const copiedLabel = 'コピー済';

type Point = { x: number; y: number };

function overlaps({ x, y }: Point, width: number, height: number, rect: DOMRect) {
  return x < rect.right && x + width > rect.left && y < rect.bottom && y + height > rect.top;
}

/** Keep the tooltip inside the reading viewport, not on top of the editor. */
function placeCopyHint(button: HTMLButtonElement, hint: HTMLSpanElement, scroll: HTMLElement) {
  const anchor = button.parentElement!.getBoundingClientRect();
  const clip = scroll.getBoundingClientRect();
  const trigger = button.getBoundingClientRect();
  const { width, height } = hint.getBoundingClientRect();
  const gap = 4;
  const clipLeft = clip.left + scroll.clientLeft;
  const minimumX = clipLeft + gap;
  const maximumX = clipLeft + scroll.clientWidth - gap;
  const minimumY = clip.top + scroll.clientTop;
  const maximumY = minimumY + scroll.clientHeight;
  const triggerMidY = trigger.top + trigger.height / 2;
  const nextContent = button.closest('.msg-row')?.nextElementSibling?.querySelector('.user-bubble, .assistant-body');
  const siblingBounds = Array.from(button.parentElement!.children)
    .filter(el => el !== button && el !== hint)
    .map(el => el.getBoundingClientRect());
  if (nextContent) siblingBounds.push(nextContent.getBoundingClientRect());

  const clampX = (x: number) => Math.max(minimumX, Math.min(maximumX - width, x));
  const candidates = [
    { placement: 'below', x: clampX(trigger.left + (trigger.width - width) / 2), y: trigger.bottom + gap },
    { placement: 'right', x: trigger.right + gap, y: triggerMidY - height / 2 },
  ];
  const fitted = width > 0 && triggerMidY >= minimumY && triggerMidY <= maximumY &&
    candidates.find(pos => pos.x >= minimumX && pos.x + width <= maximumX &&
      pos.y >= minimumY && pos.y + height <= maximumY - gap &&
      !siblingBounds.some(rect => overlaps(pos, width, height, rect)));
  if (!fitted) {
    delete hint.dataset.placement;
    return;
  }
  hint.style.left = `${fitted.x - anchor.left}px`;
  hint.style.top = `${fitted.y - anchor.top}px`;
  hint.dataset.placement = fitted.placement;
}

export function AnswerCopyButton({ desktop, status, onCopy }: {
  desktop: boolean;
  status: 'idle' | 'copied' | 'failed';
  onCopy: () => void;
}) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hintRef = useRef<HTMLSpanElement>(null);
  const [hover, setHover] = useState(false);
  const [keyboardFocus, setKeyboardFocus] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [feedbackDismissed, setFeedbackDismissed] = useState(false);
  const copied = status === 'copied';
  // Confirmation belongs to the explicit copy action, not to whether the
  // pointer happens to remain over the button when the clipboard resolves.
  const shown = desktop && status !== 'failed' && (copied
    ? !feedbackDismissed
    : !dismissed && (hover || keyboardFocus));

  useEffect(() => {
    if (desktop) return;
    setHover(false);
    setKeyboardFocus(false);
    setDismissed(false);
    setFeedbackDismissed(false);
  }, [desktop]);

  useLayoutEffect(() => {
    if (!shown) return;
    const button = buttonRef.current;
    const hint = hintRef.current;
    const scroll = button?.closest<HTMLElement>('.messages-scroll');
    if (!button || !hint || !scroll) return;
    const place = () => placeCopyHint(button, hint, scroll);
    place();
    const resize = new ResizeObserver(place);
    resize.observe(scroll);
    resize.observe(button);
    resize.observe(hint);
    const rail = button.closest('.messages-rail');
    if (rail) resize.observe(rail);
    scroll.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place, { passive: true });
    return () => {
      resize.disconnect();
      scroll.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [shown]);

  return <>
    <button
      ref={buttonRef}
      type="button"
      className={`msg-action-icon-btn${copied ? ' copied' : ''}`}
      aria-label={copyLabel}
      title={desktop ? undefined : copied ? copiedLabel : copyLabel}
      onPointerEnter={event => {
        if (!desktop || event.pointerType !== 'mouse') return;
        setHover(true);
        setDismissed(false);
      }}
      onPointerLeave={() => setHover(false)}
      onFocus={event => {
        if (!desktop || !event.currentTarget.matches(':focus-visible')) return;
        setKeyboardFocus(true);
        setDismissed(false);
      }}
      onBlur={() => setKeyboardFocus(false)}
      onKeyDown={event => {
        if (event.key === 'Escape' && shown) {
          setDismissed(true);
          setFeedbackDismissed(true);
        }
      }}
      onClick={() => {
        if (desktop) {
          setDismissed(true);
          setFeedbackDismissed(false);
        }
        onCopy();
      }}
    >
      {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
    </button>
    {shown && <span className="msg-copy-hint" aria-hidden="true" ref={hintRef}>
      {copied ? copiedLabel : copyLabel}
    </span>}
  </>;
}
