import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi.js';

test('mobile chrome uses Konsta and retains one native draft across toolbar and menu actions', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Touch layout');
  await installMockApi(page, { draftPreferences: { theme: 'dark' } });
  await page.goto('/');
  const pageRoot = page.locator('main.k-page');
  const input = pageRoot.getByRole('textbox', { name: 'メッセージ', exact: true });
  await expect(pageRoot.locator('header.k-navbar button.k-button').first()).toBeVisible();
  await expect(pageRoot.locator('header.k-navbar .k-glass button[aria-label="メニューを開く"]')).toBeVisible();
  await expect(pageRoot.locator('header.k-navbar .k-glass button[aria-label="新しいチャット"]')).toBeVisible();
  await expect(pageRoot.locator('.k-toolbar .k-toolbar-pane.k-glass')).toHaveCount(2);
  await expect(input).toHaveCount(1);
  const original = await input.elementHandle();
  await input.fill('未送信の下書き');
  await expect(pageRoot.locator('.k-toolbar-pane .effort-trigger-btn')).toHaveCount(0);
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(1, 3));
  const add = pageRoot.locator('.k-toolbar .k-button[aria-label="追加"]');
  await add.tap();
  await expect(pageRoot.getByRole('group', { name: '追加', exact: true })).toBeVisible();
  await expect(input).toBeFocused();
  expect(await input.evaluate((node, oldNode) => node === oldNode, original)).toBe(true);
  await expect(input).toHaveValue('未送信の下書き');
  expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([1, 3]);
  await expect(pageRoot.locator('button[type=submit].send-btn')).toHaveCount(1);
});

test('a true resize preserves the main element, native draft and selection; PC has no shell theme', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop browser resizes into mobile and back');
  await installMockApi(page);
  await page.goto('/');
  const html = page.locator('html');
  const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await input.fill('下書きを保持');
  await input.evaluate((node: HTMLTextAreaElement) => node.setSelectionRange(1, 4));
  const oldInput = await input.elementHandle();
  const main = page.locator('main.main-pane');
  const oldMain = await main.elementHandle();
  for (const [width, mode] of [[390, 'mobile'], [1280, 'desktop']] as const) {
    await page.setViewportSize({ width, height: 720 });
    await expect(html).toHaveAttribute('data-layout-mode', mode);
    await expect(main.locator('.k-navbar')).toHaveCount(mode === 'mobile' ? 1 : 0);
    expect(await main.evaluate((node, before) => node === before, oldMain)).toBe(true);
    expect(await input.evaluate((node, before) => node === before, oldInput)).toBe(true);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('下書きを保持');
    expect(await input.evaluate((node: HTMLTextAreaElement) => [node.selectionStart, node.selectionEnd])).toEqual([1, 4]);
  }
  await expect(main).toHaveAttribute('class', 'main-pane');
  await expect(main.locator('.k-toolbar,.k-button,.k-page')).toHaveCount(0);
  expect(await html.evaluate(node => getComputedStyle(node).getPropertyValue('--k-safe-area-top'))).toBe('');
});
