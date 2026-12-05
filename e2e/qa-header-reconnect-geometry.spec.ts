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
  await page.routeWebSocket(url=>url.pathname==='/api/ws',ws=>ws.close({code:1001,reason:'offline test'}));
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
  for (const width of [375,390,430]) {
   await page.setViewportSize({width,height:812});
   const z=await header.evaluate(root=>{
    const geom=(selector:string)=>{const b=root.querySelector(selector)!.getBoundingClientRect();return {left:b.left,right:b.right};};
    const l=geom('.header-left'),r=geom('.header-right'),c=geom('.header-center'),q=geom('.quota-anchor');
    const mini=getComputedStyle(root.querySelector('.pill-mini-bar')!).display;
    return {opLeft:c.left-l.right,opRight:r.left-q.right,mini};
   });
   expect(z.opLeft).toBeGreaterThanOrEqual(0);
   expect(z.opRight).toBeGreaterThanOrEqual(0);
   expect(z.mini).toBe('none');
  }
  await page.setViewportSize({width:375,height:812});
  await header.screenshot({path:info.outputPath('header-quota-reconnect.png'),scale:'css'});
  const nav=header.getByRole('button',{name:'メニューを開く'});
  await nav.tap();
  await expect(page.getByRole('button',{name:'履歴を検索',exact:true})).toBeVisible();
 } finally { await app.cleanup(); }
});
