import {expect,test,type Locator} from '@playwright/test';
import {PNG} from 'pngjs';
import {beginViewerComposerPaintAudit,expectOpaqueViewerComposerDuringMotion} from './helpers/viewerComposerPaint.js';
import {dispatchTouchPinch} from './helpers/layoutAudit.js';
import {createTestServer, registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

function imageFixture(width:number,height:number) {
  const png=new PNG({width,height});
  png.data.fill(220);
  for(let offset=3;offset<png.data.length;offset+=4)png.data[offset]=255;
  return PNG.sync.write(png);
}

// All dimensions are measured on the live product surface (not the window):
// the header, safe area and inspector can change its height; the request
// composer is an overlay and must never reduce it.
async function assertCenteredFit(viewer:Locator){
  const surface=viewer.locator('.viewer-zoom-scroll');
  await expect(surface).toHaveAttribute('data-zoom-scale','100');
  await expect(surface).toHaveAttribute('data-fit-mode','auto');
  await expect.poll(async()=>viewer.evaluate(root=>{
    const sc=root.querySelector<HTMLElement>('.viewer-zoom-scroll')!;
    const img=root.querySelector<HTMLImageElement>('.workspace-image-preview')!;
    const r=sc.getBoundingClientRect(),i=img.getBoundingClientRect();
    return Math.max(
      Math.abs(r.x+r.width/2-i.x-i.width/2),
      Math.abs(r.y+r.height/2-i.y-i.height/2),
      Math.max(0,sc.scrollWidth-sc.clientWidth),
      Math.max(0,sc.scrollHeight-sc.clientHeight),
      Math.abs(sc.scrollLeft),Math.abs(sc.scrollTop),
    );
  })).toBeLessThanOrEqual(2);
}

async function assertOverlay(viewer:Locator){
  return viewer.evaluate(root=>{
    const body=root.querySelector<HTMLElement>('.workspace-body')!;
    const surface=root.querySelector<HTMLElement>('.viewer-zoom-scroll')!;
    const dock=root.querySelector<HTMLElement>('.request-dock')!;
    const composer=root.querySelector<HTMLElement>('.request-dock .composer-box')!;
    const b=body.getBoundingClientRect(), sc=surface.getBoundingClientRect();
    const d=dock.getBoundingClientRect(), c=composer.getBoundingClientRect();
    const hit=document.elementFromPoint(d.x+2,d.y+2);
    return {height:sc.height,bottomGap:Math.abs(sc.bottom-b.bottom),
      overlaps:sc.bottom>c.top&&sc.top<c.bottom,
      transparent:getComputedStyle(dock).backgroundColor==='rgba(0, 0, 0, 0)',
      blankPasses:Boolean(hit?.closest('.viewer-zoom-scroll'))};
  });
}

async function touchSequence(surface:Locator, events:Array<{type:string,halfSpan?:number,offsetX?:number,offsetY?:number}>){
  await surface.evaluate((target,sequence)=>{
    const win=window as Window&{__viewerTouchBasis?:WeakMap<Element,DOMRect>};
    const map=win.__viewerTouchBasis??=new WeakMap();
    for(const item of sequence){
      if(item.type==='touchstart')map.set(target,target.getBoundingClientRect());
      const r=map.get(target)??target.getBoundingClientRect();
      const cx=r.x+r.width/2+(item.offsetX??0), cy=r.y+r.height/2+(item.offsetY??0), span=item.halfSpan??40;
      const touches=[{identifier:1,target,clientX:cx-span,clientY:cy},{identifier:2,target,clientX:cx+span,clientY:cy}];
      const event=new Event(item.type,{bubbles:true,cancelable:true});
      Object.defineProperty(event,'touches',{value:item.type==='touchend'||item.type==='touchcancel'?[]:touches});
      target.dispatchEvent(event);
    }
  },events);
}

test('portrait and landscape images fit centrally at 100% and share the chat composer without losing its draft',async({page},testInfo)=>{
  test.setTimeout(120_000);
  // Deliberately extend the real detail-panel layout tween: visibility is reached
  // before its size settles. This reproduces the CI race on fast machines.
  await page.addInitScript(()=>{
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      if(this.matches('.workspace-inspector'))options={...(typeof options==='object'?options:{}),duration:1200};
      return animate.call(this,frames,options);
    };
  });
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='image_viewer_fit',{client,userId}=await registerAndSeedAgy(server,username);
    await client.request('PATCH','/api/preferences',{theme:'dark',hapticFeedback:true,notifyOnResponse:false});
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Image fit'});
    expect(chat.status).toBe(201);
    const chatId=chat.data.chat.id;
    const files=[{name:'portrait.png',width:960,height:1706},{name:'landscape.png',width:1706,height:960}];
    const artifactIds:string[]=[];
    for(const {name,width,height} of files){
      const {artifact}=await server.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:imageFixture(width,height),actorKind:'ai'});
      artifactIds.push(artifact.id);
    }
    const now=Date.now();
    server.ctx.db.createMessage({id:'image-viewer-fit',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:files.map(f=>`[${f.name}](${f.name})`).join('\n\n'),
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds,status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const chatDraft=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await chatDraft.fill('既存下書き');
    const composerGeometry=(el:Element)=>{const c=getComputedStyle(el);return {radius:c.borderRadius,padding:c.padding,gap:c.gap}};
    const chatGeometry=await page.locator('.composer-dock .composer-box').evaluate(composerGeometry);
    let expectedDraft='既存下書き';
    for(const f of files){
      await beginViewerComposerPaintAudit(page);
      await page.locator('.workspace-file-link').filter({hasText:f.name}).click();
      const viewer=page.getByRole('dialog',{name:f.name,exact:true});
      const image=viewer.locator('.workspace-image-preview');
      await expect(image).toBeVisible({timeout:20_000});
      await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
      await expectOpaqueViewerComposerDuringMotion(page,'entrance');
      await expect.poll(()=>image.evaluate((el:HTMLImageElement)=>el.complete&&el.naturalWidth>0)).toBe(true);
      await assertCenteredFit(viewer);
      const surface=viewer.locator('.viewer-zoom-scroll');
      const overlay=await assertOverlay(viewer);
      expect(overlay).toMatchObject({overlaps:true,transparent:true,blankPasses:true});
      if(f.name==='portrait.png'){
        const card=viewer.locator('.artifact-workspace-modal'),header=viewer.locator('.workspace-header'),dock=viewer.locator('.request-dock');
        const initial=(await card.boundingBox())!;
        // One real gesture shrinks all of the actual viewer (including its
        // header and input), and releasing above the threshold recovers it.
        await touchSequence(surface,[{type:'touchstart',halfSpan:80},{type:'touchmove',halfSpan:44}]);
        await expect(viewer).toHaveAttribute('data-viewer-motion','dragging');
        await expect.poll(async()=>Math.round((await card.boundingBox())!.width/initial.width*100)).toBe(55);
        await expect.poll(async()=>Math.round((await header.boundingBox())!.width/initial.width*100)).toBeLessThanOrEqual(56);
        await expect(dock).toBeVisible();
        // Release from a displaced card and sample the actual native
        // dialog every frame, including the last frame before cleanup.
        await touchSequence(surface,[{type:'touchmove',halfSpan:68,offsetX:18,offsetY:24}]);
        await expect.poll(async()=>Math.round((await card.boundingBox())!.width/initial.width*100)).toBe(85);
        const motion=await surface.evaluate(target=>new Promise<Array<{width:number;x:number;y:number;alpha:number;radius:number;dim:number}>>(resolve=>{
          const dialog=target.closest('dialog')!,card=dialog.querySelector<HTMLElement>(':scope > .modal-card')!;
          const samples:Array<{width:number;x:number;y:number;alpha:number;radius:number;dim:number}>=[];
          const sample=()=>{const r=card.getBoundingClientRect(),c=getComputedStyle(card);samples.push({width:r.width,x:r.x,y:r.y,alpha:Number(c.opacity),radius:parseFloat(c.borderRadius),dim:Number(getComputedStyle(dialog,'::backdrop').opacity)});};
          sample();
          const release=new Event('touchend',{bubbles:true,cancelable:true});Object.defineProperty(release,'touches',{value:[]});target.dispatchEvent(release);
          const loop=()=>{sample();if(dialog.dataset.viewerMotion==='settling')requestAnimationFrame(loop);else resolve(samples);};
          requestAnimationFrame(loop);
        }));
        expect(motion.length).toBeGreaterThan(2);
        expect(motion.some(p=>p.width>initial.width*.87&&p.width<initial.width*.99)).toBe(true);
        const end=motion.at(-1)!;
        expect(Math.abs(end.width-initial.width)).toBeLessThanOrEqual(1);
        expect(Math.abs(end.x-initial.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(end.y-initial.y)).toBeLessThanOrEqual(1);
        expect(end.alpha).toBe(1);expect(end.dim).toBe(1);
        await expect(viewer).not.toHaveAttribute('data-viewer-motion','dragging');
        await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
        await assertCenteredFit(viewer);
        // A displaced two-finger gesture crossing fit must not teleport
        // to the viewport origin. Sample just before and just after fit.
        await touchSequence(surface,[{type:'touchstart',halfSpan:80},{type:'touchmove',halfSpan:64,offsetX:34,offsetY:35}]);
        await expect(viewer).toHaveAttribute('data-viewer-motion','dragging');
        await touchSequence(surface,[{type:'touchmove',halfSpan:79.92,offsetX:34,offsetY:35}]);
        await expect.poll(async()=>Math.abs((await card.boundingBox())!.width-initial.width)).toBeLessThanOrEqual(2);
        const almost=await card.boundingBox();
        await touchSequence(surface,[{type:'touchmove',halfSpan:80,offsetX:34,offsetY:35}]);
        await expect(viewer).not.toHaveAttribute('data-viewer-motion','dragging');
        const atFit=(await card.boundingBox())!;
        expect(Math.abs(atFit.x-almost!.x)).toBeLessThanOrEqual(2);
        expect(Math.abs(atFit.y-almost!.y)).toBeLessThanOrEqual(2);
        await touchSequence(surface,[{type:'touchend'}]);
        await assertCenteredFit(viewer);
        // Releasing a shallow pinch did not destroy the viewer. A single
        // tap on its image hides/restores the entire request dock, not the header.
        const tap=()=>testInfo.project.name==='iphone-webkit'?image.tap():image.click();
        await tap();await expect(dock).toBeHidden();await expect(viewer.locator(".workspace-status")).toHaveCount(0);await expect(header).toBeVisible();
        await assertCenteredFit(viewer);
        await beginViewerComposerPaintAudit(page);
        await tap();await expect(dock).toBeVisible();await expect(viewer.locator(".workspace-status")).toHaveCount(0);await assertCenteredFit(viewer);
        await expect.poll(()=>dock.evaluate(el=>el.getAnimations().length)).toBe(0);
        await expectOpaqueViewerComposerDuringMotion(page,'reveal');
        // The removed metadata footer no longer resizes the canvas. The real
        // details inspector still changes the viewport: interrupt that exit
        // and prove the same gesture/layout hold contract without a ghost footer.
        const panel=viewer.locator('.workspace-inspector');
        const running=()=>panel.evaluate(el=>el.getAnimations().some(a=>a.playState==='running'));
        const startDetailExit=async()=>{
          await viewer.getByRole('button',{name:'その他の操作'}).click();
          await viewer.getByRole('button',{name:'ファイル詳細'}).click();
          await expect(panel).toBeVisible();
          await expect.poll(()=>panel.evaluate(el=>el.getAnimations().length)).toBe(0);
          await viewer.getByRole('button',{name:'ファイル表示に戻る',exact:true}).click();
          await expect(panel).toBeVisible();
          expect(await running()).toBe(true);
        };
        await startDetailExit();
        await touchSequence(surface,[{type:'touchstart',halfSpan:80},{type:'touchmove',halfSpan:56}]);
        await expect(viewer).toHaveAttribute('data-viewer-motion','dragging');
        await expect.poll(()=>panel.evaluate(el=>el.getAnimations().some(a=>a.playState==='paused'))).toBe(true);
        const stableDimensions=await surface.evaluate(async el=>{
          const samples:Array<[number,number]>=[];
          for(let i=0;i<4;i++){
            await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
            samples.push([el.clientWidth,el.clientHeight]);
          }
          return samples.every(s=>s[0]===samples[0][0]&&s[1]===samples[0][1]);
        });
        expect(stableDimensions).toBe(true);
        await touchSequence(surface,[{type:'touchcancel'}]);
        await expect.poll(async()=>await panel.count()===0||await panel.evaluate(el=>el.getAnimations().every(a=>a.playState!=='paused'))).toBe(true);
        await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
        await expect(panel).toHaveCount(0);
        await assertCenteredFit(viewer);
        // The new boundary permits a 70% or 66% release to recover.
        for(const ratio of [.7,.66]){
          await touchSequence(surface,[{type:'touchstart',halfSpan:80},{type:'touchmove',halfSpan:80*ratio}]);
          await expect(viewer).toHaveAttribute('data-viewer-motion','dragging');
          await expect.poll(async()=>Math.round((await card.boundingBox())!.width/initial.width*100)).toBe(Math.round(ratio*100));
          await touchSequence(surface,[{type:'touchend'}]);
          await expect(viewer).toBeVisible();
          await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
          await assertCenteredFit(viewer);
        }
        // Both inclusive 65% and just below it close. Reopen using the
        // original file link between threshold checks.
        for(const ratio of [.65,.64]){
          await touchSequence(surface,[{type:'touchstart',halfSpan:80},{type:'touchmove',halfSpan:80*ratio},{type:'touchend'}]);
          await expect(viewer).toHaveCount(0);
          await page.locator('.workspace-file-link').filter({hasText:f.name}).click();
          await expect(image).toBeVisible();
          await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
          await assertCenteredFit(viewer);
        }
        // Repeat the original CI flow: the deep pinch begins while the
        // actual restoration tween is still running, not after a sleep.
        await tap();await expect(dock).toBeHidden();await expect(viewer.locator('.workspace-status')).toHaveCount(0);
        await tap();await expect(dock).toBeVisible();await expect(viewer.locator('.workspace-status')).toHaveCount(0);
        await startDetailExit();
        // Deep pinch closes through the native modal's guarded animated path.
        await touchSequence(surface,[{type:'touchstart',halfSpan:80},{type:'touchmove',halfSpan:40}]);
        await expect(viewer).toHaveAttribute('data-viewer-motion','dragging');
        await expect.poll(()=>panel.evaluate(el=>el.getAnimations().some(a=>a.playState==='paused'))).toBe(true);
        const exit=await surface.evaluate(target=>new Promise<{disconnected:boolean;frames:Array<{elapsed:number;opacity:number;width:number;height:number}>}>(resolve=>{
          const dialog=target.closest('dialog')!,card=dialog.querySelector<HTMLElement>(':scope > .modal-card')!;
          const started=performance.now();
          const sample=(elapsed:number)=>{const r=card.getBoundingClientRect();return {elapsed,opacity:Number(getComputedStyle(card).opacity),width:r.width,height:r.height};};
          const frames=[sample(0)];
          const release=new Event('touchend',{bubbles:true,cancelable:true});Object.defineProperty(release,'touches',{value:[]});target.dispatchEvent(release);
          const loop=()=>{
            const elapsed=performance.now()-started;
            if(!dialog.isConnected||elapsed>8000){resolve({disconnected:!dialog.isConnected,frames});return;}
            frames.push(sample(elapsed));
            requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        }));
        // A loaded WPE renderer can pause between real frames for >2s.
        // Do not mistake an observation deadline for the animation terminal
        // state: require actual disconnect as well as the final painted pose.
        expect(exit.disconnected,JSON.stringify(exit.frames)).toBe(true);
        const exitFrames=exit.frames.map(f=>f.opacity);
        expect(exitFrames.some(v=>v<.9&&v>.05),JSON.stringify(exit.frames)).toBe(true);
        expect(exitFrames.at(-1)!,JSON.stringify(exit.frames)).toBeLessThan(.15);
        for(let i=1;i<exit.frames.length;i++){
          expect(exit.frames[i].opacity).toBeLessThanOrEqual(exit.frames[i-1].opacity+.001);
          expect(exit.frames[i].width).toBeLessThanOrEqual(exit.frames[i-1].width+1);
        }
        await expect(viewer).toHaveCount(0);
        await page.locator('.workspace-file-link').filter({hasText:f.name}).click();
        await expect(image).toBeVisible();
        await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
        await assertCenteredFit(viewer);
      }
      expect(overlay.bottomGap).toBeLessThanOrEqual(1);
      // A cancelled pinch does not commit or close the viewer, even after a
      // preview has begun. This previously committed the cancelled scale.
      await touchSequence(surface,[{type:'touchstart',halfSpan:40},{type:'touchmove',halfSpan:80}]);
      await expect(surface).toHaveAttribute('data-zoom-interacting','true');
      await touchSequence(surface,[{type:'touchcancel'}]);
      await assertCenteredFit(viewer);
      await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
      await dispatchTouchPinch(page,'.artifact-workspace .viewer-zoom-scroll',40,80);
      await expect(surface).toHaveAttribute('data-zoom-scale','200');
      await expect(surface).toHaveAttribute('data-fit-mode','manual');
      await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
      const oldPan=await surface.evaluate(el=>({left:el.scrollLeft,top:el.scrollTop}));
      await touchSequence(surface,[{type:'touchstart',halfSpan:40},{type:'touchmove',halfSpan:40,offsetX:-30,offsetY:-30},{type:'touchend'}]);
      await expect.poll(()=>surface.evaluate(el=>el.scrollLeft+el.scrollTop)).toBeGreaterThan(oldPan.left+oldPan.top+10);
      await dispatchTouchPinch(page,'.artifact-workspace .viewer-zoom-scroll',80,40);
      await assertCenteredFit(viewer);
      await expect(viewer.locator('.viewer-zoom-toolbar')).toHaveCount(0);
      await expect(viewer.getByText(f.width+' × '+f.height+' px',{exact:true})).toHaveCount(0);
      // The original modifier-wheel gesture still commits a scaled surface.
      const bounds=await surface.boundingBox();
      if(!bounds)throw new Error('Missing viewer surface');
      const center={clientX:bounds.x+bounds.width/2,clientY:bounds.y+bounds.height/2};
      await surface.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:-220,deltaMode:0,bubbles:true,cancelable:true});
      await expect.poll(async()=>Number(await surface.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
      await expect(surface).toHaveAttribute('data-fit-mode','manual');
      await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
      await expect.poll(()=>surface.evaluate(el=>Math.max(el.scrollWidth-el.clientWidth,el.scrollHeight-el.clientHeight))).toBeGreaterThan(0);
      await surface.dispatchEvent('wheel',{...center,ctrlKey:true,deltaY:2000,deltaMode:0,bubbles:true,cancelable:true});
      await assertCenteredFit(viewer);
      await viewer.getByRole('button',{name:'その他の操作'}).click();
      await expect(viewer.getByRole('button',{name:'品質検証'})).toHaveCount(0);
      await viewer.getByRole('button',{name:'ファイル詳細'}).click();
      await expect(viewer.getByText(f.width+' × '+f.height+' px',{exact:true})).toBeVisible();
      await viewer.getByRole('button',{name:'ファイル表示に戻る',exact:true}).click();
      await expect(viewer.locator('.workspace-inspector')).toHaveCount(0);
      const composer=viewer.locator('.request-dock .composer-box');
      await expect(composer.locator('.chat-writing textarea')).toHaveCount(1);
      const position=viewer.locator('.workspace-position-control').getByRole('button',{name:/位置指定|指定を終了/});
      await expect(composer.getByRole('button',{name:'位置指定'})).toHaveCount(0);
      expect((await position.boundingBox())!.y+(await position.boundingBox())!.height).toBeLessThanOrEqual((await composer.boundingBox())!.y+1);
      await expect(position).toHaveAttribute('data-variant','solid');
      await expect(position).toHaveAttribute('data-color','secondary');
      expect(await composer.evaluate(composerGeometry)).toEqual(chatGeometry);
      const readability=()=>position.evaluate(el=>{
        const rgb=(color:string)=>color.match(/[\d.]+/g)?.slice(0,3).map(Number)??[];
        const lum=(v:number[])=>v.map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
        const text=lum(rgb(getComputedStyle(el.querySelector('span')??el).color)),background=lum(rgb(getComputedStyle(el,'::before').backgroundColor));
        return (Math.max(text,background)+.05)/(Math.min(text,background)+.05);
      });
      await expect.poll(readability).toBeGreaterThanOrEqual(4.5);
      await position.click();
      await expect(position).toHaveAttribute('data-color','primary');
      await expect.poll(readability).toBeGreaterThanOrEqual(4.5);
      await position.click();
      await expect(position).toHaveAttribute('data-color','secondary');
      await expect(position).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(position).toHaveCSS('border-top-width','0px');
      expect(await position.evaluate(el=>getComputedStyle(el,'::before').backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
      const instruction='画像の表示を確認する';
      const textarea=composer.getByRole('textbox',{name:'依頼内容',exact:true});
      // Measure the composer independently of the preceding inspector exit
      // and pin-mode layout change. Require the real fit and settled stage.
      await assertCenteredFit(viewer);
      await expect.poll(()=>surface.evaluate(async el=>{
        const a=el.getBoundingClientRect().height;
        await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
        return Math.abs(el.getBoundingClientRect().height-a);
      })).toBeLessThanOrEqual(.5);
      const initialHeight=(await assertOverlay(viewer)).height;
      await textarea.fill(Array.from({length:8},(_,i)=>'入力欄の高さ確認 '+i).join('\n'));
      await assertCenteredFit(viewer);
      expect((await assertOverlay(viewer)).height).toBeCloseTo(initialHeight,0);
      // Landscape / keyboard-size resize must recompute fit from the real
      // viewport, never subtracting the unchanged request dock.
      const initialViewport=page.viewportSize()!;
      await touchSequence(surface,[{type:'touchstart',halfSpan:40},{type:'touchmove',halfSpan:80}]);
      await expect(surface).toHaveAttribute('data-zoom-interacting','true');
      await page.setViewportSize({width:initialViewport.height,height:initialViewport.width});
      await expect(surface).not.toHaveAttribute('data-zoom-interacting','true');
      // Stale events from the cancelled physical pinch must not resurrect it.
      await touchSequence(surface,[{type:'touchmove',halfSpan:100},{type:'touchend'}]);
      await assertCenteredFit(viewer);
      expect((await assertOverlay(viewer)).bottomGap).toBeLessThanOrEqual(1);
      await page.setViewportSize(initialViewport);
      await assertCenteredFit(viewer);
      await textarea.fill(instruction);
      await assertCenteredFit(viewer);
      await composer.getByRole('button',{name:'下書きへ',exact:true}).click();
      await expect(viewer).toHaveCount(0);
      expectedDraft+='\n【'+f.name+' / v1】 '+instruction;
      await expect(chatDraft).toHaveValue(expectedDraft);
    }
    expect(server.ctx.db.listMessages(userId,chatId).filter(m=>m.role==='user')).toHaveLength(0);
  }finally{await server.cleanup();}
});
