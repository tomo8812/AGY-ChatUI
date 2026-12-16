export const RICH_HISTOGRAM_MAX_SAMPLES = 200;
export const RICH_HISTOGRAM_MIN_BINS = 2;
export const RICH_HISTOGRAM_MAX_BINS = 20;

interface HistogramRow {
  x: string;
  y: number;
  low: number;
  high: number;
  upperInclusive: boolean;
}

interface HistogramResult {
  status: 'ok' | 'single' | 'empty' | 'all_missing' | 'all_outside' | 'unrepresentable_range';
  rows: HistogramRow[];
  included: number;
  missing: number;
  outside: number;
}

const finiteNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const normalizedZero = (number: number) => number === 0 ? 0 : number;

function histogramRow(low: number, high: number, y: number, upperInclusive: boolean): HistogramRow {
  return { x: '[' + low + ', ' + high + (upperInclusive ? ']' : ')'), y, low, high, upperInclusive };
}

/** Bounded, local binning of already-present values. Charge each scan and
 * each binary comparison to the same expression budget as the caller. */
export function richHistogram(args: readonly unknown[], charge: () => void): HistogramResult | null {
  if (args.length !== 2 && args.length !== 4) return null;
  const [raw, bins, min, max] = args;
  if (!Array.isArray(raw) || raw.length > RICH_HISTOGRAM_MAX_SAMPLES || typeof bins !== 'number' ||
      !Number.isSafeInteger(bins) || bins < RICH_HISTOGRAM_MIN_BINS || bins > RICH_HISTOGRAM_MAX_BINS) return null;
  let limits: { low: number; high: number } | null = null;
  if (args.length === 4) {
    if (!finiteNumber(min) || !finiteNumber(max) || min >= max) return null;
    limits = { low: normalizedZero(min), high: normalizedZero(max) };
  }

  let lowest = Infinity;
  let highest = -Infinity;
  let missing = 0;
  let outside = 0;
  const values: number[] = [];
  for (const value of raw) {
    charge();
    if (value === null) { missing++; continue; }
    if (!finiteNumber(value)) return null;
    const v = normalizedZero(value);
    if (limits && (v < limits.low || v > limits.high)) { outside++; continue; }
    values.push(v);
    if (v < lowest) lowest = v;
    if (v > highest) highest = v;
  }
  const included = values.length;
  const counts = { included, missing, outside };
  if (included === 0) return {
    ...counts, rows: [], status: outside ? 'all_outside' : missing ? 'all_missing' : 'empty',
  };
  if (!limits && lowest === highest) return {
    ...counts, rows: [histogramRow(lowest, highest, included, true)], status: 'single',
  };

  const low = limits?.low ?? lowest;
  const high = limits?.high ?? highest;
  const crossesZero = low < 0 && high > 0; // high - low can overflow here.
  const edges = [low];
  for (let i = 1; i < bins; i++) {
    charge();
    const t = i / bins;
    const edge = normalizedZero(crossesZero ? low * (1 - t) + high * t : low + (high - low) * t);
    // Adjacent floating-point numbers may have no representable interior.
    if (!Number.isFinite(edge) || edge <= edges[edges.length - 1] || edge >= high) {
      return { ...counts, rows: [], status: 'unrepresentable_range' };
    }
    edges.push(edge);
  }
  edges.push(high);

  const frequencies = Array<number>(bins).fill(0);
  for (const value of values) {
    charge();
    let left = 0;
    let right = bins;
    while (left + 1 < right) {
      charge();
      const middle = (left + right) >>> 1;
      if (value < edges[middle]) right = middle;
      else left = middle;
    }
    frequencies[left]++;
  }
  const rows = frequencies.map((y, i) => {
    charge();
    return histogramRow(edges[i], edges[i + 1], y, i === bins - 1);
  });
  return { ...counts, status: 'ok', rows };
}
