import { test, expect } from '@playwright/test';
import { mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { buildSyntheticPng } from './fixtures/syntheticAssets.js';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('assistant tags render while code examples, user tags and old history stay literal after reload', async ({ page }) => {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const user = await registerAndSeedAgy(server, 'native_openui');
    const chatId = 'saved-openui-answer';
    const workspaceDir = await mkdtemp(path.join(server.dataRoot, 'saved-openui-'));
    server.ctx.db.createChat({
      id: chatId, userId: user.userId, projectId: null, title: 'OpenUI',
      workspaceDir, modelId: '', effortValue: '', projectContextVersion: 0,
    });
    const fence = String.fromCharCode(96).repeat(3);
    const messages = [
      { id: 'tag-answer', role: 'assistant', contentText: '前の段落\n\n<col><text>装飾された回答</text></col>\n\n後の段落' },
      { id: 'old-raw', role: 'assistant', contentText: 'root = Col([Text("旧形式の回答")])' },
      { id: 'old-fenced', role: 'assistant', contentText: [fence + 'openui-lang', 'root = Col([Text("旧コードサンプル")])', fence].join('\n') },
      { id: 'tag-fenced', role: 'assistant', contentText: [fence + 'text', '<button>フェンス内</button>', fence].join('\n') },
      { id: 'tag-user', role: 'user', contentText: '<button>質問内の例</button>' },
    ] as const;
    messages.forEach((message, index) => server.ctx.db.createMessage({
      ...message, chatId, userId: user.userId, status: 'completed', createdAt: Date.now() + index,
    }));
    await page.goto(server.baseUrl + '/?chatId=' + chatId);
    await page.getByLabel('ユーザー名').fill('native_openui');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    async function checkAnswer() {
      const widget = page.locator('[data-native-openui]');
      await expect(widget.getByText('装飾された回答', { exact: true })).toBeVisible();
      await expect(widget).toHaveCount(1);
      for (const text of ['前の段落', '後の段落', messages[1].contentText, messages[4].contentText]) {
        await expect(page.getByText(text, { exact: true })).toBeVisible();
      }
      await expect(page.locator('pre code').filter({ hasText: '旧コードサンプル' })).toBeVisible();
      await expect(page.locator('pre code').filter({ hasText: '<button>フェンス内</button>' })).toBeVisible();
      await expect(page.getByRole('button', { name: /フェンス内|質問内の例/ })).toHaveCount(0);
      for (const message of messages) {
        expect(server.ctx.db.getMessage(user.userId, message.id)?.contentText).toBe(message.contentText);
      }
    }
    await checkAnswer();
    await page.reload();
    await checkAnswer();
  } finally {
    await server.cleanup();
  }
});

test('native intent is a preview; only a second click can submit visible text, never hidden context',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const user=await registerAndSeedAgy(server,'openui_action');
    const create=await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'明示操作'});
    const chatId=create.data.chat.id;
    const source = '<col><button :action="Action([@ToAssistant(&quot;見える本文&quot;, {extra:&quot;送信しない値&quot;})])">次を選ぶ</button></col>';
    server.ctx.db.createMessage({id:'intent',chatId,userId:user.userId,role:'assistant',status:'completed',contentText:source});
    const sent:unknown[]=[];
    await page.route('**/api/chats/'+chatId+'/messages',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      sent.push(route.request().postDataJSON());
      return route.fulfill({status:409,contentType:'application/json',body:'{"error":"試験用: 送信は転送しません"}'});
    });
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill('openui_action');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const widget=page.locator('[data-native-openui]');
    const intent=widget.getByRole('group',{name:'操作の確認'});
    await widget.getByRole('button',{name:'次を選ぶ',exact:true}).click();
    await expect(intent.locator('pre')).toHaveText('見える本文');
    await expect(intent).not.toContainText('送信しない値');
    await intent.getByRole('button',{name:'キャンセル',exact:true}).click();
    expect(sent).toEqual([]);
    await widget.getByRole('button',{name:'次を選ぶ',exact:true}).click();
    await intent.getByRole('button',{name:'この本文を送信',exact:true}).click();
    await expect.poll(()=>sent.length).toBe(1);
    expect(sent[0]).toMatchObject({text:'見える本文'});
    expect(JSON.stringify(sent[0])).not.toContain('送信しない値');
    expect(server.ctx.db.getMessage(user.userId,'intent')?.contentText).toBe(source);
  }finally{await server.cleanup();}
});

test('native images load only current-chat authorized raster files; unresolved references make no request',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const user=await registerAndSeedAgy(server,'openui_images');
    async function makeChat(title:string){
      const res=await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title});
      return res.data.chat.id;
    }
    const chatId=await makeChat('画像境界'),other=await makeChat('別のチャット');
    async function makeImage(scope:string,name='sample.png'){
      const {artifact}=await server.ctx.artifactService.createArtifact({chatId:scope,userId:user.userId,scopeKind:'chat',relPath:name,content:buildSyntheticPng(32,16),actorKind:'user'});
      return '/api/files/'+artifact.id+'/content';
    }
    const current=await makeImage(chatId),outside=await makeImage(other);
    const stopped=await makeImage(chatId,'stopped.png'), partial=await makeImage(chatId,'partial.png');
    for(const [status,path] of [['cancelled',stopped],['streaming',partial]] as const){
      server.ctx.db.createMessage({id:'image-'+status,chatId,userId:user.userId,role:'assistant',status,contentText:'<col><image src="'+path+'" alt="'+status+'" /></col>'});
    }
    const hosts:string[]=[],fileGets:string[]=[];
    await page.route('https://example.invalid/**',route=>{hosts.push(route.request().url());return route.abort();});
    page.on('request',req=>{const path=new URL(req.url()).pathname;if(req.method()==='GET'&&path.endsWith('/content'))fileGets.push(path);});
    const source = '<col><image src="'+current+'" alt="同じチャットの画像" /><image src="'+outside+'" alt="他のチャットの画像" /><image src="https://example.invalid/sample.png" alt="外部画像" /></col>';
    server.ctx.db.createMessage({id:'native-asset',chatId,userId:user.userId,role:'assistant',status:'completed',contentText:source});
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill('openui_images');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const widget=page.locator('[data-native-openui]');
    const local=widget.locator('img[alt="同じチャットの画像"]');
    await expect.poll(()=>local.evaluate(el=>(el as HTMLImageElement).naturalWidth)).toBe(32);
    await expect(widget.getByRole('img',{name:'他のチャットの画像',exact:true})).toBeVisible();
    await expect(widget.getByRole('img',{name:'外部画像',exact:true})).toBeVisible();
    expect(hosts).toEqual([]);expect(fileGets).toContain(current);expect(fileGets).not.toContain(outside);expect(fileGets).not.toContain(stopped);expect(fileGets).not.toContain(partial);
    await expect(page.locator('[data-native-openui] img[alt="cancelled"], [data-native-openui] img[alt="streaming"]')).toHaveCount(0);
    expect(server.ctx.db.getMessage(user.userId,'native-asset')?.contentText).toBe(source);
  }finally{await server.cleanup();}
});

test('switching conversations revokes an outstanding native send confirmation',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});let release:(()=>void)|undefined;
  try{
    const user=await registerAndSeedAgy(server,'openui_switch');
    const mk=async(title:string)=>(await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title})).data.chat.id;
    const a=await mk('確認元'),b=await mk('切替先');
    server.ctx.db.createMessage({id:'original-button',chatId:a,userId:user.userId,role:'assistant',status:'completed',contentText:'<col><button :action="Action([@ToAssistant(&quot;元の会話に限る&quot;)])">準備</button></col>'});
    server.ctx.db.createMessage({id:'new-msg',chatId:b,userId:user.userId,role:'assistant',status:'completed',contentText:'切替先の本文'});
    const writes:string[]=[];
    await page.route('**/api/chats/*/messages',async route=>{
      if(route.request().method()!=='POST')return route.continue();
      writes.push(route.request().url());return route.fulfill({status:409,body:'{"error":"試験用"}'});
    });
    await page.goto(server.baseUrl+'/?chatId='+a);
    await page.getByLabel('ユーザー名').fill('openui_switch');await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await page.getByRole('button',{name:'準備',exact:true}).click();
    await expect(page.getByRole('button',{name:'この本文を送信'})).toBeVisible();
    let observed!:()=>void;const started=new Promise<void>(r=>{observed=r;});
    const paused=new Promise<void>(r=>{release=r;});
    await page.route('**/api/chats/'+b,async route=>{observed();await paused;await route.continue();});
    const menu=page.getByRole('button',{name:'メニューを開く',exact:true});
    if(await menu.isVisible()&&!(await page.locator('.sidebar').evaluate(s=>s.classList.contains('open'))))await menu.click();
    await page.locator('.sidebar .chat-item').getByRole('button',{name:/切替先/}).first().click();
    await started;
    await expect(page.getByRole('button',{name:'この本文を送信'})).toHaveCount(0);
    release?.();
    await expect(page.getByText('切替先の本文',{exact:true})).toBeVisible();
    expect(writes).toEqual([]);
  }finally{release?.();await server.cleanup();}
});

test('renderer link and clipboard intents require confirmation before reaching the host', async ({ page }) => {
  const source = 'root = Col([copy, reference])\n' +
    'copy = Button("コピーの用意", Action([@CopyToClipboard("コピーする本文")]))\n' +
    'reference = Button("参照先", Action([@OpenUrl("https://example.invalid/reference")]))';
  const copied: string[] = [];
  await page.exposeFunction('observeOpenUiCopy', (value: string) => { copied.push(value); });
  await page.addInitScript(program => {
    window.__openUiRendererFixture = program;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async (text: string) => {
        await (window as Window & { observeOpenUiCopy: (value: string) => Promise<void> }).observeOpenUiCopy(text);
      } },
    });
  }, source);
  await page.goto('http://127.0.0.1:4174/?kind=openui-renderer');
  const intent = page.getByRole('group', { name: '操作の確認' });
  await page.getByRole('button', { name: 'コピーの用意', exact: true }).click();
  await expect(intent.locator('pre')).toHaveText('コピーする本文');
  expect(copied).toEqual([]);
  await intent.getByRole('button', { name: 'この本文をコピー', exact: true }).click();
  await expect.poll(() => copied).toEqual(['コピーする本文']);
  await intent.getByRole('button', { name: '閉じる', exact: true }).click();
  await page.getByRole('button', { name: '参照先', exact: true }).click();
  await expect(intent.getByRole('link')).toHaveAttribute('href', 'https://example.invalid/reference');
  await intent.getByRole('button', { name: 'キャンセル', exact: true }).click();
  await expect(intent).toHaveCount(0);
  expect(await page.evaluate(() => window.__pr3aActionLog)).toEqual([]);
});
