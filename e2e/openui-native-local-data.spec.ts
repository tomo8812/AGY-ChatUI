import { expect, test } from '@playwright/test';

test('renderer replays local Query and Mutation responses without writes or network', async ({ page }, info) => {
  const source = [
    'root = Col([Text(readback.label), Text(effect.status), Button("記録を再生", Action([@Run(effect)]))])',
    'readback = Query("task.read", {name:"local"}, {label:"未接続の値"})',
    'effect = Mutation("task.update", {done:true})',
  ].join('\n');
  const external: string[] = [];
  const writes: string[] = [];
  const errors: string[] = [];
  const url = 'http://127.0.0.1:4174/?kind=openui-renderer';
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== new URL(url).origin) {
      external.push(request.url());
      return route.abort();
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method())) writes.push(request.method() + ' ' + request.url());
    return route.continue();
  });
  await page.addInitScript(fixture => { window.__openUiRendererFixture = fixture; }, source);
  await page.goto(url);

  const widget = page.locator('[data-native-openui]');
  const surface = widget.locator('.agy-openui-surface');
  const data = widget.locator('details.agy-openui-local-data');
  const detached = 'データ未接続（回答内の初期値を表示）';
  const ready = 'ローカルの応答データを使用中';
  await expect(surface.getByText('未接続の値', { exact: true })).toBeVisible();
  await expect(surface.getByText('idle', { exact: true })).toBeVisible();
  await expect(data.locator('summary')).toHaveText(detached);
  await data.locator('summary').click();
  const file = data.getByLabel('ローカルの応答 JSON');
  async function select(responses: {tool: string; arguments: object; result: unknown}[]) {
    await file.setInputFiles({ name: 'local-responses.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ responses })) });
  }
  await select([{ tool: 'a.different.tool', arguments: {}, result: { label: '表示しない値' } }]);
  await expect(data.getByRole('alert')).toBeVisible();
  await expect(data.locator('summary')).toHaveText(detached);
  await expect(surface.getByText('未接続の値', { exact: true })).toBeVisible();
  await select([
    { tool: 'task.read', arguments: { name: 'other' }, result: { label: '別の引数の値' } },
    { tool: 'task.read', arguments: { name: 'local' }, result: { label: '端末内の値' } },
    { tool: 'task.update', arguments: { done: true }, result: { updated: true } },
  ]);
  await expect(data.locator('summary')).toHaveText(ready);
  await expect(surface.getByText('端末内の値', { exact: true })).toBeVisible();
  await expect(surface.getByText('別の引数の値', { exact: true })).toHaveCount(0);
  await expect(surface.getByText('idle', { exact: true })).toBeVisible();
  const replay = surface.getByRole('button', { name: '記録を再生', exact: true });
  if (info.project.use.hasTouch) await replay.tap(); else await replay.click();
  await expect(surface.getByText('success', { exact: true })).toBeVisible();
  if (process.env.AGY_QA_SCREENSHOTS === '1') {
    await page.screenshot({ path: info.outputPath('local-query-and-mutation-success.png') });
  }
  await page.reload();
  await expect(data.locator('summary')).toHaveText(detached);
  await expect(surface.getByText('未接続の値', { exact: true })).toBeVisible();
  await expect(surface.getByText('idle', { exact: true })).toBeVisible();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});
