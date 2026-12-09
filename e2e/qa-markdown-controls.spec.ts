import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { buildSyntheticPng } from './fixtures/syntheticAssets.js';

const username = 'qa_markdown_controls';
type ClipboardFixture = { mode: 'normal' | 'fallback' | 'deny'; writes: string[] };

async function openChat(page: Page, baseUrl: string, chatId: string) {
  await page.goto(new URL('/?chatId=' + chatId, baseUrl).href);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  const loaded = page.waitForResponse((response) => response.request().method() === 'GET' &&
    new URL(response.url()).pathname === '/api/chats/' + chatId);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  expect((await loaded).ok()).toBe(true);
}

async function setup() {
  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const account = await registerAndSeedAgy(server, username);
    const created = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Markdown QA' });
    expect(created.status).toBe(201);
    const { id: chatId } = created.data.chat;
    return {
      ...server,
      ...account,
      chatId,
      seed: (id: string, contentText: string, status: 'completed' | 'streaming' = 'completed') =>
        server.ctx.db.createMessage({ userId: account.userId, chatId, id, role: 'assistant', contentText, status }),
      update: (id: string, contentText: string, status: 'completed' | 'streaming' | 'cancelled') => {
        const message = server.ctx.db.updateMessage(account.userId, id, { contentText, status });
        server.ctx.hub.emitDurable({
          userId: account.userId, chatId, type: 'message.updated', payload: { message },
        });
      },
    };
  } catch (error) {
    await server.cleanup();
    throw error;
  }
}

test('Markdown clipboard preserves one math source per cell and gives feedback for every denied copy', async ({ page }) => {
  const world = await setup();
  try {
    await page.addInitScript(() => {
      const state: ClipboardFixture = { mode: 'fallback', writes: [] };
      Object.defineProperty(window, 'qaClipboard', { value: state });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          async writeText(text: string) {
            if (state.mode !== 'normal') throw new DOMException('Denied by fixture', 'NotAllowedError');
            state.writes.push(text);
          },
        },
      });
      document.execCommand = (command) => {
        if (command !== 'copy' || state.mode !== 'fallback' || !(document.activeElement instanceof HTMLTextAreaElement)) return false;
        state.writes.push(document.activeElement.value);
        return true;
      };
    });
    const fence = String.fromCharCode(96).repeat(3);
    world.seed('markdown-clipboard-message', [
      '| Expression | Label |',
      '| --- | --- |',
      '| $x^2$ | one, "two" |',
      '',
      fence + 'ts',
      'const one = 1;',
      fence,
      '',
      fence + 'mermaid',
      'flowchart LR',
      'A --> B',
      fence,
      '',
      '> A quoted sentence.',
    ].join('\n'));
    await openChat(page, world.baseUrl, world.chatId);
    const answer = page.locator('.assistant-markdown');
    const table = answer.locator('.table-card');
    const code = answer.locator('.code-card');
    const diagram = answer.locator('.mermaid-card');
    const quote = answer.locator('.quote-wrap');
    const writes = () => page.evaluate(() => (window as unknown as { qaClipboard: ClipboardFixture }).qaClipboard.writes);
    const changeMode = (mode: ClipboardFixture['mode']) => page.evaluate((next) => {
      (window as unknown as { qaClipboard: ClipboardFixture }).qaClipboard.mode = next;
    }, mode);

    await table.getByRole('button', { name: 'CSV', exact: true }).click();
    await expect(table.getByRole('button', { name: 'CSVコピー済' })).toBeVisible();
    expect(await writes()).toEqual(['Expression,Label\nx^2,"one, ""two"""']);

    await changeMode('normal');
    await table.getByRole('button', { name: 'Markdown', exact: true }).click();
    await expect(table.getByRole('button', { name: 'MDコピー済' })).toBeVisible();
    await code.getByRole('button', { name: 'コピー', exact: true }).click();
    await expect(code.getByRole('button', { name: 'コピー済' })).toBeVisible();
    await diagram.getByRole('button', { name: 'コピー', exact: true }).click();
    await expect(diagram.getByRole('button', { name: 'コピー済' })).toBeVisible();
    await quote.getByRole('button', { name: '引用文をコピー', exact: true }).click();
    await expect(quote.getByRole('button', { name: '引用文をコピー済', exact: true })).toBeVisible();
    expect(await writes()).toEqual([
      'Expression,Label\nx^2,"one, ""two"""',
      '| Expression | Label |\n| --- | --- |\n| $x^2$ | one, "two" |',
      'const one = 1;',
      'flowchart LR\nA --> B\n',
      'A quoted sentence.',
    ]);

    await changeMode('deny');
    for (const [scope, label] of [
      [table, /^(CSV|CSVコピー済)$/], [table, /^(Markdown|MDコピー済)$/],
      [code, /^(コピー|コピー済)$/], [diagram, /^(コピー|コピー済)$/], [quote, /^引用文をコピー(?:済)?$/],
    ] as const) {
      await scope.getByRole('button', { name: label }).click();
      await expect(scope.getByRole('alert')).toHaveText('クリップボードにコピーできませんでした。ブラウザの許可を確認するか、画面の本文を選択してコピーしてください。');
    }
    expect(await writes()).toHaveLength(5);
  } finally {
    await world.cleanup();
  }
});

test('a streaming answer defers only the unfinished table at its tail', async ({ page }) => {
  const world = await setup();
  try {
    const fence = String.fromCharCode(96).repeat(3);
    const prefix = 'Literal A | B\n\n' + fence + 'text\n| Code | Pipe |\n| --- | :\n' + fence + '\n\n';
    const head = prefix + '| Header | Value |\n';
    const partial = head + '| --- | :';
    const frames: string[] = [];
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') frames.push(payload);
    }));
    world.seed('markdown-streaming-table', head, 'streaming');
    await openChat(page, world.baseUrl, world.chatId);
    const answer = page.locator('.assistant-markdown');
    await expect(answer.getByText('Literal A | B', { exact: true })).toBeVisible();
    await expect(answer.locator('pre')).toContainText('| Code | Pipe |');
    await expect(answer.locator('pre')).toContainText('| --- | :');
    await expect(answer.getByText('Header', { exact: false })).toHaveCount(0);
    await expect(answer.getByRole('table')).toHaveCount(0);
    world.update('markdown-streaming-table', partial, 'streaming');
    await expect.poll(() => frames.some(frame => frame.includes(JSON.stringify(partial).slice(1, -1)))).toBe(true);
    await expect(answer.getByText('Header', { exact: false })).toHaveCount(0);
    world.update('markdown-streaming-table', partial + '---: |\n| first | 9 |', 'completed');
    await expect(answer.getByRole('table')).toBeVisible();
    await expect(answer.getByRole('columnheader', { name: 'Header', exact: true })).toBeVisible();
    await expect(answer.getByRole('cell', { name: '9', exact: true })).toBeVisible();
  } finally {
    await world.cleanup();
  }
});

test('Markdown anchors stay in their own answer and local images open by keyboard', async ({ page }) => {
  const world = await setup();
  try {
    await page.addInitScript(() => {
      const jumps: string[] = [];
      Object.defineProperty(window, 'qaAnchorJumps', { value: jumps });
      HTMLElement.prototype.scrollIntoView = function () {
        if (this.id) jumps.push(this.id);
      };
    });
    const older = '## Only in old response\n\nOld answer.';
    const current = '[Broken reference](#only-in-old-response)\n\n[Correct reference](#local-heading)\n\n' +
      '![Keyboard diagram](qa-markdown-image.png)\n\n## Local Heading';
    const files = await world.client.request('POST', '/api/chats/' + world.chatId + '/artifacts', {
      relPath: 'qa-markdown-image.png',
      contentBase64: buildSyntheticPng(24, 12).toString('base64'),
    });
    expect(files.status).toBe(201);
    world.seed('markdown-old-heading', older);
    world.seed('markdown-current-heading', current);
    await openChat(page, world.baseUrl, world.chatId);
    const jumps = () => page.evaluate(() => (window as unknown as { qaAnchorJumps: string[] }).qaAnchorJumps);
    await page.getByRole('link', { name: 'Broken reference' }).click();
    expect(await jumps()).toEqual([]);
    await page.getByRole('link', { name: 'Correct reference' }).click();
    expect(await jumps()).toEqual(['local-heading']);

    const preview = page.getByRole('button', { name: '画像をプレビュー: Keyboard diagram' });
    await expect(preview).toHaveAttribute('tabindex', '0');
    await expect.poll(() => preview.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(24);
    const imagePosition = await preview.evaluate(el => {
      const parent = el.parentElement!.getBoundingClientRect();
      const image = el.getBoundingClientRect();
      return { start: image.left - parent.left, end: parent.right - image.right };
    });
    expect(imagePosition.start).toBeGreaterThan(12);
    expect(imagePosition.start).toBeCloseTo(imagePosition.end, 0);
    await preview.focus();
    await preview.press('Enter');
    await expect(page.getByRole('dialog', { name: 'qa-markdown-image.png', exact: true })).toBeVisible();
  } finally {
    await world.cleanup();
  }
});

test('streaming charts keep code private, update in place, and keep the last valid view', async ({ page }, info) => {
  const world = await setup();
  try {
    const mkChart = (chartType: string, key: string, title: string, categories: string[], data: number[]) =>
      '<ui:chart chartType="' + chartType + '" streamKey="' + key + '" title="' + title +
      '" categories={' + JSON.stringify(categories) + '} series={[{ key: "days", label: "予約数", data: ' + JSON.stringify(data) + ' }]} />';
    const bar = mkChart('bar', 'bar-bookings', '予約数', ['月', '火'], [10, 30]);
    const pie = mkChart('pie', 'pie-bookings', '曜日別の割合', ['月', '火'], [10, 30]);
    const latestBar = mkChart('bar', 'bar-bookings', '予約数', ['月', '火', '水'], [20, 15, 30]);
    const latestPie = mkChart('pie', 'pie-bookings', '曜日別の割合', ['月', '火', '水'], [20, 15, 30]);
    const base = '日ごとの予約の途中集計です。\n\n';
    const id = 'progressive-richer-charts';
    const frames: string[] = [];
    page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string') frames.push(payload);
    }));
    world.seed(id, base + '<', 'streaming');
    await openChat(page, world.baseUrl, world.chatId);
    const answer = page.locator('.assistant-markdown');
    const pending = answer.locator('[data-rich-pending]');
    const figures = answer.locator('figure.rich-chart');
    const sendFrame = async (text: string, done = false) => {
      world.update(id, text, done ? 'completed' : 'streaming');
      await expect.poll(() => frames.some(frame => frame.includes(JSON.stringify(text).slice(1, -1)))).toBe(true);
    };
    await expect(pending).toHaveCount(1);
    await expect(answer).not.toContainText('<');
    await sendFrame(base + '<u');
    await expect(pending).toHaveCount(1);
    await expect(answer).not.toContainText('<u');
    const first = base + bar + '\nここから割合を計算します。\n' + pie;
    await sendFrame(first);
    await expect(figures).toHaveCount(2);
    await expect(answer).toContainText('ここから割合を計算します。');
    // The live chat deliberately pauses offscreen charts. Scroll to each plot
    // as a reader would rather than assuming both fit after the fixed readouts.
    await figures.first().scrollIntoViewIfNeeded();
    await expect(figures.first().locator('[data-rich-chart-mark="bar"]')).toHaveCount(2);
    await figures.first().screenshot({ path: info.outputPath('stream-bar-first.png'), animations: 'disabled' });
    const barFigure = await figures.first().elementHandle();
    const pieFigure = await figures.last().elementHandle();
    const incomplete = first + '\n' + latestBar.slice(0, -3);
    await sendFrame(incomplete);
    await expect(pending).toHaveCount(1);
    await expect(figures.first().locator('svg')).not.toContainText('水');
    await expect(answer).not.toContainText('streamKey');
    await expect(figures.first().locator('[data-rich-chart-mark="bar"]')).toHaveCount(2);
    await figures.first().screenshot({ path: info.outputPath('stream-bar-incomplete.png'), animations: 'disabled' });
    const complete = first + '\n' + latestBar + '\n' + latestPie;
    await sendFrame(complete);
    await figures.first().scrollIntoViewIfNeeded();
    await expect(figures.first().locator('[data-rich-chart-mark="bar"][aria-label="予約数 · 水 · 30"]')).toHaveCount(1);
    await figures.first().screenshot({ path: info.outputPath('stream-bar-revised.png'), animations: 'disabled' });
    await figures.last().scrollIntoViewIfNeeded();
    await expect(figures.last().locator('.rich-chart-legend')).toContainText('水 · 30');
    await expect(figures).toHaveCount(2);
    expect(await figures.first().evaluate((figure, old) => figure === old, barFigure)).toBe(true);
    expect(await figures.last().evaluate((figure, old) => figure === old, pieFigure)).toBe(true);
    const invalid = latestBar.replace('series={[', 'series={42} ignored={[');
    await sendFrame(complete + '\n' + invalid + '\n\n集計できた範囲は以上です。', true);
    await expect(answer).toContainText('直前の表示を残しています');
    await expect(answer).toContainText('集計できた範囲は以上です。');
    await expect(figures).toHaveCount(2);
    await expect(answer).not.toContainText('streamKey');
    await page.screenshot({ path: info.outputPath('streaming-chart-final.png'), animations: 'disabled' });
    await page.reload();
    await expect(figures).toHaveCount(2);
    await figures.first().scrollIntoViewIfNeeded();
    await expect(figures.first().locator('[data-rich-chart-mark="bar"][aria-label="予約数 · 水 · 30"]')).toHaveCount(1);
  } finally { await world.cleanup(); }
});

test('chart keeps the prior view on a render exception and accepts the next revision', async ({ page }) => {
  const world = await setup();
  try {
    // Simulate an unexpected rendering failure at the DOM boundary after
    // validation succeeds, without changing production component inputs.
    await page.addInitScript(() => {
      const original = Element.prototype.setAttribute;
      Element.prototype.setAttribute = function (name, value) {
        if (this.localName === 'svg' && name === 'aria-label' && value === '描画失敗 QA') {
          throw new Error('QA: inject DOM render failure');
        }
        return original.call(this, name, value);
      };
    });
    const chart = (title: string, category: string, value: string) =>
      '<ui:chart chartType="bar" streamKey="recovery" title="' + title +
      '" categories={["' + category + '"]} series={[{ key: "days", label: "予約数", data: ' + value + ' }]} />';
    const first = chart('初版', '月', '[10]');
    const bad = chart('描画失敗 QA', '火', '[20]');
    const next = chart('回復版', '水', '[30]');
    const id = 'chart-runtime-recovery';
    world.seed(id, '表示済みデータ。\n\n' + first, 'streaming');
    await openChat(page, world.baseUrl, world.chatId);
    const answer = page.locator('.assistant-markdown');
    const figure = answer.locator('figure.rich-chart');
    await expect(figure).toHaveAccessibleName('初版');
    world.update(id, first + '\n' + bad, 'streaming');
    await expect(answer).toContainText('直前の表示を残しています');
    await expect(figure).toHaveAccessibleName('初版');
    const themeBad = chart('暗色では無効', '金', JSON.stringify({ expr: '($theme == "dark") ? 42 : [20]' }));
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    world.update(id, first + '\n' + bad + '\n' + themeBad, 'streaming');
    await expect(figure).toHaveAccessibleName('初版');
    world.update(id, first + '\n' + bad + '\n' + themeBad + '\n' + next, 'completed');
    await expect(figure).toHaveAccessibleName('回復版');
    await expect(figure.locator('svg')).toContainText('水');
    await expect(answer).not.toContainText('直前の表示を残しています');
  } finally { await world.cleanup(); }
});

test('stopping an incomplete chart never reveals its multiline source, including on copy', async ({ page }) => {
  const world = await setup();
  try {
    await page.addInitScript(() => {
      const state = { text: '' };
      Object.defineProperty(window, 'qaCopiedAnswer', { value: state });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text: string) { state.text = text; },
      }});
    });
    const fence = String.fromCharCode(96).repeat(3);
    const intro = 'ここまでの集計です。\n\n' + fence + 'text\n利用例: <ui:badge />\n' + fence + '\n\n';
    const partial = '<ui:chart chartType="bar" streamKey="stopped"\n  categories={["月", "火"]}\n  series={[{key:"example",data:[10,20';
    const id = 'chart-source-after-stop';
    world.seed(id, intro + partial, 'streaming');
    await openChat(page, world.baseUrl, world.chatId);
    const answer = page.locator('.assistant-markdown');
    await expect(answer.locator('[data-rich-pending]')).toBeAttached();
    await expect(answer).not.toContainText('categories=');
    world.update(id, intro + partial, 'cancelled');
    await expect(answer.locator('[data-rich-fallback]')).toBeVisible();
    await expect(answer).not.toContainText('categories=');
    await page.getByRole('button', { name: '回答をコピー' }).click();
    const clipboard = await page.evaluate(() => (window as unknown as { qaCopiedAnswer: { text: string } }).qaCopiedAnswer.text);
    expect(clipboard).toContain('利用例: <ui:badge />');
    expect(clipboard).not.toMatch(/streamKey|categories=|series=/);
    await page.evaluate(() => { (window as unknown as { qaCopiedAnswer: { text: string } }).qaCopiedAnswer.text = ''; });
    const introText = answer.getByText('ここまでの集計です。', { exact: true });
    await introText.scrollIntoViewIfNeeded();
    const origin = (await introText.boundingBox())!;
    await introText.dispatchEvent('pointerdown', {
      pointerId: 41, pointerType: 'touch', isPrimary: true, buttons: 1, clientX: origin.x + 18, clientY: origin.y + 5, bubbles: true,
    });
    const menu = page.getByRole('menu', { name: 'メッセージ操作' });
    await page.waitForTimeout(550);
    await expect(menu).toHaveCount(0);
    await introText.dispatchEvent('pointerup', { pointerId: 41, pointerType: 'touch', bubbles: true });
    const copiedByHold = await page.evaluate(() => (window as unknown as { qaCopiedAnswer: { text: string } }).qaCopiedAnswer.text);
    expect(copiedByHold).toBe('');
    await page.reload();
    await expect(answer.locator('[data-rich-fallback]')).toBeVisible();
    await expect(answer).not.toContainText('categories=');
  } finally { await world.cleanup(); }
});

test('Mermaid streams only after its own fence and zooms the diagram without scaling the controls', async ({ page }, info) => {
  if (info.project.name === 'iphone-webkit') await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ colorScheme: 'dark' });
  const world = await setup();
  let releaseRenderer!: () => void;
  let rendererRequested = false;
  const hold = new Promise<void>(resolve => { releaseRenderer = resolve; });
  try {
    await page.route(/\/assets\/mermaid\.core-[^/]+\.js$/, async route => {
      rendererRequested = true;
      await hold;
      await route.continue();
    });
    await page.addInitScript(() => {
      const state: ClipboardFixture = { mode: 'normal', writes: [] };
      Object.defineProperty(window, 'qaClipboard', { value: state });
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { async writeText(text: string) { state.writes.push(text); } },
      });
    });
    const fence = String.fromCharCode(96).repeat(3);
    const partial = fence + 'mermaid\nflowchart LR\nA[開始] --> B[終了]\n';
    const id = 'mermaid-pending-test';
    world.seed(id, '説明。\n\n' + partial, 'streaming');
    await page.context().addCookies(world.client.cookieHeader.split('; ').map(cookie => {
      const separator = cookie.indexOf('=');
      return { name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: world.baseUrl };
    }));
    await page.goto(world.baseUrl + '/?chatId=' + world.chatId);
    const card = page.locator('.mermaid-card');
    await expect(card.getByText('Mermaid 図', { exact: true })).toBeVisible();
    const pending = card.getByRole('status');
    await expect(pending).toHaveText('図の内容を受信中');
    await expect(pending).toHaveCSS('clip-path', 'inset(50%)');
    await expect(card.locator('.mermaid-first-paint, .mermaid-svg-wrap svg, pre')).toHaveCount(0);
    expect(rendererRequested).toBe(false);
    await expect(card.getByRole('button', { name: /ソース|コピー/ })).toHaveCount(0);
    world.update(id, '説明。\n\n' + partial + fence + '\n\n後続の回答を生成中です。', 'streaming');
    await expect.poll(() => rendererRequested).toBe(true);
    const loader = card.locator('.mermaid-first-paint');
    const spinner = loader.locator('.mermaid-first-paint-spinner');
    await expect(loader).toBeVisible();
    await expect(loader.getByText('図を描画中', { exact: true })).toHaveCSS('clip-path', 'inset(50%)');
    await expect(spinner).toBeVisible();
    await expect(spinner).toHaveAttribute('aria-hidden', 'true');
    const shellBox = (await loader.boundingBox())!;
    const spinnerBox = (await spinner.boundingBox())!;
    expect(shellBox.height).toBeLessThanOrEqual(48);
    await expect(spinner).toHaveCSS('width', '14px');
    await expect(spinner).toHaveCSS('height', '14px');
    expect(spinnerBox.x + spinnerBox.width / 2).toBeCloseTo(shellBox.x + shellBox.width / 2, 0);
    expect(spinnerBox.y + spinnerBox.height / 2).toBeCloseTo(shellBox.y + shellBox.height / 2, 0);
    await expect(card.locator('pre')).toBeHidden();
    await card.screenshot({ path: info.outputPath('mermaid-closed-fence-loader.png'), animations: 'disabled' });
    releaseRenderer();
    const svg = card.locator('.mermaid-svg-wrap svg');
    await expect(svg.locator('text').filter({hasText:'終了'}).first()).toBeVisible();
    await expect(svg.locator('text').filter({hasText:'開始'}).first()).toBeVisible();
    await expect(svg.locator('foreignObject')).toHaveCount(0);
    await expect(loader).toHaveCount(0);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const zoom = card.locator('[data-viewer-zoom-surface]');
    const copy = card.getByRole('button',{name:'コピー',exact:true});
    await expect(copy).toHaveCount(0);
    const sourceControl = card.getByRole('button', { name: 'ソース', exact: true });
    const toolbarWidth=(await sourceControl.boundingBox())!.width;
    const toolbar = card.getByRole('group', { name: '図の操作', exact: true });
    await expect(toolbar).toHaveCount(1);
    const zoomIn = toolbar.getByRole('button', { name: '拡大', exact: true });
    const controls = await Promise.all(['ソース', '幅に合わせる', '縮小', '拡大'].map(name =>
      toolbar.getByRole('button', { name, exact: true }).boundingBox()));
    const top = controls[0]!.y;
    for (const control of controls) {
      expect(control).not.toBeNull();
      expect(Math.abs(control!.y - top)).toBeLessThanOrEqual(1);
      expect(control!.x + control!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      if (info.project.name === 'iphone-webkit') {
        expect(control!.width).toBeGreaterThanOrEqual(44);
        expect(control!.height).toBeGreaterThanOrEqual(44);
      }
    }
    await zoomIn.click();
    await expect.poll(async()=>Number(await zoom.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
    expect((await sourceControl.boundingBox())!.width).toBeCloseTo(toolbarWidth,0);
    const left = await zoom.evaluate(el => {
      el.scrollLeft = Math.min(30, el.scrollWidth - el.clientWidth);
      return el.scrollLeft;
    });
    expect(left).toBeGreaterThan(0);
    await card.getByRole('button',{name:'ソース',exact:true}).click();
    await expect(card.locator('pre')).toContainText('A[開始] --> B[終了]');
    await expect(copy).toHaveCount(0);
    await expect(zoomIn).toBeHidden();
    await card.getByRole('button',{name:'図を表示',exact:true}).click();
    await expect(svg).toBeVisible();
    await expect.poll(() => zoom.evaluate(el => el.scrollLeft)).toBeCloseTo(left, 0);
    await expect.poll(async()=>Number(await zoom.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
    world.update(id, '説明。\n\n' + partial + fence + '\n\n<ui:badge label="後続のUI" />', 'streaming');
    await expect(page.getByText('後続のUI',{exact:true})).toBeVisible();
    await expect.poll(async()=>Number(await zoom.getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
    await card.screenshot({path:info.outputPath('mermaid-markdown-zoom.png'),animations:'disabled'});
    world.update(id, '説明が残ります。\n\n' + fence + 'mermaid\ninvalid diagram text\n' + fence + '\n\n次の段落も残ります。', 'completed');
    await expect(card.getByRole('status')).toContainText('図を表示できません');
    await expect(card.locator('pre')).toBeVisible();
    await expect(copy).toBeVisible();
    await expect(card.getByRole('button', { name: /ソース|図を表示/ })).toHaveCount(0);
    await copy.click();
    await expect(card.getByRole('button', { name: 'コピー済', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { qaClipboard: ClipboardFixture }).qaClipboard.writes.at(-1))).toContain('invalid diagram text');
    await expect(page.getByText('次の段落も残ります。',{exact:true})).toBeVisible();
    world.update(id, '説明が残ります。\n\n' + partial + fence + '\n\n次の段落も残ります。', 'completed');
    await expect(svg).toBeVisible();
    await expect(card.getByRole('button', { name: 'ソース', exact: true })).toBeVisible();
    await expect(card.locator('pre')).toBeHidden();
    await expect(copy).toBeVisible();
    const full = card.getByRole('button', { name: '図を全画面表示', exact: true });
    if (info.project.name === 'iphone-webkit') await full.tap();
    else await full.click();
    const dialog = page.getByRole('dialog', { name: 'Mermaid 図の全画面表示' });
    await expect(dialog.locator('.mermaid-svg-wrap svg')).toBeVisible();
    const exit = dialog.getByRole('button', { name: '全画面を閉じる', exact: true });
    if (info.project.name === 'iphone-webkit') await exit.tap();
    else await exit.click();
    await expect(dialog).toHaveCount(0);
    await expect(svg).toBeVisible();
  } finally {
    releaseRenderer();
    await world.cleanup();
  }
});

test('declarative Mermaid has readable labels in both themes without relaxing SVG sanitization', async ({page}, info) => {
  const world=await setup();
  try {
    world.seed('rich-mermaid-contrast','<ui:mermaid zoomable={true} code={"flowchart LR\\nA[開始] --> B[終了]"} />');
    await openChat(page,world.baseUrl,world.chatId);
    const card=page.locator('.mermaid-card-strict');
    const svg=card.locator('.mermaid-svg-wrap svg');
    const node=svg.locator('g.node').first();
    const caption=node.locator('text').first();
    await expect(caption).toContainText('開始');
    await expect(node.locator('rect').first()).toBeVisible();
    await expect(svg.locator('foreignObject,style')).toHaveCount(0);
    for(const theme of ['light','dark'] as const){
      await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
      await expect.poll(async()=>node.evaluate(el=>{
        const shape=el.querySelector('rect')!,text=el.querySelector('text')!;
        const a=getComputedStyle(shape).fill,b=getComputedStyle(text).fill;
        const lum=(value:string)=>{
          const [r,g,b]=(value.match(/[0-9.]+/g)??[]).map(Number).map(x=>{
            const v=x/255;return v<=0.04045?v/12.92:((v+.055)/1.055)**2.4;
          });
          return .2126*r+.7152*g+.0722*b;
        };
        const [lo,hi]=[lum(a),lum(b)].sort((a,b)=>a-b);
        return (hi+.05)/(lo+.05);
      })).toBeGreaterThan(4.5);
      await card.screenshot({path:info.outputPath('mermaid-'+theme+'.png'),animations:'disabled'});
    }
  } finally {await world.cleanup();}
});


test('Japanese decision flowchart keeps labels inside nodes and branch lines unfilled', async ({ page }, info) => {
  const world = await setup();
  try {
    const flow = [
      'flowchart TD',
      'A["ユーザーからの入力を受信"] --> B{"入力内容は有効ですか？"}',
      'B -->|はい| C["処理結果を作成"]',
      'B -->|いいえ| D["エラーと次の操作を返す"]',
      'C --> E["結果を返却"]',
    ].join('\n');
    const fence = String.fromCharCode(96).repeat(3);
    world.seed('jp-flow-block', [fence + 'mermaid', flow, fence].join('\n'));
    world.seed('jp-flow-widget', '<ui:mermaid zoomable={true} code={' + JSON.stringify(flow) + '} />');
    await openChat(page, world.baseUrl, world.chatId);
    const cards = page.locator('.mermaid-card');
    await expect(cards).toHaveCount(2);
    const lightSvgIds: string[] = [];
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      for (const index of [0, 1]) {
        const card = cards.nth(index);
        const svg = card.locator('.mermaid-svg-wrap svg');
        await expect(svg.locator('g.node text')).toHaveCount(5);
        if (theme === 'light') lightSvgIds[index] = (await svg.getAttribute('id'))!;
        else await expect(svg).not.toHaveAttribute('id', lightSvgIds[index]);
        await expect(svg.locator('.edgeLabel').filter({ hasText: 'いいえ' }).first()).toBeVisible();
        if (index === 1) await expect(svg.locator('foreignObject,style,[style]')).toHaveCount(0);
        await expect.poll(() => svg.evaluate(el => {
          const matchesAppFont = (label: Element) => {
            const style = getComputedStyle(label);
            return style.fontSize === '16px' && style.fontFamily.includes('Hiragino Sans');
          };
          const paintFailures: string[] = [];
          const geometryFailures = Array.from(el.querySelectorAll('g.node')).flatMap(node => {
            const shape = node.querySelector<SVGGraphicsElement>('polygon, rect, path');
            const label = node.querySelector<SVGGraphicsElement>('text');
            if (!shape || !label) return ['missing shape or label'];
            const a = shape.getBoundingClientRect(), b = label.getBoundingClientRect();
            const contained = b.left >= a.left - 1 && b.right <= a.right + 1
              && b.top >= a.top - 1 && b.bottom <= a.bottom + 1;
            const transform = shape.getScreenCTM();
            const scale = transform ? Math.hypot(transform.a, transform.b) : 1;
            // The built-in diamond polygon is offset by half a diagram unit.
            // Check in those units, not CSS pixels, at any width-fit zoom.
            const centerOffset = ((a.left + a.right) / 2 - (b.left + b.right) / 2) / scale;
            const labelStyle = getComputedStyle(label);
            const centered = labelStyle.textAnchor === 'middle' && Math.abs(centerOffset) < 1;
            const shapeFill = getComputedStyle(shape).fill;
            if (shapeFill === labelStyle.fill || shapeFill === 'rgb(0, 0, 0)' || shapeFill === 'none') {
              paintFailures.push(`${label.textContent}: ${shapeFill} vs ${labelStyle.fill}`);
            }
            return contained && centered && matchesAppFont(label) ? [] : [{
              title: label.textContent, contained, centerOffset, textAnchor: labelStyle.textAnchor,
              shapeWidth: a.width, labelWidth: b.width, fontSize: labelStyle.fontSize, fontFamily: labelStyle.fontFamily,
            }];
          });
          const branchLabels = ['はい', 'いいえ'].map(name => {
            const group = Array.from(el.querySelectorAll('.edgeLabel')).find(g => g.textContent?.trim() === name);
            const text = group?.querySelector('text'), bg = group?.querySelector('rect.background');
            return Boolean(text && bg && matchesAppFont(text) &&
              getComputedStyle(bg).fill !== getComputedStyle(text).fill &&
              getComputedStyle(bg).fill !== 'none');
          });
          const edges = [...el.querySelectorAll('.flowchart-link')];
          const edgesValid = edges.length === 4 && edges.every(edge => {
            const style = getComputedStyle(edge);
            return style.fill === 'none' && style.stroke !== 'none';
          });
          return { paintFailures, geometryFailures, edgesValid, branchLabels };
        })).toEqual({ paintFailures: [], geometryFailures: [], edgesValid: true, branchLabels: [true, true] });
        await card.screenshot({ path: info.outputPath(`jp-flow-${index}-${theme}.png`), animations: 'disabled' });
      }
    }
  } finally { await world.cleanup(); }
});

test('width-fit Mermaid leaves the end of a tall diagram in normal chat flow', async ({ page }) => {
  const world = await setup();
  try {
    const fence = String.fromCharCode(96).repeat(3);
    const flow = Array.from({ length: 9 }, (_, i) =>
      `N${i}[ステップ ${i + 1}] --> N${i + 1}[ステップ ${i + 2}]`).join('\n');
    world.seed('mermaid-width-fit', [fence + 'mermaid', 'flowchart TD', flow, fence].join('\n'));
    await openChat(page, world.baseUrl, world.chatId);
    const viewer = page.locator('.mermaid-zoom-scroll');
    const bounds = () => viewer.evaluate(el => el.scrollHeight - el.clientHeight);
    await expect(viewer.locator('svg')).toBeVisible();
    await expect.poll(bounds).toBeLessThanOrEqual(1);
    await page.getByRole('button', { name: '拡大', exact: true }).click();
    await expect.poll(bounds).toBeGreaterThan(0);
    await page.getByRole('button', { name: '幅に合わせる', exact: true }).click();
    await expect.poll(bounds).toBeLessThanOrEqual(1);
  } finally { await world.cleanup(); }
});

test('declarative audio standard-player fallback retains native playback and seeking',async({page})=>{
  const world=await setup();
  try{
    const wave=Buffer.alloc(44+32_000);
    wave.write('RIFF',0);wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);
    wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(8000,24);wave.writeUInt32LE(16000,28);
    wave.writeUInt16LE(2,32);wave.writeUInt16LE(16,34);wave.write('data',36);wave.writeUInt32LE(wave.length-44,40);
    const asset=await world.ctx.artifactService.createArtifact({
      userId:world.userId, chatId:world.chatId,scopeKind:'chat',relPath:'tone.wav',content:wave,actorKind:'user',
    });
    world.seed('audio-control','<ui referencedArtifactIds={'+JSON.stringify([asset.artifact.id])+'}><ui:media_asset sourceKind="artifact" artifactId="'+asset.artifact.id+'" alt="音声テスト" /></ui>');
    await openChat(page,world.baseUrl,world.chatId);
    const player=page.locator('audio[controls][aria-label="音声テスト"]');
    await page.getByRole('button', {name:'標準プレーヤー',exact:true}).click();
    await expect(player).toBeVisible();
    await expect.poll(async()=> (await player.boundingBox())?.height??0).toBeGreaterThan(20);
    await expect.poll(async () => player.evaluate((el: HTMLAudioElement) => el.duration)).toBe(2);
    await player.evaluate(async (el: HTMLAudioElement) => { el.muted = true; await el.play(); });
    await expect.poll(async () => player.evaluate((el: HTMLAudioElement) => el.currentTime)).toBeGreaterThan(0);
    // Exercise two distinct native actions. Some media pipelines are still
    // settling the pause when a synchronous seek is issued in the same task.
    await player.evaluate((el: HTMLAudioElement) => new Promise<void>((resolve, reject) => {
      if (el.paused) return resolve();
      const timer = window.setTimeout(() => reject(new Error('Native audio did not pause')), 6000);
      el.addEventListener('pause', () => { clearTimeout(timer); resolve(); }, { once: true });
      el.pause();
    }));
    await expect.poll(() => player.evaluate((el: HTMLAudioElement) =>
      Array.from({ length: el.seekable.length }, (_, i) => [el.seekable.start(i), el.seekable.end(i)])
        .some(([start, end]) => start <= 1.25 && end >= 1.25))).toBe(true);
    const nativeSeek = await player.evaluate((el: HTMLAudioElement) => new Promise<{ time: number; paused: boolean; seeking: boolean }>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error(`Native audio did not seek: time=${el.currentTime}, readyState=${el.readyState}`)), 6000);
      el.addEventListener('seeked', () => {
        clearTimeout(timer);
        resolve({ time: el.currentTime, paused: el.paused, seeking: el.seeking });
      }, { once: true });
      el.currentTime = 1.25;
    }));
    expect(nativeSeek).toMatchObject({ paused: true, seeking: false });
    expect(nativeSeek.time).toBeCloseTo(1.25, 2);
  }finally{await world.cleanup();}
});

test('Mermaid controls wrap safely in narrow authored columns without reducing hit areas', async ({ page }, info) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const world = await setup();
  try {
    world.seed('mermaid-narrow-columns', [
      '<ui:columns keepRowOnMobile={true}>',
      '<ui:mermaid zoomable={true} code={"flowchart LR\\nA[開始] --> B[終了]"} />',
      '<ui:mermaid zoomable={true} code={"flowchart LR\\nA[入力] --> B[出力]"} />',
      '</ui:columns>',
    ].join('\n'));
    await openChat(page, world.baseUrl, world.chatId);
    const cards = page.locator('.mermaid-card-strict');
    await expect(cards).toHaveCount(2);
    for (const card of await cards.all()) {
      const toolbar = card.getByRole('group', { name: '図の操作', exact: true });
      await expect(toolbar.getByRole('button')).toHaveCount(5);
      const box = (await card.boundingBox())!;
      expect(box.width).toBeLessThanOrEqual(195);
      const sourceBox = (await toolbar.getByRole('button', { name: 'ソース', exact: true }).boundingBox())!;
      const fitBox = (await toolbar.getByRole('button', { name: '幅に合わせる', exact: true }).boundingBox())!;
      expect(fitBox.y).toBeGreaterThan(sourceBox.y);
      for (const button of await toolbar.getByRole('button').all()) {
        const bounds = (await button.boundingBox())!;
        expect(bounds.x).toBeGreaterThanOrEqual(box.x - 1);
        expect(bounds.x + bounds.width).toBeLessThanOrEqual(box.x + box.width + 1);
        if (info.project.name === 'iphone-webkit') {
          expect(bounds.width).toBeGreaterThanOrEqual(44);
          expect(bounds.height).toBeGreaterThanOrEqual(44);
        }
      }
      const zoom = toolbar.getByRole('button', { name: '拡大', exact: true });
      if (info.project.name === 'iphone-webkit') await zoom.tap();
      else await zoom.click();
      await expect.poll(async () => Number(await card.locator('[data-viewer-zoom-surface]').getAttribute('data-zoom-scale'))).toBeGreaterThan(100);
    }
  } finally { await world.cleanup(); }
});

test('Mermaid keeps a readable intrinsic width in an auto-sized authored row', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const world = await setup();
  try {
    world.seed('mermaid-auto-row', [
      '<ui:stack direction="row">',
      '<ui:mermaid zoomable={true} code={"flowchart LR\\nA[開始] --> B[終了]"} />',
      '<ui:text content="隣" />',
      '</ui:stack>',
    ].join('\n'));
    await openChat(page, world.baseUrl, world.chatId);
    const card = page.locator('.mermaid-card-strict');
    const diagram = card.locator('.mermaid-svg-wrap svg');
    await expect(diagram).toBeVisible();
    const box = (await card.boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(220);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
    await expect(page.getByText('隣', { exact: true })).toBeVisible();
  } finally { await world.cleanup(); }
});

test('answer figures center within their own column without centering their text or clipping the drawing', async ({ page }, info) => {
  const world = await setup();
  try {
    const { artifact } = await world.ctx.artifactService.createArtifact({
      userId: world.userId, chatId: world.chatId, scopeKind: 'chat', relPath: 'figure.png',
      content: buildSyntheticPng(72, 28), actorKind: 'user',
    });
    world.seed('centered-figures', [
      '<ui referencedArtifactIds={'+JSON.stringify([artifact.id])+'}>',
      '<ui:columns keepRowOnMobile={true}>',
      '<ui:media_asset id="image" sourceKind="artifact" artifactId="'+artifact.id+'" alt="画像" caption="左揃えの説明" />',
      '<ui:mermaid id="flow" zoomable={true} code={"flowchart TD\\nA[開始] --> B[終了]"} />',
      '</ui:columns>',
      '</ui>',
    ].join('\n'));
    await openChat(page, world.baseUrl, world.chatId);
    const image = page.locator('[data-rich-node-id="image"] .rich-media');
    const flow = page.locator('[data-rich-node-id="flow"] .mermaid-card');
    const center = (locator: Locator, selector: string) => locator.evaluate((el, query) => {
      const parent = el.getBoundingClientRect();
      const surface = el.querySelector(query)!.getBoundingClientRect();
      return { start: surface.left - parent.left, end: parent.right - surface.right };
    }, selector);
    await expect.poll(() => image.locator('img').evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(72);
    const img = await center(image, 'img');
    expect(img.start).toBeGreaterThan(12);
    expect(img.start).toBeCloseTo(img.end, 0);
    const caption = await center(image, 'figcaption');
    expect(caption.start).toBeCloseTo(0, 0);
    await expect(image.locator('figcaption')).not.toHaveCSS('text-align', 'center');
    const viewport = flow.locator('.mermaid-zoom-scroll');
    await expect(viewport.locator('svg')).toBeVisible();
    const fit = await center(viewport, '.mermaid-svg-wrap svg');
    expect(fit.start).toBeCloseTo(fit.end, 0);
    await flow.getByRole('button', { name:'縮小', exact:true }).click();
    await expect.poll(async () => (await center(viewport, '.mermaid-svg-wrap svg')).start).toBeGreaterThan(fit.start + 3);
    const reduced = await center(viewport, '.mermaid-svg-wrap svg');
    // The zoom stage rounds its scaled box to a whole CSS pixel.
    expect(Math.abs(reduced.start - reduced.end)).toBeLessThanOrEqual(1);
    await expect.poll(() => viewport.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await flow.getByRole('button', { name:'幅に合わせる', exact:true }).click();
    await expect(viewport).toHaveAttribute('data-zoom-scale','100');
    await page.locator('.rich-document').screenshot({ path:info.outputPath('centered-figures.png'), animations:'disabled' });
  } finally { await world.cleanup(); }
});

test('whole-answer copy explains blocked clipboard and supports retry without exposing the widget source', async ({ page }, info) => {
  const world = await setup();
  let releaseInline!: () => void;
  const inlineGate = new Promise<void>(resolve => { releaseInline = resolve; });
  try {
    // Prove copy remains available while the unrelated widget is still
    // waiting on its lazy chunk. Both live-region roles may coexist.
    await page.route(/\/assets\/RichInlineBlock-[^/]+\.js$/, async route => {
      await inlineGate;
      await route.continue();
    });
    await page.addInitScript(() => {
      const state: ClipboardFixture = { mode: 'deny', writes: [] };
      Object.defineProperty(window, 'qaAnswerClipboard', { value: state });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text: string) {
          if (state.mode === 'deny') throw new DOMException('Denied by fixture', 'NotAllowedError');
          state.writes.push(text);
        },
      }});
      document.execCommand = () => false;
    });
    world.seed('whole-answer-clipboard', '前の説明です。\n\n<ui:stat label="件数" value={3} />\n\n後の説明です。');
    await openChat(page, world.baseUrl, world.chatId);
    const answer = page.locator('.msg-row.assistant');
    const loading = answer.getByRole('status').filter({ hasText: '表示を読み込み中' });
    await expect(loading).toBeAttached();
    await expect(loading).toHaveCSS('clip-path', 'inset(50%)');
    const copy = answer.getByRole('button', { name: '回答をコピー', exact: true });
    const activate = async () => {
      if (info.project.name === 'iphone-webkit') {
        await copy.tap();
      } else {
        await copy.focus();
        await copy.press('Enter');
        await expect(copy).toBeFocused();
      }
    };
    await activate();
    const alert = page.getByRole('alert').filter({ hasText: '回答をクリップボードにコピーできませんでした' });
    await expect(alert).toBeVisible({ timeout: 3000 });
    await expect(alert).toContainText('本文を選択');
    await expect(copy).not.toHaveClass(/\bcopied\b/);
    await page.evaluate(() => {
      (window as unknown as { qaAnswerClipboard: ClipboardFixture }).qaAnswerClipboard.mode = 'normal';
    });
    await activate();
    await expect(alert).toHaveCount(0);
    await expect(copy).toHaveClass(/\bcopied\b/);
    await expect(answer.getByRole('status').filter({ hasText: /^回答をコピーしました。$/ })).toHaveCount(1);
    await expect(loading).toBeAttached();
    await expect(loading).toHaveCSS('clip-path', 'inset(50%)');
    if (info.project.name === 'iphone-webkit') await expect(copy).toHaveAttribute('title', 'コピー済');
    const writes = await page.evaluate(() => (window as unknown as { qaAnswerClipboard: ClipboardFixture }).qaAnswerClipboard.writes);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatch(/^前の説明です。\s+［インタラクティブUI］\s+後の説明です。$/);
    expect(writes[0]).not.toContain('<ui:');
  } finally {
    await world.cleanup();
  }
});

test('prompt-menu and answer-footer copy failures stay beside their own messages', async ({ page }, info) => {
  const world = await setup();
  try {
    await page.addInitScript(() => {
      const state: ClipboardFixture = { mode: 'deny', writes: [] };
      Object.defineProperty(window, 'qaMenuClipboard', { value: state });
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        async writeText(text: string) {
          if (state.mode === 'deny') throw new DOMException('Denied by fixture', 'NotAllowedError');
          state.writes.push(text);
        },
      }});
      document.execCommand = () => false;
    });
    world.ctx.db.createMessage({
      id: 'copy-original-user-question', userId: world.userId, chatId: world.chatId,
      role: 'user', contentText: '元の質問を再利用します。', status: 'completed',
    });
    world.seed('copy-associated-answer', '回答の説明です。\n\n<ui:stat label="集計" value={7} />');
    await openChat(page, world.baseUrl, world.chatId);
    const question = page.getByText('元の質問を再利用します。', { exact: true });
    const answer = page.getByText('回答の説明です。', { exact: true });
    const questionRow = page.locator('.msg-row.user').filter({ has: question });
    const answerRow = page.locator('.msg-row.assistant').filter({ has: answer });
    const menu = page.getByRole('menu', { name: 'メッセージ操作' });
    const copy = menu.getByRole('menuitem', { name: 'コピーする' });
    const holdAndCopy = async (origin: Locator) => {
      await origin.scrollIntoViewIfNeeded();
      const rect = (await origin.boundingBox())!;
      await origin.dispatchEvent('pointerdown', {
        pointerId: 45, pointerType: 'touch', isPrimary: true, buttons: 1, clientX: rect.x + 8, clientY: rect.y + rect.height / 2,
        bubbles: true,
      });
      await expect(menu).toBeVisible();
      await origin.dispatchEvent('pointerup', { pointerId: 45, pointerType: 'touch', bubbles: true });
      if (info.project.name === 'iphone-webkit') await copy.tap();
      else await copy.click();
      await expect(menu).toHaveCount(0);
      await expect(page.locator('html')).not.toHaveClass(/is-touch-copy-menu-open/);
    };
    await holdAndCopy(question);
    await expect(questionRow.getByRole('alert')).toContainText('メッセージをクリップボードにコピーできませんでした', { timeout: 3000 });
    await expect(answerRow.getByRole('alert')).toHaveCount(0);
    await answerRow.getByRole('button', { name: '回答をコピー', exact: true }).click();
    await expect(answerRow.getByRole('alert')).toContainText('回答をクリップボードにコピーできませんでした');
    await page.evaluate(() => {
      (window as unknown as { qaMenuClipboard: ClipboardFixture }).qaMenuClipboard.mode = 'normal';
    });
    await holdAndCopy(question);
    await expect(questionRow.getByRole('alert')).toHaveCount(0);
    await answerRow.getByRole('button', { name: '回答をコピー', exact: true }).click();
    await expect(answerRow.getByRole('alert')).toHaveCount(0);
    const values = await page.evaluate(() => (window as unknown as { qaMenuClipboard: ClipboardFixture }).qaMenuClipboard.writes);
    expect(values).toEqual(['元の質問を再利用します。', expect.stringMatching(/^回答の説明です。\s+［インタラクティブUI］$/)]);
  } finally {
    await world.cleanup();
  }
});

test('file preview dismisses the topmost options before returning to the source and preserves chat draft', async ({ page }, info) => {
  const world = await setup();
  try {
    const fileName = 'mobile-preview.png';
    const file = await world.client.request('POST', '/api/chats/' + world.chatId + '/artifacts', {
      relPath: fileName,
      contentBase64: buildSyntheticPng(240, 120).toString('base64'),
    });
    expect(file.status).toBe(201);
    world.seed('file-focus-answer', '途中の回答です。\n\n![図のプレビュー](' + fileName + ')');
    await openChat(page, world.baseUrl, world.chatId);
    const composer = page.locator('textarea').filter({ visible: true });
    await expect(composer).toHaveCount(1);
    await composer.fill('まだ送っていない補足です。');
    const opener = page.getByRole('button', { name: '画像をプレビュー: 図のプレビュー' });
    await expect.poll(() => opener.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBe(240);
    await opener.focus();
    await opener.press('Enter');
    const viewer = page.getByRole('dialog', { name: fileName, exact: true });
    const options = viewer.getByRole('button', { name: 'その他の操作', exact: true });
    const infoButton = viewer.getByRole('button', { name: 'ファイル詳細', exact: true });
    await expect(viewer).toBeVisible();
    await options.focus();
    await options.press('Enter');
    await expect(options).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Tab');
    await expect(infoButton).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(viewer).toBeVisible({ timeout: 3000 });
    await expect(infoButton).toHaveCount(0);
    await expect(options).toBeFocused();
    await expect(options).toHaveAttribute('aria-expanded', 'false');

    if (info.project.name === 'iphone-webkit') {
      await options.tap();
      await expect(infoButton).toBeVisible();
      await viewer.getByRole('button', { name: '閲覧', exact: true }).tap();
      await expect(viewer).toBeVisible();
      await expect(infoButton).toHaveCount(0);
    }
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(composer).toHaveValue('まだ送っていない補足です。');
  } finally {
    await world.cleanup();
  }
});
