import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { createApp } from '../server/src/app.js';
import { createTestServer, registerAndSeedAgy, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';

type Wake = { id: string; chatId: string; status: string; runId: string | null };
type CreateResult = { task: Wake };
type ListResult = { tasks: Wake[] };

async function chat(client: TestApiClient, title: string) {
  const result = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
  expect(result.status).toBe(201);
  return result.data.chat.id;
}

async function signIn(page: Page, baseUrl: string, username: string) {
  await page.goto(baseUrl);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  const login = page.getByRole('button', { name: 'ログイン', exact: true });
  await login.click();
  await expect(login).toHaveCount(0);
}

function localDateTime(date: Date) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}`;
}

test('[T01] a user reserves a prompt from the task panel and cancels only the reservation', async ({ page, isMobile }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const user = 'wakes_panel';
    const { userId, client } = await registerAndSeedAgy(app, user);
    const chatId = await chat(client, '回帰確認');
    app.ctx.db.createMessage({ id: 'wake-panel-history', userId, chatId, role: 'assistant',
      status: 'completed', contentText: '前回の確認を終了しました。' });
    await signIn(page, app.baseUrl, user);
    if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
    await page.getByRole('button', { name: 'タスク', exact: true }).click();
    const panel = page.getByRole('dialog', { name: 'タスク', exact: true });
    await expect(panel).toBeVisible();
    await panel.getByLabel('対象チャット').selectOption(chatId);
    await panel.getByLabel('実行日時').fill(localDateTime(new Date(Date.now() + 10 * 60_000)));
    const text = '回帰テストの結果を確認してください。';
    await panel.getByLabel('依頼内容').fill(text);
    await panel.getByRole('button', { name: '予約する', exact: true }).click();
    await expect(panel).toContainText(text);
    await expect(panel).toContainText('待機中');
    const body = panel.locator('.tasks-body');
    expect(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await info.attach('予約一覧', {body: await panel.screenshot(), contentType: 'image/png'});
    const pending = (await client.request<ListResult>('GET', '/api/task-wakes')).data.tasks;
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ chatId, status: 'pending', runId: null });
    await panel.getByRole('button', { name: '予約を取り消す', exact: true }).click();
    await expect.poll(async () => (await client.request<ListResult>('GET', '/api/task-wakes')).data.tasks.find(task => task.id === pending[0].id)?.status).toBe('cancelled');
    await panel.getByLabel('依頼内容').fill('別の予約を入力中');
    await panel.getByRole('button', {name:'予約し直す',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('入力中の予約');
    await expect(panel.getByLabel('依頼内容')).toHaveValue('別の予約を入力中');
    await panel.getByLabel('依頼内容').fill('');
    await panel.getByRole('button', {name:'予約し直す',exact:true}).click();
    await expect(panel.getByLabel('依頼内容')).toHaveValue(text);
    await expect(panel.getByLabel('実行日時')).toHaveValue('');
    expect((await client.request<ListResult>('GET','/api/task-wakes')).data.tasks).toHaveLength(1);
    expect(app.ctx.db.listMessages(userId, chatId).filter(message => message.role === 'user')).toHaveLength(0);
    await panel.getByRole('button', {name:'チャットを開く',exact:true}).click();
    await expect(panel).toHaveCount(0);
    await expect(page.getByText('前回の確認を終了しました。', {exact:true})).toBeVisible();
  } finally { await app.cleanup(); }
});

test('[T01] pre-admission restart and duplicate client request produce a single native turn', async () => {
  const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-wake-restart-'));
  const open = async () => {
    const ctx = await createApp({
      nodeEnv: 'test', host: '127.0.0.1', port: 0, agyMode: 'mock', dataRoot,
      builtinSkillsDir: path.join(dataRoot, '.test-builtins'),
      docRuntimeDir: path.join(dataRoot, '.test-docs'), installDocRuntime: 'off',
      allowPublicSignup: true, secureCookies: 'never',
    });
    const baseUrl = await ctx.app.listen({ host: '127.0.0.1', port: 0 });
    return { ctx, baseUrl };
  };
  let first: Awaited<ReturnType<typeof open>> | null = await open();
  let restarted: Awaited<ReturnType<typeof open>> | null = null;
  try {
    const username = 'wake_restart';
    const { userId, client } = await registerAndSeedAgy(first, username);
    const chatId = await chat(client, '長時間タスク');
    const text = 'この予約だけを一度処理してください。';
    const request = { clientTaskId: randomUUID(), chatId, text, executeAt: Date.now() + 8_000 };
    const [one, duplicate] = await Promise.all([
      client.request<CreateResult>('POST', '/api/task-wakes', request),
      client.request<CreateResult>('POST', '/api/task-wakes', request),
    ]);
    expect([200, 201]).toContain(one.status);
    expect([200, 201]).toContain(duplicate.status);
    expect(one.data.task.id).toBe(duplicate.data.task.id);
    const drift = await client.request('POST', '/api/task-wakes', { ...request, text: '同じIDの別の依頼' });
    expect(drift.status).toBe(409);
    expect(first.ctx.db.listMessages(userId, chatId)).toHaveLength(0);
    await first.ctx.shutdown();
    first = null;

    restarted = await open();
    const newClient = new TestApiClient(restarted.baseUrl);
    expect((await newClient.request('POST','/api/auth/login',{username,password:'password123'})).status).toBe(200);
    const list = () => newClient.request<ListResult>('GET','/api/task-wakes');
    await expect.poll(async () => (await list()).data.tasks[0]?.status, {timeout:20_000}).toBe('admitted');
    const messages = () => restarted!.ctx.db.listMessages(userId, chatId);
    await expect.poll(() => messages().find(message => message.role === 'assistant')?.status, {timeout:15_000}).toBe('completed');
    expect(messages().filter(message => message.role === 'user').map(message => message.contentText)).toEqual([text]);
    expect(messages().find(message => message.role === 'assistant')?.contentText).toContain(text);
    const jobs = (await list()).data.tasks;
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({id:one.data.task.id,chatId});
    expect(jobs[0].runId).toBe(messages().find(message => message.role === 'assistant')?.runId);
  } finally {
    try { if (first) await first.ctx.shutdown(); }
    finally { try { if (restarted) await restarted.ctx.shutdown(); } finally { fs.rmSync(dataRoot,{recursive:true,force:true}); } }
  }
});

test('[T01] another account cannot list, cancel, or reserve against someone else’s chat', async () => {
  const app = await createTestServer({ installDocRuntime:'off' });
  try {
    const alice = await registerAndSeedAgy(app, 'wake_alice');
    const bob = await registerAndSeedAgy(app, 'wake_bob');
    const chatId = await chat(alice.client, 'Aliceだけの作業');
    const request = {clientTaskId:randomUUID(), chatId, text:'秘密の本文', executeAt:Date.now()+60_000};
    const created = await alice.client.request<CreateResult>('POST','/api/task-wakes',request);
    expect([200,201]).toContain(created.status);
    expect((await bob.client.request<ListResult>('GET','/api/task-wakes')).data.tasks).toEqual([]);
    const cancel = await bob.client.request('POST','/api/task-wakes/'+created.data.task.id+'/cancel');
    expect([403,404]).toContain(cancel.status);
    const create = await bob.client.request('POST','/api/task-wakes',{...request,clientTaskId:randomUUID()});
    expect([403,404]).toContain(create.status);
    expect((await alice.client.request<ListResult>('GET','/api/task-wakes')).data.tasks[0]?.status).toBe('pending');
  } finally { await app.cleanup(); }
});

test('[T01] switching login in the browser cannot expose another account or settle an old receipt', async ({page,isMobile}) => {
  const app=await createTestServer({installDocRuntime:'off'});
  try {
    const alice=await registerAndSeedAgy(app,'wake_tab_alice');
    const bob=await registerAndSeedAgy(app,'wake_tab_bob');
    const a=await chat(alice.client,'Aのチャット');
    const b=await chat(bob.client,'Bのチャット');
    app.ctx.db.createMessage({id:'wake-tab-a',userId:alice.userId,chatId:a,role:'assistant',status:'completed',contentText:'Aの履歴です。'});
    const bobTask={clientTaskId:randomUUID(),chatId:b,text:'Bだけの予約本文',executeAt:Date.now()+20*60_000};
    expect((await bob.client.request<CreateResult>('POST','/api/task-wakes',bobTask)).status).toBe(201);
    const withWrongOwner={headers:{'x-agy-expected-owner':alice.userId}};
    for (const [verb,url,body] of [
      ['GET','/api/task-wakes',undefined],
      ['POST','/api/task-wakes',{...bobTask,clientTaskId:randomUUID()}],
      ['POST','/api/task-wakes/'+bobTask.clientTaskId+'/cancel',undefined],
    ] as const) {
      const rejected=await bob.client.request<{error:string}>(verb,url,body,withWrongOwner);
      expect(rejected).toMatchObject({status:409,data:{error:'TASK_OWNER_CHANGED'}});
      expect(rejected.data).not.toHaveProperty('tasks');
    }
    expect((await bob.client.request<ListResult>('GET','/api/task-wakes')).data.tasks).toEqual([
      expect.objectContaining({id:bobTask.clientTaskId,status:'pending'}),
    ]);
    const seen:string[]=[];
    await page.route('**/api/task-wakes',async route=>{
      if(route.request().method()!=='POST') return route.continue();
      seen.push((route.request().postDataJSON() as {clientTaskId:string}).clientTaskId);
      if(seen.length!==1) return route.continue();
      expect((await route.fetch()).status()).toBe(201);
      return route.abort('connectionreset');
    });
    await signIn(page,app.baseUrl+'/?chatId='+a,'wake_tab_alice');
    await expect(page.getByText('Aの履歴です。',{exact:true})).toBeVisible();
    const open=async()=>{
      if(isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
      await page.getByRole('button',{name:'タスク',exact:true}).click();
    };
    await open();
    const panel=page.getByRole('dialog',{name:'タスク',exact:true});
    const aPrompt='Aへの確認依頼';
    await panel.getByLabel('実行日時').fill(localDateTime(new Date(Date.now()+10*60_000)));
    await panel.getByLabel('依頼内容').fill(aPrompt);
    await panel.getByRole('button',{name:'予約する',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('予約結果が不明');
    // BrowserContext request replaces the same cookie jar as another tab logging in.
    const switchTo=async(username:string)=>expect((await page.request.post(app.baseUrl+'/api/auth/login',{data:{username,password:'password123'}})).status()).toBe(200);
    await switchTo('wake_tab_bob');
    await expect(panel.getByRole('alert')).toContainText('ログイン中のアカウントが変わりました');
    await expect(panel.getByText(bobTask.text,{exact:true})).toHaveCount(0);
    await expect(panel.getByRole('button',{name:'同じ予約を再試行',exact:true})).toBeDisabled();
    await switchTo('wake_tab_alice');
    await page.reload();
    await expect(page.getByRole('textbox',{name:'メッセージ',exact:true})).toBeVisible();
    await open();
    await expect(panel.getByLabel('依頼内容')).toHaveValue(aPrompt);
    await panel.getByRole('button',{name:'同じ予約を再試行',exact:true}).click();
    await expect(panel.getByLabel('依頼内容')).toHaveValue('');
    expect(seen).toHaveLength(2);
    expect(new Set(seen).size).toBe(1);
    expect((await alice.client.request<ListResult>('GET','/api/task-wakes')).data.tasks.map(t=>t.id)).toEqual([seen[0]]);
  } finally {await app.cleanup();}
});

test('[T01] a new draft without a chat never chooses an unrelated reservation target', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime:'off' });
  try {
    const username = 'wake_draft_scope';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const chatId = await chat(client, '別のチャット');
    app.ctx.db.createMessage({ id:'wake-other-history', userId, chatId, role:'assistant',
      status:'completed', contentText:'別のチャットの内容です。' });
    await signIn(page, app.baseUrl+'/?chatId='+chatId, username);
    await expect(page.getByText('別のチャットの内容です。',{exact:true})).toBeVisible();
    await page.locator('.header-bar').getByRole('button',{name:'新しいチャット',exact:true}).click();
    const composer=page.getByRole('textbox',{name:'メッセージ',exact:true});
    await composer.fill('まだ送っていない下書き');
    if (isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await page.getByRole('button',{name:'タスク',exact:true}).click();
    const panel=page.getByRole('dialog',{name:'タスク',exact:true});
    const selection=panel.getByLabel('対象チャット');
    await expect(selection).toHaveValue('');
    await expect(panel.getByRole('button',{name:'予約する',exact:true})).toBeDisabled();
    await panel.getByLabel('依頼内容').fill('まだ対象を選んでいない予約');
    await panel.getByRole('button',{name:'タスクを閉じる',exact:true}).click();
    await expect(composer).toHaveValue('まだ送っていない下書き');
    await page.getByRole('button',{name:'別のチャット',exact:true}).click();
    await expect(page.getByText('別のチャットの内容です。',{exact:true})).toBeVisible();
    if (isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await page.getByRole('button',{name:'タスク',exact:true}).click();
    await expect(selection).toHaveValue('');
    await expect(panel.getByLabel('依頼内容')).toHaveValue('まだ対象を選んでいない予約');
    await expect(panel.getByRole('button',{name:'予約する',exact:true})).toBeDisabled();
    await selection.selectOption(chatId);
    await expect(panel.getByRole('button',{name:'予約する',exact:true})).toBeEnabled();
    expect((await client.request<ListResult>('GET','/api/task-wakes')).data.tasks).toEqual([]);
  } finally { await app.cleanup(); }
});

test('[T01] switching chats preserves the reservation draft and its original target', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime:'off' });
  try {
    const username='wake_draft_pin';
    const {userId,client}=await registerAndSeedAgy(app,username);
    const a=await chat(client,'最初のチャット');
    const b=await chat(client,'もう一つのチャット');
    for (const id of [a,b]) app.ctx.db.createMessage({id:'wake-pinned-'+id,userId,chatId:id,role:'assistant',
      status:'completed',contentText:id===a?'最初の会話の続きです。':'別の会話を開きました。'});
    await signIn(page,app.baseUrl+'/?chatId='+a,username);
    await expect(page.getByText('最初の会話の続きです。',{exact:true})).toBeVisible();
    const open=async()=>{
      if(isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
      await page.getByRole('button',{name:'タスク',exact:true}).click();
    };
    const panel=page.getByRole('dialog',{name:'タスク',exact:true});
    await open();
    await expect(panel.getByLabel('対象チャット')).toHaveValue(a);
    await panel.getByLabel('依頼内容').fill('最初のチャットへの予約下書き');
    await panel.getByRole('button',{name:'タスクを閉じる',exact:true}).click();
    await page.getByRole('button',{name:'もう一つのチャット',exact:true}).click();
    await expect(page.getByText('別の会話を開きました。',{exact:true})).toBeVisible();
    await open();
    await expect(panel.getByLabel('対象チャット')).toHaveValue(a);
    await expect(panel.getByLabel('依頼内容')).toHaveValue('最初のチャットへの予約下書き');
    expect((await client.request<ListResult>('GET','/api/task-wakes')).data.tasks).toEqual([]);
  } finally { await app.cleanup(); }
});

test('[T01] an admitted scheduled turn still waits for the native permission decision', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime:'off' });
  try {
    const username = 'wake_permission';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const chatId = await chat(client, '実行承認の確認');
    const request = {clientTaskId:randomUUID(), chatId, text:'定刻の操作 [PERMISSION]', executeAt:Date.now()+5_000};
    expect([200,201]).toContain((await client.request<CreateResult>('POST','/api/task-wakes',request)).status);
    await signIn(page, app.baseUrl+'/?chatId='+chatId, username);
    const card = page.getByRole('region', {name:'ツール実行の承認待ち'});
    await expect(card).toBeVisible({timeout:25_000});
    const recorded = (await client.request<ListResult>('GET','/api/task-wakes')).data.tasks[0];
    expect(recorded).toMatchObject({status:'admitted',chatId});
    expect(app.ctx.db.listMessages(userId,chatId).filter(message=>message.role==='user')).toHaveLength(1);
    expect(app.ctx.db.findArtifactByRelPath(userId, chatId, 'created-by-tool.md')).toBeFalsy();
    const later={clientTaskId:randomUUID(),chatId,text:'後で確認する',executeAt:Date.now()+600_000};
    expect((await client.request<CreateResult>('POST','/api/task-wakes',later)).status).toBe(201);
    if (isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await page.getByRole('button',{name:'タスク',exact:true}).click();
    const panel=page.getByRole('dialog',{name:'タスク',exact:true});
    const needsPermission=panel.getByRole('listitem').first();
    await expect(needsPermission.getByText('許可待ち',{exact:true})).toBeVisible();
    await expect(panel.getByRole('listitem').nth(1).getByText('待機中',{exact:true})).toBeVisible();
    await needsPermission.getByRole('button',{name:'チャットを開く',exact:true}).click();
    await expect(panel).toHaveCount(0);
    await card.getByRole('button',{name:'拒否',exact:true}).click();
    await expect(card).toHaveCount(0);
    await expect.poll(() => app.ctx.db.listMessages(userId,chatId).find(message=>message.role==='assistant')?.status).toBe('completed');
    expect(app.ctx.db.findArtifactByRelPath(userId, chatId, 'created-by-tool.md')).toBeFalsy();
  } finally { await app.cleanup(); }
});

test('[T01] a lost reservation receipt is retried without duplicating the scheduled task', async ({ page, isMobile }) => {
  const app = await createTestServer({ installDocRuntime:'off' });
  try {
    const username = 'wake_receipt';
    const { userId, client } = await registerAndSeedAgy(app, username);
    const chatId = await chat(client, '予約結果確認');
    app.ctx.db.createMessage({ id:'wake-receipt-history', userId, chatId, role:'assistant',
      status:'completed', contentText:'前回の作業は終了しています。' });
    const seen: string[] = [];
    await page.route('**/api/task-wakes', async route => {
      if(route.request().method()!=='POST') return route.continue();
      const data = route.request().postDataJSON() as {clientTaskId:string};
      seen.push(data.clientTaskId);
      if(seen.length===1){expect((await route.fetch()).ok()).toBe(true);return route.abort('connectionreset');}
      if(seen.length===2) return route.fulfill({status:429,json:{error:'PROXY_LIMIT',message:'一時的に接続できません。'}});
      return route.continue();
    });
    await signIn(page, app.baseUrl, username);
    if (isMobile) await page.getByRole('button', {name:'メニューを開く',exact:true}).click();
    await page.getByRole('button', {name:'タスク',exact:true}).click();
    const panel = page.getByRole('dialog',{name:'タスク',exact:true});
    await panel.getByLabel('対象チャット').selectOption(chatId);
    await panel.getByLabel('実行日時').fill(localDateTime(new Date(Date.now()+10*60_000)));
    const text='予約結果を一回だけ記録してください。';
    await panel.getByLabel('依頼内容').fill(text);
    await panel.getByRole('button',{name:'予約する',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('予約結果が不明');
    const first=(await client.request<ListResult>('GET','/api/task-wakes')).data.tasks;
    expect(first).toHaveLength(1);
    await expect(panel.getByLabel('依頼内容')).toHaveValue(text);
    await expect(panel.getByLabel('依頼内容')).toBeDisabled();
    await expect(panel.getByLabel('対象チャット')).toBeDisabled();
    await expect(panel.getByLabel('実行日時')).toBeDisabled();
    await page.reload();
    await expect(page.getByRole('textbox',{name:'メッセージ',exact:true})).toBeVisible();
    if (isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await page.getByRole('button',{name:'タスク',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('予約結果が不明');
    await expect(panel.getByLabel('依頼内容')).toBeDisabled();
    await expect(panel.getByLabel('依頼内容')).toHaveValue(text);
    await panel.getByRole('button',{name:'同じ予約を再試行',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('予約結果が不明');
    await expect(panel.getByLabel('依頼内容')).toBeDisabled();
    await panel.getByRole('button',{name:'同じ予約を再試行',exact:true}).click();
    await expect(panel.getByLabel('依頼内容')).toHaveValue('');
    expect(seen).toHaveLength(3);
    expect(new Set(seen).size).toBe(1);
    const after=(await client.request<ListResult>('GET','/api/task-wakes')).data.tasks;
    expect(after.map(task=>task.id)).toEqual(first.map(task=>task.id));
  } finally { await app.cleanup(); }
});


test('[T01] an old scheduled prompt does not follow a switched AGY account', async () => {
  const app = await createTestServer({ installDocRuntime:'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, 'wake_auth_swap', 'old-native-account');
    const chatId = await chat(client, '認証が変わる前の作業');
    const request = {clientTaskId:randomUUID(), chatId, text:'旧アカウントへの依頼', executeAt:Date.now()+6_000};
    const created = await client.request<CreateResult>('POST','/api/task-wakes',request);
    expect([200,201]).toContain(created.status);
    expect((await client.request('POST','/api/agy/disconnect')).status).toBe(200);
    // No external identity: seed a different authenticated mock binding after
    // the real disconnect route has invalidated the old reservation.
    seedAuthenticatedMockProfile(app.ctx,userId,'different-native-account');
    await expect.poll(async () => (await client.request<ListResult>('GET','/api/task-wakes')).data.tasks[0]?.status,
      {timeout:20_000}).toBe('needs_attention');
    expect(app.ctx.db.listMessages(userId,chatId)).toHaveLength(0);
    const manual='現在の認証で新しく依頼';
    expect((await client.request('POST','/api/chats/'+chatId+'/messages',{text:manual})).status).toBe(202);
    const messages=()=>app.ctx.db.listMessages(userId,chatId);
    await expect.poll(()=>messages().find(message=>message.role==='assistant')?.status).toBe('completed');
    expect(messages().filter(message=>message.role==='user').map(message=>message.contentText)).toEqual([manual]);
  } finally {await app.cleanup();}
});

test('[T01] a deleted reservation target does not lock a user into an unknown receipt', async ({ page, isMobile }) => {
  const app = await createTestServer({installDocRuntime:'off'});
  try {
    const username='wake_gone';
    const {userId,client}=await registerAndSeedAgy(app,username);
    const old=await chat(client,'削除する会話');
    const other=await chat(client,'残す会話');
    for (const id of [old,other]) app.ctx.db.createMessage({id:'wake-gone-'+id,userId,chatId:id,role:'assistant',
      status:'completed',contentText:id===old?'削除する会話の履歴。':'残す会話の履歴。'});
    const requests: string[]=[];
    await page.route('**/api/task-wakes',route=>{
      if(route.request().method()!=='POST') return route.continue();
      requests.push((route.request().postDataJSON() as {clientTaskId:string}).clientTaskId);
      return requests.length===1 ? route.abort('connectionreset') : route.continue();
    });
    await signIn(page,app.baseUrl+'/?chatId='+old,username);
    await expect(page.getByText('削除する会話の履歴。',{exact:true})).toBeVisible();
    if(isMobile) await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await page.getByRole('button',{name:'タスク',exact:true}).click();
    const panel=page.getByRole('dialog',{name:'タスク',exact:true});
    await expect(panel.getByLabel('対象チャット')).toHaveValue(old);
    await panel.getByLabel('実行日時').fill(localDateTime(new Date(Date.now()+10*60_000)));
    await panel.getByLabel('依頼内容').fill('保留した確認');
    await panel.getByRole('button',{name:'予約する',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('予約結果が不明');
    expect((await client.request('DELETE','/api/chats/'+old)).status).toBe(200);
    await panel.getByRole('button',{name:'同じ予約を再試行',exact:true}).click();
    await expect(panel.getByRole('alert')).toContainText('予約先のチャットがありません');
    await expect(panel.getByLabel('対象チャット')).toBeEnabled();
    await panel.getByLabel('対象チャット').selectOption(other);
    await panel.getByRole('button',{name:'予約する',exact:true}).click();
    await expect(panel.getByLabel('依頼内容')).toHaveValue('');
    expect(requests).toHaveLength(3);
    expect(requests[0]).toBe(requests[1]);
    expect(requests[2]).not.toBe(requests[0]);
    expect((await client.request<ListResult>('GET','/api/task-wakes')).data.tasks.map(task=>task.chatId)).toEqual([other]);
  } finally {await app.cleanup();}
});
