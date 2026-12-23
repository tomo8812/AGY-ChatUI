import { test, expect } from '@playwright/test';
import { buildSyntheticPng } from "./fixtures/syntheticAssets.js";
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('assistant OpenUI: native and fenced results render without rewriting stored answers or activating code examples', async ({page}) => {
  const server = await createTestServer({ installDocRuntime:'off' });
  try {
    const user = await registerAndSeedAgy(server, 'native_openui');
    const chat = await user.client.request<{chat:{id:string}}>('POST', '/api/chats', {title:'OpenUI'});
    expect(chat.status).toBe(201);
    const chatId=chat.data.chat.id;
    const fence='`'.repeat(3);
    const source = (label:string) => 'root = Col([Text("'+label+'")])';
    const inputs = [
      {id:'native-raw',role:'assistant', contentText:source('裸の回答')},
      {id:'native-mixed',role:'assistant',contentText:['前の段落', '',fence+'openui-lang',source('囲まれた回答'),fence,'','後の段落'].join('\n')},
      {id:'native-example',role:'assistant',contentText:[fence+'`text',fence+'openui',source('説明用サンプル'),fence,fence+'`'].join('\n')},
      {id:'native-user',role:'user',contentText:[fence+'openui',source('質問内サンプル'),fence].join('\n')},
      {id:'native-prose',role:'assistant',contentText:'root = ColumnName(2) は一般コードの例です。'},
      {id:'mixed-no-fence',role:'assistant',contentText:source('裸の式と後続文')+'\n\n後続の段落を省略しない。'},
      {id:'native-header-row',role:'assistant',contentText:'// title: Official file\n// note: header punctuation (\nroot = Row([Text("コメント付き横並び")])'},
      {id:'native-header-svg',role:'assistant',contentText:'// title: SVG\nroot = Svg([Circle(3, 3, 2, "info")], "0 0 8 8", "コメント付きの円")'},
      {id:'ordinary-heading',role:'assistant',contentText:'# 普通のMarkdown\nroot = Row([Text("行の説明")])'},
      {id:'indented-example',role:'assistant',contentText:'    // title: indented code\n    root = Row([Text("字下げの例")])'},

    ] as const;
    inputs.forEach((message,i)=>server.ctx.db.createMessage({...message, chatId,userId:user.userId,status:'completed',createdAt:Date.now()+i}));
    await page.goto(server.baseUrl+'/?chatId='+chatId);
    await page.getByLabel('ユーザー名').fill('native_openui');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    for (const step of ['初回','再読み込み']) {
      if(step==='再読み込み') await page.reload();
      const widgets=page.locator('[data-native-openui]');
      await expect(widgets).toHaveCount(5);
      await expect(widgets.getByText('コメント付き横並び',{exact:true})).toBeVisible();
      await expect(widgets.locator('svg[aria-label="コメント付きの円"] circle')).toHaveCount(1);
      await expect(page.getByRole('heading',{name:'普通のMarkdown'})).toBeVisible();
      await expect(widgets.getByText('行の説明',{exact:true})).toHaveCount(0);
      const mixed=widgets.filter({hasText:'後続の段落を省略しない。'});
      await expect(mixed.locator('pre')).toBeVisible();
      expect(await mixed.locator('pre').textContent()).toBe(inputs[5].contentText);
      await expect(widgets.getByText('裸の回答',{exact:true})).toBeVisible();
      await expect(widgets.getByText('囲まれた回答',{exact:true})).toBeVisible();
      for(const label of ['前の段落','後の段落',inputs[4].contentText]) await expect(page.getByText(label,{exact:true})).toBeVisible();
      await expect(page.locator('.assistant-markdown pre').filter({hasText:'説明用サンプル'})).toHaveCount(1);
      const raw=widgets.filter({hasText:'囲まれた回答'}).locator('details');
      await raw.locator('summary').click();
      await expect(raw.locator('pre')).toHaveText([fence+'openui-lang',source('囲まれた回答'),fence].join('\n'),{useInnerText:false});
      for(const item of inputs) expect(server.ctx.db.getMessage(user.userId,item.id)?.contentText).toBe(item.contentText);
    }
  } finally { await server.cleanup(); }
});

test('native intent is a preview; only a second click can submit visible text, never hidden context',async({page})=>{
  const server=await createTestServer({installDocRuntime:'off'});
  try{
    const user=await registerAndSeedAgy(server,'openui_action');
    const create=await user.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'明示操作'});
    const chatId=create.data.chat.id;
    const source=['root = Col([send, link, copy])','copy = Button("コピーの用意", Action([@CopyToClipboard("コピーする本文")]))','send = Button("次を選ぶ", Action([@ToAssistant("見える本文", {extra:"送信しない値"})]))','link = Button("参照先", Action([@OpenUrl("https://example.invalid/reference")]))'].join('\n');
    server.ctx.db.createMessage({id:'intent',chatId,userId:user.userId,role:'assistant',status:'completed',contentText:source});
    const sent:unknown[]=[];
    const copied:string[]=[];
    await page.exposeFunction('observeOpenUiCopy',(value:string)=>{copied.push(value);});
    await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async(text:string)=>{
      await (window as unknown as {observeOpenUiCopy:(value:string)=>Promise<void>}).observeOpenUiCopy(text);
    }}}));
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
    await widget.getByRole('button',{name:'コピーの用意',exact:true}).click();
    await expect(intent.locator('pre')).toHaveText('コピーする本文');
    expect(copied).toEqual([]);
    await intent.getByRole('button',{name:'この本文をコピー',exact:true}).click();
    await expect.poll(()=>copied).toEqual(['コピーする本文']);
    await intent.getByRole('button',{name:'閉じる',exact:true}).click();
    await widget.getByRole('button',{name:'参照先',exact:true}).click();
    await expect(intent.getByRole('link')).toHaveAttribute('href','https://example.invalid/reference');
    await intent.getByRole('button',{name:'キャンセル',exact:true}).click();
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
      server.ctx.db.createMessage({id:'image-'+status,chatId,userId:user.userId,role:'assistant',status,contentText:'root = Col([Image('+JSON.stringify(path)+', "'+status+'")])'});
    }
    const hosts:string[]=[],fileGets:string[]=[];
    await page.route('https://example.invalid/**',route=>{hosts.push(route.request().url());return route.abort();});
    page.on('request',req=>{const path=new URL(req.url()).pathname;if(req.method()==='GET'&&path.endsWith('/content'))fileGets.push(path);});
    const source=['root = Col([local, other, remote])','local = Image('+JSON.stringify(current)+', "同じチャットの画像")','other = Image('+JSON.stringify(outside)+', "他のチャットの画像")','remote = Image("https://example.invalid/sample.png", "外部画像")'].join('\n');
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
    server.ctx.db.createMessage({id:'original-button',chatId:a,userId:user.userId,role:'assistant',status:'completed',contentText:'root = Col([Button("準備", Action([@ToAssistant("元の会話に限る")]))])'});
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
