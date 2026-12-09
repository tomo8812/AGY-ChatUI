import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

function luminance(color: string) {
  const hex = color.length === 4 ? color.slice(1).replace(/./g, digit => digit + digit) : color.slice(1);
  const rgb = color.startsWith('#') ? hex.match(/../g)?.map(value => parseInt(value, 16))
    : color.match(/[\d.]+/g)?.slice(0, 3).map(Number);
  if (rgb?.length !== 3) throw new Error('Expected computed RGB: ' + color);
  const [r, g, b] = rgb.map(value => value / 255).map(c =>
    c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string) {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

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
      await dialog.getByRole('button', { name: '表示と通知', exact: true }).click();
      const themeName = mode === 'dark' ? 'ダーク' : 'ライト';
      const menu = dialog.getByRole('button', { name: /^外観テーマ:/ });
      await menu.click();
      await dialog.getByRole('option', { name: themeName, exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
      await expect(menu).toHaveAccessibleName('外観テーマ: ' + themeName);
      await menu.click();
      const theme = dialog.getByRole('option', { name: themeName, exact: true });
      await expect(theme).toHaveAttribute('aria-selected', 'true');
      const pickerSurface = await background(dialog.getByRole('listbox', { name: '外観テーマの選択肢' }));
      expect(contrast(await color(theme), pickerSurface)).toBeGreaterThan(4.5);
      await theme.press('Escape');
      const setting = dialog.getByRole('switch', { name: '生成停止時に振動でフィードバックする', exact: true });
      const thumb = setting.locator('.toggle-switch-thumb');
      if (await setting.getAttribute('aria-checked') === 'true') await setting.click();
      await expect(setting).toHaveAttribute('aria-checked', 'false');
      const offTrack = await background(setting);
      const offThumb = await background(thumb);
      const left = (await thumb.boundingBox())!.x;
      await setting.press('Space');
      await expect(setting).toHaveAttribute('aria-checked', 'true');
      await expect.poll(async () => (await thumb.boundingBox())!.x - left).toBeGreaterThan(16);
      const onTrack = await background(setting);
      const onThumb = await background(thumb);
      const row = setting.locator('..');
      await row.screenshot({ path: info.outputPath(`toggle-${mode}.png`), animations: 'disabled' });
      expect(luminance(onThumb)).toBeGreaterThan(luminance(onTrack));
      expect(contrast(onTrack, onThumb)).toBeGreaterThan(4.5);
      expect(contrast(offTrack, offThumb)).toBeGreaterThan(4.5);
      expect(onTrack).not.toBe(offTrack);
      expect(onThumb).toBe(offThumb);
      const [onR, onG, onB] = onTrack.match(/\d+/g)!.slice(0, 3).map(Number);
      expect(onG - Math.max(onR, onB)).toBeGreaterThan(25);
      const panelSurface = await background(dialog.locator('.modal-card'));
      const edge = await setting.evaluate(el => getComputedStyle(el).boxShadow.match(/rgba?\([^)]*\)/)?.[0] ?? '');
      expect(contrast(edge, panelSurface)).toBeGreaterThan(3);
      if (!isMobile && mode === 'dark') {
        await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
        const systemColors = await setting.evaluate(el => {
          const colors = ['ButtonFace', 'ButtonText', 'Highlight', 'HighlightText'] as const;
          const probe = document.createElement('span');
          probe.style.cssText = 'position:absolute;width:0;height:0;pointer-events:none;forced-color-adjust:none';
          el.parentElement!.append(probe);
          try {
            return Object.fromEntries(colors.map(name => {
              probe.style.backgroundColor = name;
              return [name, getComputedStyle(probe).backgroundColor];
            }));
          } finally { probe.remove(); }
        });
        await setting.press('Space');
        await expect(setting).toHaveAttribute('aria-checked', 'false');
        await expect(setting).toHaveCSS('background-color', systemColors.ButtonFace);
        await expect(thumb).toHaveCSS('background-color', systemColors.ButtonText);
        await setting.press('Space');
        await expect(setting).toHaveAttribute('aria-checked', 'true');
        await expect(setting).toHaveCSS('background-color', systemColors.Highlight);
        await expect(thumb).toHaveCSS('background-color', systemColors.HighlightText);
        await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' });
      }
      if (isMobile) await dialog.getByRole('button', { name: '設定一覧に戻る', exact: true }).click();
      await dialog.getByRole('button', { name: '閉じる', exact: true }).click();
      if (isMobile) await page.getByRole('button', { name: 'サイドバーを閉じる', exact: true }).click();

      const rich = page.locator('.rich-document');
      const desktopInline = await rich.evaluate(el => Boolean(el.closest('.rich-inline-block')) &&
        document.documentElement.dataset.layoutMode === 'desktop' &&
        matchMedia('(hover: hover) and (pointer: fine) and (forced-colors: none) and (prefers-contrast: no-preference)').matches);
      const richToggle = rich.getByRole('switch', { name: 'プレビュー' });
      await richToggle.click();
      await expect(richToggle).toBeChecked();
      const selectedTrack = await background(richToggle);
      const selectedMark = await richToggle.evaluate(el => getComputedStyle(el, '::before').backgroundColor);
      expect(contrast(selectedTrack, selectedMark)).toBeGreaterThan(4.5);
      expect(selectedTrack).not.toBe(onTrack);
      const checkbox = rich.getByRole('checkbox', { name: '候補を含める' });
      await checkbox.click();
      await expect(checkbox).toBeChecked();
      expect(await background(checkbox)).toBe(selectedTrack);
      expect(await checkbox.evaluate(el => getComputedStyle(el, '::before').borderBottomColor)).toBe(selectedMark);
      const radio = rich.getByRole('radio', { name: '優先' });
      await radio.click();
      await expect(radio).toBeChecked();
      expect(contrast(await radio.evaluate(el => getComputedStyle(el, '::before').backgroundColor),
        await page.locator('html').evaluate(el => getComputedStyle(el).getPropertyValue('--bg-canvas').trim())))
        .toBeGreaterThan(3);
      const segment = rich.getByRole('radio', { name: '今回' });
      await segment.click();
      const label = segment.locator('..');
      const segmentSurface = desktopInline && mode === 'dark'
        ? await label.locator('..').evaluate(el => getComputedStyle(el, '::before').backgroundColor)
        : await background(label);
      if (desktopInline && mode === 'dark') expect(segmentSurface).toBe('rgb(42, 42, 42)');
      expect(contrast(await color(label), segmentSurface)).toBeGreaterThan(4.5);
      expect(await background(rich.locator('.rich-range-fill'))).not.toBe(await background(rich.locator('.rich-range-rail')));
      const checklistMark = rich.locator('.rich-checklist-mark');
      const checklistFill = await background(checklistMark);
      if (isMobile && mode === 'dark') {
        // iPhone dark answer checklists deliberately use a neutral completion mark.
        const channels = checklistFill.match(/\d+/g)!.slice(0, 3);
        expect(new Set(channels).size).toBe(1);
        expect(checklistFill).not.toBe(selectedTrack);
        expect(contrast(checklistFill, await color(checklistMark))).toBeGreaterThan(4.5);
        await expect(rich.locator('.rich-list-row[data-checked="true"] .rich-list-copy > strong'))
          .toHaveCSS('text-decoration-line', 'line-through');
      } else if (desktopInline && mode === 'light') {
        // The reference desktop checklist uses a neutral mark; standalone
        // switches and checkboxes above still share the existing blue tone.
        expect(checklistFill).toBe('rgb(24, 24, 24)');
        expect(contrast(checklistFill, await color(checklistMark))).toBeGreaterThan(4.5);
      } else {
        expect(checklistFill).toBe(selectedTrack);
      }
      await rich.screenshot({ path: info.outputPath(`answer-${mode}.png`), animations: 'disabled' });

      await page.locator('.effort-trigger-btn').click();
      const effort = page.getByRole('dialog', { name: '推論レベル (Effort)' });
      expect(await background(effort.locator('.effort-pill-fill'))).toBe(selectedTrack);
      expect(await background(effort.locator('.effort-pill-thumb'))).toBe(selectedMark);
      await page.keyboard.press('Escape');
      await expect(effort).toBeHidden();

      await page.locator('.workspace-file-link').filter({ hasText: name }).click();
      const workspace = page.getByRole('dialog', { name, exact: true });
      const grid = workspace.locator('.workspace-virtual-grid');
      const cell = grid.getByText('対応中', { exact: true });
      await expect(cell).toBeVisible();
      expect(contrast(await color(cell), await background(grid))).toBeGreaterThan(4.5);
      await workspace.getByRole('button', { name: '閉じる', exact: true }).click();

      const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      await composer.fill('[ELICITATION_FORM]');
      await page.getByRole('button', { name: '送信', exact: true }).click();
      const question = page.getByRole('region', { name: 'エージェントからの質問' });
      const indicator = question.getByRole('switch', { name: 'Strictモード' }).locator('.question-choice-indicator');
      await expect(indicator).toBeVisible();
      expect(await background(indicator)).toBe(selectedTrack);
      expect(await color(indicator)).toBe(selectedMark);
      expect(contrast(await color(indicator), await background(indicator))).toBeGreaterThan(4.5);
      if (!isMobile && mode === 'dark') {
        await page.emulateMedia({ forcedColors: 'active' });
        await expect(richToggle).toHaveCSS('appearance', 'auto');
        await expect(checkbox).toHaveCSS('appearance', 'auto');
      }
    } finally { await app.cleanup(); }
  });
}
