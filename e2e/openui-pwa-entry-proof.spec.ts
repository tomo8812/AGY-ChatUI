import { expect, test } from '@playwright/test';
import fs from 'node:fs/promises';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
test.use({serviceWorkers:'allow'});

test('real AGY launch_url/worker, saved OpenUI answer and Konsta layout on mobile WebKit',async({page,context},info)=>{
  test.setTimeout(45_000);
  const dist=process.env.AGY_QA_DIST;
  test.skip(!dist,'Requires a frozen production dist.');
  const server=await createTestServer({installDocRuntime:'off',webDistDir:dist!});
  const source = '<col><define name="$checked" value="false" /><title>PWA save check</title>' +
    '<button :action="Action([@Set($checked, true)])">Update label</button>' +
    '<text :text="$checked ? &quot;The value changed&quot; : &quot;The original value&quot;" /></col>';
  try{
    const username='pwa_entry_proof';
    const owner=await registerAndSeedAgy(server,username);
    const res=await owner.client.request<{chat:{id:string}}>('POST','/api/chats',{title:'PWA launch verification'});
    const chat=res.data.chat.id;
    const id='pwa-verified-openui';
    server.ctx.db.createMessage({id,chatId:chat,userId:owner.userId,role:'assistant',status:'completed',contentText:source});
    const writes:string[]=[],external:string[]=[],errors:string[]=[];
    context.on('request',req=>{
      const u=new URL(req.url());
      if(u.origin===server.baseUrl&&req.method()==='POST'&&new RegExp('/api/chats/'+chat+'/(messages|artifacts)$').test(u.pathname))writes.push(u.pathname);
      if(/^https?:$/.test(u.protocol)&&u.origin!==server.baseUrl)external.push(u.origin);
    });
    await context.route(u=>/^https?:$/.test(u.protocol)&&u.origin!==server.baseUrl,r=>r.abort());
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(server.baseUrl+'/');
    const href=await page.locator('link[rel=manifest]').getAttribute('href');
    expect(href).toBeTruthy();
    const body=await page.evaluate(async p=>(await fetch(p!)).json(),href);
    expect(body.display).toBe('standalone');
    expect(new URL(body.start_url,server.baseUrl).origin).toBe(server.baseUrl);
    expect(new URL(body.start_url,server.baseUrl).pathname).toBe('/');
    expect(new URL(body.scope,server.baseUrl).pathname).toBe('/');
    await page.goto(new URL(body.start_url,server.baseUrl).href);
    await expect(page.getByLabel('ユーザー名')).toBeVisible();
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'メッセージ',exact:true})).toBeVisible();
    await expect.poll(()=>page.evaluate(async()=>Boolean((await navigator.serviceWorker.getRegistration())?.active)),{timeout:12000}).toBe(true);
    await page.goto(server.baseUrl+'/?chatId='+chat);
    const surface=page.locator('[data-native-openui] .agy-openui-surface');
    await expect(surface.getByText('The original value',{exact:true})).toBeVisible();
    const mobile=info.project.name==='iphone-webkit';
    await expect(surface.locator(mobile?'.agy-openui-ios.k-ios':'.agy-openui-desktop-pass-through')).toBeVisible();
    await surface.getByRole('button',{name:'Update label',exact:true}).click();
    await expect(surface.getByText('The value changed',{exact:true})).toBeVisible();
    expect(server.ctx.db.getMessage(owner.userId,id)?.contentText).toBe(source);
    await page.reload();
    await expect(surface.getByText('The original value',{exact:true})).toBeVisible();
    const state=await page.evaluate(()=>({standaloneMedia:matchMedia('(display-mode: standalone)').matches,
      navigatorStandalone:(navigator as Navigator & {standalone?:boolean}).standalone??null,
      hasServiceWorkerController:!!navigator.serviceWorker.controller}));
    expect(state.hasServiceWorkerController).toBe(true);
    expect(writes).toEqual([]);expect(external).toEqual([]);expect(errors).toEqual([]);
    const evidence=JSON.stringify({manifestDisplay:body.display,manifestStart:body.start_url,mode:state,physicalHomescreenLaunchVerified:false},null,2);
    await fs.writeFile(info.outputPath('browser-mode-not-homescreen.json'),evidence+'\n');
    await info.attach('browser-mode-not-homescreen', {body:evidence,contentType:'application/json'});
  }finally{await server.cleanup();}
});
