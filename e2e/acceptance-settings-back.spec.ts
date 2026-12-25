import {expect,test,type Locator} from '@playwright/test';
import {createTestServer,registerAndSeedAgy} from '../server/tests/helpers/test-harness.js';

async function assertBack(modal:Locator,label:string|null){
  const back=modal.locator('[data-screen-back]');
  const nav=modal.locator('[data-screen-navigation]');
  await expect(nav).toHaveCount(1);
  await expect(back).toHaveCount(label?1:0);
  await expect(modal.getByRole('button',{name:'閉じる',exact:true})).toHaveCount(label?0:1);
  await expect(modal.locator('[data-catalog-back],.catalog-back,.settings-previous')).toHaveCount(0);
  await expect(nav).toHaveAttribute('aria-label',label??'閉じる');
  await expect(nav).toBeVisible();
  // Let the real entrance animation finish before measuring painted bounds.
  await expect(modal).not.toHaveAttribute('data-viewer-motion','settling');
  const bounds=await nav.evaluate(el=>{
    const b=el.getBoundingClientRect(),i=el.querySelector('svg')!.getBoundingClientRect(),h=el.closest('header')!;
    const r=h.getBoundingClientRect();
    return {isInHeader:b.top>=r.top-1&&b.bottom<=r.bottom+1,left:b.left-r.left,
      centered:Math.max(Math.abs((i.left+i.right-b.left-b.right)/2),Math.abs((i.top+i.bottom-b.top-b.bottom)/2)),
      width:b.width,height:b.height,iconWidth:i.width,iconHeight:i.height};
  });
  expect(bounds.isInHeader).toBe(true);
  expect(bounds.left).toBeLessThanOrEqual(24);
  expect(bounds.centered).toBeLessThan(2);
  expect([bounds.width,bounds.height,bounds.iconWidth,bounds.iconHeight]).toEqual([44,44,20,20]);
  return back;
}
for(const theme of ['light','dark'] as const){
  test(`settings uses the single nearest-parent back action (${theme})`,async({page},testInfo)=>{
    const app=await createTestServer({installDocRuntime:'off'});
    try{
      const {client}=await registerAndSeedAgy(app,'settings_back_actor');
      await client.request('PATCH','/api/preferences',{theme,hapticFeedback:true,notifyOnResponse:false});
      await page.goto(app.baseUrl);
      await page.getByLabel('ユーザー名').fill('settings_back_actor');
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button',{name:'ログイン',exact:true}).click();
      const mobile=(page.viewportSize()?.width??1280)<700;
      const openSettings=page.getByRole('button',{name:'設定を開く',exact:true});
      if(mobile&&!await openSettings.isVisible())await page.getByRole('button',{name:'メニューを開く',exact:true}).click();
      await openSettings.click();
      const modal=page.getByRole('dialog',{name:'設定',exact:true});
      await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
      await assertBack(modal,null);
      const skills=modal.getByRole('button',{name:'スキル',exact:true});
      await skills.click();
      const parentLabel=mobile?'設定に戻る':null;
      await assertBack(modal,parentLabel);
      const skillSearch=modal.getByRole('searchbox',{name:'スキルを検索'});
      await skillSearch.fill('残す検索');
      const newSkill=modal.getByRole('button',{name:'新規スキルを作成',exact:true});
      await newSkill.click();
      const back=await assertBack(modal,'一覧に戻る');
      await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
      await modal.getByLabel('説明（必須）').fill('一時入力');
      await modal.screenshot({path:testInfo.outputPath('skill-editor-'+theme+'.png')});
      await back.click();
      await expect(skillSearch).toHaveValue('残す検索');
      await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
      await assertBack(modal,parentLabel);
      if(mobile){
        await modal.locator('[data-screen-back]').click();
        await assertBack(modal,null);
        await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
      }
      const mcp=modal.getByRole('button',{name:'MCP',exact:true});
      await mcp.click();
      await assertBack(modal,parentLabel);
      const mcpSearch=modal.getByRole('searchbox',{name:'MCP を検索'});
      await mcpSearch.fill('保持');
      const importButton=modal.getByRole('button',{name:'JSON 取込',exact:true});
      await importButton.click();
      await assertBack(modal,'一覧に戻る');
      await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
      const json=modal.getByLabel('JSON 設定',{exact:true});
      await json.fill('{"temporary":"draft"}');
      await modal.screenshot({path:testInfo.outputPath('mcp-editor-'+theme+'.png')});
      // Desktop's permanent rail can move to an unrelated page without
      // exposing an inactive editor's Back action. Its editor state remains
      // owned by MCP until the actual Back action executes.
      if(!mobile){
        await skills.click();
        await assertBack(modal,null);
        await expect(skillSearch).toHaveValue('残す検索');
        await mcp.click();
        await assertBack(modal,'一覧に戻る');
        await expect(json).toHaveValue('{"temporary":"draft"}');
      }
      await back.click();
      await expect(mcpSearch).toHaveValue('保持');
      await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
      await assertBack(modal,parentLabel);
      await importButton.click();
      await expect(json).toHaveValue('');
      await back.click();
      if(mobile){
        await modal.locator('[data-screen-back]').click();
        await assertBack(modal,null);
        await expect(modal.locator('[data-dialog-surface]')).toBeFocused();
      }
      await modal.getByRole('button',{name:'閉じる',exact:true}).click();
      await expect(modal).toHaveCount(0);
    }finally{await app.cleanup();}
  });
}
