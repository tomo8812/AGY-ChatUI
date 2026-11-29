import type { RichChartNode } from './rich-schema.js';
import { richChartAxisPosition } from './rich-chart-display.js';

export function wrapDiagramLabel(text: string, limit: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    let width = 0;
    for (const char of paragraph) {
      const size = char.codePointAt(0)! > 0xff ? 2 : 1;
      if (width + size > limit) {
        lines.push(line);
        line = '';
        width = 0;
      }
      line += char;
      width += size;
    }
    lines.push(line);
  }
  return lines;
}

export function countSvgSceneElement(el: { tooltip?: unknown }): number {
  return el.tooltip ? 2 : 1;
}

export function countSanitizedSvgMarkupElements(svgMarkup: string): number {
  if (!svgMarkup) return 0;
  if (typeof DOMParser !== 'undefined') {
    try {
      const parsed = new DOMParser().parseFromString(svgMarkup, 'image/svg+xml');
      const root = parsed.documentElement;
      if (root && root.tagName.toLowerCase() === 'svg') {
        return root.querySelectorAll('*').length;
      }
    } catch {
      // fall back to tag count
    }
  }
  const matches = svgMarkup.match(/<[a-zA-Z][a-zA-Z0-9:_-]*(?=[\s/>])/g);
  return matches ? Math.max(0, matches.length - 1) : 0;
}

export function countDiagramSvgElements(
  vertices: ReadonlyArray<{ label: string; sublabel?: string }>,
  edges: ReadonlyArray<{ label?: string }>,
): number {
  // <defs><marker><path/></marker></defs>
  let count = 3;
  for (const edge of edges) {
    // <g> + (<path> or <line>)
    count += 2;
    if (edge.label) {
      // <text> + <tspan>[]
      count += 1 + wrapDiagramLabel(edge.label, 30).length;
    }
  }
  for (const vertex of vertices) {
    // <g> + <rect> + <title> + <text>
    count += 4;
    count += wrapDiagramLabel(vertex.label, 28).length;
    if (vertex.sublabel) {
      count += wrapDiagramLabel(vertex.sublabel, 32).length;
    }
  }
  return count;
}

export interface ChartSvgCountSeries {
  type?: 'line' | 'bar' | 'area' | 'scatter';
  yAxisId?: 'left' | 'right';
  points: ReadonlyArray<{ x: string | number; y: number | null }>;
}

export function countChartSvgElements(params: {
  chartType: RichChartNode['chartType'];
  categories: ReadonlyArray<string | number>;
  series: ReadonlyArray<ChartSvgCountSeries>;
  xAxis?: RichChartNode['xAxis'];
  yAxis?: RichChartNode['yAxis'];
  yAxisRight?: RichChartNode['yAxisRight'];
  referenceLineValues?: ReadonlyArray<{ axis: 'x' | 'y'; value: unknown }>;
}): number {
  const { chartType, categories, series, xAxis, yAxis, yAxisRight, referenceLineValues } = params;

  if (chartType === 'pie' || chartType === 'donut') {
    let total = 0;
    let positiveSlices = 0;
    for (const s of series) {
      for (const p of s.points) {
        if (p.y !== null && Number.isFinite(p.y) && p.y > 0) {
          total += p.y;
          positiveSlices += 1;
        }
      }
    }
    // Positive slices render <path><title/></path> (2 each); empty state renders 1 <text>.
    return Number.isFinite(total) && total > 0 ? positiveSlices * 2 : 1;
  }

  const horizontal = chartType === 'hbar';
  const numericX = xAxis?.type === 'number' || xAxis?.type === 'time';
  const axisType: 'number' | 'time' = xAxis?.type === 'time' ? 'time' : 'number';
  const xn = (x: string | number) => richChartAxisPosition(x, axisType);
  const hasRightAxis = series.some((s) => s.yAxisId === 'right');

  const catSet = new Set<string | number>(categories);
  for (const s of series) {
    for (const p of s.points) {
      catSet.add(p.x);
    }
  }
  const cat = [...catSet];
  const xvals = numericX
    ? [...new Set(cat.map(xn).filter((n) => Number.isFinite(n)))].sort((a, b) => a - b)
    : [];

  // Outer <g className="rich-chart-axes">
  let count = 1;
  // 5 axis grid/tick groups: <g> + <line> + <text> + optional right <text>
  count += 5 * (hasRightAxis ? 4 : 3);
  // X-axis tick labels (<text>)
  const xLabelsLen = numericX ? (xvals.length <= 1 ? xvals.length : 5) : cat.length;
  const labelStep = Math.max(1, Math.ceil(xLabelsLen / 8));
  count += xLabelsLen > 0 ? Math.ceil(xLabelsLen / labelStep) : 0;
  // <defs><clipPath><rect/></clipPath></defs> + <g clipPath=...>
  count += 4;

  // Series marks
  for (const s of series) {
    const sType =
      chartType === 'combo'
        ? (s.type ?? 'line')
        : chartType === 'scatter'
          ? 'scatter'
          : chartType.includes('area')
            ? 'area'
            : chartType.includes('bar')
              ? 'bar'
              : 'line';

    let validPoints = 0;
    for (const p of s.points) {
      if (p.y === null || !Number.isFinite(p.y)) continue;
      if (numericX && !Number.isFinite(xn(p.x))) continue;
      validPoints += 1;
    }

    if (sType === 'bar') {
      // Each bar renders <rect><title/></rect>
      count += validPoints * 2;
    } else {
      // <g> wrapper per series
      count += 1;
      if (sType !== 'scatter') {
        if (sType === 'area') count += 1; // area <path>
        count += 1; // line <path>
      }
      // Each point renders <circle><title/></circle>
      count += validPoints * 2;
    }
  }

  // Reference lines: each valid line renders <g><line/><text/></g> (3)
  for (const ref of referenceLineValues ?? []) {
    const valid =
      ref.axis === 'x'
        ? (typeof ref.value === 'number' || typeof ref.value === 'string') &&
          (numericX ? Number.isFinite(xn(ref.value)) : catSet.has(ref.value))
        : typeof ref.value === 'number' && Number.isFinite(ref.value);
    if (valid) count += 3;
  }

  // Axis title <text> elements
  if (horizontal ? yAxis?.label : xAxis?.label) count += 1;
  if (horizontal ? xAxis?.label : yAxis?.label) count += 1;
  if (yAxisRight?.label) count += 1;

  return count;
}
