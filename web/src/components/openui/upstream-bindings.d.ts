// Types for the exact upstream modules used by the application renderer.
declare module '@agy/openui-glyph' {
  export const Glyph: import('react').ComponentType<{ name: unknown; size: number }>;
}
declare module '@agy/openui-svg-painter' {
  export const InSvg: import('react').Context<boolean>;
}
declare module '@agy/openui-slots' {
  export function isElement(v:unknown):v is {type:'element';typeName:string;props:Record<string,unknown>};
}
declare module '@agy/openui-props' {
  export function bg(v:unknown):string|undefined;
  export function fg(v:unknown):string|undefined;
}
declare module '@agy/openui-strings' {
  export function str(v: unknown): string;
  export function textOf(e:HTMLElement):string;
}
declare module '@agy/openui-inline' {
  export function inline(text: string, prefix?: string): import('react').ReactNode;
}
