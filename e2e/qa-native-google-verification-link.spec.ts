import { expect, test } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi.js';

// Published CLI URL shape (unversioned path, raw callback, valueless flag).
// No user's contact information or live token is included in this fixture.
const nativeUrl = 'https://accounts.google.com/signin/continue?sarp=1&scc=1&continue=https://developers.google.com/gemini-code-assist/auth/auth_success_gemini&plt=FAKE-FOR-TEST&flowName=GlifWebSignIn&authuser';

test('the quota UI opens and copies the unmodified native Google CLI link', async ({ page, context, isMobile }, info) => {
  await installMockApi(page);
  let refreshed = false;
  let directReads = 0;
  await page.route((url) => ['/api/quota', '/api/quota/refresh'].includes(url.pathname), route => {
    directReads += 1;
    const manualRefresh = new URL(route.request().url()).pathname.endsWith('/refresh')
      && route.request().postDataJSON()?.auto !== true;
    if (manualRefresh) refreshed = true;
    return route.fulfill({ json: { quota: {
      userId: 'user_1', status: refreshed ? 'ok' : 'error',
      fetchedAt: Date.now(),
      buckets: refreshed ? [{ model: 'gemini-2.5-pro', group: 'Gemini', remainingPercent: 84,
        usedPercent: 16, remainingLabel: '84%', resetAt: null, status: 'ok' }] : [],
      rawSummary: refreshed ? 'Gemini 2.5 Pro: 84%' : null,
      errorMessage: refreshed ? null : 'Verify your account',
      accountAction: refreshed ? undefined : { kind: 'verify-account', url: nativeUrl, remainingMs: 299_000 },
    } } });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { document.documentElement.dataset.copiedNativeUrl = value; },
    } });
  });
  const providerVisits: string[] = [];
  await context.route('https://accounts.google.com/**', route => {
    providerVisits.push(route.request().url());
    return route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Mocked Google verification only</title>' });
  });
  const normalLoginRequests: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/agy/login/')) normalLoginRequests.push(request.url());
  });
  await page.goto('/');
  const quota = page.getByTitle('アカウント別の利用枠を確認', { exact: true });
  await (isMobile ? quota.tap() : quota.click());
  const dialog = page.getByRole('dialog', { name: '利用枠とアカウント状態' });
  await expect(dialog).toBeVisible();
  expect(directReads).toBeGreaterThan(0);
  await dialog.screenshot({ path: info.outputPath('quota-native-url.png'), animations: 'disabled', scale: 'css' });
  const open = dialog.getByRole('link', { name: 'Googleで確認', exact: true });
  await expect(open).toHaveAttribute('href', nativeUrl);
  await expect(open).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(dialog.getByRole('textbox', { name: '認証コード' })).toHaveCount(0);
  const copy = dialog.getByRole('button', { name: 'リンクをコピー', exact: true });
  await (isMobile ? copy.tap() : copy.click());
  await expect(page.locator('html')).toHaveAttribute('data-copied-native-url', nativeUrl);
  const opened = page.waitForEvent('popup');
  await (isMobile ? open.tap() : open.click());
  const popup = await opened;
  await expect(popup).toHaveTitle('Mocked Google verification only');
  expect(providerVisits).toEqual([nativeUrl]);
  await popup.close();
  expect(refreshed).toBe(false);
  const update = dialog.getByRole('button', { name: '確認後に利用枠を更新', exact: true });
  await (isMobile ? update.tap() : update.click());
  await expect(dialog.getByText('残り84%', { exact: true })).toBeVisible();
  await expect(open).toHaveCount(0);
  expect(normalLoginRequests).toEqual([]);
});
