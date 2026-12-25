import {expect,test,type Page} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

async function openSettings(page:Page){
  const sidebar=page.locator('#main-sidebar');
  const trigger=page.getByRole('button',{name:'メニューを開く',exact:true});
  if(await trigger.isVisible()&&!(await sidebar.evaluate(el=>el.classList.contains('open'))))await trigger.click();
  const avatar=sidebar.getByRole('button',{name:'設定を開く',exact:true});
  await expect(avatar).toHaveAttribute('title','設定を開く');
  await expect(avatar.locator('.avatar-status-badge')).toHaveCount(0);
  await avatar.click();
  const dialog=page.getByRole('dialog',{name:'設定',exact:true});
  await expect(dialog).toBeVisible();
  return dialog;
}

for(const theme of ['light','dark'] as const){
  test(`settings owns connected account and callback feedback without duplicate values (${theme})`,async({page},testInfo)=>{
    test.setTimeout(90_000);
    const app=await createTestServer({installDocRuntime:'off',allowPrivateMcpUrls:true});
    try{
      const username='settings_information_owner',account='owner-information@example.test';
      const {client}=await registerAndSeedAgy(app,username,account);
      await client.request('PATCH','/api/preferences',{theme});
      for(const name of ['oauth-info-one','oauth-info-two']){
        const res=await client.request('POST','/api/mcp/servers',{name,scope:'shared',transport:'http',url:app.baseUrl+'/fixture-mcp',authType:'oauth'});
        expect(res.status).toBe(201);
      }
      await page.addInitScript(()=>{
        const state={fail:true,copied:''};
        Object.assign(window,{__callbackCopy:state});
        Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
          writeText:async(value:string)=>{if(state.fail)throw new DOMException('Clipboard denied','NotAllowedError');state.copied=value;}
        }});
      });
      await page.goto(app.baseUrl);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button',{name:'ログイン',exact:true}).click();
      await expect(page.locator('.header-bar')).toBeVisible();
      let modal=await openSettings(page);
      await modal.getByRole('button',{name:'Antigravity',exact:true}).click();
      await expect(modal.getByText(account,{exact:true})).toHaveCount(1);
      await expect(modal.getByText('認証済み',{exact:true})).toBeVisible();
      await modal.screenshot({path:testInfo.outputPath('account.png')});
      await modal.getByRole('button',{name:'閉じる',exact:true}).click();
      await expect(modal).toHaveCount(0);
      modal=await openSettings(page);
      await modal.getByRole('button',{name:'MCP',exact:true}).click();
      await modal.getByRole('button',{name:'oauth-info-one',exact:true}).click();
      const badges=modal.locator('.mcp-auth-title .mcp-badge');
      await expect(badges).toHaveText(['HTTP','未認証']);
      const row=modal.locator('.mcp-callback-row');
      const code=row.locator('code');
      await expect(code).toBeVisible();
      const url=(await code.innerText()).trim();
      expect(url).toContain('/api/mcp/oauth/callback');
      await row.getByRole('button',{name:'コピー',exact:true}).click();
      await expect(row.getByRole('alert')).toHaveText(/コピーできませんでした/);
      await expect(modal.getByText(url,{exact:true})).toHaveCount(1);
      expect(await code.evaluate(el=>{
        const range=document.createRange();range.selectNodeContents(el);
        const s=window.getSelection()!;s.removeAllRanges();s.addRange(range);
        const text=s.toString();s.removeAllRanges();return getComputedStyle(el).userSelect!=='none'&&text===el.textContent;
      })).toBe(true);
      await expect(row.getByRole('alert')).toBeInViewport();
      await modal.screenshot({path:testInfo.outputPath('callback-denied.png')});
      await page.evaluate(()=>{(window as unknown as {__callbackCopy:{fail:boolean}}).__callbackCopy.fail=false;});
      await row.getByRole('button',{name:'コピー',exact:true}).click();
      await expect(row.getByRole('status')).toContainText('コピーしました');
      await expect(row.getByRole('alert')).toHaveCount(0);
      expect(await page.evaluate(()=>(window as unknown as {__callbackCopy:{copied:string}}).__callbackCopy.copied)).toBe(url);
      await modal.getByRole('button',{name:'一覧に戻る',exact:true}).click();
      await modal.getByRole('button',{name:'oauth-info-two',exact:true}).click();
      await expect(row.getByRole('status')).toHaveCount(0);
      await expect(row.getByRole('alert')).toHaveCount(0);
      await expect(badges).toHaveText(['HTTP','未認証']);
      await modal.getByRole('button',{name:'閉じる',exact:true}).click();
      await expect(modal).toHaveCount(0);
      modal=await openSettings(page);
      await modal.getByRole('button',{name:'Antigravity',exact:true}).click();
      page.once('dialog',d=>d.accept());
      await modal.getByRole('button',{name:'連携解除',exact:true}).click();
      await expect(page.getByRole('heading',{name:'Antigravity に接続',exact:true})).toBeVisible();
      await expect(page.locator('#main-sidebar')).toHaveCount(0);
    }finally{await app.cleanup();}
  });
}
