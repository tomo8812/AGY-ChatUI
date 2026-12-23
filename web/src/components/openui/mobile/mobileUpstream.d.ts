declare module '@agy/openui-slots' {
  export function renderSlot(v:unknown,render:import('@openuidev/react-lang').ComponentRenderProps['renderNode']):import('react').ReactNode;
  export function isElement(v:unknown):v is {type:'element';typeName:string;props:Record<string,unknown>};
}
declare module '@agy/openui-props' {
  export function bg(v:unknown):string|undefined;
  export function space(v:unknown):string|undefined;
  export function radius(v:unknown):string|undefined;
}
declare module '@agy/openui-color' {
  export function onColor(v:unknown):import('react').CSSProperties;
}
declare module '@agy/openui-strings' {
  export function textOf(e:HTMLElement):string;
}
