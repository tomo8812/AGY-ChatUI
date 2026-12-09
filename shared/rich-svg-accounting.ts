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

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

/**
 * Count SVG-namespace elements embedded inside mixed HTML/MathML/SVG markup (e.g. KaTeX output).
 * HTML and MathML elements outside `<svg>` (and non-SVG content inside `<foreignObject>`) contribute 0.
 */
export function countEmbeddedSvgElementsInMarkup(markup: string): number {
  if (!markup || !/<svg(?=[\s/>])/i.test(markup)) return 0;
  if (typeof DOMParser !== 'undefined') {
    try {
      const parsed = new DOMParser().parseFromString(markup, 'text/html');
      let count = 0;
      for (const el of parsed.querySelectorAll('*')) {
        if (el.namespaceURI === SVG_NAMESPACE) {
          count += 1;
        }
      }
      return count;
    } catch {
      // fall through to tag-stack scanner
    }
  }
  const stripped = markup.replace(/<!--[\s\S]*?-->/g, '');
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9:_-]*)(?:[^>"']|"[^"]*"|'[^']*')*?(\/?)>/g;
  let count = 0;
  let svgDepth = 0;
  let foreignObjectDepth = 0;
  let match: RegExpExecArray | null;
  while ((match = tagPattern.exec(stripped)) !== null) {
    const isClose = match[1] === '/';
    const rawName = match[2].toLowerCase();
    const localName = rawName.includes(':') ? rawName.slice(rawName.indexOf(':') + 1) : rawName;
    const selfClosing = match[3] === '/';
    if (isClose) {
      if (foreignObjectDepth > 0) {
        if (localName === 'foreignobject') foreignObjectDepth -= 1;
      } else if (svgDepth > 0 && localName === 'svg') {
        svgDepth -= 1;
      }
      continue;
    }
    if (foreignObjectDepth > 0) {
      if (localName === 'foreignobject' && !selfClosing) foreignObjectDepth += 1;
      continue;
    }
    if (localName === 'svg') {
      count += 1;
      if (!selfClosing) svgDepth += 1;
    } else if (svgDepth > 0) {
      count += 1;
      if (localName === 'foreignobject' && !selfClosing) {
        foreignObjectDepth += 1;
      }
    }
  }
  return count;
}

/**
 * Count SVG-namespace elements inside a HAST tree (e.g. after rehype-katex).
 * HTML and MathML elements outside `<svg>` contribute 0.
 */
export function countHastSvgElements(tree: unknown): number {
  let count = 0;
  const walk = (node: unknown, inSvg: boolean): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as { type?: string; tagName?: string; children?: unknown[] };
    let nextInSvg = inSvg;
    if (record.type === 'element' && typeof record.tagName === 'string') {
      const tag = record.tagName.toLowerCase();
      if (tag === 'svg') {
        count += 1;
        nextInSvg = true;
      } else if (inSvg) {
        count += 1;
        if (tag === 'foreignobject') {
          nextInSvg = false;
        }
      }
    }
    if (Array.isArray(record.children)) {
      for (const child of record.children) {
        walk(child, nextInSvg);
      }
    }
  };
  walk(tree, false);
  return count;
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
      // fall through
    }
  }
  const trimmed = svgMarkup.trimStart();
  if (/^<svg(?=[\s/>])/i.test(trimmed)) {
    const embedded = countEmbeddedSvgElementsInMarkup(trimmed);
    return Math.max(0, embedded - 1);
  }
  return countEmbeddedSvgElementsInMarkup(svgMarkup);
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

/** Keep admitted and painted categories on the same density budget. */
export function chartCategoryLabelStep(count: number): number {
  return Math.max(1, Math.ceil(count / 6));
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
  // Keep the established admission budget per interactive mark after moving
  // the value from an SVG title element to the HTML readout.
  const markCost = 2;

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
    return Number.isFinite(total) && total > 0 ? positiveSlices * markCost : 1;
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
  const labelStep = chartCategoryLabelStep(xLabelsLen);
  count += xLabelsLen > 0 ? Math.ceil(xLabelsLen / labelStep) : 0;
  // <defs><clipPath><rect/></clipPath></defs> + <g clipPath=...>
  count += 4;

  const mixedBars = chartType === 'combo' && series.some(s => s.type === 'bar');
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
      count += validPoints * markCost;
    } else {
      // <g> wrapper per series
      count += 1;
      if (sType !== 'scatter') {
        if (sType === 'area') count += 1; // area <path>
        count += 1; // line <path>
        if (mixedBars) count += 1; // contrast halo behind the line
      }
      count += validPoints * markCost;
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
