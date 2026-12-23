import { contrast, cssColors, luminance } from './helpers/colorContrast.js';
import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const background = (el: Locator) => el.evaluate(node => getComputedStyle(node).backgroundColor);
const color = (el: Locator) => el.evaluate(node => getComputedStyle(node).color);

const answer = [
  '<ui state={{enabled:false,checked:false,mode:"a",scope:"a",amount:65}}>',
  '<ui:toggle label="プレビュー" bind="enabled" />',
  '<ui:checkbox label="候補を含める" bind="checked" />',
  '<ui:radio_group label="優先順位" bind="mode" options={[{value:"a",label:"標準"},{value:"b",label:"優先"}]} />',
  '<ui:segmented label="対象" bind="scope" options={[{value:"a",label:"全件"},{value:"b",label:"今回"}]} />',
  '<ui:slider bind="amount" label="表示量" min={0} max={100} />',
  '<ui:checklist items={[{id:"ready",title:"準備完了",checked:true}]} />',
  '</ui>',
].join('\n');

for (const mode of ['dark', 'light'] as const) {
  test(`normal chat and answer controls use coherent selection colors in ${mode}`, async ({ page, isMobile }, info) => {
    const readContrast = async (foreground: string, background: string) => {
      const [fg, bg] = await cssColors(page, [foreground, background]);
      return contrast(fg, bg);
    };
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const app = await createTestServer({ installDocRuntime: 'off' });
    try {
      const { userId, client } = await registerAndSeedAgy(app, 'theme_contrast_actor');
      const created = await client.request<{ chat:{id:string} }>('POST', '/api/chats', { title: 'テーマ確認' });
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id;
      const name = '状態一覧.csv';
      const { artifact } = await app.ctx.artifactService.createArtifact({
        userId, chatId, scopeKind: 'chat', relPath: name,
        content: Buffer.from('状態,件数\n対応中,3\n完了,7\n'), actorKind: 'ai',
      });
      app.ctx.db.createMessage({
        id: 'theme-controls', userId, chatId, role: 'assistant', status: 'completed',
        contentText: answer + `\n\n[${name}](${name})`, artifactIds: [artifact.id],
      });
      await page.goto(app.baseUrl + '/?chatId=' + chatId);
      await page.getByLabel('ユーザー名').fill('theme_contrast_actor');
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button', { name: 'ログイン', exact: true }).click();

      if (isMobile) await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
      await page.locator('.sidebar').getByRole('button', { name: '設定を開く', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '設定', exact: true });
      await dialog.getByRole('button', { name: '一般', exact: true }).click();
      const theme = dialog.getByRole('combobox', { name: '外観', exact: true });
      await theme.selectOption(mode);
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      await expect(theme).toHaveValue(mode);
      const setting = dialog.getByRole('switch', { name: '生成停止時に振動', exact: true });
      // Desktop keeps the original button. Konsta on mobile wraps the same
      // accessible switch around its own track and thumb.
      const shell = isMobile ? setting.locator('..') : setting;
      const track = isMobile ? shell.locator('.agy-settings-toggle-track').last() : shell;
      const thumb = shell.locator(isMobile ? '.agy-settings-toggle-thumb' : '.toggle-switch-thumb');
      if (await setting.getAttribute('aria-checked') === 'true') await setting.click();
      await expect(setting).toHaveAttribute('aria-checked', 'false');
      const offTrack = await background(track);
      const offThumb = await background(thumb);
      const left = (await thumb.boundingBox())!.x;
      await setting.press('Space');
      await expect(setting).toHaveAttribute('aria-checked', 'true');
      await expect.poll(async () => (await thumb.boundingBox())!.x - left).toBeGreaterThan(16);
      const onTrack = await background(track);
      const onThumb = await background(thumb);
      const row = shell.locator('..');
      await row.screenshot({ path: info.outputPath(`toggle-${mode}.png`), animations: 'disabled' });
      const [thumbColor, trackColor] = await cssColors(page, [onThumb, onTrack]);
      expect(luminance(thumbColor)).toBeGreaterThan(luminance(trackColor));
      expect(await readContrast(onTrack, onThumb)).toBeGreaterThan(4.5);
      expect(await readContrast(offTrack, offThumb)).toBeGreaterThan(4.5);
      expect(onTrack).not.toBe(offTrack);
      expect(await readContrast(await color(theme), await background(theme))).toBeGreaterThan(4.5);
      const panelSurface = await background(dialog.locator('.modal-card'));
      const edge = await track.evaluate(el => getComputedStyle(el).boxShadow.match(/rgba?\([^)]*\)/)?.[0] ?? '');
      expect(await readContrast(edge, panelSurface)).toBeGreaterThan(3);
      await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
      if (isMobile) await page.getByRole('button', { name: 'サイドバーを閉じる', exact: true }).click();

      const rich = page.locator('.rich-document');
      const richToggle = rich.getByRole('switch', { name: 'プレビュー' });
      await richToggle.click();
      await expect(richToggle).toBeChecked();
      const answerTrack = isMobile ? richToggle.locator('..').locator('.agy-settings-toggle-track').last() : richToggle;
      const checkedTrack = await background(answerTrack);
      const checkedThumb = isMobile ? await background(richToggle.locator('..').locator('.agy-settings-toggle-thumb'))
        : await richToggle.evaluate(el => getComputedStyle(el, '::before').backgroundColor);
      expect(await readContrast(checkedThumb, checkedTrack)).toBeGreaterThanOrEqual(3);
      const checkbox = rich.getByRole('checkbox', { name: '候補を含める' });
      await checkbox.click();
      await expect(checkbox).toBeChecked();
      const checkboxFill = await background(isMobile ? checkbox.locator('..').locator('i') : checkbox);
      const checkInk = isMobile ? await color(checkbox.locator('..').locator('i'))
        : await color(checkbox.locator('svg'));
      expect(await readContrast(checkInk, checkboxFill)).toBeGreaterThanOrEqual(3);
      const canvasBg = await page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--bg-canvas').trim());
      const radio = rich.getByRole('radio', { name: '優先' });
      await radio.click();
      await expect(radio).toBeChecked();
      expect(await readContrast(
        isMobile ? await background(radio.locator('..').locator('i'))
          : await radio.locator('.openui-radio-item-path').evaluate(el => getComputedStyle(el).fill),
        canvasBg,
      )).toBeGreaterThan(3);
      const segment = rich.getByRole('radio', { name: '今回' });
      await segment.click();
      if (isMobile) {
        expect(await readContrast(await color(segment), await background(segment))).toBeGreaterThan(4.5);
      } else {
        expect(await readContrast(await color(segment.locator('..').locator('.openui-radio-item-label')), canvasBg)).toBeGreaterThan(4.5);
        expect(await readContrast(await segment.locator('.openui-radio-item-path').evaluate(el => getComputedStyle(el).fill), canvasBg)).toBeGreaterThan(3);
      }
      const range=rich.locator('[data-v1-konsta=range]');
      expect(await background(isMobile?range.locator(':scope > span').nth(1):rich.locator('.rich-range-fill'))).not.toBe(await background(isMobile?range.locator(':scope > span').first():rich.locator('.rich-range-rail')));
      const mark = rich.locator('.rich-checklist-mark');
      expect(await readContrast(await color(mark), await background(mark))).toBeGreaterThanOrEqual(3);
      await rich.screenshot({ path: info.outputPath(`answer-${mode}.png`), animations: 'disabled' });

      await page.getByRole('textbox', { name: 'メッセージ', exact: true }).focus();
      await page.locator('.effort-trigger-btn').click();
      const effort = page.getByRole('dialog', { name: '推論レベル (Effort)' });
      expect(await background(effort.locator('.effort-pill-fill'))).toBe(onTrack);
      expect(await background(effort.locator('.effort-pill-thumb'))).toBe(onThumb);
      await page.keyboard.press('Escape');
      await expect(effort).toBeHidden();

      await page.locator('.workspace-file-link').filter({ hasText: name }).click();
      const workspace = page.getByRole('dialog', { name, exact: true });
      const grid = workspace.locator('.workspace-virtual-grid');
      const cell = grid.getByText('対応中', { exact: true });
      await expect(cell).toBeVisible();
      expect(await readContrast(await color(cell), await background(grid))).toBeGreaterThan(4.5);
      await workspace.getByRole('button', { name: '閉じる', exact: true }).click();

      const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      await composer.fill('[ELICITATION_FORM]');
      await page.getByRole('button', { name: '送信', exact: true }).click();
      const question = page.getByRole('region', { name: 'エージェントからの質問' });
      const indicator = question.getByRole('switch', { name: 'Strictモード' }).locator('.question-choice-indicator');
      await expect(indicator).toBeVisible();
      expect(await background(indicator)).toBe(onTrack);
      expect(await color(indicator)).toBe(onThumb);
      expect(await readContrast(await color(indicator), await background(indicator))).toBeGreaterThan(4.5);
      if (!isMobile && mode === 'dark') {
        await page.emulateMedia({ forcedColors: 'active' });
        await expect(richToggle).toHaveCSS('appearance', 'auto');
        await expect(checkbox).toHaveCSS('appearance', 'auto');
      }
    } finally { await app.cleanup(); }
  });
}
