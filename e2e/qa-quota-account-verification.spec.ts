import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import type { QuotaSnapshotRecord } from '../web/src/types';
import { installMockApi } from './fixtures/mockApi';

const userId = 'user_1';
const callback = 'https://developers.google.com/gemini-code-assist/auth/auth_success_gemini';
const verifyUrl = 'https://accounts.google.com/v3/signin/continue?' +
  new URLSearchParams({ plt: 'synthetic-not-a-login-token', continue: callback, sarp: '1', flowName: 'GlifWebSignIn' });

const verification = (url: string | null, fetchedAt = Date.now()): QuotaSnapshotRecord => ({
  userId, status: 'error', buckets: [], rawSummary: null, errorMessage: 'Eligibility check failed',
  fetchedAt, accountAction: { kind: 'verify-account', url },
});

async function quotaFixture(page: Page, readQuota: () => QuotaSnapshotRecord, onManualRefresh?: () => void) {
  await installMockApi(page);
  await page.route(url => ['/api/quota', '/api/quota/refresh'].includes(url.pathname), route => {
    if (new URL(route.request().url()).pathname.endsWith('/refresh') && route.request().postDataJSON()?.auto !== true) {
      onManualRefresh?.();
    }
    return route.fulfill({ json: { quota: readQuota() } });
  });
}

async function openQuota(page: Page) {
  await page.getByTitle('アカウント別の利用枠を確認', { exact: true }).click();
  return page.getByRole('dialog', { name: '利用枠とアカウント状態' });
}

test('Google verification opens the original provider URL, copies it, and updates only after a quota refresh', async ({ page, context, isMobile }, info) => {
  let refreshed = 0;
  const original = verification(verifyUrl);
  const ready: QuotaSnapshotRecord = { ...original, status: 'ok', rawSummary: 'Gemini 2.5 Pro: 84%',
    errorMessage: null, accountAction: undefined, fetchedAt: original.fetchedAt + 1,
    buckets: [{ model: 'gemini-2.5-pro', group: 'Gemini', remainingPercent: 84, usedPercent: 16,
      remainingLabel: '84%', resetAt: null, status: 'ok' }],
  };
  await quotaFixture(page, () => refreshed ? ready : original, () => { refreshed++; });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async (value: string) => { document.documentElement.dataset.fixtureCopied = value; },
    } });
  });
  // Test the navigation boundary without contacting Google or using real credentials.
  const visits: { url: string; referer?: string }[] = [];
  await context.route('https://accounts.google.com/**', route => {
    visits.push({ url: route.request().url(), referer: route.request().headers().referer });
    return route.fulfill({ contentType: 'text/html', body: '<title>Provider fixture, no live login</title>' });
  });
  const loginCalls: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/agy/login/')) loginCalls.push(request.url());
  });
  await page.goto('/');
  const panel = await openQuota(page);
  const open = panel.getByRole('link', { name: 'Googleで確認', exact: true });
  await expect(open).toHaveAttribute('href', verifyUrl);
  await expect(open).toHaveAttribute('target', '_blank');
  await expect(open).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(open).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect(panel.getByRole('textbox', { name: '認証コード' })).toHaveCount(0);
  await panel.screenshot({ path: info.outputPath('quota-account-verification.png'), animations: 'disabled' });
  if (isMobile) expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await panel.getByRole('button', { name: 'リンクをコピー', exact: true }).click();
  await expect(panel.getByText('リンクをコピーしました。', { exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-fixture-copied', verifyUrl);
  const popupPromise = page.waitForEvent('popup');
  await open.click();
  const popup = await popupPromise;
  await expect(popup).toHaveTitle('Provider fixture, no live login');
  expect(visits).toEqual([{ url: verifyUrl, referer: undefined }]);
  await popup.close();
  expect(refreshed).toBe(0);
  await expect(panel.getByText('Google アカウントの確認が必要です。')).toBeVisible();
  await panel.getByRole('button', { name: '確認後に利用枠を更新', exact: true }).click();
  await expect(panel.getByText('残り84%', { exact: true })).toBeVisible();
  await expect(open).toHaveCount(0);
  expect(refreshed).toBe(1);
  expect(loginCalls).toEqual([]);
});

test('clipboard denial provides a selectable, read-only link on the device', async ({ page }) => {
  const original = verification(verifyUrl);
  await quotaFixture(page, () => original);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: async () => { throw new Error('Clipboard denied in fixture'); },
    } });
  });
  await page.goto('/');
  const panel = await openQuota(page);
  await panel.getByRole('button', { name: 'リンクをコピー', exact: true }).click();
  const field = panel.getByRole('textbox', { name: 'Google 確認リンク', exact: true });
  await expect(field).toHaveValue(verifyUrl);
  await expect(field).toHaveAttribute('readonly', '');
  await expect(field).toBeFocused();
  expect(await field.evaluate((input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]))
    .toEqual([0, verifyUrl.length]);
});

for (const [description, url, offset] of [
  ['missing', null, 0],
  ['wrong origin', verifyUrl.replace('accounts.google.com', 'login.unit.test'), 0],
  ['wrong return URL', verifyUrl.replace('developers.google.com', 'wrong.unit.test'), 0],
  ['extra redirect parameter', verifyUrl + '&redirect_uri=https://wrong.unit.test', 0],
  ['expired', verifyUrl, 6 * 60_000],
] as const) {
  test(`${description} Google verification links do not create an authentication flow`, async ({ page }) => {
    const original = verification(url, Date.now() - offset);
    await quotaFixture(page, () => original);
    await page.goto('/');
    const panel = await openQuota(page);
    await expect(panel.getByText('Google の確認リンクを取得できませんでした。利用枠を更新してください。')).toBeVisible();
    await expect(panel.getByRole('button', { name: '利用枠を更新', exact: true })).toBeVisible();
    await expect(panel.getByRole('link')).toHaveCount(0);
    await expect(panel.getByRole('textbox')).toHaveCount(0);
  });
}

test('WebSocket status cannot insert a verification URL or obscure the same direct API result', async ({ page }) => {
  const original = verification(verifyUrl);
  await quotaFixture(page, () => original);
  let socket: WebSocketRoute | undefined;
  let seq = 0;
  await page.routeWebSocket('**/api/ws*', route => {
    socket = route;
    route.send(JSON.stringify({ kind: 'hello', userId, clientId: 'verify-link-test',
      latestSeq: seq, latestUserSeq: seq, resyncRequired: false, events: [] }));
  });
  const send = (type: string, payload: Record<string, unknown>) => socket!.send(JSON.stringify({
    kind: 'event', event: { eventId: `verify-${++seq}`, userSeq: seq, seq, userId, chatId: null,
      runId: null, type, payload, createdAt: Date.now() },
  }));
  await page.goto('/');
  const panel = await openQuota(page);
  const open = panel.getByRole('link', { name: 'Googleで確認', exact: true });
  await expect(open).toHaveAttribute('href', verifyUrl);
  await expect.poll(() => Boolean(socket)).toBe(true);
  // The second durable event gives positive evidence that the same-snapshot event was processed.
  send('quota.updated', { quota: verification(null, original.fetchedAt) });
  send('project.created', { project: { id: 'ws_delivery_verified', userId, name: 'WS delivery verified',
    description: '', files: [], createdAt: Date.now(), updatedAt: Date.now() } });
  await expect(page.getByText('WS delivery verified', { exact: true })).toBeAttached();
  await expect(open).toHaveAttribute('href', verifyUrl);
  send('quota.updated', { quota: verification(verifyUrl, original.fetchedAt + 1) });
  await expect(open).toHaveCount(0);
  await expect(panel.getByText('Google の確認リンクを取得できませんでした。利用枠を更新してください。')).toBeVisible();
});

for (const hours of [-12, 12]) {
  test(`Google verification survives a ${hours}h device-clock offset and expires on schedule`, async ({ page }) => {
    const serverTime = Date.now();
    const original = verification(verifyUrl, serverTime);
    // A fixed offset does not fast-forward app polling, session timers, or the browser.
    await page.addInitScript(offset => {
      const nativeNow = Date.now.bind(Date);
      Date.now = () => nativeNow() + offset;
    }, hours * 3_600_000);
    let expiresAt = Date.now() + 60_000;
    let manual = 0;
    await quotaFixture(page, () => ({ ...original,
      accountAction: { ...original.accountAction!, remainingMs: Math.max(0, expiresAt - Date.now()) },
    }), () => { manual++; expiresAt = Date.now() + 1_500; });
    await page.goto('/');
    const panel = await openQuota(page);
    const link = panel.getByRole('link', { name: 'Googleで確認', exact: true });
    await expect(link).toHaveAttribute('href', verifyUrl);
    await panel.getByRole('button', { name: '確認後に利用枠を更新', exact: true }).click();
    await expect.poll(() => manual).toBe(1);
    await expect(link).toHaveCount(0);
    await expect(panel.getByRole('button', { name: '利用枠を更新', exact: true })).toBeVisible();
  });
}
