import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function swipe(target: Locator, from: [number, number], to: [number, number], options: {cancel?: boolean; pinch?: boolean; actual?: boolean; completionClick?: boolean} = {}) {
  return target.evaluate((element, {from, to, options}) => {
    const target=options.actual?document.elementFromPoint(...from):element;
    if(!target||!element.contains(target))throw Error('Swipe start does not hit the expected surface');
    const touch = (identifier: number, x: number, y: number) => ({identifier, target, clientX: x, clientY: y});
    const emit = (type: string, touches: ReturnType<typeof touch>[], changedTouches: ReturnType<typeof touch>[]) => {
      const event = new Event(type, {bubbles: true, cancelable: true});
      Object.defineProperties(event, {touches: {value: touches}, changedTouches: {value: changedTouches}});
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const start = touch(1, ...from), middle = touch(1,(from[0]+to[0])/2,(from[1]+to[1])/2), end = touch(1,...to);
    emit('touchstart',[start],[start]);
    if (options.pinch) emit('touchstart',[start,touch(2,start.clientX+30,start.clientY)],[touch(2,start.clientX+30,start.clientY)]);
    emit('touchmove',[middle],[middle]);
    if (options.cancel) emit('touchcancel',[],[middle]);
    const owned=emit('touchend',[],[end]);
    if(options.completionClick){
      const click=new MouseEvent('click',{bubbles:true,cancelable:true,detail:1});
      target.dispatchEvent(click);
      if(!click.defaultPrevented)throw Error('A completed drag must suppress the original tap');
    }
    return owned;
  }, {from,to,options});
}

async function dragTrace(target:Locator,from:number,steps:number[],hold:number,cancel=false){
  return target.evaluate(async(element,{from,steps,hold,cancel})=>{
    const drawer=document.querySelector<HTMLElement>('.sidebar')!,backdrop=document.querySelector<HTMLElement>('.sidebar-backdrop')!;
    const sample=()=>{
      const style=getComputedStyle(drawer),m=new DOMMatrixReadOnly(style.transform==='none'?undefined:style.transform);
      return {x:m.m41,opacity:Number(getComputedStyle(backdrop).opacity),phase:drawer.dataset.sidebarSwipe??null,open:drawer.classList.contains('open')};
    };
    const emit=(type:string,x:number)=>{
      const touch={identifier:1,target:element,clientX:x,clientY:160};
      const event=new Event(type,{bubbles:true,cancelable:true});
      Object.defineProperties(event,{touches:{value:type==='touchend'||type==='touchcancel'?[]:[touch]},changedTouches:{value:[touch]}});
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const initial=sample(),width=drawer.getBoundingClientRect().width;
    emit('touchstart',from);
    const drag=[] as Array<ReturnType<typeof sample>&{finger:number;owned:boolean}>;
    for(const finger of steps){
      const owned=emit('touchmove',finger);
      drag.push({...sample(),finger,owned});
      await new Promise(resolve=>setTimeout(resolve,30));
    }
    await new Promise(resolve=>setTimeout(resolve,hold));
    emit(cancel?'touchcancel':'touchend',steps.at(-1)!);
    const settled=[sample()];
    // Observe the real positions while committing, including several frames
    // after releasing gesture ownership, so a phantom second transition fails.
    let terminal=0;
    for(let i=0;i<80&&terminal<4;i++){
      await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
      const next=sample();settled.push(next);terminal=next.phase?0:terminal+1;
    }
    return {initial,width,drag,settled};
  },{from,steps,hold,cancel});
}

function expectTrace(trace:Awaited<ReturnType<typeof dragTrace>>,from:number,targetOpen:boolean){
  for(const point of trace.drag){
    expect(point.owned).toBe(true);
    expect(point.phase).toBe('dragging');
    expect(point.open).toBe(trace.initial.open);
    expect(point.x).toBeCloseTo(Math.max(-trace.width*1.02,Math.min(0,trace.initial.x+point.finger-from)),0);
    expect(point.opacity).toBeCloseTo((point.x+trace.width*1.02)/(trace.width*1.02),2);
  }
  const end=targetOpen?0:-trace.width*1.02;
  const first=trace.drag.at(-1)!.x,direction=end>=first?1:-1;
  let previous=first;
  for(const p of trace.settled){
    expect((p.x-previous)*direction).toBeGreaterThanOrEqual(-1);
    previous=p.x;
  }
  const final=trace.settled.at(-1)!;
  expect(final.phase).toBeNull();expect(final.open).toBe(targetOpen);
  expect(final.x).toBeCloseTo(end,0);expect(final.opacity).toBe(targetOpen?1:0);
}

test('mobile history swipe opens and closes without stealing other gestures', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const server = await createTestServer({ installDocRuntime:'off' });
  try {
    const username='sidebar_swipe';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Swipe history'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id,now=Date.now();
    server.ctx.db.createMessage({
      id:'swipe-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:'Swipe transcript\n\n<col><text>Static answer content</text><html-view html="&lt;label&gt;&lt;input type=&quot;checkbox&quot; aria-label=&quot;Local checkbox&quot;&gt;Local checkbox&lt;/label&gt;&lt;input type=&quot;text&quot; readonly aria-label=&quot;Readonly text&quot; value=&quot;locked&quot;&gt;&lt;textarea readonly aria-label=&quot;Readonly textarea&quot;&gt;locked&lt;/textarea&gt;&lt;input type=&quot;date&quot; aria-label=&quot;Local date&quot;&gt;&lt;input type=&quot;time&quot; aria-label=&quot;Local time&quot;&gt;"/><define name="$n" value="3"/><slider :value="$n" min="0" max="10" step="1" label="Level"/></col>\n\n```text\n'+ 'long horizontal code '.repeat(30)+'\n```',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now,
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const scroll=page.locator('.messages-scroll'), drawer=page.locator('.sidebar');
    await expect(page.getByText('Swipe transcript',{exact:true})).toBeVisible();
    if(testInfo.project.name==='pc-chromium'){
      expect(await swipe(scroll,[40,160],[160,160])).toBe(false);
      await expect(drawer).not.toHaveClass(/\bopen\b/);
      return;
    }
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    const draft=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await draft.fill('Pending swipe draft');
    expect(await swipe(scroll,[42,160],[160,160])).toBe(false); // keyboard/input focus
    await draft.evaluate(el=>el.blur());
    expect(await swipe(scroll,[8,160],[150,160])).toBe(false); // OS edge
    expect(await swipe(scroll,[42,160],[80,300])).toBe(false); // vertical pan
    expect(await swipe(scroll,[42,160],[160,160],{cancel:true})).toBe(false);
    expect(await swipe(scroll,[42,160],[160,160],{pinch:true})).toBe(false);
    const slider=page.locator('[data-native-openui] [role=slider]');
    await expect(slider).toBeVisible();
    expect(await swipe(slider,[42,160],[160,160])).toBe(false);
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await expect(drawer).not.toHaveAttribute('data-sidebar-swipe',/./);
    // Horizontal ownership follows the actual touched element rather than
    // the old 96px edge strip or an entire rich answer wrapper.
    const plain=page.getByText('Swipe transcript',{exact:true});
    const staticAnswer=page.getByText('Static answer content',{exact:true});
    await expect(staticAnswer).toBeVisible();
    const code=page.locator('.code-pre').first();
    await expect(code).toBeVisible();
    expect(await code.evaluate(el=>el.scrollWidth>el.clientWidth+1)).toBe(true);
    expect(await swipe(code,[150,250],[280,250])).toBe(false);
    await plain.evaluate(el=>{
      const range=document.createRange();range.selectNodeContents(el);
      const selection=getSelection()!;selection.removeAllRanges();selection.addRange(range);
    });
    expect(await swipe(scroll,[150,160],[280,160])).toBe(false);
    await page.evaluate(()=>getSelection()?.removeAllRanges());
    const settled=async(open:boolean)=>{
      if(open)await expect(drawer).toHaveClass(/\bopen\b/);
      else await expect(drawer).not.toHaveClass(/\bopen\b/);
      await expect(drawer).not.toHaveAttribute('data-sidebar-swipe',/./);
      if(!open)await expect(page.locator('.sidebar-backdrop')).toBeHidden();
    };
    const openingY=async()=>{
      const r=await plain.boundingBox();
      if(!r)throw Error('No ordinary chat content');
      return Math.round(r.y+r.height/2);
    };
    const openFrom=async(x:number,end:number)=>{
      const y=await openingY();
      expect(await swipe(scroll,[x,y],[end,y],{actual:true})).toBe(true);await settled(true);
    };
    const closeFrom=async(x:number,end:number,backdrop=false)=>{
      const surface=backdrop?page.locator('.sidebar-backdrop'):drawer;
      const bounds=await drawer.boundingBox();
      if(!bounds)throw Error('No drawer');
      const y=Math.round(bounds.y+bounds.height*.65);
      expect(await swipe(surface,[x,y],[end,y],{actual:true})).toBe(true);await settled(false);
    };
    // Static text inside a rich answer is swipeable; the real range control
    // above and a genuinely horizontally scrollable code block are not.
    const staticBounds=(await staticAnswer.boundingBox())!;
    const staticX=Math.round(staticBounds.x+Math.min(staticBounds.width/2,90));
    const staticY=Math.round(staticBounds.y+staticBounds.height/2);
    expect(await swipe(staticAnswer,[staticX,staticY],[staticX+120,staticY],{actual:true})).toBe(true);
    await settled(true);await closeFrom(230,90);
    // A native checkbox may retain focus after a tap without opening a
    // keyboard; this must not disable a later swipe in ordinary content.
    for(const name of ['Local checkbox','Readonly text','Readonly textarea','Local date','Local time']){
      const field=page.getByLabel(name,{exact:true});
      await expect(field).toBeVisible();
      await field.focus();
      await expect(field).toBeFocused();
      await openFrom(150,280);
      await closeFrom(230,90);
    }
    for(const width of [320,390,430]){
      await page.setViewportSize({width,height:844});
      await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
      const y=await openingY();
      expect(await swipe(scroll,[8,y],[130,y],{actual:true})).toBe(false);
      expect(await swipe(scroll,[width-8,y],[width+70,y],{actual:true})).toBe(false);
      expect(await swipe(scroll,[Math.round(width*.5),y],[Math.round(width*.52),y+125],{actual:true})).toBe(false);
      expect(await swipe(scroll,[Math.round(width*.5),y],[width-3,y],{pinch:true,actual:true})).toBe(false);
      for(const fraction of [.33,.50,.68]){
        const x=Math.round(width*fraction);
        await openFrom(x,width-3);
        const drawerWidth=(await drawer.boundingBox())!.width;
        if(fraction===.50)await closeFrom(Math.round((drawerWidth+width-24)/2),Math.round(width*.43),true);
        else await closeFrom(Math.round(drawerWidth*.78),Math.round(drawerWidth*.25));
      }
    }
    await page.setViewportSize({width:390,height:844});
    const centerY=await openingY();
    const composer=page.locator('.composer-box');
    expect(await swipe(composer,[150,700],[280,700])).toBe(false);
    await page.getByRole('button',{name:'追加',exact:true}).click();
    await expect(page.locator('#composer-add-menu')).toBeVisible();
    expect(await swipe(scroll,[150,centerY],[280,centerY],{actual:true})).toBe(false);
    await settled(false);
    await page.mouse.click(150,centerY);
    await expect(page.locator('#composer-add-menu')).toBeHidden();
    // A tap-only response action has no horizontal input of its own. Starting
    // there must open history without activating the action on the end click.
    const copy=page.getByRole('button',{name:'回答をコピー',exact:true});
    await copy.scrollIntoViewIfNeeded();
    const action=(await copy.boundingBox())!;
    const actionX=Math.round(action.x+action.width/2),actionY=Math.round(action.y+action.height/2);
    expect(await swipe(copy,[actionX,actionY],[actionX+130,actionY],{actual:true,completionClick:true})).toBe(true);
    await settled(true);await closeFrom(230,90);
    // Slow intentional drag (>650ms) follows each touch and can reverse
    // direction before committing. A short held drag and cancellation return.
    expectTrace(await dragTrace(scroll,42,[62,100,165,120,210,290],750),42,true);
    await expect(drawer).toHaveClass(/\bopen\b/);
    const row=drawer.getByRole('button',{name:'Swipe history',exact:true});
    await expect(row).toBeVisible();
    await row.press('Shift+F10');
    const popup=page.getByRole('dialog',{name:'「Swipe history」の操作'});
    await expect(popup).toBeVisible();
    expect(await swipe(row,[180,160],[50,160])).toBe(false);
    await expect(drawer).toHaveClass(/\bopen\b/);
    await page.keyboard.press('Escape');
    await expect(popup).toHaveCount(0);
    expect(await swipe(row,[180,160],[150,300])).toBe(false);
    await expect(drawer).toHaveClass(/\bopen\b/);
    expectTrace(await dragTrace(row,230,[204,185,180],250),230,true);
    expectTrace(await dragTrace(row,230,[200,170,130],100,true),230,true);
    expectTrace(await dragTrace(row,260,[230,190,120,40],750),260,false);
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await expect(page).toHaveURL(new RegExp('chatId='+chatId));
    await expect(draft).toHaveValue('Pending swipe draft');
    await page.getByRole('button',{name:'メニューを開く'}).click();
    await row.click();
    await expect(drawer).not.toHaveClass(/\bopen\b/);
    await expect(page).toHaveURL(new RegExp('chatId='+chatId));
    await expect(draft).toHaveValue('Pending swipe draft');
  } finally { await server.cleanup(); }
});
