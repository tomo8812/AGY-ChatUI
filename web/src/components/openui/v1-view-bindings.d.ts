// Narrow host binding types for the published 0.0.1 display components.
declare module '@agy/v1-view/Row' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Row:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;gap?:number;wrap?:boolean}>;
}
declare module '@agy/v1-view/Col' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Col:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;gap?:number}>;
}
declare module '@agy/v1-view/Grid' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Grid:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;columns?:number;gap?:number;minChildWidth?:number}>;
}
declare module '@agy/v1-view/Card' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Card:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;variant?:'outline'|'soft';padding?:number;gap?:number}>;
}
declare module '@agy/v1-view/Box' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Box:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;direction?:'row'|'col';gap?:number;height?:number}>;
}
declare module '@agy/v1-view/Text' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Text:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;block?:boolean;size?:'xs'|'sm'|'md'|'lg';weight?:'normal'|'medium'|'semibold'}>;
}
declare module '@agy/v1-view/Quote' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Quote:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;}>;
}
declare module '@agy/v1-view/Caption' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Caption:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;}>;
}
declare module '@agy/v1-view/Title' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Title:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;size?:'sm'|'md'|'lg'|'3xl'}>;
}
declare module '@agy/v1-view/Slider' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Slider:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;value:number;min:number;max:number;step:number;label:string;unit?:string;presentation?:"rich";inputId?:string;describedBy?:string;valueText?:string;disabled?:boolean;onChange:(v:number)=>void}>;
}
declare module '@agy/v1-view/Checkbox' {
  import type { ComponentType, CSSProperties, ReactNode } from 'react';
  export const Checkbox:ComponentType<{children?:ReactNode;className?:string;style?:CSSProperties;label:string;checked:boolean;onChange:(v:boolean)=>void}>;
}

declare module '@agy/openui-photo' {
  import type { ComponentType } from 'react';
  export const Photo:ComponentType<{src?:string;alt?:unknown;aspectRatio?:unknown;radius?:unknown;fit?:unknown}>;
}
