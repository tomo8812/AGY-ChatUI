import { expect, type Page } from '@playwright/test';

export const composerActions = (page: Page) => page.getByRole('button', {name:'添付とスキル',exact:true});
export const composerAction = (page:Page, name:string) => page.getByRole('group',{name:'添付とスキル',exact:true}).getByRole('button',{name,exact:true});
export async function chooseComposerAction(page: Page, name: string, mode: 'pointer'|'keyboard' = 'pointer') {
  const trigger = composerActions(page);
  const choice = composerAction(page,name);
  if (!(await choice.isVisible())) {
    if (mode==='keyboard') await trigger.press('Enter');
    else await trigger.click();
  }
  await expect(choice).toBeVisible();
  if (mode==='keyboard') await choice.press('Enter');
  else await choice.click();
}

export async function openFreshDraft(page: Page) {
  const compact = (await page.locator('html').getAttribute('data-layout-mode')) === 'mobile';
  if (!compact) {
    await page.locator('#main-sidebar').getByRole('button',{name:'新規チャット',exact:true}).click();
    return;
  }
  const trigger=page.getByRole('button',{name:'チャット操作',exact:true});
  const fresh=page.getByRole('button',{name:'新しいチャット',exact:true});
  if (!(await fresh.isVisible())) await trigger.click();
  await expect(fresh).toBeVisible();
  await fresh.click();
}

/** The native compact shell doesn't show a disabled arrow for an empty draft.
 * Require a usable composer and no in-flight stop control in both layouts. */
export async function expectIdleComposer(page:Page) {
  const input=page.getByRole('textbox',{name:'メッセージ',exact:true});
  await expect(input).toBeVisible();
  await expect(input).toBeEnabled();
  await expect(page.getByRole('button',{name:/^(生成を停止|待機を取り消す)$/})).toHaveCount(0);
  await expect(page.locator('.composer-box button[type="submit"]')).toBeDisabled();
}
