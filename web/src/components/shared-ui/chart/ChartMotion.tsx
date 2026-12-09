import React, { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { arc } from 'd3-shape';

const duration = 320;
const query = '(prefers-reduced-motion: reduce)';
const reduced = () => typeof window !== 'undefined' && window.matchMedia(query).matches;
const subscribeReduced = (fn: () => void) => {
  const media = window.matchMedia(query);
  media.addEventListener('change', fn);
  return () => media.removeEventListener('change', fn);
};
export function useChartMotion(enabled: boolean): boolean {
  return !useSyncExternalStore(subscribeReduced, reduced, () => true) && enabled;
}

// A single frame per browser paint, even when several chart marks update together.
type Advance = (now: number) => boolean;
const jobs = new Set<Advance>();
let frame: number | null = null;
function tick(now: number) {
  frame = null;
  for (const job of jobs) if (!job(now)) jobs.delete(job);
  if (jobs.size) frame = requestAnimationFrame(tick);
}
function animate(job: Advance): () => void {
  jobs.add(job);
  if (frame === null) frame = requestAnimationFrame(tick);
  return () => {
    jobs.delete(job);
    if (!jobs.size && frame !== null) {
      cancelAnimationFrame(frame);
      frame = null;
    }
  };
}

type Geometry = readonly number[];
function useGeometry<Element extends SVGElement, G extends Geometry>(
  target: G, entry: G | undefined, motion: boolean,
  draw: (element: Element, coords: G) => void,
  hasCompanion = false,
) {
  const ref = useRef<Element | null>(null);
  const previous = useRef<G | undefined>(undefined);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const start = previous.current ?? entry;
    const render = (coords: G) => {
      draw(element, coords);
      previous.current = coords;
    };
    if (!motion || !start || target.every((n, idx) => n === start[idx])) {
      render(target);
      return;
    }
    render(start);
    const began = performance.now();
    return animate((now) => {
      const elapsed = Math.max(0, Math.min(1, (now - began) / duration));
      if (elapsed >= 1) {
        render(target);
        return false;
      }
      const t = 1 - (1 - elapsed) ** 3;
      const coords = target.map((end, i) => start[i] + (end - start[i]) * t) as unknown as G;
      render(coords);
      return true;
    });
    // Targets are fixed-size. The optional companion uses a stable
    // per-chart ref; when it appears/disappears, synchronize at re-target.
  }, [motion, hasCompanion, ...target]);
  return ref;
}

type RectGeometry = readonly [x: number, y: number, width: number, height: number];
const rectAttrs = ['x', 'y', 'width', 'height'] as const;
function drawBar(element: SVGRectElement, coords: RectGeometry) {
  rectAttrs.forEach((attr, i) => element.setAttribute(attr, String(coords[i])));
}
export function MotionBar({ coords, enter, motion, onGeometry, ...rest }: React.SVGProps<SVGRectElement> & {
  coords: RectGeometry; enter?: RectGeometry; motion: boolean; onGeometry?: (coords: RectGeometry) => void;
}) {
  const ref = useGeometry<SVGRectElement, RectGeometry>(
    coords, enter, motion,
    onGeometry ? (rect, position) => { drawBar(rect, position); onGeometry(position); } : drawBar,
    Boolean(onGeometry),
  );
  return <rect ref={ref} x={coords[0]} y={coords[1]} width={coords[2]} height={coords[3]} {...rest} />;
}

type SliceGeometry = readonly [start: number, end: number, inner: number];
const arcPath = arc();
const slice = ([startAngle, endAngle, innerRadius]: SliceGeometry) =>
  arcPath({ outerRadius: 128, innerRadius, startAngle, endAngle }) ?? undefined;
function drawSlice(element: SVGPathElement, coords: SliceGeometry) {
  element.setAttribute('d', slice(coords) ?? '');
}
export function MotionSlice({ coords, enter, motion, ...rest }: React.SVGProps<SVGPathElement> & {
  coords: SliceGeometry; enter?: SliceGeometry; motion: boolean;
}) {
  const ref = useGeometry(coords, enter, motion, drawSlice);
  return <path ref={ref} d={slice(coords)} {...rest} />;
}

type TickGeometry = readonly [x: number, y: number, alpha: number];
function drawTick(element: SVGTextElement, [x, y, alpha]: TickGeometry) {
  element.setAttribute('x', String(x));
  element.setAttribute('y', String(y));
  // New categories become readable with their bars, rather than painting
  // over labels that have not yet moved out of their previous slots.
  element.setAttribute('opacity', String(alpha ** 2));
}
export function MotionTick({ coords, motion, arrive, ...rest }: React.SVGProps<SVGTextElement> & {
  coords: readonly [number, number]; motion: boolean; arrive?: boolean;
}) {
  const target: TickGeometry = [coords[0], coords[1], 1];
  const entry: TickGeometry | undefined = arrive ? [coords[0], coords[1], 0] : undefined;
  const ref = useGeometry(target, entry, motion, drawTick);
  return <text ref={ref} x={coords[0]} y={coords[1]} textAnchor="middle" {...rest} />;
}
