import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const source = [
  '<col><title size="lg">形のフラッシュカード</title><caption>図形の練習  /  全1問</caption>',
  '<flashcard hint="タップで答えを表示"><slot name="front"><title size="md">三つの辺を持つ形は？</title></slot>',
  '<slot name="back"><svg viewBox="0 0 120 100" label="三角形" width="120"><polygon points="60,10 110,90 10,90" fill="chart1" /></svg>',
  '<text size="md" weight="semibold">三角形</text></slot></flashcard></col>',
].join('\n');

const textBounds=(l:Locator)=>l.evaluate(el=>{
  const range=document.createRange();range.selectNodeContents(el);
  const r=range.getBoundingClientRect();return {top:r.top,bottom:r.bottom,font:getComputedStyle(el).fontSize};
});

test('mobile OpenUI: title and caption do not overlap; only the facing flashcard side paints',async({page},info)=>{
  test.skip(!info.project.use.isMobile,'Desktop continues to use the upstream React renderer.');
  const server=await createTestServer({installDocRuntime:'off',...(process.env.AGY_QA_DIST ? {webDistDir:process.env.AGY_QA_DIST} : {})});
  try {
    const u=await registerAndSeedAgy(server,'fliptest');
    const {chat}=(await u.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'図形の練習'})).data;
    const text = source;
    server.ctx.db.createMessage({id:'shapes',userId:u.userId,chatId:chat.id,role:'assistant',status:'completed',contentText:text});
    await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
    await page.goto(server.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill('fliptest');await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const host=page.locator('[data-native-openui] .agy-openui-surface');
    const title=host.getByRole('heading',{name:'形のフラッシュカード'});
    await expect(title).toBeVisible({timeout:30000});
    const caption=host.getByText('図形の練習 / 全1問');
    const card=host.locator('[data-pwa-view=Flashcard]'), sides=card.locator('.agy-oiu-card-face');
    await expect(sides).toHaveCount(2);await card.scrollIntoViewIfNeeded();await page.evaluate(()=>document.fonts.ready);
    let height:number|undefined;
    for(const colorScheme of ['light','dark'] as const) {
      await page.emulateMedia({colorScheme,reducedMotion:'reduce'});
      await expect(host).toHaveAttribute('data-openui-mode',colorScheme);
      const t=await textBounds(title),c=await textBounds(caption);
      console.log(colorScheme,'titleBottom',t.bottom,'captionTop',c.top,'ink gap',c.top-t.bottom,'title font',t.font);
      expect.soft(c.top-t.bottom,'No title ink may intersect the caption').toBeGreaterThanOrEqual(0);
      const paint=await sides.evaluateAll(els=>els.map(el=>{
        const c=getComputedStyle(el);return {background:c.backgroundColor,stroke:c.borderTopStyle,width:c.borderTopWidth,color:c.borderTopColor};
      }));
      console.log(colorScheme,'face paint',JSON.stringify(paint));
      for(const p of paint){
        expect.soft(p.stroke,'A Flashcard face has a visible Swift shape stroke').toBe('solid');
        expect.soft(p.width).toBe('1px');
        expect.soft(p.background).not.toBe('rgba(0, 0, 0, 0)');
      }
      expect.soft(paint[0].background,'Canvas and reverse surface are distinct').not.toBe(paint[1].background);
      for(const back of [false,true]) {
        if(back!==((await card.getAttribute('aria-pressed'))==='true')) await card.press('Enter');
        const active=sides.nth(back?1:0),inactive=sides.nth(back?0:1);
        await expect(active).toHaveAttribute('aria-hidden','false');await expect(inactive).toHaveAttribute('aria-hidden','true');
        await expect(card).toHaveAccessibleName(back?'三角形':'三つの辺を持つ形は？ タップで答えを表示');
        const b=await card.boundingBox();expect(b?.height).toBeGreaterThanOrEqual(168);
        if(height!==undefined)expect(b!.height).toBeCloseTo(height,0);else height=b!.height;
        // Actual pixels must already match a capture with the away face removed
        // from paint. aria-hidden/inert by themselves cannot establish this.
        const label=colorScheme+'-'+(back?'back':'front');
        const painted=await card.screenshot({path:info.outputPath(label+'-card.png')});
        await page.screenshot({path:info.outputPath(label+'-page.png')});
        await inactive.evaluate(el=>{(el as HTMLElement).style.setProperty('opacity','0','important');});
        let solo:Buffer;
        try {solo=await card.screenshot();} finally {await inactive.evaluate(el=>(el as HTMLElement).style.removeProperty('opacity'));}
        await info.attach(label,{body:painted,contentType:'image/png'});
        expect.soft(painted.equals(solo!),label+': inactive face contributed pixels').toBe(true);
      }
    }
    await page.emulateMedia({reducedMotion:'no-preference'});
    await card.press('Enter'); // turn from back towards front
    const samples=await card.evaluate(el=>new Promise<{a:number,b:number,angleCos:number}[]>(resolve=>{
      const faces=el.querySelectorAll('.agy-oiu-card-face'),samples:{a:number,b:number,angleCos:number}[]=[],start=performance.now();
      function sample(){
        const f=getComputedStyle(faces[0]),b=getComputedStyle(faces[1]);
        samples.push({a:Number(f.opacity),b:Number(b.opacity),angleCos:new DOMMatrixReadOnly(f.transform==='none'?undefined:f.transform).m11});
        if(performance.now()-start<550)requestAnimationFrame(sample);else resolve(samples);
      } requestAnimationFrame(sample);
    }));
    expect.soft(samples.every(x=>x.a===0||x.b===0),'A turn must not paint both sides in one frame').toBe(true);
    expect.soft(samples.some(x=>Math.abs(x.angleCos)<.98),'The card should actually turn with motion enabled').toBe(true);
    expect.soft(samples.at(-1)).toMatchObject({a:1,b:0});
    expect(server.ctx.db.getMessage(u.userId,'shapes')?.contentText).toBe(text);
  } finally {await server.cleanup();}
});
