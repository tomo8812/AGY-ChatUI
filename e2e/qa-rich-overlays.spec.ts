import { expect, test, type Page } from '@playwright/test';
import type { RichDocumentV1, RichNode } from '../shared/rich-schema';

const text = (id: string, content: string): RichNode => ({ id, type: 'text', content });
const button = (id: string, label: string): RichNode => ({
  id, type: 'button', label, onClick: [{ type: 'increment_state', key: 'count' }],
});

async function mount(page: Page, children: RichNode[]) {
  const document: RichDocumentV1 = {
    schemaVersion: 1,
    state: { count: 0, note: '', chosen: false },
    root: { id: 'root', type: 'stack', direction: 'col', children },
  };
  await page.addInitScript(value => {
    (window as Window & { __pr3aFixtureRichDocument?: RichDocumentV1 }).__pr3aFixtureRichDocument = value;
  }, document);
  await page.goto('http://127.0.0.1:4174/?kind=rich');
}

const popover = (trigger: RichNode): RichNode => ({
  id: 'details',
  type: 'popover',
  trigger,
  content: [
    text('context', 'Additional context'),
    { id: 'note', type: 'text_input', label: 'Note inside panel', bind: 'note' },
    button('inside', 'Apply within panel'),
  ],
});

test('popover Escape restores its opener; Tab or an outside click keeps the new focus', async ({ page, hasTouch }) => {
  await mount(page, [
    button('previous', 'Previous control'),
    popover(button('opener', 'Open details')),
    button('following', 'Following control'),
    { id: 'counts', type: 'text', content: { expr: 'concat("Count: ", $state.count)' } },
  ]);
  const trigger = page.getByRole('button', { name: 'Open details' });
  const following = page.getByRole('button', { name: 'Following control' });
  const previous = page.getByRole('button', { name: 'Previous control' });
  const panel = page.getByRole('region', { name: 'ポップオーバー' });
  const input = panel.getByRole('textbox', { name: 'Note inside panel' });

  await trigger.press('Enter');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Tab');
  await expect(input).toBeFocused();
  await input.fill('kept');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Count: 1', { exact: true })).toBeVisible();

  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(input).toHaveValue('kept');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', { name: 'Apply within panel' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(following).toBeFocused();
  await expect(panel).toBeHidden();

  await trigger.press('Enter');
  await page.keyboard.press('Shift+Tab');
  await expect(previous).toBeFocused();
  await expect(panel).toBeHidden();

  await trigger.press('Enter');
  // The popover can cover the following row, so click an unobstructed outside control.
  await previous.click();
  await expect(panel).toBeHidden();
  if (!hasTouch) await expect(previous).toBeFocused();
  await expect(page.getByText('Count: 5', { exact: true })).toBeVisible();
});

test('clicking or tapping a plain popover trigger provides an Escape recipient and supports outside dismissal', async ({ page, hasTouch }) => {
  await mount(page, [text('elsewhere', 'Unrelated result'), popover(text('opener', 'More about this result'))]);
  const title = page.getByText('More about this result', { exact: true });
  const toggle = page.getByRole('button', { name: /ポップオーバーを/ });
  const panel = page.getByRole('region', { name: 'ポップオーバー' });
  const outside = page.getByText('Unrelated result', { exact: true });
  const tapOrClick = (locator: typeof title) => hasTouch ? locator.tap() : locator.click();

  await tapOrClick(title);
  await expect(panel).toBeVisible();
  await expect(toggle).toBeFocused();
  await tapOrClick(panel.getByText('Additional context', { exact: true }));
  await expect(panel).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(toggle).toBeFocused();

  await tapOrClick(title);
  await expect(panel).toBeVisible();
  await tapOrClick(outside);
  await expect(panel).toBeHidden();
});

test('tooltip stays readable during hover, is Escape-dismissible and can be opened/dismissed on touch', async ({ page, hasTouch }) => {
  await mount(page, [
    text('elsewhere', 'Outside the tooltip'),
    { id: 'help', type: 'tooltip', trigger: text('opener', 'Estimated total'), content: 'Tax is included in the estimate.' },
    button('following', 'Following control'),
  ]);
  const trigger = page.locator('[data-rich-node-id="help"] .rich-overlay-trigger');
  const outside = page.getByText('Outside the tooltip', { exact: true });
  const following = page.getByRole('button', { name: 'Following control' });
  const tooltip = page.getByRole('tooltip');
  const note = 'Tax is included in the estimate.';

  await expect(tooltip).toBeHidden();
  if (hasTouch) {
    await trigger.tap();
    await expect(tooltip).toHaveText(note);
    await trigger.tap();
    await expect(tooltip).toBeHidden();
    await trigger.tap();
    await expect(tooltip).toBeVisible();
    await outside.tap();
    await expect(tooltip).toBeHidden();
  } else {
    await trigger.hover();
    await expect(tooltip).toHaveText(note);
    await tooltip.hover();
    await expect(tooltip).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(tooltip).toBeHidden();
    await outside.hover();
  }
  await following.focus();
  await trigger.focus();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAccessibleDescription(note);
  await expect(tooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(tooltip).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(following).toBeFocused();
  await expect(tooltip).toBeHidden();
});

test('legacy rich tooltip payload remains usable without swallowing its trigger action', async ({ page, hasTouch }) => {
  await mount(page, [
    {
      id: 'rich-help', type: 'tooltip', trigger: button('check', 'Check item'),
      content: [text('hint', 'Older rich hint'), button('inside-hint', 'Apply hint')],
    },
    { id: 'counts', type: 'text', content: { expr: 'concat("Count: ", $state.count)' } },
  ]);
  const wrapper = page.locator('[data-rich-node-id="rich-help"] .rich-overlay-trigger');
  const trigger = page.getByRole('button', { name: 'Check item' });
  const tooltip = page.getByRole('tooltip');
  const inside = tooltip.getByRole('button', { name: 'Apply hint' });

  if (hasTouch) await trigger.tap();
  else await trigger.press('Enter');
  await expect(tooltip).toContainText('Older rich hint');
  await expect(page.getByText('Count: 1', { exact: true })).toBeVisible();

  await trigger.focus();
  await expect(trigger).toHaveAttribute('aria-describedby', (await tooltip.getAttribute('id'))!);
  await page.keyboard.press('Tab');
  await expect(inside).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByText('Count: 2', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tooltip).toBeHidden();
  await expect(wrapper).toBeFocused();
});

test('a checkbox label inside the trigger does not activate the surrounding popover', async ({ page, hasTouch }) => {
  await mount(page, [popover({
    id: 'choose', type: 'checkbox', label: 'Include in comparison', bind: 'chosen',
  })]);
  const label = page.getByText('Include in comparison', { exact: true });
  const checkbox = page.getByRole('checkbox', { name: 'Include in comparison' });
  const toggle = page.getByRole('button', { name: 'ポップオーバーを開く' });
  const panel = page.getByRole('region', { name: 'ポップオーバー' });

  if (hasTouch) await label.tap();
  else await label.click();
  await expect(checkbox).toBeChecked();
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
});
