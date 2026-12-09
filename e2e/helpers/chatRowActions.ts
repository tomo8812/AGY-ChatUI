import type { Locator, Page } from '@playwright/test';

type RowAction = 'rename' | 'delete';

function actionName(title: string, action: RowAction) {
  return action === 'rename' ? `「${title}」の名前を変更` : `「${title}」を削除`;
}

export async function chatRowAction(
  page: Page,
  row: Locator,
  title: string,
  action: RowAction,
  openBy: 'click' | 'tap' | 'Enter' = 'click',
) {
  const overflow = row.locator('.chat-row-actions-trigger');
  if (await overflow.count()) {
    if (await overflow.getAttribute('aria-expanded') !== 'true') {
      if (openBy === 'Enter') await overflow.press('Enter');
      else await overflow[openBy]();
    }
    return page.getByRole('dialog', { name: `「${title}」の操作`, exact: true })
      .getByRole('button', { name: actionName(title, action), exact: true });
  }
  await row.hover();
  return row.getByRole('button', { name: actionName(title, action), exact: true });
}

export function deleteBusyControl(row: Locator, title: string) {
  return row.locator('.chat-row-actions-trigger').or(row.getByRole('button', { name: actionName(title, 'delete'), exact: true }));
}
