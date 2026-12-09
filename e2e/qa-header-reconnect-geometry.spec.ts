import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('reconnecting with a known quota does not obscure existing iPhone header actions',async ({page},info)=>{
 test.skip(info.project.name!=='iphone-webkit','Geometry targets iPhone touch browser.');
 const app=await createTestServer({installDocRuntime:'off'});
 try {
  const account=await registerAndSeedAgy(app,'header_geo','ux-header@example.test');
  await page.route(/\/api\/quota(?:\/refresh)?$/,r=>r.fulfill({json:{quota:{
   userId:account.userId,status:'ok',fetchedAt:Date.now(),buckets:[
    {model:'gemini-2.5-pro',windowLabel:'5時間',remainingPercent:72,usedPercent:28,remainingLabel:'72%',
     resetAt:new Date(Date.now()+60000).toISOString(),status:'ok'},
   ],rawSummary:null,errorMessage:null,
  }}}));
  let allowReconnect = false;
  await page.routeWebSocket(url=>url.pathname==='/api/ws',ws=>{
   if (allowReconnect) ws.connectToServer();
   else void ws.close({code:1001,reason:'offline test'});
  });
  await page.goto(app.baseUrl);
  await page.getByLabel('ユーザー名').fill('header_geo');
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button',{name:'ログイン',exact:true}).click();
  const header=page.locator('.header-bar');
  const quota=header.getByTitle('アカウント別の利用枠を確認');
  await expect(header.locator('.sync-badge')).toBeVisible();
  await quota.tap();
  const popover=page.getByRole('dialog',{name:'利用枠とアカウント状態'});
  await expect(popover).toContainText('72%');
  await page.keyboard.press('Escape');
  await expect(quota).toContainText('72%');
  for (const width of [320,375,390,430]) {
   await page.setViewportSize({width,height:812});
   const z=await header.evaluate(root=>{
    const geom=(selector:string)=>root.querySelector(selector)!.getBoundingClientRect();
    const l=geom('.header-left'),q=geom('.quota-anchor'),s=geom('.sync-badge');
    const buttons = ['.quota-anchor > button', '.header-chat-tools-trigger'].map(selector => root.querySelector(selector)!);
    const c=buttons[1].getBoundingClientRect();
    const transcript=root.parentElement!.querySelector('.messages-scroll')!.getBoundingClientRect();
    const hit = buttons.map(button => {
      const area=button.getBoundingClientRect();
      return button.contains(root.ownerDocument.elementFromPoint(area.x + area.width/2, area.y + area.height/2));
    });
    return {opLeft:q.left-l.right,opRight:c.left-q.right,mini:root.querySelector('.pill-mini-bar') !== null,hit,
     statusHits:[s.left-l.right,q.left-s.right], statusHeight:s.height,
     statusInsideRow:s.top>=Math.min(l.top,q.top)-1 && s.bottom<=Math.max(l.bottom,q.bottom)+1,
     statusBottom:s.bottom,headerBottom:root.getBoundingClientRect().bottom,transcriptTop:transcript.top};
   });
   expect(z.opLeft).toBeGreaterThanOrEqual(0);
   expect(z.opRight).toBeGreaterThanOrEqual(0);
   expect(z.mini).toBe(false);
   expect(z.hit).toEqual([true,true]);
   expect(z.statusHeight).toBeGreaterThan(0);
   expect(z.statusInsideRow).toBe(true);
   expect(z.statusHits[0]).toBeGreaterThanOrEqual(0);
   expect(z.statusHits[1]).toBeGreaterThanOrEqual(0);
   expect(z.statusBottom).toBeLessThanOrEqual(z.headerBottom + 1);
   expect(z.statusBottom).toBeLessThanOrEqual(z.transcriptTop + 1);
  }
  await page.setViewportSize({width:375,height:812});
  await header.screenshot({path:info.outputPath('header-quota-reconnect.png'),scale:'css'});
  const offlineHeight = (await header.boundingBox())!.height;
  const quotaY = (await quota.boundingBox())!.y;
  allowReconnect = true;
  await expect(header.locator('.sync-badge')).toHaveCount(0,{timeout:30_000});
  expect((await header.boundingBox())!.height).toBeCloseTo(offlineHeight,0);
  expect((await quota.boundingBox())!.y).toBeCloseTo(quotaY,0);
  await expect(quota).toContainText('72%');
  const nav=header.getByRole('button',{name:'メニューを開く'});
  await nav.tap();
  await expect(page.getByRole('button',{name:'履歴を検索',exact:true})).toBeVisible();
 } finally { await app.cleanup(); }
});
