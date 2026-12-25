import {expect,test} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

test('the single settings back action waits for a real catalog detail request and returns without selecting a row',async({page})=>{
  const app=await createTestServer({installDocRuntime:'off'});
  let release=()=>{};
  try{
    const {client}=await registerAndSeedAgy(app,'settings_back_busy');
    const created=await client.request('POST','/api/skills',{scope:'global',slug:'nav-fixture',name:'nav-fixture',description:'Navigation fixture',instructions:'Fixture'});
    expect(created.status).toBeLessThan(300);
    expect(created.status).toBeGreaterThanOrEqual(200);
    const wait=new Promise<void>(resolve=>release=resolve);
    await page.route('**/api/skills/global/nav-fixture?**',async route=>{
      if(route.request().method()==='GET')await wait;
      await route.continue();
    });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill('settings_back_busy');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button',{name:'ログイン',exact:true}).click();
    const open=page.getByRole('button',{name:'設定を開く',exact:true});
    if((page.viewportSize()?.width??1280)<700&&!await open.isVisible())await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
    await open.click();
    const modal=page.getByRole('dialog',{name:'設定',exact:true});
    await modal.getByRole('button',{name:'スキル',exact:true}).click();
    const row=modal.getByRole('button',{name:'nav-fixture',exact:true});
    const search=modal.getByRole('searchbox',{name:'スキルを検索'});
    await search.fill('nav-fixture');
    await row.click();
    const back=modal.locator('[data-screen-back]');
    await expect(back).toHaveCount(1);
    await expect(back).toHaveAttribute('aria-label','一覧に戻る');
    await expect(back).toBeDisabled();
    await expect(modal.getByRole('button',{name:'設定に戻る',exact:true})).toHaveCount(0);
    await back.evaluate((el:HTMLButtonElement)=>el.click());
    await expect(back).toBeDisabled();
    await expect(search).not.toBeVisible();
    release();
    await expect(back).toBeEnabled();
    await expect(back).not.toBeFocused();
    await expect(modal.getByLabel('説明（必須）')).toHaveValue('Navigation fixture');
    await back.click();
    await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
    await expect(row).not.toBeFocused();
    await expect(search).toHaveValue('nav-fixture');
    await expect(modal.locator('[data-catalog-back]')).toHaveCount(0);
  }finally{release();await app.cleanup();}
});
