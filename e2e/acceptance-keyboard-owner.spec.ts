import {expect,test,type Locator,type Page} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';
import {buildSyntheticPdf} from './fixtures/syntheticAssets.js';

type ViewportOverride={height:number;top:number;scale?:number}|null;
test.beforeEach(async({page})=>{
  // Only the visual viewport is simulated; the real layout viewport, fields,
  // scroll containers, focus events and production app logic are untouched.
  await page.addInitScript(()=>{
    const vv=window.visualViewport;
    if(!vv)return;
    let override:{height:number;top:number;scale?:number}|null=null;
    const proto=Object.getPrototypeOf(vv);
    for(const [key,field] of [['height','height'],['offsetTop','top'],['scale','scale']] as const){
      const native=Object.getOwnPropertyDescriptor(proto,key)?.get?.bind(vv);
      Object.defineProperty(vv,key,{configurable:true,get:()=>override?.[field]??native?.()??(key==='height'?window.innerHeight:key==='scale'?1:0)});
    }
    (window as any).__testKeyboardViewport=(value:typeof override)=>{
      override=value;
      vv.dispatchEvent(new Event('resize'));vv.dispatchEvent(new Event('scroll'));
    };
  });
});
async function geometry(page:Page, value:ViewportOverride){
  await page.evaluate(value=>(window as any).__testKeyboardViewport(value),value);
  const desired=value?.height??page.viewportSize()!.height;
  await expect.poll(()=>page.evaluate(()=>parseFloat(document.documentElement.style.getPropertyValue('--app-vh')))).toBe(desired);
}
async function seed(page:Page,largeCatalog=false){
  const app=await createTestServer({installDocRuntime:'off'});
  try{
    const {client,userId}=await registerAndSeedAgy(app,'keyboard_actor',largeCatalog?'keyboard-long-catalog@example.test':undefined);
    const res=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Keyboard owner'});
    const chatId=res.data.chat.id,now=Date.now();
    const {artifact}=await app.ctx.artifactService.createArtifact({
      userId,chatId,scopeKind:'chat',relPath:'keyboard.pdf',
      content:buildSyntheticPdf([{width:600,height:800},{width:600,height:800}]),actorKind:'ai',
    });
    const source='<col><define name="$name" value="&quot;&quot;"/><input :value="$name" label="名前"/><text :text="$name"/><button :action="Action([@Set($name, $name + $name)])">倍にする</button></col>';
    app.ctx.db.createMessage({
      id:'keyboard-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'[keyboard.pdf](keyboard.pdf)\n\n'+source,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],
      status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now,
    });
    if(largeCatalog)app.ctx.db.createMessage({
      id:'keyboard-map-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'<map><map-marker label="North" lat="35.71" lng="139.77"/></map>',thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],
      status:'completed',runId:null,errorMessage:null,createdAt:now+1,updatedAt:now+1,
    });
    await page.goto(app.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill('keyboard_actor');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'メッセージ',exact:true})).toBeVisible();
    return app;
  }catch(error){await app.cleanup();throw error;}
}
const actual=(dock:Locator,scrollSelector:string)=>dock.evaluate((el,selector)=>{
  const rect=el.getBoundingClientRect(),model=el.querySelector('textarea[data-model-composer-input], textarea')!;
  const sc=el.closest('.artifact-workspace, .chat-view')?.querySelector(selector) as HTMLElement|undefined;
  const input=model.getBoundingClientRect();
  return {bottom:rect.bottom, top:rect.top,height:rect.height,inputHeight:input.height,inputTop:input.top,inputBottom:input.bottom,
    reserve:sc?parseFloat(getComputedStyle(sc).scrollPaddingBottom)||0:0,
    owner:document.documentElement.dataset.keyboardOwner??null,
    offset:parseFloat(document.documentElement.style.getPropertyValue('--model-composer-offset'))||0};
},scrollSelector);
async function focusField(field:Locator){await field.evaluate((el:HTMLElement)=>el.focus({preventScroll:true}));await expect(field).toBeFocused();}
async function fieldOnScreen(field:Locator,height:number,top:number){
  await expect.poll(()=>field.evaluate((el,{height,top})=>{
    const rect=el.getBoundingClientRect();
    return Math.max(0,top-rect.top,rect.bottom-top-height);
  },{height,top})).toBeLessThanOrEqual(2);
  await expect.poll(()=>field.evaluate(el=>{
    const r=el.getBoundingClientRect(),target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return target===el||Boolean(target&&el.contains(target));
  })).toBe(true);
}
async function checkAux(page:Page,dock:Locator,selector:string,base:Awaited<ReturnType<typeof actual>>,height:number,top:number,normal:number,checkReserve=true){
  await geometry(page,{height,top});
  // First assert the actual position, so the unchanged v97 build is caught
  // by the behavioral regression, not simply by a missing new attribute.
  await expect.poll(async()=>Math.abs((await actual(dock,selector)).bottom-base.bottom)).toBeLessThanOrEqual(2);
  await expect.poll(async()=>(await actual(dock,selector)).owner).toBe('auxiliary');
  const now=await actual(dock,selector);
  expect(Math.abs(now.inputHeight-base.inputHeight)).toBeLessThanOrEqual(2);
  expect(Math.abs(now.inputTop-base.inputTop)).toBeLessThanOrEqual(2);
  expect(Math.abs(now.inputBottom-base.inputBottom)).toBeLessThanOrEqual(2);
  expect(Math.abs(now.offset-(normal-height-top))).toBeLessThanOrEqual(2);
  if(checkReserve)expect(Math.abs(now.reserve-Math.max(0,now.height-now.offset))).toBeLessThanOrEqual(2);
}
async function showSidebar(page:Page){
  const toggle=page.getByRole('button',{name:'メニューを開く',exact:true});
  if(await toggle.isVisible()&&!await page.locator('.sidebar.open').isVisible())await toggle.click();
}

test('auxiliary chat fields keep the real model composer at the normal edge',async({page},testInfo)=>{
  test.setTimeout(120_000);
  const app=await seed(page);
  try{
    const dock=page.locator('.chat-view .composer-dock');
    const model=page.getByRole('textbox',{name:'メッセージ',exact:true});
    const native=page.locator('[data-native-openui]');
    const field=native.getByRole('textbox',{name:'名前'});
    const btn=native.getByRole('button',{name:'倍にする'});
    const mobile=await page.evaluate(()=>document.documentElement.dataset.deviceClass==='mobile-touch');
    const normal=page.viewportSize()!.height;
    const draft='送らない下書き\n'.repeat(12);
    await model.fill(draft);
    await focusField(field);await field.fill('入力');
    await expect(native.getByText('入力',{exact:true})).toBeVisible();
    const base=await actual(dock,'.messages-scroll');
    if(!mobile){
      await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);
      expect((await actual(dock,'.messages-scroll')).owner).toBeNull();
      await page.setViewportSize({width:page.viewportSize()!.width,height:normal-140});
      await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-(base.bottom-140))).toBeLessThanOrEqual(2);
      await expect(model).toHaveValue(draft);return;
    }
    const trace=[];
    for(const [drop,top] of [[48,0],[96,12],[200,24],[350,28]]){
      const h=normal-drop;
      await checkAux(page,dock,'.messages-scroll',base,h,top,normal);
      await fieldOnScreen(field,h,top);
      trace.push({height:h,top,...await actual(dock,'.messages-scroll')});
      await expect(field).toBeFocused();
    }
    const h=normal-350,top=28;
    await btn.focus();await btn.click();
    await expect(field).toHaveValue('入力入力');
    await checkAux(page,dock,'.messages-scroll',base,h,top,normal);
    // Direct transfer while the keyboard is still open: only the real model
    // input moves to the visible lower edge and autosizes against it.
    await focusField(model);
    await expect(page.locator('html')).toHaveAttribute('data-keyboard-owner','model');
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-(h+top))).toBeLessThanOrEqual(2);
    expect((await actual(dock,'.messages-scroll')).inputHeight).toBeLessThan(base.inputHeight);
    await expect(model).toHaveValue(draft);
    await focusField(field);
    await checkAux(page,dock,'.messages-scroll',base,h,top,normal);
    await field.blur();
    await checkAux(page,dock,'.messages-scroll',base,normal-84,0,normal);
    await geometry(page,null);
    await expect(page.locator('html')).not.toHaveAttribute('data-keyboard-owner');
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);
    await expect(model).toHaveValue(draft);

    // A genuine layout resize before any keyboard contraction is a new
    // viewport baseline, not an auxiliary keyboard that leaves a stale dock.
    await focusField(field);
    const width=page.viewportSize()!.width;
    await page.setViewportSize({width,height:normal-140});
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-(base.bottom-140))).toBeLessThanOrEqual(2);
    expect((await actual(dock,'.messages-scroll')).offset).toBe(0);
    await page.setViewportSize({width,height:normal});
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);

    const layoutTrace=()=>page.evaluate(()=>{
      const root=document.documentElement, vv=window.visualViewport!;
      return {layout:window.innerHeight,clientHeight:root.clientHeight,visual:vv.height,top:vv.offsetTop,
        appHeight:parseFloat(root.style.getPropertyValue('--app-vh')),
        offset:parseFloat(root.style.getPropertyValue('--model-composer-offset'))||0,
        owner:root.dataset.keyboardOwner||null,modelHeight:parseFloat(root.style.getPropertyValue('--model-composer-vh'))};
    });
    const orderTrace=[];
    const resized=normal-140;
    // WebKit can publish VV first. Verify it is initially the correct
    // auxiliary contraction, then the real layout joins its new height.
    await checkAux(page,dock,'.messages-scroll',base,resized,0,normal);
    orderTrace.push({phase:'visual-first pending',...await layoutTrace()});
    await page.setViewportSize({width,height:resized});
    await expect.poll(()=>layoutTrace().then(r=>r.layout)).toBe(resized);
    await geometry(page,null);
    await expect.poll(()=>layoutTrace().then(r=>r.offset)).toBe(0);
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-(base.bottom-140))).toBeLessThanOrEqual(2);
    expect(await layoutTrace()).toMatchObject({layout:resized,visual:resized,top:0,appHeight:resized,modelHeight:resized,owner:'auxiliary'});
    orderTrace.push({phase:'visual-first settled',...await layoutTrace()});
    await page.setViewportSize({width,height:normal});
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);

    // Layout-first: keep the real visual getter at its old height until
    // the layout resize has actually reached the production hook, then
    // publish the visual height in a separate event.
    await geometry(page,{height:normal,top:0});
    await page.setViewportSize({width,height:resized});
    await expect.poll(()=>layoutTrace().then(r=>r.layout)).toBe(resized);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    orderTrace.push({phase:'layout-first pending',...await layoutTrace()});
    expect(await layoutTrace()).toMatchObject({layout:resized,visual:normal,top:0,appHeight:normal});
    await geometry(page,{height:resized,top:0});
    await expect.poll(()=>layoutTrace().then(r=>r.offset)).toBe(0);
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-(base.bottom-140))).toBeLessThanOrEqual(2);
    expect(await layoutTrace()).toMatchObject({layout:resized,visual:resized,top:0,appHeight:resized,modelHeight:resized,owner:'auxiliary'});
    orderTrace.push({phase:'layout-first settled',...await layoutTrace()});
    // Restore the real layout while WebKit still reports the smaller VV.
    // The keyboard can crop that stale VV before it ever catches up.
    await page.setViewportSize({width,height:normal});
    await expect.poll(()=>layoutTrace()).toMatchObject({
      layout:normal,visual:resized,top:0,appHeight:resized,modelHeight:normal,offset:normal-resized,
    });
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);
    orderTrace.push({phase:'layout expanded before visual viewport',...await layoutTrace()});
    // A real VV-only keyboard following either resize is still not a new baseline.
    await checkAux(page,dock,'.messages-scroll',base,normal-200,18,normal);
    // With an actual auxiliary keyboard session established, an independent
    // layout change must not discard its old model baseline while VV/top
    // still describe the keyboard crop.
    await page.setViewportSize({width,height:resized});
    await expect.poll(()=>layoutTrace().then(r=>r.layout)).toBe(resized);
    await checkAux(page,dock,'.messages-scroll',base,normal-200,18,normal);
    orderTrace.push({phase:'layout changed during keyboard',...await layoutTrace()});
    await page.setViewportSize({width,height:normal});
    await expect.poll(()=>layoutTrace().then(r=>r.layout)).toBe(normal);
    await checkAux(page,dock,'.messages-scroll',base,normal-200,18,normal);
    await geometry(page,null);
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);
    await expect(model).toHaveValue(draft);
    console.log('layout-order trace',JSON.stringify(orderTrace));

    await field.blur();
    await page.setViewportSize({width,height:normal-140});
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-(base.bottom-140))).toBeLessThanOrEqual(2);
    await page.setViewportSize({width,height:normal});
    await expect.poll(async()=>Math.abs((await actual(dock,'.messages-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);

    // Actual history search and settings search use the same owner, even
    // when they are in native top-layer dialogs instead of the transcript.
    await showSidebar(page);
    await page.getByRole('button',{name:'履歴を検索',exact:true}).click();
    const history=page.getByRole('dialog',{name:'チャット履歴を検索',exact:true});
    const search=history.getByRole('searchbox');
    await focusField(search);
    await checkAux(page,dock,'.messages-scroll',base,h,top,normal);
    await fieldOnScreen(search,h,top);
    await search.fill('Keyboard owner');
    await geometry(page,null);
    await page.keyboard.press('Escape');
    await expect(history).toHaveCount(0);
    await showSidebar(page);
    await page.getByRole('button',{name:'設定を開く',exact:true}).click();
    const settings=page.getByRole('dialog',{name:'設定',exact:true});
    await settings.getByRole('button',{name:'MCP',exact:true}).click();
    const mcp=settings.getByRole('searchbox',{name:'MCP を検索',exact:true});
    await focusField(mcp);
    await checkAux(page,dock,'.messages-scroll',base,h,top,normal);
    await fieldOnScreen(mcp,h,top);
    await mcp.fill('test');
    await expect(mcp).toHaveValue('test');
    await geometry(page,null);
    await settings.getByRole('button',{name:'閉じる',exact:true}).click();
    await expect(settings).toHaveCount(0);
    await expect(model).toHaveValue(draft);
    console.log('CHAT_KEYBOARD_GEOMETRY',JSON.stringify({base,trace}));
    await testInfo.attach('chat-keyboard-geometry',{body:JSON.stringify({base,trace}),contentType:'application/json'});
  }finally{await app.cleanup();}
});

test('PDF page input does not move the model request composer, its own input still follows',async({page},testInfo)=>{
  test.setTimeout(90_000);
  const app=await seed(page);
  try{
    await page.locator('.workspace-file-link').filter({hasText:'keyboard.pdf'}).click();
    const viewer=page.getByRole('dialog',{name:'keyboard.pdf',exact:true});
    const dock=viewer.locator('.request-dock');
    const model=viewer.getByRole('textbox',{name:'依頼内容'});
    await expect(model).toBeVisible();
    await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
    await viewer.getByRole('button',{name:'ナビゲーション',exact:true}).click();
    const panel=viewer.locator('.pdf-navigation-panel');
    await expect.poll(()=>panel.evaluate(el=>el.getAnimations().length)).toBe(0);
    const field=panel.getByRole('spinbutton',{name:'移動先ページ'});
    const mobile=await page.evaluate(()=>document.documentElement.dataset.deviceClass==='mobile-touch');
    const normal=page.viewportSize()!.height;
    await model.fill('依頼の下書きを保持する');
    await focusField(field);
    const base=await actual(dock,'.pdf-canvas-scroll');
    if(!mobile){
      expect(base.owner).toBeNull();
      await field.fill('2');await field.press('Enter');
      await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');return;
    }
    const trace=[];
    for(const [drop,top] of [[70,18],[320,26]]){
      const h=normal-drop;
      await checkAux(page,dock,'.pdf-canvas-scroll',base,h,top,normal);
      await fieldOnScreen(field,h,top);
      trace.push({height:h,top,...await actual(dock,'.pdf-canvas-scroll')});
    }
    const h=normal-320,top=26;
    await field.fill('2');await field.press('Enter');
    await expect(viewer.locator('.pdf-page-indicator')).toHaveText('2 / 2');
    await checkAux(page,dock,'.pdf-canvas-scroll',base,h,top,normal);
    await focusField(model);
    await expect(page.locator('html')).toHaveAttribute('data-keyboard-owner','model');
    await expect.poll(()=>dock.evaluate(el=>Math.abs(el.getBoundingClientRect().bottom-el.closest('.workspace-body')!.getBoundingClientRect().bottom))).toBeLessThanOrEqual(2);
    await expect(model).toHaveValue('依頼の下書きを保持する');
    await focusField(field);
    await checkAux(page,dock,'.pdf-canvas-scroll',base,h,top,normal);
    await field.blur();await geometry(page,null);
    await expect.poll(async()=>Math.abs((await actual(dock,'.pdf-canvas-scroll')).bottom-base.bottom)).toBeLessThanOrEqual(2);
    await expect(model).toHaveValue('依頼の下書きを保持する');
    console.log('VIEWER_KEYBOARD_GEOMETRY',JSON.stringify({base,trace}));
    await testInfo.attach('viewer-keyboard-geometry',{body:JSON.stringify({base,trace}),contentType:'application/json'});
  }finally{await app.cleanup();}
});


test('actual model picker search is an auxiliary keyboard field in its own dialog',async({page},testInfo)=>{
  test.setTimeout(90_000);
  const app=await seed(page,true);
  try{
    const model=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await model.fill('モデル選択中も保持する下書き');
    const dock=page.locator('.chat-view .composer-dock');
    const trigger=page.locator('.effort-trigger-btn');
    await expect(trigger).toContainText('2.5 Pro');
    await trigger.click();
    const effort=page.getByRole('dialog',{name:'思考レベル'});
    await effort.locator('.reasoning-model').click();
    const picker=page.getByRole('dialog',{name:'詳細設定'});
    await picker.getByRole('button',{name:/^モデル/}).click();
    const search=picker.getByRole('combobox',{name:'検索',exact:true});
    await expect(search).toBeVisible();
    await focusField(search);
    const base=await actual(dock,'.messages-scroll'),normal=page.viewportSize()!.height;
    const mobile=await page.evaluate(()=>document.documentElement.dataset.deviceClass==='mobile-touch');
    if(mobile){
      const h=normal-340,top=24;
      await checkAux(page,dock,'.messages-scroll',base,h,top,normal);
      await fieldOnScreen(search,h,top);
      console.log('PICKER_KEYBOARD_GEOMETRY',JSON.stringify({base,active:await actual(dock,'.messages-scroll')}));
    }
    await search.fill('Gemini 2.5 Flash');
    await expect(search).toHaveValue('Gemini 2.5 Flash');
    await picker.getByRole('listbox').getByRole('option',{name:/Gemini 2.5 Flash/}).click();
    if(mobile)await geometry(page,null);
    await expect(picker.getByRole('button',{name:/^モデル/})).toContainText('Gemini 2.5 Flash');
    await picker.getByRole('button',{name:'詳細設定から戻る'}).click();
    await page.keyboard.press('Escape');
    await expect(effort).toHaveCount(0);
    await expect(model).toHaveValue('モデル選択中も保持する下書き');
    await testInfo.attach('picker-keyboard',{body:JSON.stringify({base,after:await actual(dock,'.messages-scroll')}),contentType:'application/json'});
    // The same real textarea travels through the expanded Map portal. The
    // auxiliary picker search must not move this second layout host either.
    await page.getByRole('button',{name:'地図を全画面表示'}).click();
    const map=page.locator('.iui-map.is-expanded');
    const mapDock=map.locator('.composer-dock');
    const mapModel=map.getByRole('textbox',{name:'メッセージ'});
    await expect(mapModel).toHaveValue('モデル選択中も保持する下書き');
    await expect.poll(()=>page.locator('.chat-view').evaluate(el=>parseFloat((el as HTMLElement).style.getPropertyValue('--chat-composer-height')))).toBe(0);
    const slot=map.locator('.map-chat-composer-slot');
    const credit=await slot.evaluate(el=>parseFloat(getComputedStyle(el).paddingBlockEnd));
    expect(credit).toBeGreaterThan(0);
    await map.locator('.effort-trigger-btn').click();
    await effort.locator('.reasoning-model').click();
    await picker.getByRole('button',{name:/^モデル/}).click();
    await focusField(search);
    const mapBase=await actual(mapDock,'.messages-scroll');
    if(mobile){
      const h=normal-340,top=24;
      await checkAux(page,mapDock,'.messages-scroll',mapBase,h,top,normal,false);
      await fieldOnScreen(search,h,top);
      expect(await slot.evaluate(el=>parseFloat(getComputedStyle(el).paddingBlockEnd))).toBe(credit);
      console.log('MAP_PICKER_KEYBOARD_GEOMETRY',JSON.stringify({base:mapBase,active:await actual(mapDock,'.messages-scroll'),credit}));
    }
    await search.fill('Gemini 2.5 Pro');
    await expect(search).toHaveValue('Gemini 2.5 Pro');
    await picker.getByRole('listbox').getByRole('option',{name:/Gemini 2.5 Pro/}).click();
    if(mobile)await geometry(page,null);
    await expect(picker.getByRole('button',{name:/^モデル/})).toContainText('Gemini 2.5 Pro');
    await picker.getByRole('button',{name:'詳細設定から戻る'}).click();
    await page.keyboard.press('Escape');
    await expect(effort).toHaveCount(0);
    await map.getByRole('button',{name:'地図を閉じる'}).click();
    await expect(map).toHaveCount(0);
    await expect(model).toHaveValue('モデル選択中も保持する下書き');
    await expect.poll(()=>page.locator('.chat-view').evaluate(el=>parseFloat((el as HTMLElement).style.getPropertyValue('--chat-composer-height')))).toBeGreaterThan(0);

  }finally{await app.cleanup();}
});
