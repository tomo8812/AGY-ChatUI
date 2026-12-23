declare module '@agy/openui-inline' {
  export type MarkdownBlock =
    | { kind: 'p'|'quote'|'code'; text: string }
    | { kind: 'h'; level: number; text: string }
    | { kind: 'list'; ordered: boolean; start: number; items: string[] }
    | { kind: 'hr' }
    | { kind: 'table'; head: string[]; rows: string[][] };
  export function blocks(text: string): MarkdownBlock[];
  export function inline(text: string, prefix?: string): import('react').ReactNode;
}
declare module '@agy/openui-props' {
  export function fg(v: unknown): string | undefined;
}
declare module '@agy/openui-strings' {
  export function str(v: unknown): string;
}
