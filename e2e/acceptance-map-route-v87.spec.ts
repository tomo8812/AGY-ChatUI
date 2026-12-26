import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

// Drive the production chat renderer. Network requests are mocked and no location
// or map coordinates leave the test process.
test('visible completed route maps fetch actual paths automatically for each travel mode', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'map_route_v87';
    const { client, userId } = await registerAndSeedAgy(server, username);
    const created = await client.request<{chat:{id:string}}>('POST', '/api/chats', {title:'Map route'});
    expect(created.status).toBe(201);
    const chatId=created.data.chat.id, now=Date.now();
    server.ctx.db.createMessage({id:'map-route-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'<map route="true"><map-marker label="北の入口" lat="35.71" lng="139.77"/><map-marker label="南の広場" lat="35.70" lng="139.76"/></map>',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    // Force the product's documented offline renderer, not just tile failure.
    await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(type: string, ...args: unknown[]) {
        if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
        return (original as Function).call(this, type, ...args);
      } as typeof HTMLCanvasElement.prototype.getContext;
    });
    const calls:string[]=[];
    await page.route('https://routing.openstreetmap.de/**', route => {
      calls.push(route.request().url());
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({code:'Ok',routes:[{
        geometry:{type:'LineString',coordinates:[[139.77,35.71],[139.768,35.708],[139.76,35.70]]},distance:1500,duration:900,
      }]})});
    });
    // Offline basemap exercises the SVG fallback without any third-party request.
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost|routing\.openstreetmap\.de).*/, route=>route.abort());
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const map=page.locator('.agy-openui-map');
    await expect(map).toBeVisible();
    await expect(map.getByRole('button',{name:'経路を検索'})).toHaveCount(0);
    await expect.poll(()=>calls.length).toBe(1);
    expect(calls[0]).toContain('/routed-foot/');
    await expect(map).toContainText('徒歩 約15分');
    await expect(map.locator('.agy-openui-map-fallback svg path[stroke]')).toBeVisible();
    await map.getByRole('radio',{name:'自転車'}).click();
    await expect(map).toContainText('自転車 約15分');
    expect(calls).toHaveLength(2);
    expect(calls[1]).toContain('/routed-bike/');
    await map.getByRole('radio',{name:'徒歩'}).click();
    await expect(map).toContainText('徒歩 約15分');
    expect(calls).toHaveLength(2);
    let carRequests=0;
    await page.route('https://routing.openstreetmap.de/routed-car/**', route => {
      if (++carRequests === 1) return route.fulfill({status:503,body:''});
      return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({code:'Ok',routes:[{
        geometry:{type:'LineString',coordinates:[[139.77,35.71],[139.768,35.708],[139.76,35.70]]},distance:1500,duration:900,
      }]})});
    });
    await map.getByRole('radio',{name:'自動車'}).click();
    await expect(map).toContainText('経路を取得できませんでした');
    await expect(map.locator('.agy-openui-map-fallback svg path[stroke]')).toHaveCount(0);
    await expect(map).toContainText('自動車 約15分');
    expect(carRequests).toBe(2);
    await expect(map.locator('.agy-openui-map-fallback svg path[stroke]')).toBeVisible();
  } finally { await server.cleanup(); }
});

test('expanded map lists places and filters open status without any routing lookup', async ({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try {
    const username='map_places_v87';
    const {client,userId}=await registerAndSeedAgy(server,username);
    const created=await client.request<{chat:{id:string}}>('POST','/api/chats',{title:'Map places'});
    const chatId=created.data.chat.id, now=Date.now();
    server.ctx.db.createMessage({id:'map-places-answer',chatId,userId,clientMessageId:null,role:'assistant',
      contentText:'<map><map-marker label="営業店舗" lat="35.71" lng="139.77" category="店舗" openNow="true"/><map-marker label="閉店店舗" lat="35.70" lng="139.76" category="店舗" openNow="false"/></map>',
      thoughtsText:'',toolCalls:[],attachments:[],artifactIds:[],status:'completed',runId:null,errorMessage:null,createdAt:now,updatedAt:now});
    const routes:string[]=[];
    // Playwright checks later route registrations first. Count and abort the
    // routing host before the general external-network block can consume it.
    await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost).*/,route=>route.abort());
    await page.route('https://routing.openstreetmap.de/**',route=>{routes.push(route.request().url()); return route.abort();});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill(username);await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByRole('button',{name:'地図を全画面表示'}).click();
    const viewer=page.locator('.iui-map.is-expanded');
    await expect(viewer.getByLabel('地図の結果')).toContainText('営業店舗');
    await expect(viewer.getByLabel('地図の結果')).toContainText('閉店店舗');
    await viewer.getByRole('button',{name:'現在営業中'}).click();
    await expect(viewer.getByLabel('地図の結果')).toContainText('営業店舗');
    await expect(viewer.getByLabel('地図の結果')).not.toContainText('閉店店舗');
    await viewer.getByRole('button',{name:'地図を閉じる'}).click();
    expect(routes).toEqual([]);
  } finally {await server.cleanup();}
});
