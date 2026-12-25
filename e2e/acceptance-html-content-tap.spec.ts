import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

test('sandbox HTML body taps share the viewer chrome toggle without taking native interactions',async({page},testInfo)=>{
  test.setTimeout(120_000);
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const username='html_body_tap',{client,userId}=await registerAndSeedAgy(app,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'HTML body tap'});
    const chatId=chat.data.chat.id,name='interactive-preview.html';
    const source=`<!doctype html><html><body style="min-height:2200px; margin:16px">
    <p id="plain" style="padding:18px 0">Ordinary document content</p>
    <a id="link" href="#plain">Local link</a>
    <label>Local input <input id="input" type="text" value=""></label>
    <button id="action" onclick="this.textContent='Action activated'">Local action</button>
    <p id="selection">Selectable text is native and must stay selectable.</p>
    <div id="scroll" style="height:80px;overflow:auto;border:1px solid #ccc"><div style="height:420px">Nested scroll content</div></div>
    <p id="below" style="margin-top:900px">After scrolling</p>
    </body></html>`;
    const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:name,content:Buffer.from(source),actorKind:'ai'});
    const now=Date.now();
    app.ctx.db.createMessage({id:'html-tap-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:`[${name}](${name})`,
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.locator('.workspace-file-link').filter({hasText:name}).click();
    const viewer=page.getByRole('dialog',{name,exact:true});
    await expect(viewer).toBeVisible();
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    const iframe=viewer.locator('iframe.html-sandbox-frame');
    await expect(iframe).toHaveAttribute('sandbox','allow-scripts');
    await expect(iframe).toHaveAttribute('src',/bridge=3/);
    const frame=viewer.frameLocator('iframe.html-sandbox-frame'),plain=frame.locator('#plain');
    const dock=viewer.locator('.request-dock'),position=viewer.getByRole('button',{name:'位置指定',exact:true});
    await expect(plain).toBeVisible();
    await expect(dock).toBeVisible();
    await expect(position).toBeVisible();
    // Neither parent DOM access nor arbitrary host methods are granted.
    expect(await plain.evaluate(()=>{try{void window.parent.document.body;return false}catch{return true}})).toBe(true);
    const tap=async(target:Locator)=>testInfo.project.name==='iphone-webkit'?target.tap():target.click();
    const visible=async()=>{
      // Allow the cross-frame message and any visibility transition to begin.
      // An input dock already animating out is inert even before hidden.
      await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
      await expect(dock).toBeVisible();await expect(position).toBeVisible();
      await expect(dock).not.toHaveAttribute('inert','');
    };
    const hidden=async()=>{await expect(dock).toBeHidden();await expect(position).toBeHidden();};
    await tap(plain);await hidden();
    await expect(viewer.locator('.workspace-header')).toBeVisible();
    await tap(plain);await visible();
    await expect.poll(()=>dock.evaluate(el=>el.getAnimations().length)).toBe(0);
    // Native links/buttons/fields retain their usual action even though a
    // neighboring ordinary body tap toggles both composer and pin controls.
    await tap(frame.locator('#link'));await visible();
    await tap(frame.locator('#action'));await expect(frame.locator('#action')).toHaveText('Action activated');await visible();
    await tap(frame.locator('#input'));await frame.locator('#input').fill('Local draft');
    await expect(frame.locator('#input')).toHaveValue('Local draft');await visible();
    await frame.locator('#input').blur();
    // A pre-existing selection must not classify its next tap as a viewer
    // toggle. Synthetic script activation in the frame is not a user tap.
    await frame.locator('#selection').evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el);
      getSelection()?.removeAllRanges();getSelection()?.addRange(range);
    });
    await tap(frame.locator('#selection'));await visible();
    await plain.evaluate(el=>el.click());await visible();
    await plain.evaluate(()=>window.parent.postMessage({type:'agy-sandbox-content-tap',extra:'not a tap'},'*'));await visible();
    const body=frame.locator('body');
    const touch=(type:string,span:number)=>body.evaluate((el,{type,span})=>{
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperty(event,'touches',{value:type==='touchcancel'||type==='touchend'?[]:[
        {identifier:1,target:el,clientX:120-span,clientY:100},
        {identifier:2,target:el,clientX:120+span,clientY:100},
      ]});el.dispatchEvent(event);
    },{type,span});
    await touch('touchstart',40);await touch('touchmove',60);await touch('touchcancel',0);
    const zoom=viewer.locator('.viewer-zoom-scroll');
    await expect(zoom).not.toHaveAttribute('data-zoom-interacting','true');
    await expect(zoom).toHaveAttribute('data-zoom-scale','100');
    await visible();
    const plainRect=(await plain.boundingBox())!;
    await page.mouse.move(plainRect.x+plainRect.width*.4,plainRect.y+plainRect.height*.5);
    await page.mouse.down();
    await frame.locator('#scroll').evaluate(el=>{el.scrollTop=120});
    await expect.poll(()=>frame.locator('#scroll').evaluate(el=>el.scrollTop)).toBe(120);
    await page.mouse.up();
    await visible();
    await body.evaluate(()=>window.scrollTo(0,600));
    await expect.poll(()=>body.evaluate(()=>window.scrollY)).toBeGreaterThan(0);
    await visible();
    // A trusted ordinary tap still works after scrolling/selection/control
    // operations, with the same iframe and the actual shared request dock.
    await frame.locator('#below').scrollIntoViewIfNeeded();
    await tap(frame.locator('#below'));await hidden();
    await tap(frame.locator('#below'));await visible();
  }finally{await page.close();await app.cleanup();}
});
