import { useLayoutEffect, useRef, type RefObject } from 'react';

const paintQuery = '(pointer: coarse) and (prefers-reduced-motion: no-preference) and (forced-colors: none)';
const duration = 300;

export function useMarkdownParagraphMotion(
  body: RefObject<HTMLDivElement | null>, content: string, eligible: boolean, streaming: boolean, chatId?: string,
) {
  const last = useRef<{ chatId?: string; content: string; positions: Set<string> } | null>(null);
  const inFlight = useRef(new Map<Animation, number>());
  const clear = () => {
    for (const [animation, timer] of inFlight.current) {
      window.clearTimeout(timer);
      animation.cancel();
    }
    inFlight.current.clear();
  };

  useLayoutEffect(() => {
    if (!eligible) return;
    const preference = window.matchMedia(paintQuery);
    const resetIfReduced = () => { if (!preference.matches) clear(); };
    preference.addEventListener('change', resetIfReduced);
    return () => {
      preference.removeEventListener('change', resetIfReduced);
      clear();
      last.current = null;
    };
  }, [eligible]);

  useLayoutEffect(() => {
    const element = body.current;
    if (!eligible || !element) return;
    const earlier = last.current;
    const sameChat = earlier?.chatId === chatId;
    if (sameChat && earlier?.content === content) return;
    const isAppend = sameChat && Boolean(earlier?.content) && content.startsWith(earlier!.content);
    if (!isAppend) clear();

    const root = element.ownerDocument.documentElement;
    const canFade = isAppend && streaming && root.dataset.layoutMode === 'mobile' &&
      root.dataset.deviceClass === 'mobile-touch' && window.matchMedia(paintQuery).matches;
    const positions = new Set<string>();
    for (const node of element.children) {
      if (!(node instanceof HTMLParagraphElement)) continue;
      const position = node.dataset.streamParagraphOrigin;
      if (!position) continue;
      positions.add(position);
      // Most node instances are preserved by React. Recognize the source
      // position as well so rerendered existing prose never fades again.
      if (!canFade || earlier!.positions.has(position) || !node.animate ||
          !node.textContent?.trim() || node.querySelector('a, code, button, input, img, svg, [tabindex], .katex')) continue;
      const animation = node.animate([{ opacity: .08 }, { opacity: 1 }],
        { duration, easing: 'cubic-bezier(.35,.04,.57,.98)' });
      const done = () => {
        const timer = inFlight.current.get(animation);
        if (timer === undefined) return;
        inFlight.current.delete(animation);
        window.clearTimeout(timer);
        animation.cancel();
      };
      inFlight.current.set(animation, window.setTimeout(done, duration + 75));
      void animation.finished.then(done, done);
    }
    last.current = { chatId, content, positions };
  }, [body, content, eligible, streaming, chatId]);
}
