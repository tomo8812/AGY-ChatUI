import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

test('mobile OpenUI: Swift flow owns gaps and button width, including in forms and centered Col',async({page},info)=>{
  test.skip(!info.project.use.isMobile,'Mobile composition only');
  const server=await createTestServer({installDocRuntime:'off',...(process.env.AGY_QA_DIST ? {webDistDir:process.env.AGY_QA_DIST} : {})});
  try {
    const u=await registerAndSeedAgy(server,'flowtest');
    const {chat}=(await u.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Flow'})).data;
    const source = [
      '<col><title>A</title><caption>B</caption><title>C</title><quote>D</quote><text>E</text><text>F</text>',
      '<col><quote>G</quote><text>H</text></col><card><quote>I</quote><text>J</text></card>',
      '<col gap="3"><title>K</title><caption>L</caption></col>',
      '<col gap="2" align="center"><button>短い</button><button block="true">全幅</button></col>',
      '<define name="$name" value="&quot;青木&quot;" />',
      '<form><input :value="$name" label="参加名" /><button>確認する</button></form></col>',
    ].join('\n');
    server.ctx.db.createMessage({id:'flow',userId:u.userId,chatId:chat.id,role:'assistant',status:'completed',contentText:source});
    await page.goto(server.baseUrl+'/?chatId='+chat.id);
    await page.getByLabel('ユーザー名').fill('flowtest');await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const h=page.locator('[data-native-openui] .agy-openui-surface');
    await expect(h.getByRole('button',{name:'確認する'})).toBeVisible({timeout:30000});
    const measure=await h.evaluate(el=>{
      const rect=(x:Element)=>x.getBoundingClientRect();
      const find=(s:string)=>Array.from(el.querySelectorAll('[data-pwa-view], [data-d-component="blockquote"]')).find(x=>x.textContent===s)!;
      const gap=(a:string,b:string)=>Math.round(100*(rect(find(b)).top-rect(find(a)).bottom))/100;
      const button=(s:string)=>{const b=Array.from(el.querySelectorAll('button')).find(x=>x.textContent===s)!,c=b.parentElement!,cs=getComputedStyle(c),p=rect(c),r=rect(b);
        return {left:r.left-p.left-parseFloat(cs.paddingLeft),width:r.width,parentWidth:p.width-parseFloat(cs.paddingLeft)-parseFloat(cs.paddingRight)};};
      return {gaps:[['A','B'],['B','C'],['C','D'],['D','E'],['E','F'],['G','H'],['I','J'],['K','L']].map(([a,b])=>gap(a,b)),
        leading:button('短い'),full:button('全幅'),form:button('確認する')};
    });
    console.log('Swift flow:',JSON.stringify(measure));
    expect.soft(measure.gaps).toEqual([16,0,16,12,0,12,12,12]);
    expect.soft(measure.leading.width).toBeLessThan(measure.leading.parentWidth-1);
    expect.soft(measure.leading.left).toBeCloseTo((measure.leading.parentWidth-measure.leading.width)/2,0);
    expect.soft(measure.full.width).toBeCloseTo(measure.full.parentWidth,0);
    expect.soft(measure.form.left).toBeCloseTo(0,0);
    expect.soft(measure.form.width).toBeCloseTo(measure.form.parentWidth,0);
    expect(server.ctx.db.getMessage(u.userId,'flow')?.contentText).toBe(source);
  }finally{await server.cleanup();}
});
