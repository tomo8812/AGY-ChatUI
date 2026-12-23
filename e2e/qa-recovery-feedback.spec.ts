import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_recovery_feedback';
async function enter(page: Page, url: string) {
  await page.goto(url);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name:'ログイン', exact:true }).click();
}

test('an unavailable bootstrap never offers administrator creation, and retries into existing login', async ({page}, info) => {
  const app = await createTestServer({installDocRuntime:'off'});
  try {
    await registerAndSeedAgy(app, username);
    const endpoint = '**/api/auth/bootstrap';
    await page.route(endpoint, r => r.abort('failed'));
    await page.goto(app.baseUrl);
    const unavailable = page.getByRole('heading', {name:'サーバーの状態を確認できません', exact:true});
    await expect(unavailable).toBeVisible();
    await expect(page.getByText('最初の管理者アカウントを作成してください。')).toHaveCount(0);
    await expect(page.getByLabel('ユーザー名')).toHaveCount(0);
    await page.locator('.auth-card').screenshot({ path:info.outputPath('bootstrap-retry.png'), animations:'disabled' });
    await page.unroute(endpoint);
    await page.getByRole('button', {name:'再試行', exact:true}).click();
    await expect(page.getByRole('button', {name:'ログイン', exact:true})).toBeVisible();
    await expect(unavailable).toHaveCount(0);
  } finally {await app.cleanup();}
});

test('a failed stop shows uncertainty, checks the same run, then stops without sending a new turn', async ({page}, info) => {
  const app = await createTestServer({installDocRuntime:'off'});
  try {
    const account=await registerAndSeedAgy(app, username);
    await enter(page, app.baseUrl);
    const input=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await input.fill('[ACCEPTANCE_CHAT_STREAM] Stop and verify the same response');
    await page.getByRole('button',{name:'送信',exact:true}).click();
    const stop=page.getByRole('button',{name:'生成を停止',exact:true});
    await expect(stop).toBeVisible();
    const chatId=new URL(page.url()).searchParams.get('chatId')!;
    const run=app.ctx.db.getActiveRunForChat(account.userId,chatId)!;
    await expect(page.locator('.assistant-markdown .stream-cursor')).toHaveCount(1);
    const partial = '[' + username.slice(0, 17);
    await expect(page.locator('.assistant-markdown')).toContainText(partial);
    const stopEndpoint='**/api/chats/*/runs/*/cancel';
    let count=0;
    await page.route(stopEndpoint,r => { count++; return count===1?r.abort('failed'):r.continue(); });
    await stop.click();
    const notice=page.locator('.composer-stop-state');
    await expect(notice).toHaveAttribute('data-stop-phase','unknown');
    await expect(stop).toBeDisabled();
    expect(app.ctx.db.getRun(account.userId,run.id)?.status).toBe('running');
    await page.screenshot({ path:info.outputPath('stop-result-unknown.png'), animations:'disabled' });
    const checked=page.waitForResponse(r=>r.request().method()==='GET' && new URL(r.url()).pathname.endsWith('/runs/'+run.id));
    await page.getByRole('button',{name:'状態を確認',exact:true}).click();
    expect((await checked).ok()).toBe(true);
    await expect(notice).toHaveAttribute('data-stop-phase','retry');
    expect(count).toBe(1);
    await stop.click();
    await expect(notice).toHaveAttribute('data-stop-phase','cancelled');
    expect(count).toBe(2);
    expect(app.ctx.db.listMessages(account.userId,chatId).filter(m=>m.role==='user')).toHaveLength(1);
    await page.reload();
    await expect(page.locator('.assistant-markdown')).toContainText(partial);
    expect(app.ctx.db.getRun(account.userId,run.id)?.status).toBe('cancelled');
  } finally {await app.cleanup();}
});

test('a saved default model survives a failed native options check without borrowing old effort choices', async ({page}) => {
  const app = await createTestServer({installDocRuntime:'off'});
  try {
    const account = await registerAndSeedAgy(app,username);
    await enter(page,app.baseUrl);
    const model=page.locator('.effort-trigger-btn');
    await expect(model).toContainText('2.5 Pro');
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await model.click();
    await page.getByRole('dialog', { name: '思考レベル' }).locator('.reasoning-model').click();
    const details = page.getByRole('dialog', { name: '詳細設定' });
    const target='gemini-2.5-flash';
    await page.route(url=>url.pathname==='/api/agy/options'&&url.searchParams.get('modelId')===target,
      route=>route.fulfill({status:503,json:{error:'TEMPORARY',message:'一時的な確認エラー'}}));
    await details.getByRole('button', { name: /^モデル/ }).click();
    await details.getByRole('listbox').getByRole('option', { name: /Gemini 2\.5 Flash/ }).click();
    await expect.poll(()=>app.ctx.db.getPreferences(account.userId).defaultModelId).toBe(target);
    await expect(model).toHaveAccessibleName('モデルを選択');
    await page.keyboard.press('Escape');
    await expect(details).toBeHidden();
    await expect(page.locator('.composer-dock').getByRole('alert').getByText('既定のモデルを保存しました。利用できるか確認できませんでした。',{exact:true})).toBeVisible();
    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
    await model.click();
    await expect(page.getByRole('slider',{name:'思考レベル'})).toHaveCount(0);
  } finally {await app.cleanup();}
});

for (const boundary of ['hello','snapshot'] as const) {
  test('an out-of-scope sync '+boundary+' does not reach the conversation view', async ({page}) => {
    const app = await createTestServer({installDocRuntime:'off'});
    try {
      await registerAndSeedAgy(app,username);
      let observed = false;
      await page.routeWebSocket(url=>url.pathname==='/api/ws',browserSocket=>{
        const server=browserSocket.connectToServer();
        server.onMessage(message=>{
          if (typeof message !== 'string') return browserSocket.send(message);
          const parsed=JSON.parse(message);
          if (parsed.kind!=='hello') return browserSocket.send(message);
          if (boundary==='hello') {
            observed=true;
            browserSocket.send(JSON.stringify({...parsed,userId:'synthetic-out-of-scope'}));
          } else {
            browserSocket.send(JSON.stringify({...parsed,resyncRequired:true}));
          }
        });
      });
      if (boundary==='snapshot') await page.route('**/api/sync/snapshot?**',async route=>{
        const response=await route.fetch();
        const snapshot=await response.json();
        observed=true;
        await route.fulfill({response,json:{...snapshot,preferences:{...snapshot.preferences,userId:'synthetic-out-of-scope'}}});
      });
      await enter(page, app.baseUrl);
      await expect.poll(()=>observed).toBe(true);
      await expect(page.getByRole('button',{name:'ログイン',exact:true})).toBeVisible();
      await expect(page.getByRole('textbox',{name:'メッセージ',exact:true})).toHaveCount(0);
    } finally {await app.cleanup();}
  });
}

test('a default changed elsewhere refreshes only the advertised effort for the new model', async ({page}) => {
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const account=await registerAndSeedAgy(app,username);
    await enter(page,app.baseUrl);
    const picker=page.locator('.effort-trigger-btn');
    await expect(picker).toContainText('2.5 Pro');
    const response=page.waitForResponse(r => {
      const url=new URL(r.url());
      return url.pathname==='/api/agy/options' && url.searchParams.get('modelId')==='gemini-2.5-flash';
    });
    expect((await account.client.request('PATCH','/api/preferences',{defaultModelId:'gemini-2.5-flash'})).status).toBe(200);
    expect((await response).ok()).toBe(true);
    await expect(picker).toContainText('2.5 Flash');
  } finally {await app.cleanup();}
});
