// Mobile chart composition. The chart data contract and D3 geometry are the
// exact pinned OpenUI React chart engine; only the mobile chrome, legend and
// value disclosure replace upstream's surrounding UI with real Konsta parts.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type TouchEvent } from 'react';
import { AreaChart, BarChart, LineChart, PieChart, ScatterChart, type ChartData } from '@openuidev/react-components';
import { Block, Button, List, ListItem } from 'konsta/react';
import type { ComponentRenderProps } from '@openuidev/react-lang';
import { useIntelligentTheme as useOpenUiIntelligentTheme } from '@agy/openui-intelligent-theme';
import { tooltipNumberFormatter } from '@agy/openui-chart-number';
import { Glyph } from '@agy/openui-glyph';

type Row = ChartData[number];
type Kind = 'bar' | 'line' | 'area' | 'scatter' | 'pie' | 'donut';
type Selection = { type: 'row'; row: Row; rank: number } | { type: 'point'; x: number; y: number; series: string; rank: number };
const supported = new Set<string>(['bar', 'line', 'area', 'scatter', 'pie', 'donut']);
const fallbackColors = ['#0285ff', '#00a67d', '#8b5cf6', '#f4a340', '#e46d91', '#4b9ca6'];
const chartKeys = ['intelligentChart1','intelligentChart2','intelligentChart3','intelligentChart4','intelligentChart5','intelligentChart6'] as const;

// Same categorization, default series, row shaping and type dispatch as
// intelligent-ui-library/dist/lib/Chart/index.mjs. No translated Swift scale,
// custom coordinates, path math, or parallel chart renderer is maintained.
function chartInput(props: ComponentRenderProps['props']) {
  if (typeof props.type !== 'string' || !supported.has(props.type)) return null;
  const kind = props.type as Kind;
  const rows = (Array.isArray(props.data) ? props.data.filter((row) => row && typeof row === 'object') : []) as Row[];
  if (!rows.length) return null;
  const first = rows[0]!;
  const keys = Object.keys(first);
  const category = typeof props.x === 'string' && props.x ? props.x : keys.find((key) => typeof first[key] === 'string') ?? keys[0];
  if (!category) return null;
  const series = Array.isArray(props.series) && props.series.length ? props.series.filter((key): key is string => typeof key === 'string')
    : keys.filter((key) => key !== category && typeof first[key] === 'number');
  const height = typeof props.height === 'number' ? props.height : undefined;
  return { kind, rows, category, series, height, horizontal: props.orientation === 'horizontal', percent: props.format === 'percent', stacked: props.stacked === true };
}
type Input = NonNullable<ReturnType<typeof chartInput>>;
function distributedIndex(index: number, count: number) {
  const middle = Math.floor(count / 2);
  return count === 1 ? middle : count === 2 ? index === 0 ? Math.max(0, middle - 1) : Math.min(count - 1, middle + 1)
    : (middle + index - Math.floor((count - 1) / 2) + count) % count;
}
// Preserve each series' upstream color even when a Konsta legend omits one.
function paletteOrder(colors: string[]) {
  const palette: string[] = [];
  colors.forEach((color, i) => { palette[distributedIndex(i, colors.length)] = color; });
  return palette;
}
const numberText = (n: unknown) => typeof n === 'number' ? tooltipNumberFormatter(n) : String(n ?? 0);
const pct = (n: number, total: number) => `${(total > 0 ? n / total * 100 : 0).toFixed(1)}%`;
function LegendButton({ name, color, selected, active, onClick, suffix }: { name: string; color: string; selected: boolean; active?: boolean; onClick: () => void; suffix?: string }) {
  return <Button type="button" inline clear className="agy-konsta-chart-legend-btn" aria-pressed={selected}
    aria-label={`${selected ? 'Hide' : 'Show'} ${name}${suffix ? `, ${suffix}` : ''}`} aria-current={active || undefined} onClick={onClick}>
    <i aria-hidden="true" style={{ backgroundColor: color }}/><span>{name}</span>{suffix && <b>{suffix}</b>}
  </Button>;
}
function Values({ selection, legend, input, slice }: {
  selection: Selection; legend: { label: string; color: string }[]; input: Input;
  slice?: { label: string; color: string; value: number; total: number };
}) {
  const rows = selection.type === 'point' ? [
    { label: 'X', value: numberText(selection.x), color: legend.find((item) => item.label === selection.series)?.color },
    { label: 'Y', value: numberText(selection.y), color: legend.find((item) => item.label === selection.series)?.color },
  ] : slice ? [{
    label: slice.label, color: slice.color,
    value: input.percent ? (slice.total === 0 ? '0%' : `${(slice.value / slice.total * 100).toFixed(1)}%`) : numberText(slice.value),
  }] : legend.map(({ label, color }) => ({ label, color, value: numberText(selection.row[label]) }));
  return <Block component="section" strong outline className="agy-konsta-chart-values" aria-label="チャートの値" role="status">
    <strong>{selection.type === 'point' ? selection.series : String(selection.row[input.category] ?? '')}</strong>
    <List className="agy-konsta-chart-values-list">{rows.map(({ label, color, value }, i) => <ListItem key={i} dividers={false}
      media={<i aria-hidden="true" style={{ backgroundColor: color }} />} title={label} after={value} />)}</List>
  </Block>;
}

const polarPreviewCount = 6;
const polarSideRows = Math.floor(296 / 32); // Original 296pt panel and 32pt row.
function PolarLegend({ count, children }: { count: number; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [scrolled, setScrolled] = useState({ up: false, down: false });
  const update = () => {
    const scroll = list.current;
    if (!scroll) return;
    const next = { up: scroll.scrollTop > .5, down: scroll.scrollTop < scroll.scrollHeight - scroll.clientHeight - .5 };
    setScrolled((before) => before.up === next.up && before.down === next.down ? before : next);
  };
  useEffect(() => {
    const scroll = list.current;
    if (!scroll) return;
    const observer = new ResizeObserver(update);
    observer.observe(scroll);
    update();
    return () => observer.disconnect();
  }, [count, expanded]);
  const scrollRow = (delta: number) => {
    const scroll = list.current;
    const height = scroll?.firstElementChild?.getBoundingClientRect().height;
    if (scroll && height) scroll.scrollTop = (Math.round(scroll.scrollTop / height) + delta) * height;
  };
  return <Block component="div" className="agy-konsta-polar-legend" data-expanded={expanded} data-scroll-panel={count > polarSideRows ? '' : undefined}>
    {count > polarSideRows && <div className="agy-konsta-polar-navigation">
      <span>{count} labels</span>
      <Button type="button" small clear disabled={!scrolled.up} aria-label="Scroll legend up" onClick={() => scrollRow(-1)}>
        <Glyph name="chevron-up" size={12}/>
      </Button>
      <Button type="button" small clear disabled={!scrolled.down} aria-label="Scroll legend down" onClick={() => scrollRow(1)}>
        <Glyph name="chevron-down" size={12}/>
      </Button>
    </div>}
    <div ref={list} className="agy-konsta-polar-rows" onScroll={update}>{children}</div>
    {count > polarPreviewCount && <Button type="button" clear className="agy-konsta-polar-expand" aria-expanded={expanded}
      onClick={() => setExpanded((value) => !value)}>{expanded ? 'Show less' : 'Show more'}</Button>}
  </Block>;
}

function KonstaChartBody({ input }: { input: Input }) {
  const theme = useOpenUiIntelligentTheme();
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [selection, setSelection] = useState<Selection | null>(null);
  const { kind, rows, category } = input;
  const polar = kind === 'pie' || kind === 'donut';
  const scatter = kind === 'scatter';
  const valueKey = input.series[0] ?? '';
  const colors = chartKeys.map((key, i) => theme?.theme?.[key] ?? fallbackColors[i]!);
  // PieChart sorts its slices by numeric value. Its statistics and color
  // indices are based on that same order, before hiding selected categories.
  const slices = useMemo(() => polar ? rows.map((row) => ({ row, label: String(row[category]), value: Number(row[valueKey] ?? 0) || 0 }))
    .sort((a, b) => b.value - a.value) : [], [polar, rows, category, valueKey]);
  const legend = (polar ? slices.map((row) => row.label) : input.series).map((label, i) => ({ label, color: colors[i % colors.length]! }));
  const active = legend.filter(({ label }) => !hidden.has(label));
  const shown = active.length ? active : legend;
  const shownSet = new Map(shown.map(({ label, color }) => [label,color]));
  const displayedRows = polar ? slices.filter(({ label }) => shownSet.has(label)).map(({ row }) => row) : rows;
  const total = polar ? slices.filter(({ label }) => shownSet.has(label)).reduce((sum, entry) => sum + entry.value, 0) : 0;
  const visibleKeys = shown.map(({ label }) => label);
  const narrowed = !scatter && !polar ? rows.map((row) => ({ [category]: row[category] ?? '',
    ...Object.fromEntries(visibleKeys.map((key) => [key, typeof row[key] === 'number' ? row[key] : 0])) })) : [];
  const xy = (x: number,y: number,series: string,rank: number) => {
    setSelection((prior) => prior?.type === 'point' && prior.rank === rank && prior.series === series ? null : { type:'point', x, y, series, rank });
  };
  const openRow = (row: Row, rank: number) => {
    setSelection((prior) => prior?.type === 'row' && prior.rank === rank ? null : { type:'row', row, rank });
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === 'Escape') { setSelection(null); return; }
    if (!['ArrowLeft','ArrowRight','Enter'].includes(event.key) || !displayedRows.length) return;
    event.preventDefault();
    if (event.key === 'Enter' && selection) { setSelection(null); return; }
    const rank = Math.max(0, Math.min(displayedRows.length - 1, (selection?.rank ?? -1) + (event.key === 'ArrowLeft' ? -1 : 1)));
    const row = displayedRows[rank]!;
    if (scatter && visibleKeys[0]) xy(Number(row[category] ?? 0), Number(row[visibleKeys[0]] ?? 0), visibleKeys[0], rank);
    else openRow(row, rank);
  };
  const toggle = (name: string) => {
    const next = new Set(hidden);
    if (next.has(name)) next.delete(name); else if (new Set(visibleKeys).size > 1) next.add(name);
    setHidden(next); setSelection(null);
  };
  const scatterTap = useRef<{ x: number; y: number; finger: number } | null>(null);
  const scatterSVG = (target: EventTarget | null) => target instanceof Element
    ? target.closest<SVGSVGElement>('svg.openui-scatter-chart-svg') : null;
  const onScatterTouchStart = (event: TouchEvent<HTMLElement>) => {
    const touch = event.touches.length === 1 ? event.touches.item(0) : null;
    scatterTap.current = touch && scatterSVG(event.target)
      ? { x: touch.clientX, y: touch.clientY, finger: touch.identifier } : null;
  };
  const onScatterTouchEnd = (event: TouchEvent<HTMLElement>) => {
    const start = scatterTap.current;
    scatterTap.current = null;
    const svg = scatterSVG(event.target);
    const touch = Array.from(event.changedTouches).find(({ identifier }) => identifier === start?.finger);
    if (!start || !touch || !svg || Math.hypot(touch.clientX - start.x, touch.clientY - start.y) >= 16) return;
    // The shared ScatterChart derives onClick from hover. A stationary iOS
    // touch doesn't set hover, so resolve just that gesture from its already
    // rendered circles (same 30px snap radius and first-series tie order).
    let hit: { series: string; rank: number; distance: number } | undefined;
    const groups = svg.querySelectorAll<SVGGElement>('.openui-scatter-chart-dots > g');
    for (let i = 0; i < groups.length; i++) {
      const series = visibleKeys[i];
      if (!series) continue;
      const dots = groups[i]!.querySelectorAll('circle');
      for (let rank = 0; rank < dots.length; rank++) {
        const box = dots[rank]!.getBoundingClientRect();
        const distance = Math.hypot(touch.clientX - box.x - box.width / 2, touch.clientY - box.y - box.height / 2);
        if (distance <= 30 && (!hit || distance < hit.distance)) hit = { series, rank, distance };
      }
    }
    const row = hit && rows[hit.rank];
    if (hit && row) {
      // This touch is already handled; don't also let a synthesized click
      // toggle the same point on engines that set hover on a touch.
      if (event.cancelable) event.preventDefault();
      xy(Number(row[category] ?? 0), Number(row[hit.series] ?? 0), hit.series, hit.rank);
    } else setSelection(null);
  };
  const common = { categoryKey: category, data: narrowed, customPalette: paletteOrder(shown.map(({ color })=>color)), legend: false,
    height: input.height, isAnimationActive:false, onClick: (_: Row, rank: number) => openRow(rows[rank]!,rank) };
  const polarSlice = polar && selection?.type === 'row' ? {
    label: String(selection.row[category]), color: shownSet.get(String(selection.row[category])) ?? colors[0]!,
    value: Number(selection.row[valueKey] ?? 0) || 0, total,
  } : undefined;
  const buttons = legend.map(({ label, color }, i) => <div key={`${label}-${i}`} data-after-six={i >= polarPreviewCount ? '' : undefined}>
    <LegendButton name={label} color={color} selected={shownSet.has(label)} active={label === polarSlice?.label} onClick={()=>toggle(label)} suffix={polar ? pct(slices[i]!.value,total) : undefined}/>
  </div>);
  return <Block component="figure" className="agy-konsta-chart" data-pwa-view="Chart" data-pwa-chart={kind} data-inspecting={selection ? '' : undefined}>
    <div className={polar ? 'agy-konsta-polar-grid' : 'agy-konsta-chart-layout'}>
      <Block component="div" className="agy-konsta-chart-viewport" role="region" aria-label="チャートの操作" aria-description="矢印キーで測定点を選び、Escapeキーで値を閉じます。"
        tabIndex={0} onKeyDown={onKeyDown} onTouchStartCapture={scatter ? onScatterTouchStart : undefined}
        onTouchEndCapture={scatter ? onScatterTouchEnd : undefined}
        onTouchCancelCapture={scatter ? () => { scatterTap.current = null; } : undefined}>
        {polar ? <PieChart data={displayedRows} categoryKey={category} dataKey={valueKey} variant={kind} customPalette={paletteOrder(shown.map(({color})=>color))}
          format={input.percent ? 'percentage' : 'number'} isAnimationActive={false} legend={false} maxChartSize={300} onClick={openRow}/>
          : scatter ? <ScatterChart data={visibleKeys.map((name) => ({ name, data: rows.map((row) => ({ x:Number(row[category] ?? 0), y:Number(row[name] ?? 0) })) }))}
              xAxisDataKey="x" yAxisDataKey="y" height={input.height} customPalette={common.customPalette} legend={false} isAnimationActive={false}
              onClick={(point,name,_index,rank)=>xy(point.x,point.y,name,rank)}/>
          : kind === 'line' ? <LineChart {...common} />
          : kind === 'area' ? <AreaChart {...common} stacked={input.stacked}/>
          : <BarChart {...common} orientation={input.horizontal ? 'horizontal':'vertical'} variant={input.stacked ? 'stacked' : 'grouped'}/>}
        {selection && <Values selection={selection} legend={shown} input={input} slice={polarSlice}/>}
      </Block>
      {legend.length > 0 && (polar ? <PolarLegend count={legend.length}>{buttons}</PolarLegend>
        : <Block component="div" className="agy-konsta-chart-legend" data-many={legend.length > 6 ? '' : undefined}>{buttons}</Block>)}
    </div>
  </Block>;
}
export function KonstaMediaChart({ props }: ComponentRenderProps) {
  const input = useMemo(() => chartInput(props), [props]);
  return input ? <KonstaChartBody input={input} /> : null;
}
