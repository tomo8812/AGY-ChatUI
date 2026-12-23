import { expect, test, type Locator, type Page } from '@playwright/test';
import { installMockApi } from './fixtures/mockApi.js';

const modelId = 'gemini-4-hydrogen';
const input = (page: Page) => page.getByRole('textbox', { name: 'メッセージ', exact: true });
const trigger = (page: Page) => page.locator('.composer-box .effort-trigger-btn');
const modelLabel = (page: Page) => trigger(page).locator('.effort-trigger-label');
const picker = (page: Page) => page.getByRole('dialog', { name: '推論レベル (Effort)', exact: true });
const press = (locator: Locator, isMobile: boolean) => isMobile ? locator.tap() : locator.click();

async function fixture(page: Page, nativeLabel = 'Gemini 4 Hydrogen', theme: 'light' | 'dark' = 'light') {
  await installMockApi(page, { draftPreferences: { theme, defaultModelId: modelId, defaultEffortValue: 'high' } });
  await page.route('**/api/agy/options*', route => route.fulfill({ json: {
    sessionOptions: {
      configOptions: [
        { id: 'model', type: 'select', name: 'Model', category: 'model', currentValue: modelId,
          options: [{ value: modelId, name: nativeLabel }, { value: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }] },
        { id: 'effort', type: 'select', name: 'Effort', category: 'thought_level', currentValue: 'high',
          options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
      ],
      modelOptionId: 'model', effortOptionId: 'effort', currentModelId: modelId,
      currentEffortValue: 'high', availableCommands: [],
    },
  } }));
  await page.goto('/');
  await expect(input(page)).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

function colorAndGeometry(locator: Locator) {
  return locator.evaluate((node) => {
    const style = getComputedStyle(node);
    const { height, width } = node.getBoundingClientRect();
    const radii = [style.borderTopLeftRadius, style.borderTopRightRadius,
      style.borderBottomRightRadius, style.borderBottomLeftRadius];
    const roundedEnd = radii.every((r) => r.endsWith('%')
      ? parseFloat(r) >= 50
      : parseFloat(r) >= height / 2 - 1);
    const transparent = style.backgroundColor === 'transparent' || style.backgroundColor === 'rgba(0, 0, 0, 0)';
    return { pill: !transparent && roundedEnd && width > height * 1.5,
      width, height, background: style.backgroundColor, radii,
      hover: node.matches(':hover'), focused: node.matches(':focus') };
  });
}

// Visual regression tests for one mock payload with the verified ACP ID.
const nativeLabel = 'Gemini 4 Hydrogen';
for (const theme of ['light', 'dark'] as const) {
  test(`Gemini compact label is bold with a visible version/name space (${theme})`, async ({ page, isMobile }, info) => {
    await fixture(page, nativeLabel, theme);
    await press(input(page), isMobile);
    await expect(modelLabel(page)).toBeVisible();
    await page.locator('.composer-box').screenshot({ path: info.outputPath('composer-label.png'), animations: 'disabled', scale: 'css' });
    await expect(modelLabel(page)).toHaveText('4 Hydrogen');
    await expect(modelLabel(page)).toHaveCSS('font-weight', '600');
    await expect(trigger(page).locator('.effort-trigger-level')).toHaveText('高');
    const space = await modelLabel(page).evaluate((label) => {
      const text = label.firstChild!;
      const range = document.createRange();
      range.setStart(text, 1);
      range.setEnd(text, 2);
      return range.getBoundingClientRect().width;
    });
    expect(space).toBeGreaterThanOrEqual(2);
    await expect(trigger(page)).toHaveAttribute('aria-label', `${nativeLabel} · 思考: 高`);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`a tap/click into the draft focuses text without opening or selecting the model (${theme})`, async ({ page, isMobile }, info) => {
    await fixture(page, undefined, theme);
    await input(page).fill('未送信の入力');
    await input(page).blur();
    const optionWrites: string[] = [];
    page.on('request', (request) => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() !== 'GET' && /\/(?:option|options|config-option)(?:\/|$)/.test(pathname)) {
        optionWrites.push(pathname);
      }
    });
    await press(input(page), isMobile);
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue('未送信の入力');
    const selection = await input(page).evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd]);
    expect(selection[0]).toBe(selection[1]);
    await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(picker(page)).toHaveCount(0);
    const appearance = await colorAndGeometry(trigger(page));
    await info.attach('composer-focus-state', { body: JSON.stringify(appearance, null, 2), contentType: 'application/json' });
    await page.locator('.composer-box').screenshot({ path: info.outputPath('composer-focus.png'), animations: 'disabled', scale: 'css' });
    expect(appearance.pill).toBe(false);
    expect(optionWrites).toEqual([]);
  });

  test(`opening the model and effort picker does not paint the trigger as a long pill (${theme})`, async ({ page, isMobile }, info) => {
    await fixture(page, undefined, theme);
    await press(input(page), isMobile);
    await expect(trigger(page)).toBeVisible();
    await press(trigger(page), isMobile);
    await expect(picker(page)).toBeVisible();
    await expect(trigger(page)).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('slider', { name: '推論レベル (Effort)', exact: true })).toHaveAttribute('aria-valuetext', '高');
    await page.screenshot({ path: info.outputPath('composer-picker.png'), animations: 'disabled', scale: 'css' });
    const appearance = await colorAndGeometry(trigger(page));
    await info.attach('picker-trigger-state', { body: JSON.stringify(appearance, null, 2), contentType: 'application/json' });
    expect(appearance.pill, JSON.stringify(appearance)).toBe(false);
  });
}

test('keyboard opens the effort picker deliberately and Escape dismisses it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'PC keyboard navigation');
  await fixture(page);
  await input(page).focus();
  await trigger(page).focus();
  await expect(trigger(page)).toBeFocused();
  await trigger(page).press('Enter');
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(picker(page)).toHaveCount(0);
  await expect(trigger(page)).toBeFocused();
  await expect(trigger(page)).toHaveAttribute('aria-expanded', 'false');
});
