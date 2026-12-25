import {expect,type Page} from '@playwright/test';

type PaintSample={alpha:number;surfaceAlpha:number;motion:boolean;dockMotion:boolean};
type PaintAudit={samples:PaintSample[];finish:()=>PaintSample[];};
/** Sample newly mounted/restored real forms before the presentation settles.
 * Mutation observation catches the first layout commit even on a busy iPhone;
 * frame sampling covers subsequent animation poses without modifying them. */
export async function beginViewerComposerPaintAudit(page:Page){
  await page.evaluate(()=>{
    const win=window as Window&{__composerPaintAudit?:PaintAudit};
    win.__composerPaintAudit?.finish();
    const samples:PaintSample[]=[];
    let raf=0;
    const sample=()=>{
      const dialog=document.querySelector<HTMLDialogElement>('dialog[open]:has(.request-dock .composer-box)');
      const dock=dialog?.querySelector<HTMLElement>('.request-dock');
      const form=dock?.querySelector<HTMLElement>('.composer-box');
      if(!dialog||!dock||!form||dock.hidden||dock.inert||form.getClientRects().length===0)return;
      let alpha=1;
      for(let owner:Element|null=form;owner;owner=owner.parentElement)alpha*=Number(getComputedStyle(owner).opacity);
      const ctx=document.createElement('canvas').getContext('2d')!;
      ctx.fillStyle=getComputedStyle(form).backgroundColor;ctx.fillRect(0,0,1,1);
      samples.push({alpha,surfaceAlpha:ctx.getImageData(0,0,1,1).data[3],motion:dialog.dataset.viewerMotion==='settling',dockMotion:dock.getAnimations().length>0});
    };
    const tick=()=>{sample();raf=requestAnimationFrame(tick)};
    const observer=new MutationObserver(sample);observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','inert','data-viewer-motion']});
    raf=requestAnimationFrame(tick);
    win.__composerPaintAudit={samples,finish:()=>{observer.disconnect();cancelAnimationFrame(raf);sample();return samples}};
  });
}
export async function expectOpaqueViewerComposerDuringMotion(page:Page,kind:'entrance'|'reveal'){
  const samples=await page.evaluate(()=>{
    const win=window as Window&{__composerPaintAudit?:PaintAudit};
    const result=win.__composerPaintAudit!.finish();delete win.__composerPaintAudit;return result;
  });
  expect(samples.length).toBeGreaterThan(0);
  expect(samples.some(sample=>kind==='entrance'?sample.motion:sample.dockMotion)).toBe(true);
  expect(samples.every(sample=>sample.alpha===1&&sample.surfaceAlpha===255),JSON.stringify(samples)).toBe(true);
}
