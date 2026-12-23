import { expect, test, type Page } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi.js';

// These test identity boundaries, not guesses about native model spellings.
const cases = [
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen', '4 Hydrogen'],
  ['other-id', 'Gemini 4 Hydrogen', '4 Hydrogen'],
  ['gemini-4-hydrogen', 'Gemini 2.5 Flash', '2.5 Flash'],
  ['custom-spaces', 'Gemini 4  Unlisted Model', '4  Unlisted Model'],
  ['custom-punctuation', '4-Future_Name (試験)', '4-Future_Name (試験)'],
  ['gemini-4-hydrogen-preview', 'Gemini 4 Hydrogen (Preview)', '4 Hydrogen (Preview)'],
  ['custom-brand', 'Other Gemini 4 Flash', 'Other Gemini 4 Flash'],
  ['gemini-unversioned', 'Gemini Flash', 'Gemini Flash'],
] as const;

async function displayNativeModel(
  page: Page, modelId: string, nativeLabel: string | null,
  otherOption?: { value: string; name: string },
  response: { savedModel?: string; currentEffort?: string } = {},
) {
  const { savedModel = modelId, currentEffort = 'high' } = response;
  await installMockApi(page, { draftPreferences: { theme: 'light', defaultModelId: savedModel, defaultEffortValue: 'high' } });
  await page.route('**/api/agy/options*', (route) => route.fulfill({ json: {
    sessionOptions: {
      configOptions: [
        { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: modelId,
          options: [...(nativeLabel === null ? [] : [{ value: modelId, name: nativeLabel }]), ...(otherOption ? [otherOption] : [])] },
        { id: 'effort', name: 'Effort', category: 'thought_level', type: 'select', currentValue: currentEffort,
          options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
      ],
      modelOptionId: 'model', effortOptionId: 'effort',
      currentModelId: modelId, currentEffortValue: currentEffort, availableCommands: [],
    },
  } }));
  await page.goto('/');
  const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
  await expect(input).toBeVisible();
  await input.focus();
  return page.locator('.composer-box .effort-trigger-btn');
}

for (const [modelId, nativeLabel, display] of cases) {
  test(`uses a readable composer model label for ${modelId} with ${nativeLabel}`, async ({ page }, info) => {
    const trigger = await displayNativeModel(page, modelId, nativeLabel);
    await expect(trigger).toBeVisible();
    const model = trigger.locator('.effort-trigger-label');
    const effort = trigger.locator('.effort-trigger-level');
    await expect(model).toHaveText(display);
    expect(await model.textContent()).toBe(display);
    await expect(effort).toHaveText('高');
    await expect(model).toHaveCSS('font-weight', '600');
    await expect(effort).toHaveCSS('font-weight', '500');
    if (nativeLabel === 'Gemini 4 Hydrogen') {
      const spaceWidth = await model.evaluate(el => {
        const r = document.createRange();
        r.setStart(el.firstChild!, 1);
        r.setEnd(el.firstChild!, 2);
        return r.getBoundingClientRect().width;
      });
      expect(spaceWidth).toBeGreaterThanOrEqual(3);
    }
    if (modelId === 'gemini-4-hydrogen' && nativeLabel === 'Gemini 4 Hydrogen') {
      const input = page.getByRole('textbox', { name: 'メッセージ', exact: true });
      const touch = await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches);
      await input.blur();
      if (touch) await input.tap();
      else await input.click();
      await expect(input).toBeFocused();
      await expect(trigger).toHaveAttribute('aria-expanded', 'false');
      await expect(trigger).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(page.getByRole('dialog', { name: '思考レベル' })).toHaveCount(0);
      await page.locator('.composer-box').screenshot({ path: info.outputPath('model-label-with-space.png'), animations: 'disabled' });
      if (touch) await trigger.tap();
      else await trigger.click();
      const effortDialog = page.getByRole('dialog', { name: '思考レベル' });
      await expect(effortDialog).toBeVisible();
      await effortDialog.locator('.reasoning-model').click();
      const details = page.getByRole('dialog', { name: '詳細設定' });
      await details.getByRole('button', { name: /^モデル/ }).click();
      await expect(details.getByRole('listbox').getByRole('option', { name: nativeLabel })).toHaveAttribute('aria-selected', 'true');
    }
    // Keep provider labels in the native picker/accessible name; this is display-only.
    expect(await trigger.getAttribute('aria-label')).toContain('思考レベル 高');
  });
}

test('an ID with no advertised option has no model label or compact label', async ({ page }) => {
  const trigger = await displayNativeModel(page, 'gemini-4-hydrogen', null);
  await expect(trigger.locator('.effort-trigger-label')).toHaveText('モデルを選択');
  await expect(trigger).not.toHaveAccessibleName(/gemini-4-hydrogen|Hydrogen/i);
});

test('choosing a model with compact text sends its native ID, not its display text', async ({ page }) => {
  const trigger = await displayNativeModel(page, 'another-model', 'Other model', {
    value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen',
  });
  await trigger.click();
  await page.getByRole('dialog', { name: '思考レベル' }).locator('.reasoning-model').click();
  const details = page.getByRole('dialog', { name: '詳細設定' });
  await details.getByRole('button', { name: /^モデル/ }).click();
  await page.route('**/api/preferences', route => route.fulfill({ status: 403, json: {error: 'test rejection'} }));
  const change = page.waitForRequest(req => new URL(req.url()).pathname === '/api/preferences' && req.method() === 'PATCH');
  await details.getByRole('listbox').getByRole('option', { name: 'Gemini 4 Hydrogen' }).click();
  expect((await change).postDataJSON()).toEqual({ defaultModelId: 'gemini-4-hydrogen' });
  await expect(trigger.locator('.effort-trigger-label')).toHaveText('Other model');
});

test('a refused but still offered saved default is probed, not displayed or submitted as current', async ({ page }) => {
  const saved = 'saved-opaque-model';
  const probe = page.waitForRequest(req => new URL(req.url()).pathname === '/api/agy/options');
  const trigger = await displayNativeModel(page, 'confirmed-opaque-model', 'Confirmed model', {
    value: saved, name: 'Saved model',
  }, { savedModel: saved, currentEffort: 'medium' });
  expect(new URL((await probe).url()).searchParams.get('modelId')).toBe(saved);
  await expect(trigger.locator('.effort-trigger-label')).toHaveText('Confirmed model');
  await expect(trigger.locator('.effort-trigger-level')).toHaveText('中');
  await trigger.click();
  await page.getByRole('dialog', { name: '思考レベル' }).locator('.reasoning-model').click();
  const details = page.getByRole('dialog', { name: '詳細設定' });
  await details.getByRole('button', { name: /^モデル/ }).click();
  const list = details.getByRole('listbox');
  await expect(list.getByRole('option', { name: 'Saved model' })).toHaveAttribute('aria-selected', 'false');
  await expect(list.getByRole('option', { name: 'Confirmed model' })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  const effortDialog = page.getByRole('dialog', { name: '思考レベル' });
  if (await effortDialog.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(effortDialog).toBeHidden();
  }
  await page.route('**/api/chats', route =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 503, json: { error: 'test rejection' } })
      : route.fallback(),
  );
  const creation = page.waitForRequest(req => new URL(req.url()).pathname === '/api/chats' && req.method() === 'POST');
  await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill('新しいチャットを作る');
  await page.getByRole('button', { name: '送信', exact: true }).click();
  expect((await creation).postDataJSON()).toMatchObject({ modelId: 'confirmed-opaque-model', effortValue: 'medium' });
});

test('a nameless option cannot be selected by its opaque identifier', async ({ page }) => {
  const trigger = await displayNativeModel(page, 'confirmed-opaque-model', 'Confirmed model', {
    value: 'opaque-unlabeled-model', name: '',
  });
  await trigger.click();
  await page.getByRole('dialog', { name: '思考レベル' }).locator('.reasoning-model').click();
  const details = page.getByRole('dialog', { name: '詳細設定' });
  await details.getByRole('button', { name: /^モデル/ }).click();
  const list = details.getByRole('listbox');
  await expect(list.getByRole('option')).toHaveCount(1);
  await expect(list.getByRole('option', { name: 'Confirmed model' })).toBeVisible();
  await expect(page.getByText('opaque-unlabeled-model', { exact: true })).toHaveCount(0);
});
