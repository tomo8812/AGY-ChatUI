declare module '@agy/openui-props' {
  export function size(v: unknown): string | undefined;
  export function flexStyle(props: {gap?: number;align?: string;justify?: string;wrap?: boolean}, column?: boolean): import('react').CSSProperties;
}
