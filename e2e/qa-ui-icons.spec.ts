import { chatRowAction } from './helpers/chatRowActions';
import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('familiar navigation and composer symbols keep names and work by click or touch', async ({ page }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  const userName = 'qa_ui_icons';
  const mobile = info.project.name === 'iphone-webkit';
  const act = (button: Locator) => mobile ? button.tap() : button.click();
  const icon = async (button: Locator, shape = 'path', selector = 'svg', decorativeWrapper = false) => {
    await expect(button).toBeVisible();
    const svg = button.locator(selector).first();
    await expect(svg).toBeVisible();
    await expect(decorativeWrapper ? svg.locator('..') : svg).toHaveAttribute('aria-hidden', 'true');
    await expect(svg.locator(shape).first()).toBeVisible();
  };
  try {
    const { userId } = await registerAndSeedAgy(app, userName);
    await page.goto(app.baseUrl);
    await page.getByLabel('ユーザー名').fill(userName);
    await page.getByLabel('パスワード').fill('password123');
    await act(page.getByRole('button', { name: 'ログイン', exact: true }));
    await expect(page.locator('.header-bar')).toBeVisible();
    const aside = page.locator('#main-sidebar');
    const open = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const close = aside.getByRole('button', { name: 'サイドバーを閉じる', exact: true });
    if (mobile) {
      await icon(open);
      await expect(open).toHaveAttribute('aria-controls', 'main-sidebar');
      // The open drawer makes the application behind it inert. Read the
      // trigger while it is still exposed to assistive technology.
      const openingMark = await open.locator('svg.chat-shell-ios-menu path').getAttribute('d');
      expect(openingMark).toBeTruthy();
      await act(open);
      await icon(close);
      await expect(close).toHaveAttribute('aria-controls', 'main-sidebar');
      expect(await close.locator('svg path').getAttribute('d')).toBe(openingMark);
      await act(close);
      await expect(aside).not.toHaveClass(/\bopen\b/);
      await act(open);
    } else {
      await expect(open).toBeHidden();
      await expect(close).toBeHidden();
    }

    const settings = aside.getByRole('button', { name: '設定を開く', exact: true });
    await icon(settings, 'circle');
    await act(settings);
    const dialog = page.getByRole('dialog', { name: '設定', exact: true });
    await expect(dialog).toBeVisible();
    await act(dialog.getByRole('button', { name: '閉じる', exact: true }));
    await expect(dialog).toHaveCount(0);
    if (mobile && !(await aside.evaluate(el => el.classList.contains('open')))) await act(open);

    const project = aside.getByRole('button', { name: 'プロジェクトを作成', exact: true });
    await expect(project).toHaveCount(1);
    if (mobile) {
      await expect(project).toHaveClass(/\bsidebar-empty-action\b/);
      await expect(project).toHaveCSS('border-top-style', 'none');
      await expect(aside.getByRole('button', { name: '共有指示・資料をまとめる', exact: true })).toHaveCount(0);
    }
    await icon(project);
    await act(project);
    const projectDialog = page.getByRole('dialog', { name: '新しいプロジェクト', exact: true });
    await expect(projectDialog).toBeVisible();
    await act(projectDialog.getByRole('button', { name: '閉じる', exact: true }));
    await expect(projectDialog).toHaveCount(0);
    if (mobile && !(await aside.evaluate(el => el.classList.contains('open')))) await act(open);
    await expect(project).toHaveCount(1);

    const newChat = aside.getByRole('button', { name: '新規チャット', exact: true });
    await icon(newChat);
    await page.screenshot({ path: info.outputPath('navigation-icons.png'), animations: 'disabled' });
    await act(newChat);
    if (mobile) await expect(aside).not.toHaveClass(/\bopen\b/);
    const composer = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const plus = page.getByRole('button',{name:'添付とスキル',exact:true});
    await icon(plus);
    await act(plus);
    const attach = page.getByRole('button', { name: 'ファイルを添付', exact: true });
    await icon(attach, 'path', mobile ? '.chat-shell-action-well svg' : 'svg.chat-shell-action-base-icon', mobile);
    const chooser = page.waitForEvent('filechooser');
    const created = page.waitForResponse(r => r.request().method() === 'POST' && /\/api\/chats$/.test(new URL(r.url()).pathname));
    await act(attach);
    await (await chooser).setFiles({ name: 'icon-proof.txt', mimeType: 'text/plain', buffer: Buffer.from('Attachment icon works') });
    const { chat } = await (await created).json() as { chat: { id: string } };
    const remove = page.getByRole('button', { name: 'icon-proof.txt を添付から除外', exact: true });
    await expect(remove).toBeVisible();
    await act(remove);

    await composer.fill('Stop this icon test [PERMISSION]');
    const send = page.getByRole('button', { name: '送信', exact: true });
    await icon(send);
    await expect(send).toBeEnabled();
    await act(send);
    const approval = page.getByRole('region', { name: 'ツール実行の承認待ち' });
    await expect(approval).toBeVisible();
    const stop = page.getByRole('button', { name: /^(生成を停止|待機を取り消す)$/ });
    await icon(stop, 'rect');
    const waitingRun = app.ctx.db.getActiveRunForChat(userId, chat.id);
    expect(waitingRun?.status).toBe('awaiting_permission');
    const cancelRequests: string[] = [];
    const recordCancel = (request: import('@playwright/test').Request) => {
      if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith(`/runs/${waitingRun!.id}/cancel`)) {
        cancelRequests.push(request.method());
      }
    };
    page.on('request', recordCancel);
    await page.screenshot({ path: info.outputPath('composer-stop.png'), animations: 'disabled' });
    const stopTarget = mobile ? page.locator('.ios-haptic-switch-overlay input[aria-label="生成・キューを停止"]') : stop;
    await act(mobile && await stopTarget.isVisible() ? stopTarget : stop);
    await expect(approval).toHaveCount(0);
    await expect.poll(() => app.ctx.db.getActiveRunForChat(userId, chat.id)).toBeNull();
    expect(app.ctx.db.getRun(userId, waitingRun!.id)?.status).toBe('cancelled');
    expect(cancelRequests).toEqual(['POST']);
    page.off('request', recordCancel);

    if (mobile) await act(open);
    const title = app.ctx.db.getChat(userId, chat.id)!.title;
    const row = aside.locator('.chat-item').filter({ hasText: title });
    if (mobile) await icon(row.locator('.chat-row-actions-trigger'), 'circle');
    const rename = await chatRowAction(page, row, title, 'rename', mobile ? 'tap' : 'click');
    await icon(rename);
    await act(rename);
    const titleInput = aside.getByRole('textbox', { name: '新しいチャット名' });
    await expect(titleInput).toHaveValue(title);
    await titleInput.fill('Icon checks complete');
    await titleInput.press('Enter');
    await expect(aside.getByRole('button', { name: 'Icon checks complete', exact: true })).toBeVisible();
  } finally {
    await app.cleanup();
  }
});
