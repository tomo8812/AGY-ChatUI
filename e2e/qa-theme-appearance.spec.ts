import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

type Theme = 'light' | 'dark';
type RGB = [number, number, number];

function rgb(value: string): RGB {
  if (/^#[\da-f]{6}$/i.test(value.trim())) {
    return value.trim().slice(1).match(/../g)!.map(n => parseInt(n, 16)) as RGB;
  }
  const match = /^rgba?\(\s*(\d+)[, ]+\s*(\d+)[, ]+\s*(\d+)/.exec(value.trim());
  if (!match) throw new Error('Expected an opaque sRGB color, got ' + value);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function light(value: string) {
  return rgb(value)
    .map(component => component / 255)
    .map(component => component <= .04045 ? component / 12.92 : ((component + .055) / 1.055) ** 2.4)
    .reduce((sum, component, i) => sum + component * [0.2126, 0.7152, 0.0722][i], 0);
}

function contrast(foreground: string, background: string) {
  const fg = light(foreground);
  const bg = light(background);
  return (Math.max(fg, bg) + .05) / (Math.min(fg, bg) + .05);
}

async function colors(locator: Locator) {
  return locator.evaluate(node => {
    const style = getComputedStyle(node);
    let bg = style.backgroundColor;
    for (let parent = node.parentElement; bg === 'rgba(0, 0, 0, 0)' && parent; parent = parent.parentElement) {
      bg = getComputedStyle(parent).backgroundColor;
    }
    return { fg: style.color, bg, border: style.borderTopColor, focus: style.outlineColor };
  });
}

async function selectTheme(page: Page, mode: Theme) {
  await expect(page.locator('.header-bar')).toBeVisible();
  if ((page.viewportSize()?.width ?? 1280) < 700 && !(await page.locator('.sidebar.open').isVisible())) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  }
  await page.getByRole('button', { name: '設定を開く', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await settings.getByRole('button', { name: '表示と通知', exact: true }).click();
  const name = mode === 'light' ? 'ライト' : 'ダーク';
  await settings.getByRole('button', { name: /^外観テーマ:/ }).click();
  await settings.getByRole('option', { name, exact: true }).click();
  await expect(settings.getByRole('button', { name: '外観テーマ: ' + name, exact: true })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
  const back = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });
  if (await back.isVisible()) await back.click();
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
    const chartTab = document.getByRole('tab', { name: '推移' });
    const header = page.locator('.header-bar');
    const bubble = page.locator('.user-bubble');
    const surface = document.locator('.rich-panel').first();
    await expect(document).toBeVisible();
    await expect(field).toHaveValue('標準');
    await field.fill('確認用');
    await action.click();
    await expect(progress).toHaveAttribute('value', '69');
    await document.getByRole('tab', { name: '補足' }).click();
    await expect(document.getByText('ローカル状態は維持されます。')).toBeVisible();

    const measurements: Record<string, unknown> = {};
    for (const mode of ['light', 'dark'] as const) {
      await selectTheme(page, mode);
      await expect(field).toHaveValue('確認用');
      await expect(progress).toHaveAttribute('value', '69');
      await expect(document.getByRole('tab', { name: '補足' })).toHaveAttribute('aria-selected', 'true');
      await chartTab.click();
      await expect(document.locator('.rich-chart svg')).toBeVisible();

      const chrome = await colors(header);
      const body = await colors(page.locator('body'));
      const [layoutMode, deviceClass] = await page.locator('html').evaluate(root => [root.dataset.layoutMode, root.dataset.deviceClass]);
      const iosPresentation = layoutMode === 'mobile' && deviceClass === 'mobile-touch';
      const canvas = iosPresentation ? await colors(page.locator('.main-pane')) : body;
      const composerHint = await page.locator('.composer-box textarea').evaluate(input => {
        const hint = getComputedStyle(input, '::placeholder');
        const surface = getComputedStyle(input.closest('.composer-box')!).backgroundColor;
        const canvas = window.document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const pixel = canvas.getContext('2d', { willReadFrequently: true })!;
        // The dock can now pass a little of the content underneath. Exercise
        // actual browser compositing against both luminance extremes rather
        // than interpreting a transparent CSS value as an opaque RGB triplet.
        const over = (background: string) => {
          pixel.fillStyle = background;
          pixel.fillRect(0, 0, 1, 1);
          pixel.fillStyle = surface;
          pixel.fillRect(0, 0, 1, 1);
          const [red, green, blue] = pixel.getImageData(0, 0, 1, 1).data;
          return `rgb(${red}, ${green}, ${blue})`;
        };
        return {
          fg: hint.color, bg: surface, overBlack: over('#000'), overWhite: over('#fff'),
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
      const expectedBody = layoutMode === 'desktop'
        ? (mode === 'light' ? [255, 255, 255] : [33, 33, 33])
        : (mode === 'light' ? [255, 255, 255] : [32, 32, 32]);
      expect(rgb(body.bg)).toEqual(expectedBody);
      const expectedCanvas = iosPresentation
        ? (mode === 'light' ? [255, 255, 255] : [0, 0, 0])
        : expectedBody;
      expect(rgb(canvas.bg)).toEqual(expectedCanvas);
      // On the touch layout the translucent header floats over main-pane,
      // not the base document's different background behind that pane.
      expect(rgb(chrome.bg)).toEqual(expectedCanvas);
      expect(composerHint.opacity).toBe(1);
      const hintLuminance = light(composerHint.fg);
      const backgroundBounds = [light(composerHint.overBlack), light(composerHint.overWhite)];
      const leastHintContrast = hintLuminance >= backgroundBounds[0] && hintLuminance <= backgroundBounds[1]
        ? 1 : Math.min(contrast(composerHint.fg, composerHint.overBlack), contrast(composerHint.fg, composerHint.overWhite));
      expect(leastHintContrast).toBeGreaterThanOrEqual(4.5);
      if (iosPresentation) expect(composerHint.overBlack).not.toBe(composerHint.overWhite);
      for (const item of [body, canvas, textBubble, fieldColors, buttonColors, badge, warning, selectedTab]) {
        expect(contrast(item.fg, item.bg)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(fieldColors.border, fieldColors.bg)).toBeGreaterThanOrEqual(3);
      for (const paint of style.series) expect(contrast(paint, panel.bg)).toBeGreaterThanOrEqual(3);
      const marks = document.locator('[data-rich-chart-mark="bar"]');
      await expect(marks).toHaveCount(8);
      const chartFills = await marks.evaluateAll(nodes => [...new Set(nodes.map(node => getComputedStyle(node).fill))]);
      expect(chartFills.map(rgb)).toEqual(style.series.slice(0, 2).map(rgb));
      const legend = document.locator('.rich-chart-legend');
      await expect(legend).toContainText('計画');
      await expect(legend).toContainText('実績');
      const legendColors = await legend.locator('i').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).backgroundColor));
      expect(legendColors.map(rgb)).toEqual(chartFills.map(rgb));
      const progressInk = await progress.evaluate(node => getComputedStyle(node).accentColor);
      await expect(progress).toHaveCSS('color', progressInk);
      expect(contrast(progressInk, panel.bg)).toBeGreaterThanOrEqual(3);
      expect(chartFills.map(rgb)).not.toContainEqual(rgb(progressInk));
      await page.keyboard.press('Tab');
      await action.focus();
      await expect(action).toBeFocused();
      await expect(action).toHaveCSS('outline-style', 'solid');
      await expect(action).toHaveCSS('outline-width', '2px');
      expect(contrast((await colors(action)).focus, panel.bg)).toBeGreaterThanOrEqual(3);
      measurements[mode] = { body, canvas, composerHint: { ...composerHint, leastContrast: leastHintContrast }, textBubble, fieldColors, buttonColors, badge, warning, selectedTab, chartFills, ...style };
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
