type Bounds = {left:number;right:number;top:number;bottom:number};
type Align = 'start' | 'center' | 'end';
export function popupRect(anchor:Bounds, size:{width:number;height:number}, bounds:Bounds, align?:Align, belowFirst?:boolean):
  {left:number;top:number;flip:boolean;maxHeight?:number};
export function bindPopup(node:HTMLElement|null, anchor:HTMLElement|null, options?:{align?:Align;boundary?:HTMLElement;belowFirst?:boolean}):()=>void;
