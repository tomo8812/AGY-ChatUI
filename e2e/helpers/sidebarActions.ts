import { expect, type Locator, type Page } from '@playwright/test';

// Exercise the shipped keyboard equivalent on mobile; gesture tests separately check
// long-press timing, cancellation and scrolling. PC uses the row menu.
export async function sidebarAction(page: Page, row: Locator, title: string, action: 'rename' | 'delete' | 'project-settings' | 'project-home') {
  const mobile = await page.evaluate(() => document.documentElement.dataset.layoutMode === 'mobile');
  if (!mobile) {
    await row.hover();
    await row.getByRole('button', { name: '「' + title + '」の操作', exact: true }).click();
  } else {
    const origin = row.locator(action.startsWith('project-') ? '.project-row-main' : '.chat-item-main');
    await expect(page.locator('#main-sidebar')).toHaveClass(/\bopen\b/);
    await origin.scrollIntoViewIfNeeded();
    await expect(origin).toBeInViewport({ ratio: 0.85 });
    await origin.press('Shift+F10');
  }
  const dialog = page.getByRole('dialog', { name: `「${title}」の操作`, exact: true });
  await expect(dialog).toBeVisible();
  return dialog.getByRole('button', { name: action === 'project-home' ? 'プロジェクトホーム' : action === 'project-settings' ? 'プロジェクト設定'
    : action === 'rename' ? '名前を変更' : '削除', exact: true });
}
