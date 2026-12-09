import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('switching Antigravity authentication starts at the existing method without starting a request',async ({page},info)=>{
 const app=await createTestServer({installDocRuntime:'off'});
 try{
  const {userId}=await registerAndSeedAgy(app,'reauth_method','Gemini QA');
  const p=app.ctx.db.getAgyProfile(userId)!;
  await fs.writeFile(path.join(p.profileDir,'.mock-agy-auth.json'),JSON.stringify({authenticated:true,label:p.accountLabel,method:'gemini-api-key'}));
  app.ctx.db.updateAgyProfile(userId,{authMethod:'gemini-api-key'});
  const requests:string[]=[];
  page.on('request',req=>{if(req.method()==='POST'&&req.url().includes('/api/agy/')) requests.push(req.url());});
  await page.goto(app.baseUrl);
  await page.getByLabel('ユーザー名').fill('reauth_method');
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button',{name:'ログイン',exact:true}).click();
  if(info.project.name==='iphone-webkit') await page.getByRole('button',{name:'メニューを開く',exact:true}).tap();
  await page.getByRole('button',{name:'設定を開く',exact:true}).click();
  const settings=page.getByRole('dialog',{name:'設定',exact:true});
  await settings.getByRole('button',{name:'Antigravity 連携',exact:true}).click();
  await settings.getByText('Antigravity アカウント連携',{exact:true}).click();
  await expect(settings.getByText('方式: Gemini API キー')).toBeVisible();
  await settings.getByRole('button',{name:'アカウント切替 / 再認証',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Antigravity に接続',exact:true});
  const key=dialog.getByRole('tab',{name:'Gemini API Key'});
  const google=dialog.getByRole('tab',{name:'Google アカウント'});
  await expect(key).toHaveAttribute('aria-selected','true');
  await dialog.locator('.modal-card').screenshot({path:info.outputPath('reauth.png'),scale:'css'});
  await google.click();
  await expect(google).toHaveAttribute('aria-selected','true');
  expect(requests).toEqual([]);
  expect(app.ctx.db.getAgyProfile(userId)?.authMethod).toBe('gemini-api-key');
 } finally {await app.cleanup();}
});
