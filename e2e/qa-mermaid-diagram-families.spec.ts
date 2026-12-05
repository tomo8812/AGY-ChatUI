import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'mermaid_diagram_actor';
const fence = '```';
const declarative = (id: string, diagram: string) =>
  `<ui:mermaid id="${id}" zoomable={true} code={${JSON.stringify(diagram)}} />`;
const markdown = (diagram: string) => `${fence}mermaid\n${diagram}\n${fence}`;

async function withDiagrams(page: Page, diagrams: string[], exercise: () => Promise<void>) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '図の表示確認' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    for (const [index, contentText] of diagrams.entries()) {
      app.ctx.db.createMessage({ id: 'diagram-' + index, userId, chatId, role: 'assistant', status: 'completed', contentText });
    }
    await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.mermaid-card')).toHaveCount(diagrams.length);
    await exercise();
  } finally {
    await app.cleanup();
  }
}

test('Mermaid UML keeps Japanese and English class compartments and relations readable in both themes', async ({page}, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const classDiagram = [
    'classDiagram',
    'class Sample {', '  +String 名前', '  +更新()', '}',
    'class Child {', '  +String city', '  +issueInvoice()', '}',
    'Sample --> Child',
    'Sample o-- Items',
    'Child ..> Archive',
  ].join('\n');

  await withDiagrams(page, [markdown(classDiagram), declarative('uml', classDiagram)], async () => {
    const cards = page.locator('.mermaid-card');
    const oldIds: string[] = [];
    for (const theme of ['light', 'dark']) {
      await page.evaluate(current => { document.documentElement.dataset.theme = current; }, theme);
      for (const [index, name] of ['markdown', 'declarative'].entries()) {
        const card = cards.nth(index);
        const svg = card.locator('svg[aria-roledescription="classDiagram"]');
        await expect(svg).toBeVisible();
        if (theme === 'dark') await expect(svg).not.toHaveAttribute('id', oldIds[index]);
        oldIds[index] = (await svg.getAttribute('id'))!;
        await expect(svg.locator('.members-group text')).toHaveText(['+String 名前', '+String city']);
        await expect(svg.locator('.methods-group text')).toHaveText(['+更新()', '+issueInvoice()']);
        if (name === 'declarative') {
          await expect(svg.locator('foreignObject,style,[style],image,use,a,script,feImage,[href],[src]')).toHaveCount(0);
        }
        const result = await svg.evaluate(el => {
          const canvas = el.getBoundingClientRect();
          const labels = Array.from(el.querySelectorAll<SVGGraphicsElement>('.node :is(.label-group,.members-group,.methods-group) text'));
          return {
            labels: labels.map(label => {
              const bounds = label.getBoundingClientRect();
              const shape = label.closest('.node')?.querySelector<SVGGraphicsElement>('.outer-path');
              const box = shape?.getBoundingClientRect();
              const contained = Boolean(box && bounds.left >= box.left - 1 && bounds.right <= box.right + 1
                && bounds.top >= box.top - 1 && bounds.bottom <= box.bottom + 1
                && bounds.left >= canvas.left - 1 && bounds.right <= canvas.right + 1);
              const centerOffset = box ? Math.abs((bounds.left + bounds.right - box.left - box.right) / 2) : Infinity;
              const title = Boolean(label.closest('.label-group'));
              const style = getComputedStyle(label);
              return {text: label.textContent, contained, anchor: style.textAnchor,
                ...(title ? {centerOffset: Math.round(centerOffset * 100) / 100, weight: Number(style.fontWeight)} : {})};
            }),
            relations: Array.from(el.querySelectorAll('path.relation'), relation => {
              const style = getComputedStyle(relation);
              return {visible: style.stroke !== 'none', fill: style.fill,
                dash: relation.classList.contains('edge-pattern-dashed') ? style.strokeDasharray : null};
            }),
            aggregation: getComputedStyle(el.querySelector('marker.aggregation path')!).fill,
          };
        });
        expect(result.labels.length).toBeGreaterThanOrEqual(8);
        for (const label of result.labels) {
          expect(label.contained, JSON.stringify({theme, name, label})).toBe(true);
          expect(label.anchor).toBe('start');
          if ('centerOffset' in label) {
            expect(label.centerOffset, label.text ?? undefined).toBeLessThan(3);
            expect(label.weight).toBeGreaterThan(500);
          }
        }
        expect(result.relations).toHaveLength(3);
        for (const relation of result.relations) {
          expect(relation.visible).toBe(true);
          expect(relation.fill).toBe('none');
          if (relation.dash !== null) expect(relation.dash).not.toBe('none');
        }
        expect(result.aggregation).toBe('rgba(0, 0, 0, 0)');
        await card.screenshot({path: info.outputPath(`uml-${name}-${theme}.png`), animations: 'disabled'});
      }
    }
  });
});

test('Mermaid sequence text, participants, and arrows still read in regular and sanitized light/dark diagrams', async ({page}, info) => {
  const sequence = [
    'sequenceDiagram', 'participant A as 利用者', 'participant B as Server',
    'A->>B: 依頼を送信', 'B-->>A: Response delivered',
  ].join('\n');
  await withDiagrams(page, [markdown(sequence), declarative('sequence', sequence)], async () => {
    const cards = page.locator('.mermaid-card');
    const oldIds: string[] = [];
    for (const theme of ['light', 'dark']) {
      await page.evaluate(current => { document.documentElement.dataset.theme = current; }, theme);
      for (const [index, name] of ['markdown', 'declarative'].entries()) {
        const card = cards.nth(index);
        const svg = card.locator('svg[aria-roledescription="sequence"]');
        await expect(svg).toBeVisible();
        if (theme === 'dark') await expect(svg).not.toHaveAttribute('id', oldIds[index]);
        oldIds[index] = (await svg.getAttribute('id'))!;
        await expect(svg.locator('text.messageText')).toHaveText(['依頼を送信', 'Response delivered']);
        if (name === 'declarative') await expect(svg.locator('foreignObject,style,[style]')).toHaveCount(0);
        const checks = await svg.evaluate(el => {
          const outer = el.getBoundingClientRect();
          return {
            labels: Array.from(el.querySelectorAll('text')).every(text => {
              const bounds = text.getBoundingClientRect();
              return bounds.width > 0 && bounds.left >= outer.left - 1 && bounds.right <= outer.right + 1;
            }),
            actors: Array.from(el.querySelectorAll('rect.actor')).length,
            messages: Array.from(el.querySelectorAll('.messageLine0,.messageLine1'), line =>
              getComputedStyle(line).stroke !== 'none'),
          };
        });
        expect(checks.labels).toBe(true);
        expect(checks.actors).toBe(4);
        expect(checks.messages).toEqual([true, true]);
        await card.screenshot({path: info.outputPath(`sequence-${name}-${theme}.png`), animations: 'disabled'});
      }
    }
  });
});
