import {describe,expect,it} from 'vitest';
import {shouldRestorePageViewport} from '../../web/src/components/ArtifactWorkspace/PagedViewportList';

describe('paged viewport first-frame restoration ownership',()=>{
  const top={saved:false,targetIsFirst:true,initialTop:0,currentTop:0,earlyScroll:false};
  it('does not write the default first page on a fresh viewer',()=>{
    expect(shouldRestorePageViewport(top)).toBe(false);
    expect(shouldRestorePageViewport({...top,currentTop:480})).toBe(false);
  });
  it('preserves real saved positions and non-first explicit page restores at a fresh top',()=>{
    expect(shouldRestorePageViewport({...top,saved:true})).toBe(true);
    expect(shouldRestorePageViewport({...top,targetIsFirst:false})).toBe(true);
    expect(shouldRestorePageViewport({...top,targetIsFirst:false,saved:true})).toBe(true);
  });
  it('does not overwrite a real scroll that preceded the deferred restore',()=>{
    const saved={...top,saved:true,targetIsFirst:false};
    expect(shouldRestorePageViewport({...saved,initialTop:200,currentTop:200})).toBe(false);
    expect(shouldRestorePageViewport({...saved,currentTop:200})).toBe(false);
    // Safari may report a negative offset during rubber-band overscroll.
    expect(shouldRestorePageViewport({...saved,currentTop:-5})).toBe(false);
    expect(shouldRestorePageViewport({...saved,earlyScroll:true})).toBe(false);
  });
});
