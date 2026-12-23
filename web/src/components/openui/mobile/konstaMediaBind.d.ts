declare module '@agy/openui-glyph' {
  export const Glyph: import('react').ComponentType<{ name: unknown; size: number }>;
}
declare module '@agy/openui-svg-painter' {
  export const Svg: import('react').ComponentType<{ viewBox: unknown; label?: string; width?: unknown; height?: unknown; children?: import('react').ReactNode }>;
  export const InSvg:import('react').Context<boolean>;
  export function useInSvg(): boolean;
}
declare module '@agy/openui-intelligent-theme' {
  export function useIntelligentTheme(): { theme?: Partial<Record<string,string>> } | null;
}
declare module '@agy/openui-chart-number' {
  export function tooltipNumberFormatter(value: number): string;
}
