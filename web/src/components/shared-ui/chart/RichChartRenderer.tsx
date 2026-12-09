import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import { extent, sum } from 'd3-array';
import { scaleLinear, scaleBand } from 'd3-scale';
import { line as d3Line, area as d3Area } from 'd3-shape';
import { resolveRichChartPoint, richChartAxisPosition } from '../../../../../shared/rich-chart-display';
import { chartCategoryLabelStep, countChartSvgElements } from '../../../../../shared/rich-svg-accounting';
import type { RichChartNode, RichChartDatum, RichColorToken, RichSourceEntry } from '../../../../../shared/rich-schema';
import type { RichEvalContext } from '../RichExprEvaluator';
import { formatDisplayDate, parseDisplayDate } from '../display/formatDate';
import { toneClass } from '../display/RichBadge';
import { addSvgElements, color, evaluate, num, safeArray, text, type RenderCycle, type SelectValue } from '../runtime';

import { usePhoneChartFrame } from './usePhoneChartFrame';
import { MotionBar, MotionSlice, MotionTick, useChartMotion } from './ChartMotion';

interface Point { key: string; x: string | number; y: number | null; label?: string; sourceId?: string; asOf?: string; missingReason?: string }
interface Series { key: string; label: string; color: string; colorToken?: RichColorToken; type: 'line' | 'bar' | 'area' | 'scatter'; right: boolean; points: Point[]; unit?: string; sourceId?: string; asOf?: string }
const STANDARD_FRAME = { W: 640, H: 310, L: 62, R: 62, T: 24, B: 36 };
const PHONE_FRAME = { W: 604, H: 421, L: 64, R: 20, T: 26, B: 55 };
const PROGRESSIVE_PHONE_FRAME = { ...PHONE_FRAME, H: 405, T: 26, B: 53 };
const formatStandard = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format;
const formatCompact = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, notation: 'compact' }).format;
const fmt = (n: number) => (Math.abs(n) >= 100000 ? formatCompact : formatStandard)(n);
const formatExact = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 21 }).format;
const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
export const parseChartTime = parseDisplayDate;
export const formatChartTime = formatDisplayDate;

function axisFormatter(axis?: { unit?: string; format?: string; type?: string }, includeUnit = true) {
  const spec = axis?.format;
  let formatNumber = fmt;
  if (spec && spec.length <= 48 && spec !== 'text' && !/\d{3}/.test(spec)) {
    const presets: Record<string, string> = { percent: '.0%', number: ',.2~f', compact: '~s', integer: ',d' };
    try { formatNumber = scaleLinear().tickFormat(5, Object.hasOwn(presets, spec) ? presets[spec] : spec); }
    catch { /* Use the default number format for unknown specifications. */ }
  }
  return (value: number | string) => {
    const label = axis?.type === 'time' ? formatChartTime(typeof value === 'number' ? value : parseChartTime(value), spec) :
      typeof value === 'number' && spec !== 'text' ? formatNumber(value) : String(value);
    return label + (includeUnit && axis?.unit ? ' ' + axis.unit : '');
  };
}
// Keep category ticks compact, with their full text exposed in the SVG label.
const tickGlyphWidth = (char: string) => /[\x20-\x7e]/.test(char) ? 0.56 : 1;
const tickWidth = (label: string) => [...label].reduce((width, char) => width + tickGlyphWidth(char), 0);
function fitCategoryTick(label: string, units: number): string {
  const chars = [...label];
  if (tickWidth(label) <= units) return label;
  let width = 0.72;
  let end = 0;
  while (end < chars.length && width + tickGlyphWidth(chars[end]) <= units) width += tickGlyphWidth(chars[end++]);
  return chars.slice(0, end).join('') + '…';
}
// For a handful of phone bars, a long shared qualifier can leave the
// useful part in the middle (e.g. “…第3グループ”). Keep real text and only
// ellipsize where content was omitted. Use a conservative width for this
// fallback: the dense SVG uses whole-em CJK/ellipsis and tabular digits.
function sharedMiddleTicks(labels: readonly string[], units: number, used: Set<string>): string[] | undefined {
  const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
  const rows = labels.map(label => segmenter ? Array.from(segmenter.segment(label), ({ segment }) => segment) : [...label]);
  const minLength = Math.min(...rows.map(row => row.length));
  let prefix = 0, suffix = 0;
  while (prefix < minLength && rows.every(row => row[prefix] === rows[0][prefix])) prefix++;
  while (prefix + suffix < minLength &&
    rows.every(row => row[row.length - suffix - 1] === rows[0][rows[0].length - suffix - 1])) suffix++;
  const width = (char: string) => /^[0-9]$/.test(char) ? 0.65 : Math.max(1, [...char].length * 0.65);
  const painted = (label: string) => label.normalize('NFC').replace(/[\u200b\u2060\ufeff]/gu, '').replace(/\s+/gu, ' ').trim();
  const usedInk = new Set([...used].map(painted));
  for (const fromEnd of [false, true]) {
    const ticks = rows.map(chars => {
      const middleEnd = chars.length - suffix;
      if (prefix >= middleEnd) return '';
      let left = fromEnd ? middleEnd : prefix;
      let right = left;
      let ink = 0;
      const extend = (before: boolean) => {
        const start = before ? left - 1 : left;
        const end = before ? right : right + 1;
        const extra = width(chars[before ? start : end - 1]);
        if (ink + extra + Number(start > 0) + Number(end < chars.length) > units) return false;
        left = start; right = end; ink += extra;
        return true;
      };
      // First take the meaningful portion. Add adjacent qualifiers only if
      // the full distinguishing portion fits; never synthesize a label.
      if (fromEnd) while (left > prefix && extend(true)) { /* fill the short excerpt */ }
      else while (right < middleEnd && extend(false)) { /* fill the short excerpt */ }
      if (left === right) return '';
      if (left === prefix && right === middleEnd) {
        while (left > 0 && extend(true)) { /* retain available leading context */ }
        while (right < chars.length && extend(false)) { /* retain available trailing context */ }
      }
      const excerpt = chars.slice(left, right).join('');
      return painted(excerpt) ? (left ? '…' : '') + excerpt + (right < chars.length ? '…' : '') : '';
    });
    const ink = ticks.map(painted);
    if (ink.every(tick => tick && !usedInk.has(tick)) && new Set(ink).size === rows.length) return ticks;
  }
}

function distinctCategoryTicks(labels: readonly string[], units: number, collisionUnits = units, allowSharedMiddle = false): string[] {
  const fitted = labels.map(label => fitCategoryTick(label, units));
  const groups = new Map<string, number[]>();
  fitted.forEach((tick, index) => {
    if (tick === labels[index]) return;
    const peers = groups.get(tick);
    if (peers) peers.push(index);
    else groups.set(tick, [index]);
  });
  const used = new Set(fitted);
  for (const peers of groups.values()) {
    if (peers.length < 2) continue;
    const candidates = peers.map(index => {
      const label = labels[index];
      const chars = [...label];
      const bracketedSuffix = label.match(/(?:\([^()]+\)|（[^（）]+）|\[[^\[\]]+\]|【[^【】]+】)$/u)?.[0];
      let tail = '';
      for (let cursor = chars.length - 1; cursor >= 0; cursor--) {
        tail = chars[cursor] + tail;
        if (collisionUnits - tickWidth(tail) < 0.72) return null;
        if (peers.every(other => other === index || !labels[other].endsWith(tail))) {
          const suffix = bracketedSuffix?.endsWith(tail) && tickWidth(bracketedSuffix) + 0.72 <= collisionUnits
            ? bracketedSuffix : tail;
          return fitCategoryTick(label.slice(0, -suffix.length), collisionUnits - tickWidth(suffix)) + suffix;
        }
      }
      return null;
    });
    const distinct = candidates.every((tick): tick is string => tick !== null && !used.has(tick)) &&
      new Set(candidates).size === peers.length ? candidates : allowSharedMiddle
        ? sharedMiddleTicks(peers.map(index => labels[index]), collisionUnits, used) : undefined;
    if (distinct) peers.forEach((index, i) => { fitted[index] = distinct[i]; used.add(distinct[i]); });
  }
  return fitted;
}
const shortNumber = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 2 }).format;
const smallNumber = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 }).format;
const scientificNumber = new Intl.NumberFormat(undefined, { notation: 'scientific', maximumSignificantDigits: 4 }).format;
function fitNumberTick(value: number, label: string, units: number, authoredFormat?: string) {
  // Keep authored formatter semantics and the normal default scale. Only
  // recover the precision that the fallback two fractional digits erase.
  const small = !authoredFormat && value !== 0 && Math.abs(value) < 0.005;
  const accessible = small ? smallNumber(value) : label;
  const shortened = small && tickWidth(accessible) > units ? scientificNumber(value)
    : tickWidth(accessible) > units && !authoredFormat && Math.abs(value) >= 1000 ? shortNumber(value)
    : accessible;
  const needsFit = tickWidth(shortened) > units;
  return {
    text: shortened,
    accessible,
    props: needsFit ? { textLength: units * 19, lengthAdjust: 'spacingAndGlyphs' as const } : {},
  };
}

interface PlotPoint { x:number; y:number; base:number }
const linePath=d3Line<PlotPoint|null>().defined(p=>p!==null).x(p=>p!.x).y(p=>p!.y);
const areaPath=d3Area<PlotPoint|null>().defined(p=>p!==null).x(p=>p!.x).y0(p=>p!.base).y1(p=>p!.y);
// Use the logical X value rather than the array position. Appended/reordered
// points then retain their DOM, focus, and animation origin. Duplicate X values
// retain distinct keys in occurrence order; the schema has no separate point ID.
function keyedPoints(points: (number | null | RichChartDatum)[], categories: (string | number)[]): Point[] {
  const seen = new Map<string | number, number>();
  return points.map((point, index) => {
    const resolved = resolveRichChartPoint(point, categories, index);
    const occurrence = seen.get(resolved.x) ?? 0;
    seen.set(resolved.x, occurrence + 1);
    return { ...resolved, key: JSON.stringify([resolved.x, occurrence]) };
  });
}
const pointIdentity = (series: Series, point: Point) => JSON.stringify([series.key, point.key]);
const defaultSlicePalette = Array.from({ length: 6 }, (_, index) => color(undefined, index));
function useSliceColors(slices: ReadonlyArray<{ key: string; s: Series }>) {
  const last = useRef<ReadonlyMap<string, string>>(new Map());
  const next = new Map<string, string>();
  const usage = new Map(defaultSlicePalette.map(value => [value, 0]));
  for (const { key, s } of slices) {
    const assigned = s.colorToken ? color(s.colorToken) : last.current.get(key);
    if (assigned === undefined) continue;
    next.set(key, assigned);
    if (usage.has(assigned)) usage.set(assigned, usage.get(assigned)! + 1);
  }
  for (const { key } of slices) {
    if (next.has(key)) continue;
    const assigned = defaultSlicePalette.reduce((best, value) => usage.get(value)! < usage.get(best)! ? value : best);
    next.set(key, assigned);
    usage.set(assigned, usage.get(assigned)! + 1);
  }
  // Keep only the previous committed categories, not an unbounded history of
  // transient snapshots. Existing categories take priority over new arrivals.
  useLayoutEffect(() => {
    last.current = new Map(slices.filter(({ s }) => !s.colorToken).map(({ key }) => [key, next.get(key)!]));
  }, [slices, next]);
  return next;
}
function ChartPointDetails({ points, caption, describe }: {
  points: Array<{ series: Series; point: Point }>;
  caption: string;
  describe: (series: Series, point: Point) => string;
}) {
  const [page, setPage] = useState(0);
  const pageSize = 100;
  const lastPage = Math.ceil(points.length / pageSize) - 1;
  const current = Math.min(page, lastPage);
  if (!points.length) return null;
  return <details className="muted-xs"><summary>{caption} {points.length} 件</summary>
    <ol start={current * pageSize + 1}>{points.slice(current * pageSize, (current + 1) * pageSize).map(({ series, point }, index) =>
      <li key={index}>{describe(series, point)}</li>)}</ol>
    {lastPage > 0 && <div className="rich-chart-page-controls">
      <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)}>前へ</button>
      <span aria-live="polite">{current + 1} / {lastPage + 1}</span>
      <button type="button" disabled={current === lastPage} onClick={() => setPage(current + 1)}>次へ</button>
    </div>}
  </details>;
}

export function renderRichChart({ node, context, cycle, select, clipId, sources, directBarValues, useInlineChartFrame, progressiveChart }: {
  node: RichChartNode; context: RichEvalContext; cycle: RenderCycle; select: SelectValue; clipId: string; sources?: RichSourceEntry[]; directBarValues?: boolean; useInlineChartFrame?: boolean; progressiveChart?: boolean;
}) {
  const val = <T,>(v: T | { expr: string } | undefined) => evaluate<T>(v, context, cycle);
  const formatX = axisFormatter(node.xAxis);
  const formatLeft = axisFormatter(node.yAxis);
  const formatRight = axisFormatter(node.yAxisRight);
  const formatTickX = axisFormatter(node.xAxis, false);
  const formatTickLeft = axisFormatter(node.yAxis, false);
  const formatTickRight = axisFormatter(node.yAxisRight, false);
  const categories = safeArray<string | number>(val(node.categories), cycle);
  const series: Series[] = node.series.map((s, index) => ({
    key: s.key, label: text(val(s.label), s.key), color: color(s.colorToken, index), colorToken: s.colorToken,
    type: node.chartType === 'combo' ? s.type ?? 'line' :
      node.chartType === 'scatter' ? 'scatter' : node.chartType.includes('area') ? 'area' :
      node.chartType.includes('bar') ? 'bar' : 'line',
    right: s.yAxisId === 'right', unit: s.unit, sourceId: s.sourceId, asOf: text(val(s.asOf)),
    points: keyedPoints(safeArray<number | null | RichChartDatum>(val(s.data), cycle), categories),
  }));
  const interactive = Boolean(node.selectedPointBind || node.onPointSelect?.length);
  const numericX = node.xAxis?.type === 'number' || node.xAxis?.type === 'time';
  const circular = node.chartType === 'pie' || node.chartType === 'donut';
  const cat = circular ? [] : [...new Set([...categories, ...series.flatMap(s => s.points.map(p => p.x))])];
  // Existing SVG accounting reserves two elements per mark; for this
  // shape that pays for the bar plus precisely one decorative value.
  const directValues = directBarValues && node.chartType === 'bar' && !numericX &&
    series.length === 1 && !series[0].right && !series[0].unit &&
    !node.xAxis?.unit && !node.xAxis?.format && (!node.yAxis || progressiveChart) && !node.yAxisRight &&
    !node.referenceLines?.length && !interactive &&
    cat.length >= 2 && cat.length <= 6 && cat.length === series[0].points.length &&
    new Set(series[0].points.map(point => point.x)).size === cat.length &&
    series[0].points.every(p => p.y !== null && Number.isInteger(p.y) && p.y > 0 && p.y <= 999);
  // This is an inline presentation option, never a new chart type. A
  // standalone renderer, authored chart size or source metadata keeps the
  // original plot and visible inspection hint.
  const phoneFrame = usePhoneChartFrame(Boolean(useInlineChartFrame && directValues &&
    node.heightPx === undefined && node.legend !== 'top' && !node.summary && !node.xAxis?.label &&
    !series[0]?.sourceId && !series[0]?.asOf &&
    series[0]?.points.every(point => !point.sourceId && !point.asOf && !point.missingReason)));
  const { W, H, L, R, T, B } = phoneFrame ? progressiveChart ? PROGRESSIVE_PHONE_FRAME : PHONE_FRAME : STANDARD_FRAME;
  const pw = W - L - R, ph = H - T - B;
  const lastFrame = useRef(phoneFrame);
  const frameChanged = lastFrame.current !== phoneFrame;
  const compactDesktopPair = useInlineChartFrame && directValues && !progressiveChart &&
    typeof document !== 'undefined' && document.documentElement.dataset.layoutMode === 'desktop';
  const nextReflowPoints = phoneFrame || compactDesktopPair ? series[0].points : [];
  const lastReflowPoints = useRef<readonly Point[]>([]);
  const old = lastReflowPoints.current;
  const common = Math.min(old.length, nextReflowPoints.length);
  // For the plain local Add/Reset pair, all columns reflow together on
  // the state commit. Reordered or changed values keep their normal motion.
  const instantReflow = common >= 2 && Math.abs(old.length - nextReflowPoints.length) === 1 &&
    old.slice(0, common).every((point, index) =>
      point.key === nextReflowPoints[index].key && point.y === nextReflowPoints[index].y);
  useLayoutEffect(() => {
    lastFrame.current = phoneFrame;
    lastReflowPoints.current = nextReflowPoints;
  });
  // A graph may contain thousands of marks; retain responsive immediate
  // updates above the animation budget, or when reduced motion is requested.
  const motion = useChartMotion(series.reduce((count, s) => count + s.points.length, 0) <= 200) && !frameChanged && !instantReflow;
  const previouslyMounted = useRef(false);
  const newPointCanAnimate = previouslyMounted.current;
  useLayoutEffect(() => { previouslyMounted.current = true; }, []);
  const slices = circular ? series.flatMap(s => s.points.map((p, i) => ({ key: pointIdentity(s, p), s, p, i }))) : [];
  const sliceColors = useSliceColors(slices);
  const referenceLineValues = (node.referenceLines ?? []).map(ref => ({ axis: ref.axis, value: val(ref.value) }));
  addSvgElements(cycle, countChartSvgElements({
    chartType: node.chartType,
    categories,
    series: series.map((s, index) => ({
      type: node.series[index]?.type,
      yAxisId: s.right ? 'right' : 'left',
      points: s.points,
    })),
    xAxis: node.xAxis,
    yAxis: node.yAxis,
    yAxisRight: node.yAxisRight,
    referenceLineValues,
  }));
  const choose = (s: Series, p: Point, i: number) => {
    const data = { seriesKey: s.key, dataIndex: i, x: p.x, y: p.y };
    select(node.selectedPointBind, data, node.onPointSelect, { ...context, item: data, index: i });
  };
  const sourceById = new Map(sources?.map(source => [source.id, source]));
  const attribution = (id?: string, asOf?: string) => {
    const source = id ? sourceById.get(id) : undefined;
    return [source?.name ?? id, source?.url, source?.fetchedAt && '取得 ' + source.fetchedAt,
      (asOf || source?.asOf) && '基準 ' + (asOf || source?.asOf)].filter(Boolean).join(' · ');
  };
  const valueLabel = (s: Series, p: Point) => {
    if (p.y === null) return p.missingReason ?? 'データなし';
    if (s.unit) return formatExact(p.y) + s.unit;
    const axis = s.right ? node.yAxisRight : node.yAxis;
    return axis?.format && axis.format !== 'text'
      ? (s.right ? formatRight : formatLeft)(p.y)
      : formatExact(p.y) + (axis?.unit ? ' ' + axis.unit : '');
  };
  const pointLabel = (p: Point) => p.label ?? formatX(p.x);
  const details = (s: Series, p: Point) => {
    const sourceId = p.sourceId ?? s.sourceId;
    return [s.label, pointLabel(p), valueLabel(s, p),
      attribution(sourceId, p.asOf ?? (sourceId === s.sourceId ? s.asOf : undefined))].filter(Boolean).join(' · ');
  };

  // Preview is presentation only. It never calls the action runner or mutates document state.
  // A repeated x has no stable point ID: retain that preview only while its whole cohort matches.
  const duplicateSnapshots = new Map<Point, string>();
  for (const s of series) {
    const byX = new Map<Point['x'], Point[]>();
    for (const p of s.points) {
      const group = byX.get(p.x);
      if (group) group.push(p);
      else byX.set(p.x, [p]);
    }
    for (const group of byX.values()) {
      if (group.length < 2) continue;
      const signature = JSON.stringify(group);
      for (const p of group) duplicateSnapshots.set(p, signature);
    }
  }
  type PreviewKey = { key: string; cohort?: string };
  type Mark = PreviewKey & { s: Series; p: Point; order: number };
  const [preview, setPreview] = useState<PreviewKey>();
  // Reading a point with the pointer must not move the keyboard's Tab stop.
  const [tabPoint, setTabPoint] = useState<PreviewKey>();
  const plotRef = useRef<SVGSVGElement | null>(null);
  const focusedPoint = useRef<(PreviewKey & { element: SVGElement; order: number }) | undefined>(undefined);
  const readoutId = useId();
  const nearFrame = useRef<number | undefined>(undefined);
  const pendingNear = useRef<{ svg: SVGSVGElement; x: number; y: number } | undefined>(undefined);
  const committedMarks = useRef<Mark[]>([]);
  const cancelNear = () => {
    if (nearFrame.current !== undefined) cancelAnimationFrame(nearFrame.current);
    nearFrame.current = undefined;
    pendingNear.current = undefined;
  };
  useLayoutEffect(() => cancelNear, []);
  useLayoutEffect(() => {
    const plot = plotRef.current;
    if (!interactive || !plot) return;
    const doc = plot.ownerDocument;
    const leave = () => { focusedPoint.current = undefined; };
    const onOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !plot.contains(event.target)) leave();
    };
    doc.addEventListener('pointerdown', onOutsidePointer, true);
    doc.defaultView?.addEventListener('blur', leave);
    return () => {
      doc.removeEventListener('pointerdown', onOutsidePointer, true);
      doc.defaultView?.removeEventListener('blur', leave);
    };
  }, [interactive]);
  const marksInOrder: Mark[] = [];
  const inspect = ({ key, cohort }: Mark) => setPreview(current =>
    current?.key === key && current.cohort === cohort ? current : { key, cohort });
  const activate = (s: Series, p: Point, i: number, kind: 'bar' | 'slice' | 'dot') => {
    const mark = { key: pointIdentity(s, p), cohort: duplicateSnapshots.get(p), s, p, order: marksInOrder.length };
    const current = preview?.key === mark.key && preview.cohort === mark.cohort;
    marksInOrder.push(mark);
    return {
      'data-rich-chart-mark': kind,
      'data-chart-order': mark.order,
      'aria-label': details(s, p),
      'data-chart-active': current ? 'true' : undefined,
      onClick: (event: React.MouseEvent<SVGElement>) => {
        event.stopPropagation();
        inspect(mark);
        if (interactive) choose(s, p, i);
      },
      ...(interactive ? {
        role: 'button',
        tabIndex: tabPoint ? (tabPoint.key === mark.key && tabPoint.cohort === mark.cohort ? 0 : -1) : (mark.order === 0 ? 0 : -1),
        onFocus: (event: React.FocusEvent<SVGElement>) => {
          focusedPoint.current = { key: mark.key, cohort: mark.cohort, order: mark.order, element: event.currentTarget };
          setTabPoint(previous => previous?.key === mark.key && previous.cohort === mark.cohort
            ? previous : { key: mark.key, cohort: mark.cohort });
          inspect(mark);
        },
        onKeyDown: (event: React.KeyboardEvent<SVGElement>) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            inspect(mark);
            choose(s, p, i);
          }
        },
      } : { 'aria-hidden': true as const }),
    };
  };
  const title = text(val(node.title));
  const summary = text(val(node.summary));
  const attributed: Array<{ series: Series; point: Point }> = [];
  const missing: typeof attributed = [];
  for (const s of series) {
    for (const p of s.points) {
      if (p.y === null) missing.push({ series: s, point: p });
      else if (p.sourceId || p.asOf || s.sourceId || s.asOf) attributed.push({ series: s, point: p });
    }
  }
  const directLabelElements = useRef(new Map<string, SVGTextElement>());
  const barLabels: React.ReactNode[] = [];
  let figure: React.ReactNode;
  let legend: React.ReactNode = series.map(s => <span key={s.key}>
    <i style={{ background: s.color }} aria-hidden="true" data-chart-series-key={s.key} data-series-type={s.type} />
    <b>{s.label}</b>{s.unit && <small> ({s.unit})</small>}{(s.sourceId || s.asOf) && <small className="rich-chart-legend-source"> · {attribution(s.sourceId, s.asOf)}</small>}
  </span>);
  if (circular) {
    const total = sum(slices, ({p}) => Math.max(0,p.y??0));
    let angle = 0;
    figure = finite(total) && total > 0 ? slices.map(({ key, s, p, i }) => {
      if (p.y === null || p.y <= 0) return null;
      const start = angle;
      angle += p.y / total * Math.PI * 2;
      const inner = node.chartType === 'donut' ? 78 : 0;
      return <MotionSlice key={key} motion={motion}
        coords={[start, angle, inner]} enter={newPointCanAnimate ? [start, start, inner] : undefined}
        transform={'translate('+W/2+' '+H/2+')'}
        fill={sliceColors.get(key)} stroke="var(--rich-chart-fill, var(--bg-surface))" strokeWidth="1.5" vectorEffect="non-scaling-stroke" {...activate(s, p, i, 'slice')} />;
    }) : <text x={W/2} y={H/2} textAnchor="middle" fill="currentColor">表示できる値がありません</text>;
    legend = slices.map(({key,s,p}) => <span key={key}>
      <i style={{background: sliceColors.get(key)}} aria-hidden="true" />
      <b>{p.label ?? p.x}</b><small><em className="rich-visually-hidden"> · </em>{p.y === null ? '—' : valueLabel(s,p)}</small>
    </span>);
  } else {
    const stacked = node.chartType === 'stacked_bar' || node.chartType === 'stacked_area';
    const horizontal = node.chartType === 'hbar';
    const xn = (x: string | number) => richChartAxisPosition(x, node.xAxis?.type === 'time' ? 'time' : 'number');
    const xvals = numericX ? [...new Set(cat.map(xn).filter(finite))].sort((a,b)=>a-b) : [];
    const [xmin = 0, xmax = 1] = extent(xvals);
    const plotStart = horizontal ? T : L;
    const plotSize = horizontal ? ph : pw;
    const barSeries = series.filter(s => s.type === 'bar');
    const hasBars = barSeries.length > 0;
    const barAxes = [...new Set(barSeries.map(series => series.right))];
    const hasRightAxis = series.some(s=>s.right);
    const band = scaleBand<string | number>().domain(cat).range([plotStart,plotStart+plotSize]);
    let gap = xmax-xmin;
    for (let i=1;i<xvals.length;i++) gap=Math.min(gap,xvals[i]-xvals[i-1]);
    const padding = xmin===xmax ? Math.max(1,Math.abs(xmin)*Number.EPSILON) : hasBars ? gap/2 : 0;
    const xScale = scaleLinear().domain([xmin-padding,xmax+padding]).range([plotStart,plotStart+plotSize]);
    const slot = numericX ? (xvals.length>1 ? Math.abs(xScale(xmin+gap)-xScale(xmin)) : plotSize/2) : band.bandwidth();
    const xKey = (x: string | number) => numericX ? xn(x) : x;
    const sx = (x: string | number) => {
      if(numericX)return xScale(xn(x));
      const start=band(x);
      return start===undefined?NaN:start+slot/2;
    };
    type Stacks = { pos: Map<string|number,number>; neg: Map<string|number,number> };
    const groups:Record<'left'|'right',Stacks> = {left:{pos:new Map(),neg:new Map()},right:{pos:new Map(),neg:new Map()}};
    const values = { left: [0], right: [0] };
    const prepared = series.map(s => {
      const axis = s.right ? 'right' : 'left';
      return s.points.map(p => {
        const key=xKey(p.x);
        const x=sx(p.x);
        if (p.y === null || !finite(x)) return null;
        const accumulator = p.y >= 0 ? groups[axis].pos : groups[axis].neg;
        const base = stacked ? accumulator.get(key) ?? 0 : 0;
        const top = base + p.y;
        if (stacked) accumulator.set(key,top);
        values[axis].push(top, base);
        return {base, top, x};
      });
    });
    for (const ref of node.referenceLines ?? []) {
      const v = val(ref.value);
      if (ref.axis === 'y' && finite(v)) values.left.push(v);
    }
    const bounds = (right: boolean) => {
      const axis = right ? node.yAxisRight : node.yAxis;
      const a = values[right ? 'right' : 'left'];
      const [dataMin=0,dataMax=1]=extent(a.filter(finite));
      const min = num(val(axis?.min), dataMin);
      const max = num(val(axis?.max), dataMax);
      return max > min ? [min,max] : [min,min+1];
    };
    const left = bounds(false), right = bounds(true);
    const leftScale=scaleLinear().domain(left).range([0,1]),rightScale=scaleLinear().domain(right).range([0,1]);
    const scale = (v:number, r:boolean) => (r?rightScale:leftScale)(v);
    const sy = (v:number,r:boolean) => T + ph*(1-scale(v,r));
    const hx = (v:number,r:boolean) => L+pw*scale(v,r);
    // Human-friendly tick values read better than arbitrary fractional
    // quartiles while the actual data scale and mark geometry stay unchanged.
    const axisTicks = (axis: typeof leftScale, limits: number[]) => {
      const candidates = axis.ticks(4);
      if (candidates.length === 0) return limits;
      return candidates.length <= 5 ? candidates
        : Array.from({ length: 5 }, (_, i) => candidates[Math.round(i * (candidates.length - 1) / 4)]);
    };
    const densePhoneTicks = phoneFrame && !progressiveChart ? leftScale.ticks(6).filter(Number.isInteger) : [];
    const authoredProgressiveRange = progressiveChart && node.yAxis?.min === 0 && typeof node.yAxis.max === 'number';
    const leftTicks = authoredProgressiveRange
      ? Array.from({ length: 5 }, (_, index) => left[1] * (index / 4))
      : densePhoneTicks.length >= 2 && densePhoneTicks.length <= 7 ? densePhoneTicks : axisTicks(leftScale, left);
    const axes = leftTicks.map((value, index) => {
      const label = formatTickLeft(value);
      const x = hx(value, false), y = sy(value, false);
      const tick = fitNumberTick(value, label, horizontal ? 5 : 2.65, node.yAxis?.format);
      // A simple phone plot has no right axis. Seven unwrapped guide/label
      // pairs cost at most 14 elements, within the existing budget of 15
      // reserved for the standard five groups. No admission change.
      if (phoneFrame) return <React.Fragment key={value}>
        <line x1={L} x2={L + pw} y1={y} y2={y}
          className="rich-chart-grid-line" data-chart-baseline={value === 0 || undefined} data-chart-guide-entry={progressiveChart ? index : undefined}
          stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        <text className="rich-chart-tick" x={L - 8} y={y + 4} textAnchor="end"
          aria-label={tick.accessible} {...tick.props}>{tick.text}</text>
      </React.Fragment>;
      return horizontal
        ? <g key={value}>
          <line x1={x} x2={x} y1={T} y2={T + ph} className="rich-chart-grid-line" stroke="var(--border)" vectorEffect="non-scaling-stroke" />
          <text className="rich-chart-tick" x={x} y={T + ph + 19} textAnchor="middle" aria-label={tick.accessible} {...tick.props}>{tick.text}</text>
        </g>
        : <g key={value}>
          <line x1={L} x2={L + pw} y1={y} y2={y} className="rich-chart-grid-line" data-chart-baseline={value === 0 || undefined} data-chart-guide-entry={progressiveChart ? index : undefined} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
          <text className="rich-chart-tick" x={L - 8} y={y + 4} textAnchor="end" aria-label={tick.accessible} {...tick.props}>{tick.text}</text>
        </g>;
    });
    const rightTicks = hasRightAxis && axisTicks(rightScale, right).map(value => {
      const label = formatTickRight(value);
      const tick = fitNumberTick(value, label, horizontal ? 5 : 2.45, node.yAxisRight?.format);
      return horizontal
        ? <text key={value} className="rich-chart-tick" x={hx(value, true)} y={T - 5}
          textAnchor="middle" aria-label={tick.accessible} {...tick.props}>{tick.text}</text>
        : <text key={value} className="rich-chart-tick" x={W - R + 8} y={sy(value, true) + 4}
          aria-label={tick.accessible} {...tick.props}>{tick.text}</text>;
    });
    const directLabelGap = phoneFrame ? 16 : 5;
    const drawValue = (key: string, [x, y, width, height]: readonly number[], targetY: number, targetHeight: number) => {
      const labels = directLabelElements.current;
      const label = labels.get(key);
      if (!label) return;
      label.setAttribute('x', String(x + width / 2));
      label.setAttribute('y', String(y - directLabelGap));
      // The number is the state value, not an interpolation. Do not show
      // it above a bar whose height still represents an earlier value.
      label.dataset.paintReady = String(width >= 35 && Math.abs(y - targetY) < .1 &&
        Math.abs(height - targetHeight) < .1);
      // During a reflow the incoming slot starts at width zero. Suppress
      // any colliding labels (including arbitrary local reorderings) until
      // they have room, without suppressing the marks or their readout.
      const geometry = [...labels.values()].map(node => ({
        node, x: Number(node.getAttribute('x')), y: Number(node.getAttribute('y')),
        ready: node.dataset.paintReady === 'true',
      }));
      for (const current of geometry) {
        const collision = geometry.some(other => other !== current && other.ready &&
          Math.abs(other.x - current.x) < 42 && Math.abs(other.y - current.y) < 19);
        current.node.setAttribute('opacity', current.ready && !collision ? '1' : '0');
      }
    };
    const marks = series.map((s,j) => {
      const pts = prepared[j];
      if (s.type === 'bar') {
        const barWidth = slot*0.8/(stacked ? barAxes.length : barSeries.length);
        const group = stacked ? barAxes.indexOf(s.right) : barSeries.indexOf(s);
        const offset = -slot*0.4 + group*barWidth + barWidth*0.025;
        return pts.map((p,i) => {
          if (!p) return null;
          const x1=hx(p.base,s.right), x2=hx(p.top,s.right);
          const y1=sy(p.base,s.right), y2=sy(p.top,s.right);
          const x = horizontal ? Math.min(x1,x2) : p.x+offset;
          const y = horizontal ? p.x+offset : Math.min(y1,y2) - (y1 === y2 ? 0.01 : 0);
          // Provide a measurable baseline target for zero without painting a positive bar.
          const width = horizontal ? Math.max(0.01, Math.abs(x2-x1)) : barWidth*0.95;
          const height = horizontal ? barWidth*0.95 : Math.max(0.01, Math.abs(y2-y1));
          const enter = Math.min(24, barWidth * 0.25);
          const entryValue = s.points[i].y;
          const roundedEnd = !horizontal && !stacked && entryValue !== null && entryValue !== 0
            ? entryValue > 0 ? 'top' : 'bottom'
            : undefined;
          const markKey = JSON.stringify([s.key, s.points[i].key]);
          if (directValues) {
            barLabels.push(<text key={markKey} ref={element => {
              if (element) directLabelElements.current.set(markKey, element);
              else directLabelElements.current.delete(markKey);
            }} className="rich-chart-direct-value" textAnchor="middle" aria-hidden="true"
              pointerEvents="none" opacity="0" x={x + width / 2} y={y - directLabelGap}>{entryValue}</text>);
          }
          return <MotionBar key={markKey} onGeometry={directValues ? position => drawValue(markKey, position, y, height) : undefined}
            fill={s.points[i].y === 0 ? 'transparent' : s.color} motion={motion}
            stroke={s.points[i].y === 0 ? s.color : undefined}
            strokeWidth={s.points[i].y === 0 ? 1 : undefined}
            coords={[x, y, width, height]}
            data-chart-bar-cap={roundedEnd}
            // Let the new bar grow into its slot as neighbouring marks
            // move; a full-width entry briefly bridges the previous slot.
            enter={!newPointCanAnimate ? undefined : horizontal
              ? [x1, y + enter, 0, height]
              : !numericX && !stacked && barSeries.length === 1
                ? [x + width, y1, 0, 0]
                : [x + enter, y1, width, 0]}
            {...activate(s,s.points[i],i, 'bar')} />;
        });
      }
      const mapped = pts.map(p => p && { x:p.x, y:sy(p.top,s.right), base:sy(p.base,s.right) });
      const pathData=node.connectNulls?mapped.filter(p=>p!==null):mapped;
      const curve = linePath(pathData) ?? undefined;
      return <g key={s.key}>{s.type !== 'scatter' && <>
        {s.type==='area'&&<path d={areaPath(pathData)??undefined} fill={s.color} opacity={0.22} className="rich-chart-series-area" pointerEvents="none"/>}
        {node.chartType === 'combo' && hasBars && <path className="rich-chart-series-halo"
          d={curve} stroke="var(--rich-chart-fill, var(--bg-surface))" strokeWidth="4.5" strokeLinecap="round"
          strokeLinejoin="round" vectorEffect="non-scaling-stroke" fill="none" aria-hidden="true" pointerEvents="none" />}
        <path className="rich-chart-series-line" data-chart-series-line={s.key}
          d={curve} stroke={s.color} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
          vectorEffect="non-scaling-stroke" fill="none" pointerEvents="none"/>
      </>}{mapped.map((p,i)=>p && <circle key={s.points[i].key} cx={p.x} cy={p.y} r={s.type==='scatter'?4:3} fill={s.color} {...activate(s,s.points[i],i, 'dot')} />)}</g>;
    });
    // Bars provide context behind the line. Keep the input order for the
    // legend, semantic navigation and identities; reorder only SVG painting.
    const paintMarks = node.chartType === 'combo'
      ? [...marks.filter((_, i) => series[i].type === 'bar'), ...marks.filter((_, i) => series[i].type !== 'bar')]
      : marks;
    const xLabels = numericX ? (xvals.length <= 1 ? xvals : Array.from({length:5},(_,i)=>xmin+(xmax-xmin)*i/4)) : cat;
    const labelStep = chartCategoryLabelStep(xLabels.length);
    const plottedLabels = xLabels.filter((_, i) => i % labelStep === 0);
    const labels = plottedLabels.map(formatTickX);
    const labelSpacing = numericX
      ? pw / Math.max(1, plottedLabels.length - 1)
      : slot * labelStep;
    // Keep the usual six categories visible on mobile. Fit long labels into
    // each available SVG slot instead of hiding alternate labels by breakpoint.
    const budget = horizontal ? 2.65 : Math.min(5.8, Math.max(0.78, (labelSpacing - 10) / 22));
    // A sparse horizontal axis has room for a balanced qualifier when the
    // normal abbreviation collides, without lengthening other labels.
    const collisionBudget = !horizontal && labels.length <= 3 ? 6.8 : budget;
    const compactLabels = !numericX ? distinctCategoryTicks(labels, budget, collisionBudget, phoneFrame) : labels.map(label => fitCategoryTick(label, budget));
    figure = <g className="rich-chart-axes" fill="currentColor" fontSize="14">
      {axes}
      {rightTicks}
      {plottedLabels.map((x, i) => {
        const position = numericX ? xScale(Number(x)) : sx(x);
        const tickLabel = labels[i];
        const tick = node.xAxis?.type === 'number' && typeof x === 'number'
          ? fitNumberTick(x, tickLabel, budget, node.xAxis.format)
          : { text: compactLabels[i], accessible: tickLabel, props: {} };
        return <MotionTick key={JSON.stringify([x])} motion={motion && hasBars}
          arrive={newPointCanAnimate && !numericX}
          className="rich-chart-tick" data-chart-tick-category={!horizontal ? 'true' : undefined}
          coords={[horizontal ? L - 8 : position, horizontal ? position + 4 : H - B + (phoneFrame ? progressiveChart ? 43 : 41 : 19)]}
          textAnchor={horizontal ? 'end' : 'middle'} aria-label={tick.accessible} {...tick.props}>{tick.text}</MotionTick>;
      })}
      <defs><clipPath id={clipId}><rect x={L} y={T} width={pw} height={ph}/></clipPath></defs>
      {barLabels}
      <g clipPath={'url(#'+clipId+')'}>{paintMarks}
      {(node.referenceLines??[]).map((r,i)=>{
        const v=val(r.value);
        const vertical = horizontal ? r.axis==='y' : r.axis==='x';
        const pos = r.axis==='x' && (typeof v==='number'||typeof v==='string') ? sx(v)
          : r.axis==='y' && finite(v) ? (horizontal?hx(v,false):sy(v,false)) : NaN;
        if (!finite(pos)) return null;
        const label = text(val(r.label));
        const placeLeft = vertical && pos >= L + pw / 2;
        const labelX = vertical ? pos + (placeLeft ? -6 : 6) : L + 6;
        const labelY = vertical ? T + 18 : pos < T + 22 ? pos + 18 : pos - 6;
        return <g key={i} className={'rich-chart-reference'+toneClass(r.tone)} pointerEvents="none">
          <line x1={vertical?pos:L} x2={vertical?pos:L+pw} y1={vertical?T:pos} y2={vertical?T+ph:pos}
            stroke="currentColor" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke"/>
          <text x={labelX} y={labelY} textAnchor={placeLeft ? 'end' : 'start'} aria-label={label}>{fitCategoryTick(label, 14)}</text>
        </g>;
      })}
      </g>
    </g>;
  }
  const activeMark = preview && marksInOrder.find(mark => preview.key === mark.key && preview.cohort === mark.cohort);
  const previewStillVisible = Boolean(activeMark);
  // Derive the displayed inspection from the current plot. An omitted, missing
  // or now-ambiguous mark clears the inspection rather than reviving it later.
  useLayoutEffect(() => {
    if (preview && !previewStillVisible) setPreview(undefined);
  }, [preview, previewStillVisible]);
  useLayoutEffect(() => {
    committedMarks.current = marksInOrder;
    if (tabPoint && !marksInOrder.some(mark => mark.key === tabPoint.key && mark.cohort === tabPoint.cohort)) {
      setTabPoint(undefined);
    }
    const focused = focusedPoint.current;
    const plot = plotRef.current;
    if (!plot || !focused) return;
    const current = marksInOrder.find(mark => mark.key === focused.key && mark.cohort === focused.cohort);
    const doc = plot.ownerDocument;
    const active = doc.activeElement;
    if (current && focused.element.isConnected) {
      focused.order = current.order;
      // A keyed SVG mark can still be temporarily detached when it moves
      // among siblings. Recover only if actual focus fell back to the body.
      if (active === doc.body) focused.element.focus({ preventScroll: true });
      return;
    }
    focusedPoint.current = undefined;
    // Genuine focus leaving the plot is not an invitation to restore it.
    // Browsers return focus to body when the focused mark is removed.
    if (active !== focused.element && (focused.element.isConnected || active !== doc.body)) return;
    const replacement = marksInOrder[Math.min(focused.order, marksInOrder.length - 1)];
    const element = replacement && interactive
      ? plot.querySelector<SVGElement>(`[data-chart-order="${replacement.order}"]`)
      : null;
    if (element && replacement) {
      if (active === element) {
        // Duplicate X values can invalidate a logical point while reusing
        // its SVG element. Refresh its local readout, not its action.
        focusedPoint.current = { ...replacement, element };
        setTabPoint({ key: replacement.key, cohort: replacement.cohort });
        inspect(replacement);
      } else {
        element.focus({ preventScroll: true });
      }
    } else {
      plot.focus({ preventScroll: true });
    }
  });
  const hasMarks = marksInOrder.length > 0;
  // Direct SVG hits always win. The fallback makes compact dots and thin/zero
  // bars readable on touch without expanding paint or stealing adjacent marks.
  const nearbyMark = (svg: SVGSVGElement, x: number, y: number) => {
    if (circular || !committedMarks.current.length || !svg.isConnected) return;
    const matrix = svg.getScreenCTM();
    if (!matrix) return;
    const topLeft = new DOMPoint(L, T).matrixTransform(matrix);
    const bottomRight = new DOMPoint(L + pw, T + ph).matrixTransform(matrix);
    const radius = 14;
    if (x < topLeft.x - radius || x > bottomRight.x + radius ||
        y < topLeft.y - radius || y > bottomRight.y + radius) return;
    let best: Mark | undefined;
    let distance = radius;
    for (const element of svg.querySelectorAll<SVGElement>('[data-chart-order]')) {
      const box = element.getBoundingClientRect();
      // A thin baseline mark can round just outside its clip edge in client pixels.
      if (box.right < topLeft.x - 1 || box.left > bottomRight.x + 1 ||
          box.bottom < topLeft.y - 1 || box.top > bottomRight.y + 1) continue;
      const dx = Math.max(Math.max(topLeft.x, box.left) - x, x - Math.min(bottomRight.x, box.right), 0);
      const dy = Math.max(Math.max(topLeft.y, box.top) - y, y - Math.min(bottomRight.y, box.bottom), 0);
      const d = Math.hypot(dx, dy);
      if (d < distance) {
        distance = d;
        best = committedMarks.current[Number(element.dataset.chartOrder)];
      }
    }
    return best;
  };
  const navigate = (event: React.KeyboardEvent<SVGSVGElement>) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const previous = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (event.key === 'Escape' && preview) {
      event.preventDefault();
      event.stopPropagation();
      cancelNear();
      setPreview(undefined);
    } else if (hasMarks && (next || previous || event.key === 'Home' || event.key === 'End')) {
      event.preventDefault();
      event.stopPropagation();
      const focused = event.target instanceof SVGElement ? event.target.getAttribute('data-chart-order') : null;
      const start = focused !== null ? Number(focused) : activeMark?.order;
      const last = marksInOrder.length - 1;
      const index = event.key === 'Home' ? 0 : event.key === 'End' ? last
        : start === undefined ? (previous ? last : 0) : Math.max(0, Math.min(last, start + (next ? 1 : -1)));
      cancelNear();
      inspect(marksInOrder[index]);
      if (interactive) event.currentTarget.querySelector<SVGElement>(`[data-chart-order="${index}"]`)?.focus();
    }
  };
  const axisName = (axis?: { label?: string; unit?: string }) =>
    [axis?.label, axis?.unit ? `(${axis.unit})` : ''].filter(Boolean).join(' ');
  const axes = circular ? [] : [
    { name: node.chartType === 'hbar' ? '縦軸' : '横軸', label: axisName(node.xAxis) },
    { name: node.chartType === 'hbar' ? '横軸' : '縦軸', label: axisName(node.yAxis) },
    { name: node.chartType === 'hbar' ? '上軸' : '右軸', label: series.some(s => s.right) ? axisName(node.yAxisRight) : '' },
  ].filter(axis => axis.label);
  return <figure className="rich-chart rich-chart-polished" data-chart-phone-frame={phoneFrame || undefined} data-chart-default-ink={series.length === 1 && !series[0].colorToken || undefined} data-chart-shape={circular ? 'circular' : 'cartesian'} aria-label={title || 'グラフ'}>
    {title && <figcaption>{title}
      {progressiveChart && <span className="rich-progressive-chart-count">{cat.length} 項目</span>}
    </figcaption>}
    {summary.trim() && <p className="rich-chart-summary">{summary}</p>}
    {axes.length > 0 && <ul className="rich-chart-axis-info" aria-label="軸と単位">{axes.map(axis =>
      <li key={axis.name}><span>{axis.name}</span> {axis.label}</li>)}</ul>}
    {node.legend==='top' && <div className="rich-chart-legend">{legend}</div>}
    {hasMarks && <output id={readoutId} className="rich-chart-readout" data-inspecting={activeMark ? 'true' : 'false'} aria-label="グラフの値" onClick={event => event.stopPropagation()}>
      {activeMark ? <>
        <span className="rich-chart-readout-dot" aria-hidden="true" style={{ background: sliceColors.get(activeMark.key) ?? activeMark.s.color }} />
        <span className="rich-chart-readout-label" title={`${activeMark.s.label} · ${pointLabel(activeMark.p)}`}>
          {activeMark.s.label} · {pointLabel(activeMark.p)}
        </span>
        <strong title={valueLabel(activeMark.s, activeMark.p)}>{valueLabel(activeMark.s, activeMark.p)}</strong>
      </> : <span className="rich-chart-readout-hint">点に触れるか、矢印キーで値を表示</span>}
    </output>}
    <svg ref={plotRef} viewBox={circular ? [(W-H)/2, 0, H, H].join(' ') : '0 0 '+W+' '+H} role={hasMarks?'group':'img'} aria-label={title||'グラフ'}
      tabIndex={hasMarks && !interactive ? 0 : interactive && !hasMarks ? -1 : undefined}
      data-message-gesture-owner={hasMarks ? 'chart' : undefined}
      onBlur={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) {
          focusedPoint.current = undefined;
        }
        // No relatedTarget during a streaming DOM move; the layout effect
        // above rehomes focus, while outside pointer/window events clear it.
      }}
      aria-describedby={hasMarks ? readoutId : undefined}
      onPointerLeave={cancelNear}
      onPointerMove={event => {
        if (!hasMarks || (event.pointerType !== 'mouse' && event.pointerType !== 'pen')) return;
        // Layout and streamed revisions can dispatch pointerenter to a mark
        // that moved under a stationary cursor. Only a genuine pointer move
        // should establish a fresh passive inspection.
        const target = event.target instanceof Element ? event.target.closest('[data-chart-order]') : null;
        if (target) {
          cancelNear();
          const mark = committedMarks.current[Number(target.getAttribute('data-chart-order'))];
          if (mark) inspect(mark);
          return;
        }
        if (circular) return;
        pendingNear.current = { svg: event.currentTarget, x: event.clientX, y: event.clientY };
        if (nearFrame.current !== undefined) return;
        nearFrame.current = requestAnimationFrame(() => {
          const point = pendingNear.current;
          cancelNear();
          if (!point) return;
          const mark = nearbyMark(point.svg, point.x, point.y);
          if (mark) inspect(mark);
        });
      }}
      onClick={event => {
        if (!hasMarks) return;
        event.stopPropagation();
        cancelNear();
        const mark = nearbyMark(event.currentTarget, event.clientX, event.clientY);
        if (mark) inspect(mark);
      }}
      onKeyDown={navigate} style={{width:'100%',maxHeight:Math.max(120,Math.min(720,node.heightPx??(circular?220:400)))}}>{figure}</svg>
    {/* A generic, default single-value key duplicates the inline mark labels.
        Never suppress an explicitly requested legend or a meaningful series name. */}
    {node.legend!=='top' && node.legend!=='none' && !(phoneFrame && node.legend === undefined && series[0].label === '値')
      && <div className="rich-chart-legend">{legend}</div>}
    <ChartPointDetails caption="出典付きデータ点" points={attributed} describe={details}/>
    <ChartPointDetails caption="欠損値" points={missing} describe={details}/>
  </figure>;
}
