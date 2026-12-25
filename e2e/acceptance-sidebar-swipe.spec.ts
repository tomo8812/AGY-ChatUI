import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

async function swipe(target: Locator, from: [number, number], to: [number, number], options: {cancel?: boolean; pinch?: boolean} = {}) {
  return target.evaluate((element, {from, to, options}) => {
    const touch = (identifier: number, x: number, y: number) => ({identifier, target: element, clientX: x, clientY: y});
    const emit = (type: string, touches: ReturnType<typeof touch>[], changedTouches: ReturnType<typeof touch>[]) => {
      const event = new Event(type, {bubbles: true, cancelable: true});
      Object.defineProperties(event, {touches: {value: touches}, changedTouches: {value: changedTouches}});
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const start = touch(1, ...from), middle = touch(1,(from[0]+to[0])/2,(from[1]+to[1])/2), end = touch(1,...to);
    emit('touchstart',[start],[start]);
    if (options.pinch) emit('touchstart',[start,touch(2,start.clientX+30,start.clientY)],[touch(2,start.clientX+30,start.clientY)]);
    emit('touchmove',[middle],[middle]);
    if (options.cancel) emit('touchcancel',[],[middle]);
    return emit('touchend',[],[end]);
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
  const server = await createTestServer({ installDocRuntime:'off' });
  try {
    const username='sidebar_swipe';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Swipe history'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id,now=Date.now();
    server.ctx.db.createMessage({
      id:'swipe-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:'Swipe transcript\n\n<col><define name="$n" value="3"/><slider :value="$n" min="0" max="10" step="1" label="Level"/></col>',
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
