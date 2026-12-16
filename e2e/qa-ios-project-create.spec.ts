import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('iPhone empty Projects, large add sheet and saved details need no chat submission', async ({ page }, info) => {
  test.skip(info.project.name !== 'iphone-webkit', 'Requires the iPhone touch layout');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const username = 'qa_ios_project_create';
    const { userId } = await registerAndSeedAgy(app, username);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await expect(composer).toBeVisible();

    const projectPosts: string[] = [];
    const chatWrites: string[] = [];
    page.on('request', request => {
      if (request.method() !== 'POST') return;
      const { pathname } = new URL(request.url());
      if (pathname === '/api/projects') projectPosts.push(pathname);
      if (/^\/api\/chats(?:\/|$)/.test(pathname)) chatWrites.push(pathname);
    });

    const projectOpen = page.getByRole('button', { name: 'プロジェクトを開く', exact: true });
    await projectOpen.tap();
    const catalog = page.getByRole('dialog', { name: 'プロジェクト', exact: true });
    const search = catalog.getByRole('searchbox', { name: 'プロジェクトを検索', exact: true });
    await expect(catalog.getByText('プロジェクトはまだありません', { exact: true })).toBeVisible();
    await expect(search).toBeVisible();
    const searchPill = await catalog.getByRole('search', { name: 'プロジェクトを検索' }).boundingBox();
    expect(searchPill).not.toBeNull();
    expect(searchPill!.x).toBeCloseTo(34, 0);
    expect(searchPill!.height).toBeGreaterThanOrEqual(48);
    await page.screenshot({ path: info.outputPath('projects-empty-light.png'), animations: 'disabled' });
    const query = 'ノート';
    await search.fill(query);
    await expect(search).toHaveValue(query);
    const add = catalog.getByRole('button', { name: '新しいプロジェクト', exact: true });
    const emptyCTA = catalog.getByRole('button', { name: 'プロジェクトを作成', exact: true });

    const create = page.getByRole('dialog', { name: '新しいプロジェクト', exact: true });
    const card = create.locator('.project-create-modal');
    const save = create.getByRole('button', { name: 'プロジェクトを作成', exact: true });
    const detail = create.getByRole('button', { name: '説明・共有指示（任意）', exact: true });
    const name = create.getByRole('textbox', { name: 'プロジェクト名', exact: true });
    const description = create.getByRole('textbox', { name: '説明（任意）', exact: true, includeHidden: true });
    const instructions = create.getByRole('textbox', { name: '共有カスタム指示（System Instructions）',
      exact: true, includeHidden: true });

    for (const [width, height, theme] of [[375, 812, 'light'], [430, 932, 'dark'], [390, 844, 'light']] as const) {
      await test.step(`${width}px / ${theme} / 作成から戻る`, async () => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        const opener = width === 375 ? emptyCTA : add;
        await opener.tap();
        await expect(create).toBeVisible();
        await expect(name).toBeVisible();
        await expect(save).toBeDisabled();
        await expect(detail).toHaveAttribute('aria-expanded', 'false');
        await expect(description).toBeHidden();
        await expect(instructions).toBeHidden();
        const [panel, button] = await Promise.all([card.boundingBox(), save.boundingBox()]);
        expect(panel).not.toBeNull();
        expect(button).not.toBeNull();
        expect(panel!.width).toBeCloseTo(width, 0);
        expect(panel!.height).toBeGreaterThanOrEqual(height * 0.86);
        await expect(card).toHaveCSS('background-color',
          theme === 'dark' ? 'rgb(28, 28, 30)' : 'rgb(242, 242, 247)');
        const titleCenter = await create.getByRole('heading', { name: '新しいプロジェクト', exact: true }).evaluate(heading => {
          const range = document.createRange();
          range.selectNodeContents(heading);
          const rect = range.getBoundingClientRect();
          return rect.x + rect.width / 2;
        });
        expect(Math.abs(titleCenter - width / 2)).toBeLessThanOrEqual(2);
        expect(button!.height).toBeGreaterThanOrEqual(52);
        expect(button!.width).toBeGreaterThanOrEqual(width - 50);
        expect(panel!.y + panel!.height - button!.y - button!.height).toBeGreaterThanOrEqual(0);
        expect(panel!.y + panel!.height - button!.y - button!.height).toBeLessThanOrEqual(44);
        if (width === 390 || theme === 'dark') {
          await page.screenshot({ path: info.outputPath(`project-create-${theme}.png`), animations: 'disabled' });
        }
        await create.getByRole('button', { name: '閉じる', exact: true }).tap();
        await expect(create).toHaveCount(0);
        await expect(opener).toBeFocused();
        await expect(search).toHaveValue(query);
      });
    }

    await add.tap();
    const suggestions = create.getByRole('group', { name: 'プロジェクト名の候補', exact: true });
    const study = suggestions.getByRole('button', { name: '学習', exact: true });
    const writing = suggestions.getByRole('button', { name: '執筆', exact: true });
    await expect(study).toBeEnabled();
    await study.tap();
    await expect(name).toHaveValue('学習');
    const projectName = '研究ノート';
    await name.fill(projectName);
    await expect(writing).toBeDisabled();
    await expect(name).toHaveValue(projectName);

    const descriptionValue = '卒業研究の週次メモ';
    const instructionsValue = '回答を箇条書きにする。\n根拠を示す。';
    await detail.tap();
    await expect(detail).toHaveAttribute('aria-expanded', 'true');
    await description.fill(descriptionValue);
    await instructions.fill(instructionsValue);
    await detail.tap();
    await expect(description).toBeHidden();
    await expect(instructions).toBeHidden();
    await detail.tap();
    await expect(description).toHaveValue(descriptionValue);
    await expect(instructions).toHaveValue(instructionsValue);
    await detail.tap();
    await expect(detail).toHaveAttribute('aria-expanded', 'false');
    expect(projectPosts).toEqual([]);
    expect(app.ctx.db.listProjects(userId)).toEqual([]);

    const response = page.waitForResponse(res => {
      return res.request().method() === 'POST' && new URL(res.url()).pathname === '/api/projects';
    });
    await save.tap();
    expect((await response).status()).toBe(201);
    await expect(create).toHaveCount(0);
    await expect(catalog).toHaveCount(0);
    await expect(composer).toBeVisible();
    await expect(composer).toHaveValue('');
    expect(projectPosts).toEqual(['/api/projects']);
    expect(chatWrites).toEqual([]);
    expect(app.ctx.db.listChats(userId)).toEqual([]);
    expect(app.ctx.db.listProjects(userId)).toMatchObject([
      { name: projectName, description: descriptionValue, instructions: instructionsValue },
    ]);
    await projectOpen.tap();
    await expect(catalog.getByRole('button', { name: projectName + 'で新規チャット', exact: true })).toBeVisible();
  } finally {
    await app.cleanup();
  }
});
