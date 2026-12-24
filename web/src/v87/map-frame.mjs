export const fallback={width:360,height:184,x:180,y:92,fitWidth:306,fitHeight:142};
export function measuredFrame(rect,topRects,bottomRects,leftRail){
  const w=rect.width,h=rect.height;
  if(w<1||h<1) return fallback;
  const ceil=Math.min(h-32,Math.max(0,...topRects.map(r=>r.bottom-rect.top)));
  const floor=Math.max(32,Math.min(h,...bottomRects.map(r=>r.top-rect.top)));
  let y1=ceil+16,y2=floor-16;
  // Very short landscape windows can have no continuous unoccluded band.
  // Stay in the remaining band instead of inventing off-canvas coordinates.
  if(y2<y1){const center=Math.max(16,Math.min(h-16,(ceil+floor)/2)); y1=center-8;y2=center+8;}
  const x1=leftRail?Math.min(w*.22,Math.max(22,leftRail.right-rect.left+12)):22;
  const x2=Math.max(x1+1,w-22);
  return {width:w,height:h,x:(x1+x2)/2,y:(y1+y2)/2,fitWidth:x2-x1,fitHeight:y2-y1};
}
