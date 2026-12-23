import { useIsStreaming, type ComponentRenderProps } from '@openuidev/react-lang';
import { Block } from 'konsta/react';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type PropsWithChildren, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import './konstaCelebration.css';

type Host = { root: RefObject<HTMLDivElement | null>; presses: RefObject<number> };
const CelebrationRoot = createContext<Host | null>(null);

// LayoutPanel.swift installs the host on the root panel, not document.body.
// Count only actions in this answer. A press never changes the model's state.
export function KonstaCelebrationHost({children}: PropsWithChildren) {
  const root = useRef<HTMLDivElement>(null);
  const presses = useRef(0);
  const host = useMemo(() => ({root, presses}), []);
  const pressed = () => { presses.current += 1; };
  return <CelebrationRoot.Provider value={host}><div ref={root} className="agy-pwa-program"
    onPointerDownCapture={pressed} onKeyDownCapture={pressed}>{children}</div></CelebrationRoot.Provider>;
}

// The deterministic paths and lifetimes are defined in Play/Celebration/CelebrationHost.swift.
const pieces = Array.from({length:70}, (_, i) => ({
  left: (i * 37 % 100) + '%',
  backgroundColor: `var(--openui-intelligent-chart-${i % 6 + 1})`,
  animationDelay: (i % 10 * 40) + 'ms',
  animationDuration: (1200 + i * 53 % 900) + 'ms',
  '--agy-confetti-drift': (i * 71 % 200 - 100) + 'px',
  '--agy-confetti-spin': (i * 97 % 720) + 'deg',
} satisfies CSSProperties & Record<string, unknown>));

export function KonstaCelebration({props}: ComponentRenderProps) {
  const host = useContext(CelebrationRoot);
  const paused = useIsStreaming(), when = props.when === true;
  const appearedAt = useRef(host?.presses.current);
  const was = useRef<boolean | undefined>(undefined);
  const [burst, setBurst] = useState(0);
  const seq = useRef(0);
  useEffect(() => {
    if (paused) return;
    const rising = was.current === false && when;
    was.current = when;
    if (rising && host && host.presses.current > (appearedAt.current ?? host.presses.current)
        && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) setBurst(++seq.current);
  }, [when, paused, host]);
  useEffect(() => {
    if (!burst) return;
    const timer = window.setTimeout(() => setBurst(0), 2200);
    return () => window.clearTimeout(timer);
  }, [burst]);
  if (!burst || !host?.root.current) return null;
  return createPortal(<div className="agy-pwa-confetti-clip" aria-hidden="true">
    <Block key={burst} data-pwa-view="Celebration" className="agy-pwa-confetti">{pieces.map((style,i)=><i key={i} style={style}/>)}</Block>
  </div>, host.root.current);
}
