import { contrast, cssColors } from './helpers/colorContrast.js';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

type Theme = 'light' | 'dark';
async function colors(locator: Locator) {
  return locator.evaluate(node => {
    const style = getComputedStyle(node);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    const layers: string[] = [];
    for (let el: Element | null = node; el; el = el.parentElement) {
      const bg = getComputedStyle(el).backgroundColor;
      if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') layers.push(bg);
    }
    ctx.fillStyle = getComputedStyle(document.documentElement).colorScheme === 'dark' ? '#202020' : '#ffffff';
    ctx.fillRect(0, 0, 1, 1);
    for (let i = layers.length - 1; i >= 0; i--) {
      ctx.fillStyle = layers[i];
      ctx.fillRect(0, 0, 1, 1);
    }
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return { fg: style.color, bg: `rgb(${r}, ${g}, ${b})`, border: style.borderTopColor, focus: style.outlineColor };
  });
}

async function selectTheme(page: Page, mode: Theme) {
  await expect(page.locator('.header-bar')).toBeVisible();
  if ((page.viewportSize()?.width ?? 1280) < 700 && !(await page.locator('.sidebar.open').isVisible())) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await settings.getByRole('button', { name: '一般', exact: true }).click();
  const theme = settings.locator('.chat-choice:has(#settings-theme) [role="button"]');
  const label = mode === 'dark' ? 'ダーク' : 'ライト';
  await theme.click();
  await page.getByRole('option', { name: label, exact: true }).click();
  await expect(theme).toContainText(label);
  await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
  await settings.getByRole('button', { name: '閉じる', exact: true }).click();
  await expect(settings).toHaveCount(0);
  if (await page.locator('.sidebar.open').isVisible()) {
    const backdrop = page.locator('.sidebar-backdrop');
    const bounds = await backdrop.boundingBox();
    if (bounds) await backdrop.click({ position: { x: bounds.width - 8, y: 12 } });
  }
}

const fixture = [
  '### 週間見通し',
  '選択した表示や入力は、ライトとダークを切り替えても保持します。',
  '',
  '<ui state={{"goal":68,"label":"標準","view":"trend"}}>',
  '  <ui:card id="theme-card" title="今週の計画">',
  '    <ui:badge id="theme-status" tone="success" dot={true} label="予定どおり" />',
  '    <ui:badge id="theme-warning" tone="warning" dot={true} label="金曜日に確認" />',
  '    <ui:text_input id="theme-field" bind="label" label="シナリオ名" />',
  '    <ui:button id="theme-action" variant="primary" label="予測を進める" onClick={[{"type":"increment_state","key":"goal","deltaExpr":"1"}]} />',
  '    <ui:progress id="theme-progress" label="進捗" value={$state.goal} max={100} showPercent={true} />',
  '    <ui:tabs id="theme-tabs" bind="view">',
  '      <ui:tab id="trend" label="推移">',
  '        <ui:chart id="theme-chart" chartType="bar" categories={["月","火","水","木"]} series={[{"key":"plan","label":"計画","data":[44,56,62,68]},{"key":"actual","label":"実績","data":[42,53,59,66]}]} />',
  '      </ui:tab>',
  '      <ui:tab id="notes" label="補足"><ui:text>ローカル状態は維持されます。</ui:text></ui:tab>',
  '    </ui:tabs>',
  '  </ui:card>',
  '</ui>',
].join('\n');

test('light and dark share readable app and widget tokens, with stable UI state', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.emulateMedia({ colorScheme: 'light' });
    const { client, userId } = await registerAndSeedAgy(app, 'qa_theme', 'user:qa-theme');
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '週間計画' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    app.ctx.db.createMessage({
      userId, chatId, id: 'qa-theme-user', role: 'user', contentText: '今週の推移と進捗を確認したいです。', status: 'completed',
    });
    app.ctx.db.createMessage({
      userId, chatId, id: 'qa-theme-demo', role: 'assistant', contentText: fixture, status: 'completed',
    });
    await page.goto(new URL('/?chatId=' + chatId, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill('qa_theme');
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const document = page.locator('.rich-document');
    const field = document.getByRole('textbox', { name: 'シナリオ名' });
    const action = document.getByRole('button', { name: '予測を進める' });
    const progress = document.getByRole('progressbar');
    const progressValue = 'value';
    const chartTab = document.getByRole('tab', { name: '推移' });
    const header = page.locator('.header-bar');
    const bubble = page.locator('.user-bubble');
    const surface = document.locator('.rich-panel').first();
    await expect(document).toBeVisible();
    await expect(field).toHaveValue('標準');
    await field.fill('確認用');
    await action.click();
    await expect(progress).toHaveAttribute(progressValue, '69');
    await document.getByRole('tab', { name: '補足' }).click();
    await expect(document.getByText('ローカル状態は維持されます。')).toBeVisible();

    const measurements: Record<string, unknown> = {};
    for (const mode of ['light', 'dark'] as const) {
      await selectTheme(page, mode);
      await expect(field).toHaveValue('確認用');
      await expect(progress).toHaveAttribute(progressValue, '69');
      await expect(document.getByRole('tab', { name: '補足' })).toHaveAttribute('aria-selected', 'true');
      await chartTab.click();
      await expect(document.locator('.rich-chart svg')).toBeVisible();

      const chrome = await colors(header);
      const body = await colors(page.locator('body'));
      const composerHint = await page.locator('.composer-box textarea').evaluate(input => {
        const hint = getComputedStyle(input, '::placeholder');
        return {
          fg: hint.color, bg: getComputedStyle(input.closest('.composer-box')!).backgroundColor,
          opacity: Number(hint.opacity),
        };
      });
      const textBubble = await colors(bubble);
      const fieldColors = await colors(field);
      const buttonColors = await colors(action);
      const panel = await colors(surface);
      const badge = await colors(document.getByText('予定どおり', { exact: true }));
      const warning = await colors(document.getByText('金曜日に確認', { exact: true }));
      const selectedTab = await colors(chartTab);
      const style = await document.evaluate(node => {
        const css = getComputedStyle(node);
        return {
          series: Array.from({ length: 6 }, (_, i) => css.getPropertyValue('--rich-series' + (i + 1)).trim()),
          scheme: css.colorScheme,
        };
      });
      expect(style.scheme).toBe(mode);
      const [chromeSurface, bodySurface] = await cssColors(page, [chrome.bg, body.bg]);
      expect(chromeSurface).toBe(bodySurface);
      expect(composerHint.opacity).toBe(1);
      for (const item of [body, composerHint, textBubble, fieldColors, buttonColors, badge, warning, selectedTab]) {
        const [foreground, background] = await cssColors(page, [item.fg, item.bg]);
        expect(contrast(foreground, background), JSON.stringify(item)).toBeGreaterThanOrEqual(4.5);
      }
      const [fieldBorder, fieldSurface, panelSurface, ...series] = await cssColors(page, [fieldColors.border, fieldColors.bg, panel.bg, ...style.series]);
      expect(contrast(fieldBorder, fieldSurface)).toBeGreaterThanOrEqual(3);
      for (const paint of series) expect(contrast(paint, panelSurface)).toBeGreaterThanOrEqual(3);
      const marks = document.locator('[data-rich-chart-mark="bar"]');
      await expect(marks).toHaveCount(8);
      const chartFills = await marks.evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).fill))]);
      const fills = await cssColors(page, chartFills);
      expect(fills).toEqual(series.slice(0, 2));
      const legend = document.locator('.rich-chart-legend');
      await expect(legend).toContainText('計画');
      await expect(legend).toContainText('実績');
      const legendColors = await legend.locator('i').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
      expect(await cssColors(page, legendColors)).toEqual(fills);
      const progressInk = await progress.evaluate(node => {
        if (node instanceof HTMLProgressElement) return getComputedStyle(node).accentColor;
        const fill = node.firstElementChild;
        if (!fill) throw new Error('Progress fill is missing');
        return getComputedStyle(fill).backgroundColor;
      });
      const [progressColor] = await cssColors(page, [progressInk]);
      expect(contrast(progressColor, panelSurface)).toBeGreaterThanOrEqual(3);
      expect(fills).not.toContain(progressColor);
      await page.keyboard.press('Tab');
      await action.focus();
      await expect(action).toBeFocused();
      await expect(action).toHaveCSS('outline-style', 'solid');
      await expect(action).toHaveCSS('outline-width', '2px');
      const [focusColor] = await cssColors(page, [(await colors(action)).focus]);
      expect(contrast(focusColor, panelSurface)).toBeGreaterThanOrEqual(3);
      measurements[mode] = { body, composerHint, textBubble, fieldColors, buttonColors, badge, warning, selectedTab, chartFills, ...style };
      await page.screenshot({ path: info.outputPath('chatui-' + mode + '.png'), animations: 'disabled' });
      await document.getByRole('tab', { name: '補足' }).click();
    }

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(document).toBeVisible();
    await test.info().attach('computed theme colors', { body: JSON.stringify(measurements, null, 2), contentType: 'application/json' });
  } finally {
    await app.cleanup();
  }
});
