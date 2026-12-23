import type { ASTNode } from '@openuidev/lang-core';

/** Upper bounds, not runtime values. items bounds multiplicity; members may
 * have moved after filtering/sorting. Missing extrema do not imply zero. */
export interface NativeCost {
  kind:'number'|'string'|'boolean'|'other';
  chars:number;
  literal?:number|string|boolean|null;
  domain?:readonly (string|number)[];
  min?:number;
  max?:number;
  items?:readonly NativeCost[];
  minItems?:number;
  missing?:boolean;
  fields?:ReadonlyMap<string,NativeCost>;
}
export interface NativeCostContext {
  walk:(node:ASTNode)=>NativeCost;
  charge:(steps:number,chars?:number)=>void;
  reject:()=>never;
  limit:()=>never;
  join:(values:readonly NativeCost[])=>NativeCost;
}
