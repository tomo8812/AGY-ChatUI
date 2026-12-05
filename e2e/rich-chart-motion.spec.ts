import { expect, test } from '@playwright/test';
import type { RichDocumentV1, RichNode } from '../shared/rich-schema';

test.use({ video: process.env.AGY_CHART_MOTION_VIDEO === '1' ? 'on' : 'off' });

const initial = [
  { x: 'North', y: 20, label: 'North' },
  { x: 'South', y: 40, label: 'South' },
];
const updated = [
  { x: 'North', y: 30, label: 'North' },
  { x: 'South', y: 50, label: 'South' },
  { x: 'East', y: 70, label: 'East' },
];
const reordered = [updated[1], updated[2], updated[0]];
const chart = (id: string, chartType: 'bar' | 'pie'): RichNode => ({
  id, type: 'chart', title: id, chartType, heightPx: 150, selectedPointBind: 'selected',
  series: [{ key: 'regions', label: 'Regions', data: { expr: '$state.values' } }],
});
const document: RichDocumentV1 = {
  schemaVersion: 1, state: { values: initial, next: updated, reordered, selected: null },
  root: {
    id: 'root', type: 'stack', direction: 'col', children: [
      { id: 'change', type: 'button', label: 'Add a category', onClick: [
        { type: 'set_state', key: 'values', valueExpr: '$state.next' },
      ] },
      { id: 'restore', type: 'button', label: 'Restore categories', onClick: [
        { type: 'reset_state', keys: ['values'] },
      ] },
      { id: 'reorder', type: 'button', label: 'Reorder and add', onClick: [
        { type: 'set_state', key: 'values', valueExpr: '$state.reordered' },
      ] },
      chart('Regional bars', 'bar'), chart('Regional shares', 'pie'),
    ],
  },
};

test('bar spacing and pie arcs retarget without replacing focused points or legend labels', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.addInitScript((doc) => { window.__pr3aFixtureRichDocument = doc; }, document);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const north = page.locator('[data-rich-chart-mark="bar"][aria-label*="North"]');
  const pie = page.locator('figure[aria-label="Regional shares"]');
  const northSlice = pie.locator('[data-rich-chart-mark="slice"][aria-label*="North"]');
  const east = page.locator('[data-rich-chart-mark="bar"][aria-label*="East"]');
  await expect(north).toBeVisible();
  await expect(northSlice).toBeVisible();
  const originalWidth = Number(await north.getAttribute('width'));
  const originalArc = await northSlice.getAttribute('d');
  expect(originalArc).toBeTruthy();
  await north.focus();
  const observations = await page.evaluate(async () => {
    const north = document.querySelector<SVGRectElement>('[data-rich-chart-mark="bar"][aria-label*="North"]')!;
    const pie = document.querySelector('figure[aria-label="Regional shares"]')!;
    const northSlice = pie.querySelector('[data-rich-chart-mark="slice"][aria-label*="North"]')!;
    const label = pie.querySelector('.rich-chart-legend span')!;
    const frames: Array<{ width: number; eastX: number | null; arc: string | null }> = [];
    const sample = () => {
      const east = document.querySelector('[data-rich-chart-mark="bar"][aria-label*="East"]');
      frames.push({ width: Number(north.getAttribute('width')), eastX: east ? Number(east.getAttribute('x')) : null, arc: northSlice.getAttribute('d') });
    };
    const update = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Add a category')!;
    // Invoke the real component handler without focusing its button, to model
    // a data revision arriving while an actor retains keyboard focus in the plot.
    update.click();
    for (let i = 0; i < 40; i++) await new Promise<void>(resolve => requestAnimationFrame(() => { sample(); resolve(); }));
    return {
      frames, focusKept: document.activeElement === north,
      labelKept: pie.querySelector('.rich-chart-legend span') === label,
    };
  });
  await expect(east).toBeVisible();
  await expect(pie.locator('.rich-chart-legend')).toContainText('East · 70');
  expect(observations.focusKept).toBe(true);
  expect(observations.labelKept).toBe(true);
  const finalWidth = Number(await north.getAttribute('width'));
  const finalEastX = Number(await east.getAttribute('x'));
  const finalArc = await northSlice.getAttribute('d');
  expect(finalWidth).toBeLessThan(originalWidth);
  expect(observations.frames.some(frame => frame.width < originalWidth - 0.1 && frame.width > finalWidth + 0.1)).toBe(true);
  expect(observations.frames.some(frame => frame.eastX !== null && frame.eastX > finalEastX + 0.1)).toBe(true);
  expect(observations.frames.some(frame => frame.arc && frame.arc !== originalArc && frame.arc !== finalArc)).toBe(true);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
  const reducedWidths = await page.evaluate(async () => {
    const north = document.querySelector('[data-rich-chart-mark="bar"][aria-label*="North"]')!;
    const restore = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === 'Restore categories')!;
    restore.click();
    return await new Promise<string[]>((resolve) => {
      const samples: string[] = [];
      const collect = () => {
        samples.push(north.getAttribute('width')!);
        if (samples.length === 10) resolve(samples);
        else requestAnimationFrame(collect);
      };
      requestAnimationFrame(collect);
    });
  });
  expect(new Set(reducedWidths.map(Number))).toEqual(new Set([originalWidth]));
  await expect(north).toBeFocused();
});

test('pie colors and legend swatches keep their category across insertion and reordering', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript((doc) => { window.__pr3aFixtureRichDocument = doc; }, document);
  await page.goto('http://127.0.0.1:4174/?kind=rich-catalog');
  const pie = page.locator('figure[aria-label="Regional shares"]');
  const readColors = () => pie.evaluate((figure) => {
    const slices = Array.from(figure.querySelectorAll<SVGPathElement>('[data-rich-chart-mark="slice"]'));
    const labels = Array.from(figure.querySelectorAll('.rich-chart-legend span'));
    return slices.map((slice, index) => ({
      text: labels[index].textContent,
      fill: getComputedStyle(slice).fill,
      swatch: getComputedStyle(labels[index].querySelector('i')!).backgroundColor,
    }));
  });
  await expect(pie.locator('[data-rich-chart-mark="slice"]')).toHaveCount(2);
  const before = await readColors();
  expect(before.map(item => item.text)).toEqual(['North · 20', 'South · 40']);
  expect(before[0].fill).not.toBe(before[1].fill);
  await page.getByRole('button', { name: 'Reorder and add' }).click();
  await expect(pie.locator('[data-rich-chart-mark="slice"]')).toHaveCount(3);
  const after = await readColors();
  expect(after.map(item => item.text)).toEqual(['South · 50', 'East · 70', 'North · 30']);
  expect(after[0].fill).toBe(before[1].fill);
  expect(after[2].fill).toBe(before[0].fill);
  expect(new Set(after.map(item => item.fill)).size).toBe(3);
  for (const item of [...before, ...after]) expect(item.fill).toBe(item.swatch);
});
