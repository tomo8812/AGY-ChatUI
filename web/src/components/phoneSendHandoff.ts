type Origin = {
  text: string;
  chatId: string;
  x: number;
  y: number;
  size: string;
  family: string;
  weight: string;
  lineHeight: string;
  color: string;
  expires: number;
};

const origins = new WeakMap<Element, Origin>();
const DURATION_MS = 205;

function matchesPhoneMotion(win: Window) {
  const root = win.document.documentElement;
  return root.dataset.layoutMode === 'mobile' && root.dataset.deviceClass === 'mobile-touch' &&
    win.matchMedia('(min-width: 375px) and (max-width: 430px) and (orientation: portrait)').matches &&
    win.document.visibilityState !== 'hidden' && !win.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Capture the DOM before blur/clear, rather than guessing where the keyboard
// or composer was. Only a complete visible line is a reliable start surface.
export function capturePhoneSendOrigin(input: HTMLTextAreaElement, text: string, chatId: string) {
  const view = input.closest('.chat-view');
  const win = input.ownerDocument.defaultView;
  if (!view || !win) return;
  origins.delete(view);
  if (!matchesPhoneMotion(win) || text !== text.trim() || !text || /[\r\n\t]/.test(text) ||
      text.length > 80 || input.scrollTop > 1 || input.scrollLeft > 1) return;
  const style = win.getComputedStyle(input);
  const rect = input.getBoundingClientRect();
  const n = (key: string) => parseFloat(style.getPropertyValue(key)) || 0;
  const x = rect.left + n('border-left-width') + n('padding-left');
  const y = rect.top + n('border-top-width') + n('padding-top');
  const lineHeight = n('line-height') || 1.5 * n('font-size');
  if (input.scrollHeight > lineHeight + n('padding-top') + n('padding-bottom') + 1) return;
  const viewport = win.visualViewport;
  if (!rect.width || y < (viewport?.offsetTop ?? 0) ||
      y + lineHeight > (viewport?.offsetTop ?? 0) + (viewport?.height ?? win.innerHeight)) return;
  origins.set(view, {
    text, chatId, x, y, size: style.fontSize, family: style.fontFamily, weight: style.fontWeight,
    lineHeight: `${lineHeight}px`, color: style.color, expires: win.performance.now() + 350,
  });
}

export function animatePhoneSendHandoff(bubble: HTMLDivElement, text: string, chatId: string) {
  const view = bubble.closest('.chat-view');
  const scroll = bubble.closest('.messages-scroll');
  const target = bubble.querySelector<HTMLElement>('.user-text');
  const doc = bubble.ownerDocument;
  const win = doc.defaultView;
  if (!view || !scroll || !target || !win) return;
  const origin = origins.get(view);
  if (!origin || origin.text !== text || origin.chatId !== chatId) return;
  origins.delete(view);
  if (win.performance.now() > origin.expires || !matchesPhoneMotion(win)) return;

  bubble.dataset.phoneSendHandoff = '';
  const destination = target.getBoundingClientRect();
  const bounds = scroll.getBoundingClientRect();
  // Off-screen insertion, including a long reader-preserving history, has
  // no path the actor could see. Do not scroll just to play an animation.
  const lineHeight = parseFloat(origin.lineHeight);
  if (!destination.width || destination.left < bounds.left || destination.right > bounds.right ||
      destination.height > lineHeight * 1.5 ||
      destination.bottom < bounds.top || destination.top >= bounds.bottom) {
    delete bubble.dataset.phoneSendHandoff;
    return;
  }

  const flying = doc.createElement('span');
  flying.className = 'composer-send-handoff';
  flying.setAttribute('aria-hidden', 'true');
  // CSS paints the temporary line without creating another selectable or
  // searchable copy of the message. The actual transcript node never moves.
  flying.dataset.displayText = origin.text;
  Object.assign(flying.style, {
    left: `${origin.x}px`, top: `${origin.y}px`, fontSize: origin.size,
    fontFamily: origin.family, fontWeight: origin.weight, lineHeight: origin.lineHeight,
    color: origin.color,
  });
  bubble.dataset.phoneSendPhase = 'moving';
  bubble.style.setProperty('--phone-send-ink', '0%');
  doc.body.appendChild(flying);
  let start: number | undefined;
  let frame = 0;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    win.cancelAnimationFrame(frame);
    doc.removeEventListener('pointerdown', finish, true);
    doc.removeEventListener('keydown', finish, true);
    doc.removeEventListener('visibilitychange', finish);
    flying.remove();
    delete bubble.dataset.phoneSendPhase;
    bubble.style.removeProperty('--phone-send-ink');
  };
  doc.addEventListener('pointerdown', finish, true);
  doc.addEventListener('keydown', finish, true);
  doc.addEventListener('visibilitychange', finish);
  const step = (now: number) => {
    // The first frame is the visual origin even if a loaded browser waited
    // to paint the provisional row.
    start ??= now;
    const t = Math.min(1, Math.max(0, (now - start) / DURATION_MS));
    if (t === 1 || !bubble.isConnected || !matchesPhoneMotion(win)) { finish(); return; }
    const next = target.getBoundingClientRect();
    const currentBounds = scroll.getBoundingClientRect();
    if (next.bottom < currentBounds.top || next.top >= currentBounds.bottom) { finish(); return; }
    const eased = 1 - (1 - t) ** 3;
    flying.style.transform = `translate3d(${(next.left - origin.x) * eased}px, ${(next.top - origin.y) * eased}px, 0)`;
    bubble.style.setProperty('--phone-send-ink', `${100 * Math.max(0, (t - .28) / .72)}%`);
    frame = win.requestAnimationFrame(step);
  };
  frame = win.requestAnimationFrame(step);
  return finish;
}
