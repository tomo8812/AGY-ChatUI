import {expect,test} from '@playwright/test';
import {createTestServer, registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

test('V1 sliders paint the one actual range and preserve off-grid, exact and locked values',async({page},testInfo)=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const username='v1_native_slider',{client,userId}=await registerAndSeedAgy(server,username);
    const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Slider actor'});
    const chatId=chat.data.chat.id,now=Date.now();
    server.ctx.db.createMessage({id:'v1_slider_actor',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'<ui state={{"volume":53,"exact":3,"locked":2}}>\n<ui:slider bind="volume" label="音量" min={0} max={100} step={10} unit="%" />\n<ui:slider bind="exact" label="正確" min={1} max={5} step={1} exactInput={true} />\n<ui:slider bind="locked" label="固定" min={2} max={2} step={1} />\n</ui>',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const surface=page.locator('.rich-slider');
    await expect(surface).toHaveCount(3);
    const volume=surface.nth(0).getByRole('slider',{name:'音量'});
    await expect(volume).toHaveValue('50');
    await expect(volume).toHaveAttribute('aria-valuetext','50%');
    await expect(volume).toHaveAttribute('aria-describedby',/.+/);
    await expect(surface.nth(0).locator('output')).toContainText('53');
    await expect(surface.locator('.rich-range-rail,.rich-range-fill')).toHaveCount(0);
    expect(await volume.evaluate(el=>getComputedStyle(el).backgroundImage)).toContain('linear-gradient');
    await volume.focus();await volume.press('ArrowRight');
    await expect(volume).toHaveValue('60');
    await expect(surface.nth(0).locator('output')).toContainText('60');
    const exact=surface.nth(1).getByRole('textbox');
    await exact.fill('4');await exact.blur();
    await expect(surface.nth(1).getByRole('slider')).toHaveValue('4');
    const locked=surface.nth(2).getByRole('slider');
    await expect(locked).toBeDisabled();await expect(locked).toHaveValue('2');
    await expect(locked).toHaveAttribute('max','2');
    if(testInfo.project.name==='iphone-webkit')await volume.tap({position:{x:8,y:20}});
    else await volume.click({position:{x:8,y:18}});
    await expect(volume).toHaveValue('0');
  }finally{await server.cleanup()}
});
