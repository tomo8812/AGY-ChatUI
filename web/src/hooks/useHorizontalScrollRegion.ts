import { useCallback, useLayoutEffect, useState } from 'react';

/** Adds a keyboard stop only when a native, horizontally scrolling viewport needs it. */
export function useHorizontalScrollRegion<T extends HTMLElement>(label: string) {
  const [viewport, setViewport] = useState<T | null>(null);
  const [overflow, setOverflow] = useState(false);
  const measure = useCallback(() => {
    setOverflow(viewport !== null && viewport.scrollWidth > viewport.clientWidth + 1);
  }, [viewport]);
  useLayoutEffect(() => {
    measure();
    if (!viewport) return;
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    if (viewport.firstElementChild) observer.observe(viewport.firstElementChild);
    return () => observer.disconnect();
  }, [measure, viewport]);

  return {
    measure,
    scrollProps: {
      ref: setViewport,
      // Keep a focused viewport focusable during resize and suppress Chromium's
      // implicit scroll-container stop when the contents fit.
      tabIndex: overflow ? 0 : -1,
      // A fitting shell preserves existing focus, but it is not itself an
      // interactive child when nested in a selectable card or overlay trigger.
      'data-measured-scroll-fit': overflow ? undefined : '',
      role: overflow ? 'region' : undefined,
      'aria-label': overflow ? label : undefined,
    },
  };
}
