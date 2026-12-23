import { expect, type Locator, type Page } from '@playwright/test';

// Exercise the shipped keyboard equivalent on mobile; gesture tests separately check
// long-press timing, cancellation and scrolling. The PC path still uses its inline action.
export async function sidebarAction(page: Page, row: Locator, title: string, action: 'rename' | 'delete' | 'project-settings') {
  const mobile = await page.evaluate(() => document.documentElement.dataset.layoutMode === 'mobile');
  if (!mobile) {
    await row.hover();
    const name = action === 'project-settings' ? 'プロジェクト設定・資料編集'
      : action === 'rename' ? `「${title}」の名前を変更` : `「${title}」を削除`;
    return row.getByRole('button', { name, exact: true });
  }
  const origin = row.locator(action === 'project-settings' ? '.project-row-main' : '.chat-item-main');
  // WebKit's press() can focus the off-screen row before a touch-open has
  // made the drawer interactive. Wait for the real opening state, not a timer.
  await expect(page.locator('#main-sidebar')).toHaveClass(/\bopen\b/);
  await origin.scrollIntoViewIfNeeded();
  await expect(origin).toBeInViewport({ ratio: 0.85 });
  await origin.press('Shift+F10');
  const dialog = page.getByRole('dialog', { name: `「${title}」の操作`, exact: true });
  await expect(dialog).toBeVisible();
  return dialog.getByRole('button', { name: action === 'project-settings' ? 'プロジェクト設定'
    : action === 'rename' ? '名前を変更' : '削除', exact: true });
}
