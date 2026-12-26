import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

for(const theme of ['light','dark'] as const){
  test(`observed ChatGPT host and card surface colors stay distinct (${theme})`,async({page},testInfo)=>{
    const app=await createTestServer({installDocRuntime:'off'});
    try{
      const username='chat_surface_actor',{client,userId}=await registerAndSeedAgy(app,username);
      await client.request('PATCH','/api/preferences',{theme});
      const chat=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Host palette'});
      const chatId=chat.data.chat.id,now=Date.now();
      const {artifact}=await app.ctx.artifactService.createArtifact({userId,chatId,scopeKind:'chat',relPath:'palette.txt',content:Buffer.from('This document content remains unchanged.'),actorKind:'ai'});
      const content=[
        '<card variant="soft"><text>既定の面</text></card>',
        '<card variant="soft" options=\'{"background":"#445566"}\'><text>指定色の面</text></card>',
        '<card variant="soft" options=\'{"background":"surface-secondary"}\'><text>指定トークンの面</text></card>',
        '<card variant="outline"><text>枠ありの面</text></card>',
        '<card variant="soft" options=\'{"theme":"light"}\'><text>明示ライトの面</text></card>',
        '<card variant="soft" options=\'{"theme":"dark"}\'><text>明示ダークの面</text></card>',
        '<text>前 <code>code</code> 後</text>',
        '[palette.txt](palette.txt)',
      ].join('\n\n');
      app.ctx.db.createMessage({id:'host-palette-answer',chatId,userId,clientMessageId:null,role:'assistant',contentText:content,thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[artifact.id],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
      await page.goto(app.baseUrl+'/?chatId='+chatId);
      await page.getByLabel('ユーザー名').fill(username);await page.getByLabel('パスワード').fill('password123');await page.getByRole('button',{name:'ログイン',exact:true}).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
      const answer=page.locator('.assistant-markdown'),card=(name:string)=>answer.locator('[data-oi-card]').filter({hasText:name});
      const normal=card('既定の面');await expect(normal).toHaveCSS('border-width','0px');
      await expect(normal).toHaveCSS('background-color',theme==='dark'?'rgb(33, 33, 33)':'rgb(238, 238, 238)');
      const canvas=theme==='dark'?'rgb(0, 0, 0)':'rgb(255, 255, 255)';
      await expect(page.locator('body')).toHaveCSS('background-color',canvas);
      await expect(page.locator('.main-pane')).toHaveCSS('background-color',canvas);
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content',theme==='dark'?/^#(?:000|000000)$/:/^#(?:fff|ffffff)$/);
      const colors=await normal.evaluate(el=>({card:getComputedStyle(el).backgroundColor,canvas:getComputedStyle(el.closest('.main-pane')!).backgroundColor}));
      expect(colors.card).not.toBe(colors.canvas);
      await expect(card('指定色の面')).toHaveCSS('background-color','rgb(68, 85, 102)');
      await expect(card('指定トークンの面')).toHaveCSS('background-color',theme==='dark'?'rgb(36, 36, 36)':'rgb(242, 242, 242)');
      await expect(card('枠ありの面')).toHaveCSS('border-width','1px');
      await expect(card('枠ありの面')).toHaveCSS('background-color',theme==='dark'?'rgb(27, 27, 27)':'rgb(255, 255, 255)');
      await expect(card('明示ライトの面')).toHaveCSS('background-color','rgb(238, 238, 238)');
      await expect(card('明示ダークの面')).toHaveCSS('background-color','rgb(33, 33, 33)');
      await expect(card('明示ダークの面')).toHaveCSS('border-width','0px');
      await expect(page.locator('.composer-dock .composer-box')).toHaveCSS('background-color',theme==='dark'?'rgb(33, 33, 33)':'rgb(255, 255, 255)');
      // SDK palette remains the pinned SDK palette, not a rewritten version.
      await expect.poll(()=>page.locator('html').evaluate(el=>getComputedStyle(el).getPropertyValue('--color-surface').trim())).toBe(theme==='dark'?'#212121':'#fff');
      await page.screenshot({path:testInfo.outputPath('chat-'+theme+'.png')});
      const sidebar=page.locator('#main-sidebar');
      if(!await sidebar.isVisible())await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
      await expect(sidebar).toBeVisible();
      if(theme==='dark')await expect(sidebar).toHaveCSS('background-color','rgb(0, 0, 0)');
      await page.screenshot({path:testInfo.outputPath('sidebar-'+theme+'.png')});
      await page.getByRole('button',{name:'設定を開く',exact:true}).click();
      const settings=page.getByRole('dialog',{name:'設定',exact:true});
      await expect(settings).toBeVisible();await expect(settings).not.toHaveAttribute('data-viewer-motion','settling');
      const mobile=await page.locator('html').getAttribute('data-layout-mode')==='mobile';
      // The mobile index retains the original secondary surface; the desktop
      // settings surface retains the original tertiary surface.
      await expect(settings.locator('.settings-shell')).toHaveCSS('background-color',theme==='dark'?(mobile?'rgb(24, 24, 24)':'rgb(19, 19, 19)'):(mobile?'rgb(249, 249, 249)':'rgb(243, 243, 243)'));
      await page.screenshot({path:testInfo.outputPath('settings-'+theme+'.png')});
      await settings.getByRole('button',{name:'閉じる',exact:true}).click();await expect(settings).toHaveCount(0);
      if(mobile&&await sidebar.isVisible()){
        await page.locator('.sidebar-backdrop').click({position:{x:370,y:400}});
        await expect(sidebar).not.toHaveClass(/\bopen\b/);
      }
      // Document viewport, content and the viewer's dedicated opaque
      // composer are independent of the normal chat editor palette.
      await answer.locator('.workspace-file-link').filter({hasText:'palette.txt'}).click();
      const viewer=page.getByRole('dialog',{name:'palette.txt',exact:true});
      await expect(viewer).toBeVisible();await expect(viewer).not.toHaveAttribute('data-viewer-motion','settling');
      await expect(viewer.getByText('This document content remains unchanged.',{exact:true})).toBeVisible();
      const form=viewer.locator('.request-dock .composer-box');await expect(form).toHaveCSS('background-color',theme==='dark'?'rgb(57, 57, 57)':'rgb(243, 243, 243)');
      await page.screenshot({path:testInfo.outputPath('viewer-'+theme+'.png')});
      await viewer.getByRole('button',{name:'閉じる',exact:true}).click();await expect(viewer).toHaveCount(0);
      await expect(normal).toBeVisible();
    }finally{await app.cleanup();}
  });
}
