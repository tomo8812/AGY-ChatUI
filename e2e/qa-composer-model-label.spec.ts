import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi.js';

const variants = [
  ['Gemini 4Hydragen ', '4 Hydragen'],
  ['Gemini 4 Hydragen (Preview)', '4 Hydragen (Preview)'],
  ['gemini-4-hydragen', '4 Hydragen'],
  ['Gemini4Hydragen', '4 Hydragen'],
  ['Gemini 4 Hydrogen', '4 Hydragen'],
  ['Gemini 4Hydrogen', '4 Hydragen'],
  ['gemini-4-hydrogen', '4 Hydragen'],
  ['Gemini 4 Hydrogen (Preview)', '4 Hydragen (Preview)'],
  ['Gemini 4 Neon', '4Neon'],
  ['Gemini 4 Hydragon', '4 Hydragon'],
  ['Gemini 2.5 Pro', '2.5 Pro'],
] as const;

async function displayNativeModel(page: Page, nativeLabel: string, theme: 'light' | 'dark' = 'light') {
  const modelId = /hydrogen/i.test(nativeLabel) ? 'gemini-4-hydrogen' : 'gemini-4-hydragen';
  await installMockApi(page, { draftPreferences: { theme, defaultModelId: modelId, defaultEffortValue: 'high' } });
  await page.route('**/api/agy/options*', (route) => route.fulfill({ json: {
    sessionOptions: {
      configOptions: [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: modelId,
          options: [{ value: modelId, name: nativeLabel }] },
        { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: 'high',
          options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
      ],
      modelOptionId: 'model', effortOptionId: 'effort',
      currentModelId: modelId, currentEffortValue: 'high', availableCommands: [],
    },
  } }));
  await page.goto('/');
  const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await expect(input).toBeVisible();
  await input.focus();
  return page.locator('.composer-box .effort-trigger-btn');
}

for (const [nativeLabel, display] of variants) {
  test(`uses a readable composer model label for ${JSON.stringify(nativeLabel)}`, async ({ page }, info) => {
    const trigger = await displayNativeModel(page, nativeLabel);
    await expect(trigger).toBeVisible();
    const model = trigger.locator('.effort-trigger-label');
    const effort = trigger.locator('.effort-trigger-level');
    await expect(model).toHaveText(display);
    expect(await model.textContent()).toBe(display);
    await expect(effort).toHaveText('高');
    await expect(model).toHaveCSS('font-weight', '600');
    await expect(effort).toHaveCSS('font-weight', '500');
    if (display.startsWith('4 ')) {
      const spaceWidth = await model.evaluate(el => {
        const r = document.createRange();
        r.setStart(el.firstChild!, 1);
        r.setEnd(el.firstChild!, 2);
        return r.getBoundingClientRect().width;
      });
      expect(spaceWidth).toBeGreaterThanOrEqual(3);
    }
    if (nativeLabel === 'Gemini 4 Hydrogen') {
      const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      const touch = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
      await input.blur();
      if (touch) await input.tap();
      else await input.click();
      await expect(input).toBeFocused();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(page.getByRole('dialog', { name: '推論レベル (Effort)' })).toHaveCount(0);
      await page.locator('.composer-box').screenshot({ path: info.outputPath('model-label-with-space.png'), animations: 'disabled' });
      if (touch) await trigger.tap();
      else await trigger.click();
      const effortDialog = page.getByRole('dialog', { name: '推論レベル (Effort)' });
      await expect(effortDialog).toBeVisible();
      await effortDialog.getByRole('button', { name: nativeLabel }).click();
      await expect(page.getByRole('option', { name: nativeLabel })).toHaveAttribute('aria-selected', 'true');
    }
    // Keep provider labels in the native picker/accessible name; this is display-only.
    expect(await trigger.getAttribute('aria-label')).toContain('思考: 高');
  });
}
