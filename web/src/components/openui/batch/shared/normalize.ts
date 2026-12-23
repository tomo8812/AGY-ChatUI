/**
 * Pure normalization utilities for layout, spacing, color, enum, and boundary values.
 * Zero side effects; designed to be unit-tested independently.
 */

export type CssLengthInput = number | string | undefined | null;

export const ALIGN_VALUES = ["start", "center", "end", "stretch", "baseline"] as const;
export type AlignValue = (typeof ALIGN_VALUES)[number];

export const COL_ALIGN_VALUES = ["start", "center", "end", "stretch"] as const;
export type ColAlignValue = (typeof COL_ALIGN_VALUES)[number];

export const JUSTIFY_VALUES = ["start", "center", "end", "between", "around", "evenly"] as const;
export type JustifyValue = (typeof JUSTIFY_VALUES)[number];

export const WRAP_VALUES = ["nowrap", "wrap", "wrap-reverse"] as const;
export type WrapValue = (typeof WRAP_VALUES)[number];

export const BUTTON_VARIANTS = ["solid", "outline", "soft", "ghost"] as const;
export type ButtonVariant = (typeof BUTTON_VARIANTS)[number];

export const BUTTON_SIZES = ["xs", "sm", "md", "lg", "xl"] as const;
export type ButtonSize = (typeof BUTTON_SIZES)[number];

export const CONTROL_SIZES = ["sm", "md", "lg", "xl"] as const;
export type ControlSize = (typeof CONTROL_SIZES)[number];

export const LIST_MARKERS = ["bullet", "number", "none"] as const;
export type ListMarker = (typeof LIST_MARKERS)[number];

export const TABLE_COLUMN_SIZINGS = ["auto", "equal"] as const;
export type TableColumnSizing = (typeof TABLE_COLUMN_SIZINGS)[number];

export const TABLE_ALIGN_VALUES = ["start", "center", "end"] as const;
export type TableAlign = (typeof TABLE_ALIGN_VALUES)[number];

export const CAROUSEL_SNAP_VALUES = ["proximity", "mandatory", "none"] as const;
export type CarouselSnap = (typeof CAROUSEL_SNAP_VALUES)[number];

export const POPOVER_SIDES = ["top", "right", "bottom", "left"] as const;
export type PopoverSide = (typeof POPOVER_SIDES)[number];

export const POPOVER_ALIGNS = ["start", "center", "end"] as const;
export type PopoverAlign = (typeof POPOVER_ALIGNS)[number];

export const CHART_TYPES = ["bar", "horizontalBar", "line", "pie", "scatter"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

const NUMERIC_ONLY_RE = /^-?\d+(\.\d+)?$/;
const NEGATIVE_LENGTH_RE = /^-\s*\d/;

/**
 * Normalizes a CSS length value while preserving negative values
 * (e.g. Divider --divider-size, Spacer --w-spacer-min-size).
 */
export function normalizeCssLength(value: CssLengthInput): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return undefined;
    return `${value}px`;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (NUMERIC_ONLY_RE.test(trimmed)) {
    return `${trimmed}px`;
  }
  return trimmed;
}

/**
 * Normalizes a non-negative CSS length value.
 * Negative numbers, negative length strings (e.g. "-8px"), and non-finite numbers return undefined.
 */
export function normalizeNonNegativeLength(value: CssLengthInput): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) return undefined;
    return `${value}px`;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (NEGATIVE_LENGTH_RE.test(trimmed)) return undefined;
  if (NUMERIC_ONLY_RE.test(trimmed)) {
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 0) return undefined;
    return `${n}px`;
  }
  return trimmed;
}

/**
 * Normalizes a positive CSS length value (> 0).
 */
export function normalizePositiveLength(value: CssLengthInput): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return undefined;
    return `${value}px`;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (NEGATIVE_LENGTH_RE.test(trimmed)) return undefined;
  const numMatch = trimmed.match(/^(\d+(?:\.\d+)?)(px|rem|em|%|vw|vh)?$/);
  if (numMatch) {
    const n = Number(numMatch[1]);
    if (!Number.isFinite(n) || n <= 0) return undefined;
    return numMatch[2] ? `${n}${numMatch[2]}` : `${n}px`;
  }
  return trimmed;
}

/**
 * Normalizes a string enum against a known allowed list with an optional fallback.
 */
export function normalizeEnum<T extends string>(
  value: string | undefined | null,
  allowed: readonly T[],
  fallback?: T,
): T | undefined {
  if (typeof value === "string") {
    const trimmed = value.trim() as T;
    if ((allowed as readonly string[]).includes(trimmed)) {
      return trimmed;
    }
  }
  return fallback;
}

/**
 * Normalizes Grid columns count.
 * Undefined or non-finite -> 3 (observed default).
 * Values <= 0 -> clamped to 1 (observed for 0 and -1).
 */
export function normalizeGridColumns(columns: number | undefined | null, defaultColumns = 3): number {
  if (columns === undefined || columns === null || !Number.isFinite(columns)) {
    return defaultColumns;
  }
  const floored = Math.floor(columns);
  return floored < 1 ? 1 : floored;
}

/**
 * Normalizes GridItem colSpan / rowSpan to CSS grid placement value ("auto" or "span N").
 */
export function normalizeGridSpan(span: number | undefined | null): string {
  if (span === undefined || span === null || !Number.isFinite(span)) {
    return "auto";
  }
  const floored = Math.floor(span);
  if (floored < 1) return "auto";
  return `span ${floored}`;
}

/**
 * Normalizes a positive integer (e.g. Textarea rows, TableCell colSpan/rowSpan).
 */
export function normalizePositiveInt(value: number | undefined | null, fallback: number): number {
  if (value === undefined || value === null || !Number.isFinite(value)) {
    return fallback;
  }
  const floored = Math.floor(value);
  return floored >= 1 ? floored : fallback;
}

/**
 * Normalizes a non-negative integer (e.g. Input minLength/maxLength).
 * Returns undefined if invalid or negative.
 */
export function normalizeNonNegativeInt(value: number | undefined | null): number | undefined {
  if (value === undefined || value === null || !Number.isFinite(value)) {
    return undefined;
  }
  const floored = Math.floor(value);
  return floored >= 0 ? floored : undefined;
}

const DIVIDER_COLOR_MAP: Record<string, string> = {
  default: "var(--color-border)",
  subtle: "var(--color-border-subtle)",
  strong: "var(--color-border-strong)",
  info: "var(--color-border-info-surface)",
  success: "var(--color-border-success-outline)",
  warning: "var(--color-border-warning-outline)",
  danger: "var(--color-border-danger-outline)",
  discovery: "var(--color-border-discovery-outline)",
};

export function normalizeDividerColor(color: string | undefined | null): string {
  if (!color || !color.trim()) return "var(--color-border)";
  const trimmed = color.trim();
  return DIVIDER_COLOR_MAP[trimmed] ?? trimmed;
}

const ICON_COLOR_MAP: Record<string, string> = {
  default: "var(--color-text-prose)",
  primary: "var(--color-text-primary)",
  secondary: "var(--color-text-secondary)",
  tertiary: "var(--color-text-tertiary)",
  info: "var(--color-text-info)",
  success: "var(--color-text-success)",
  warning: "var(--color-text-warning)",
  danger: "var(--color-text-danger)",
  discovery: "var(--color-text-discovery)",
  pink: "var(--pink-600)",
};

export function normalizeIconColor(color: string | undefined | null): string | undefined {
  if (!color || !color.trim()) return undefined;
  const trimmed = color.trim();
  return ICON_COLOR_MAP[trimmed] ?? trimmed;
}

const ICON_SIZE_PX_MAP: Record<string, number> = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 20,
};

export interface NormalizedIconSize {
  width?: string;
  height?: string;
  verticalAlign: string;
}

/**
 * Normalizes Icon size matching observed values:
 * xs=12px, sm=14px, md=16px, lg=18px, xl=20px, or explicit positive CSS length.
 */
export function normalizeIconSize(size: CssLengthInput): NormalizedIconSize {
  if (size === undefined || size === null) {
    return { verticalAlign: "calc(0.5cap - 0.5em)" };
  }
  if (typeof size === "string") {
    const trimmed = size.trim();
    if (trimmed in ICON_SIZE_PX_MAP) {
      const px = ICON_SIZE_PX_MAP[trimmed];
      return {
        width: `${px}px`,
        height: `${px}px`,
        verticalAlign: `calc(0.5cap - ${px / 2}px)`,
      };
    }
    const pxMatch = trimmed.match(/^(\d+(?:\.\d+)?)px$/);
    if (pxMatch) {
      const px = Number(pxMatch[1]);
      if (px > 0) {
        return {
          width: `${px}px`,
          height: `${px}px`,
          verticalAlign: `calc(0.5cap - ${px / 2}px)`,
        };
      }
      return { verticalAlign: "calc(0.5cap - 0.5em)" };
    }
    const len = normalizePositiveLength(trimmed);
    if (len) {
      return {
        width: len,
        height: len,
        verticalAlign: `calc(0.5cap - (${len}) / 2)`,
      };
    }
    return { verticalAlign: "calc(0.5cap - 0.5em)" };
  }
  if (typeof size === "number" && Number.isFinite(size) && size > 0) {
    return {
      width: `${size}px`,
      height: `${size}px`,
      verticalAlign: `calc(0.5cap - ${size / 2}px)`,
    };
  }
  return { verticalAlign: "calc(0.5cap - 0.5em)" };
}

const SURFACE_COLOR_MAP: Record<string, string> = {
  info: "var(--color-background-info-surface)",
  "info-surface": "var(--color-background-info-surface)",
  secondary: "var(--color-background-secondary-soft-alpha)",
  subtle: "var(--color-background-secondary-soft-alt)",
  surface: "var(--color-background-surface)",
  success: "var(--color-background-success-soft-alpha)",
  warning: "var(--color-background-warning-soft-alpha)",
  danger: "var(--color-background-danger-soft-alpha)",
};

export function normalizeSurfaceColor(color: string | undefined | null): string | undefined {
  if (!color || !color.trim()) return undefined;
  const trimmed = color.trim();
  return SURFACE_COLOR_MAP[trimmed] ?? trimmed;
}

const RADIUS_TOKEN_MAP: Record<string, string> = {
  none: "0px",
  xs: "var(--dil-radius-xs)",
  sm: "var(--dil-radius-sm)",
  md: "var(--dil-radius-md)",
  lg: "var(--dil-radius-lg)",
  xl: "var(--dil-radius-xl)",
  "2xl": "var(--dil-radius-2xl)",
  full: "var(--radius-full)",
};

export function normalizeRadius(radius: CssLengthInput): string | undefined {
  if (radius === undefined || radius === null) return undefined;
  if (typeof radius === "string") {
    const trimmed = radius.trim();
    if (!trimmed) return undefined;
    if (trimmed in RADIUS_TOKEN_MAP) return RADIUS_TOKEN_MAP[trimmed];
    return normalizeNonNegativeLength(trimmed);
  }
  return normalizeNonNegativeLength(radius);
}

export interface SliderConfigInput {
  min?: number;
  max?: number;
  step?: number;
  value?: number;
}

export interface NormalizedSliderConfig {
  min: number;
  max: number;
  step: number;
  value: number;
  percentage: number;
}

/**
 * Normalizes Slider bounds, step, and clamped value.
 * - min defaults to 0, max defaults to 100, step defaults to 1.
 * - If max < min, max is clamped to min.
 * - If step <= 0 or non-finite, step falls back to 1.
 * - Value is clamped to [min, max].
 */
export function normalizeSliderConfig(input: SliderConfigInput): NormalizedSliderConfig {
  const min = typeof input.min === "number" && Number.isFinite(input.min) ? input.min : 0;
  const rawMax = typeof input.max === "number" && Number.isFinite(input.max) ? input.max : 100;
  const max = rawMax < min ? min : rawMax;
  const step =
    typeof input.step === "number" && Number.isFinite(input.step) && input.step > 0
      ? input.step
      : 1;
  const rawValue =
    typeof input.value === "number" && Number.isFinite(input.value) ? input.value : min;
  const value = Math.min(max, Math.max(min, rawValue));
  const span = max - min;
  const percentage = span > 0 ? ((value - min) / span) * 100 : 0;
  return { min, max, step, value, percentage };
}

/**
 * Snaps a raw slider value to the nearest valid step within [min, max].
 */
export function snapSliderValue(rawValue: number, min: number, max: number, step: number): number {
  const clamped = Math.min(max, Math.max(min, rawValue));
  if (max <= min) return min;
  const safeStep = step > 0 && Number.isFinite(step) ? step : 1;
  const steps = Math.round((clamped - min) / safeStep);
  const snapped = min + steps * safeStep;
  // Avoid floating point precision artifacts like 0.30000000000000004
  const decimals = (String(safeStep).split(".")[1] || "").length;
  const rounded = Number(snapped.toFixed(decimals));
  return Math.min(max, Math.max(min, rounded));
}

/**
 * Parses an ISO date string (YYYY-MM-DD) into a valid UTC-safe parts object, or null if invalid.
 */
export interface ParsedDate {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  iso: string; // YYYY-MM-DD
}

export function parseIsoDate(value: string | undefined | null): ParsedDate | null {
  if (!value || typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    return null;
  }
  return {
    year,
    month,
    day,
    iso: `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`,
  };
}

const SHORT_MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
] as const;

/**
 * Formats a parsed date. Default format matches observation: "YY/MM/DD" (e.g. "27/01/11").
 */
export function formatParsedDate(date: ParsedDate, format = "YY/MM/DD"): string {
  const yyyy = String(date.year).padStart(4, "0");
  const yy = yyyy.slice(-2);
  const mm = String(date.month).padStart(2, "0");
  const dd = String(date.day).padStart(2, "0");
  const mmm = SHORT_MONTHS[date.month - 1];
  switch (format) {
    case "YYYY/MM/DD":
      return `${yyyy}/${mm}/${dd}`;
    case "YYYY-MM-DD":
      return `${yyyy}-${mm}-${dd}`;
    case "DD MMM YYYY":
      return `${dd} ${mmm} ${yyyy}`;
    case "YY/MM/DD":
    default:
      return `${yy}/${mm}/${dd}`;
  }
}

/**
 * Extracts a clean display label from a URL when Link children are omitted (e.g. "example.com").
 */
export function extractUrlDisplayLabel(href: string | undefined | null): string {
  if (!href || !href.trim()) return "";
  try {
    const url = new URL(href.trim());
    return url.hostname || href.trim();
  } catch {
    return href.trim();
  }
}

/**
 * Normalizes SVG viewBox aspect ratio into CSS `aspect-ratio: auto W / H` if valid.
 */
export function extractViewBoxAspectRatio(viewBox: string | undefined | null): string | undefined {
  if (!viewBox || typeof viewBox !== "string") return undefined;
  const parts = viewBox.trim().split(/[\s,]+/).map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return undefined;
  const w = parts[2];
  const h = parts[3];
  if (w <= 0 || h <= 0) return undefined;
  return `auto ${w} / ${h}`;
}

/**
 * Normalizes Chart height (positive number in px; invalid or <= 0 falls back to default 280).
 */
export function normalizeChartHeight(height: number | undefined | null, fallback = 280): number {
  if (height === undefined || height === null || !Number.isFinite(height) || height <= 0) {
    return fallback;
  }
  return Math.round(height);
}
