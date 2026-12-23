// Konsta PWA presentation of OpenUI media. Original OpenUI SVG and chart engines are shared.
// Table window follows the source geometry in OpenUI TableWindow (MIT, ddaec487191b83cdc67dfe665b518485098eaeab).
// The shared OpenUI schema/action host is unchanged. Keep URL authority in AGY.
import { useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { Block, Icon, Preloader, Table, TableBody, TableCell, TableHead, TableRow } from 'konsta/react';
import { useIsStreaming, type ComponentRenderProps, type Library } from '@openuidev/react-lang';
import { inline } from '@agy/openui-inline';
import { Icon as BatchIcon } from "../batch/drawing/views";
import { isElement } from '@agy/openui-slots';
import { OpenUiImageResolver, resolvedPhotoURL } from '../authorizedImage';
import { Glyph } from '@agy/openui-glyph';
import { useInSvg } from '@agy/openui-svg-painter';
import { KonstaMediaChart } from './konstaMediaChart';
import './konstaMediaViews.css';

type View = ComponentType<ComponentRenderProps>;
const point = (n: unknown) => typeof n === 'number' && Number.isFinite(n) ? n : undefined;
const nonnegative = (n: unknown) => Math.max(0, point(n) ?? 0);
const stringy = (x: unknown) => typeof x === 'string' ? x : '';
const radii: Record<string, number> = { sm: 6, md: 10, lg: 12, xl: 14, full: 999 };
const imageRadius = (v: unknown) => v == null ? 12 : typeof v === 'number' ? nonnegative(v)
  : typeof v === 'string' && Object.prototype.hasOwnProperty.call(radii, v) ? radii[v]! : 0;

export function KonstaImage({ props }: Pick<ComponentRenderProps, 'props'>) {
  const resolve = useContext(OpenUiImageResolver);
  const streaming = useIsStreaming();
  const [loaded, setLoaded] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const address = stringy(props.src).trim();
  const source = !streaming && address && failed !== address ? resolvedPhotoURL(resolve?.(address)) : undefined;
  const alt = stringy(props.alt).trim();
  const ratio = point(props.aspectRatio);
  return <Block component="div" className="agy-konsta-photo" data-pwa-view="Image" data-pwa-media-photo=""
    style={{ '--konsta-media-ratio': ratio != null && ratio > .2 && ratio < 5 ? ratio : 1.5, borderRadius: imageRadius(props.radius) } as CSSProperties}>
    {source ? <>
      {loaded !== source && <span className="agy-konsta-photo-loading" aria-hidden="true"><Preloader className="w-5 h-5" /></span>}
      <img key={source} className="agy-konsta-photo-img" data-image-ready={loaded === source} src={source} alt={alt}
        loading="lazy" referrerPolicy="no-referrer" style={{ objectFit: props.fit === 'contain' ? 'contain' : 'cover' }}
        onLoad={() => setLoaded(source)} onError={() => setFailed(address)} />
    </> : <span role="img" aria-label={alt} className="agy-konsta-photo-empty">
      <Glyph name="image" size={26} />
    </span>}
  </Block>;
}

const NUMERIC = /^[-+−]?[$€£¥₹]?\s?\d[\d,]*(\.\d+)?\s?(%|[kKmMbB]|bn)?$/;
const NO_VALUE = /^(n\/a|—|–|-)$/i;
const tableNumber = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
function numericColumn(rows: unknown[][], column: number) {
  let found = false;
  for (const row of rows) {
    const value = row[column];
    const text = typeof value === 'string' ? value.trim() : null;
    if (value == null || text === '' || (text != null && NO_VALUE.test(text))) continue;
    if (typeof value !== 'number' && (text == null || !NUMERIC.test(text))) return false;
    found = true;
  }
  return found;
}
// Swift's TableWindow uses 16-row blocks, +8 above/below, and fixed spacers
// around real measured rows. Horizontal table scrolling is independent.
const rowBlock = 16;
const defaultRowHeight = 44; // Konsta iOS TableCell h-11; mounted rows supply exact measurements.
export function konstaTableWindow(top: number, bottom: number, offsets: number[]) {
  const lastRow = offsets.length - 1;
  const rowAt = (value: number) => {
    let lo = 0, hi = lastRow + 1;
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (offsets[mid]! <= value) lo = mid; else hi = mid; }
    return lo;
  };
  const start = Math.min(lastRow, Math.floor(Math.max(0, rowAt(top) - rowBlock / 2) / rowBlock) * rowBlock);
  const end = Math.min(lastRow, Math.max(start + rowBlock, Math.ceil((rowAt(bottom) + 1 + rowBlock / 2) / rowBlock) * rowBlock));
  return { start, end };
}
function cellText(value: unknown) {
  return typeof value === 'number' ? tableNumber.format(value) : String(value ?? '').trim().replace(/\s+/g, ' ');
}
type KonstaTableProps = {
  columns: string[];
  rows: unknown[][];
  renderCell?: (value: unknown, row: number, column: number) => ReactNode;
  renderHeader?: (value: string, column: number) => ReactNode;
  numericColumns?: boolean[];
  headerWidthsOnly?: boolean;
  dataPwaView?: string;
  className?: string;
};
/** Konsta table + Swift's row window, shared by explicit tables and Markdown. */
export function KonstaWindowedTable({ columns, rows, renderCell, renderHeader, numericColumns, headerWidthsOnly = false, dataPwaView, className }: KonstaTableProps) {
  const autoNumeric = useMemo(() => columns.map((_, i) => numericColumn(rows, i)), [JSON.stringify(columns), rows]);
  const numeric = numericColumns ?? autoNumeric;
  const cell = (value: unknown, row: number, column: number) => renderCell ? renderCell(value, row, column) : inline(cellText(value));
  const region = useRef<HTMLElement>(null);
  const body = useRef<HTMLElement>(null);
  const measured = useRef(new Map<number, { row: unknown[]; height: number }>());
  const widthCache = useRef(new Map<string, number>());
  const [componentWidths, setComponentWidths] = useState<number[]>([]);
  const [range, setRange] = useState({ start: 0, end: rowBlock * 3 });
  const [revision, setRevision] = useState(0);
  const textWidths = useMemo(() => {
    const ctx = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    const widths = columns.map(() => 0);
    if (!ctx) return widths;
    const measure = (text: string, header: boolean) => {
      const font = `${header ? '600' : '400'} 14px -apple-system, BlinkMacSystemFont, system-ui, sans-serif`;
      const key = `${font}\0${text}`;
      const saved = widthCache.current.get(key);
      if (saved !== undefined) return saved;
      ctx.font = font;
      const width = Math.ceil(ctx.measureText(text).width);
      if (widthCache.current.size >= 4096) widthCache.current.clear();
      widthCache.current.set(key, width);
      return width;
    };
    columns.forEach((label, i) => { widths[i] = measure(renderHeader ? label.replace(/[*_~`]/g, '') : label, true); });
    if (!headerWidthsOnly) rows.forEach((row) => columns.forEach((_, i) => {
      const value = row[i];
      if (!isElement(value)) widths[i] = Math.max(widths[i]!, measure(cellText(value).replace(/[*_~`]/g, ''), false));
    }));
    return widths;
    // Only recompute widths on column text/values; the cache survives append.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(columns), rows, headerWidthsOnly, Boolean(renderHeader)]);
  const offsets = useMemo(() => {
    const out = [0];
    for (let i = 0; i < rows.length; i++) {
      const m = measured.current.get(i);
      out.push(out[i]! + (m && m.row === rows[i] ? m.height : defaultRowHeight));
    }
    return out;
  }, [rows, revision]);
  useLayoutEffect(() => {
    const outer = region.current, inner = body.current;
    if (!outer || !inner) return;
    const scrollHost = outer.closest<HTMLElement>('.messages-scroll');
    const target = scrollHost ?? window;
    let raf = 0;
    const update = () => {
      raf = 0;
      const bounds = scrollHost?.getBoundingClientRect();
      const top = bounds?.top ?? 0, bottom = bounds?.bottom ?? window.innerHeight;
      const y = inner.getBoundingClientRect().top;
      const next = konstaTableWindow(top - y, bottom - y, offsets);
      setRange((prev) => prev.start === next.start && prev.end === next.end ? prev : next);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(update); };
    const observer = new ResizeObserver(schedule);
    observer.observe(outer); if (scrollHost) observer.observe(scrollHost);
    if (outer.parentElement) observer.observe(outer.parentElement);
    target.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    update();
    return () => { target.removeEventListener('scroll', schedule); window.removeEventListener('resize', schedule); observer.disconnect(); if (raf) cancelAnimationFrame(raf); };
  }, [offsets]);
  useLayoutEffect(() => {
    const inner = body.current;
    if (!inner) return;
    const inspect = () => {
      let changed = false;
      const widths: number[] = [];
      for (const row of inner.querySelectorAll<HTMLElement>('tr[data-pwa-row]')) {
        const i = Number(row.dataset.pwaRow);
        const height = row.getBoundingClientRect().height;
        const before = measured.current.get(i);
        if (height > 0 && rows[i] && (before?.row !== rows[i] || Math.abs(before.height - height) > .5)) {
          measured.current.set(i, { row: rows[i]!, height }); changed = true;
        }
        row.querySelectorAll<HTMLElement>('[data-pwa-cell-element]').forEach((node) => {
          const col = Number(node.dataset.pwaCellElement);
          widths[col] = Math.max(widths[col] ?? 0, node.scrollWidth);
        });
      }
      if (changed) setRevision((n) => n + 1);
      if (widths.length) setComponentWidths((previous) => {
        const next = Array.from({ length: Math.max(previous.length, widths.length) }, (_, i) => Math.max(previous[i] ?? 0, widths[i] ?? 0));
        return next.length === previous.length && next.every((width, i) => width === previous[i]) ? previous : next;
      });
    };
    const observer = new ResizeObserver(inspect);
    inner.querySelectorAll<HTMLElement>('tr[data-pwa-row]').forEach((row) => observer.observe(row));
    inspect();
    return () => observer.disconnect();
  }, [range, rows]);
  const first = Math.min(range.start, rows.length), last = Math.min(range.end, rows.length);
  const total = offsets.at(-1) ?? 0;
  const spacer = (height: number) => height > 0 ? <tr aria-hidden="true" className="agy-konsta-table-spacer"><td colSpan={Math.max(1, columns.length)} style={{ height }}/></tr> : null;
  return <Block component="div" ref={region} className={className ? `agy-konsta-table ${className}` : "agy-konsta-table"} data-pwa-view={dataPwaView} role="region" aria-label="表" tabIndex={0}>
    <Table aria-rowcount={rows.length + 1}>
      <colgroup>{columns.map((_, i) => <col key={i} style={{ width: `${100 / columns.length}%` }} />)}</colgroup>
      <TableHead><TableRow header aria-rowindex={1}>{columns.map((name, i) => <TableCell key={i} header scope="col" data-numeric={numeric[i]}
        style={{ minWidth: Math.max(textWidths[i] ?? 0, componentWidths[i] ?? 0) + 32 }}>{renderHeader ? renderHeader(name, i) : name}</TableCell>)}</TableRow></TableHead>
      <TableBody ref={body}>
        {spacer(offsets[first] ?? 0)}
        {rows.slice(first, last).map((row, local) => {
          const i = first + local;
          return <TableRow key={i} data-pwa-row={i} aria-rowindex={i + 2}>{columns.map((_, j) => <TableCell key={j} data-numeric={numeric[j]}>
            {isElement(row[j]) ? <span className="agy-konsta-table-component" data-pwa-cell-element={j}>{cell(row[j], i, j)}</span> : cell(row[j], i, j)}
          </TableCell>)}</TableRow>;
        })}
        {spacer(total - (offsets[last] ?? 0))}
      </TableBody>
    </Table>
  </Block>;
}

function KonstaTable({ props, renderNode }: ComponentRenderProps) {
  const columns = Array.isArray(props.columns) ? props.columns.map((x) => String(x ?? '')) : [];
  const rows = useMemo(() => Array.isArray(props.rows) ? props.rows.filter(Array.isArray) as unknown[][] : [], [props.rows]);
  return <KonstaWindowedTable columns={columns} rows={rows} dataPwaView="Table"
    renderCell={(value) => isElement(value) ? renderNode(value) : inline(cellText(value))} />;
}

const shapeNames = ['Circle', 'Ellipse', 'Rect', 'Line', 'Path', 'Polyline', 'Polygon', 'SvgText', 'G'] as const;
export function konstaMediaViews(catalog: Required<Library>): Record<string, View> {
  function KonstaGlyph({props:p}:ComponentRenderProps) {
    return <Icon component="span" className="agy-konsta-batch-glyph" data-pwa-view="Icon" style={{display:'contents'}}>
      <BatchIcon name={stringy(p.name)} size={stringy(p.size)} color={stringy(p.color)}/>
    </Icon>;
  }
  const framed = (name:string):View => {
    const Drawing=catalog.components[name]!.component;
    return (received:ComponentRenderProps)=><Block component="figure" className="agy-konsta-drawing" data-pwa-view="Svg"><Drawing {...received}/></Block>;
  };
  const views: Record<string, View> = { Image: KonstaImage, Icon: KonstaGlyph, Table: KonstaTable, Chart: KonstaMediaChart, Svg: framed('Svg') };
  if(catalog.components.SVG) views.SVG=framed('SVG');
  for (const name of shapeNames) {
    // These are primitives, not UI containers. Inside a drawing, keep the
    // upstream typed vector geometry; outside, Konsta positions its own frame.
    const Primitive = catalog.components[name]!.component;
    function KonstaDrawable(received: ComponentRenderProps) {
      const inside = useInSvg();
      return inside ? <Primitive {...received}/> : <Block component="figure" className="agy-konsta-drawing" data-pwa-view={name}>
        <Primitive {...received}/>
      </Block>;
    }
    views[name] = KonstaDrawable;
  }
  return views;
}
