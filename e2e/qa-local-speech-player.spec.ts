import { expect, test, type Locator } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

test('the non-modal local reader belongs to the current chat and owner, not to drawer, dialogs, or draft focus', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const press = (target: Locator) => hasTouch ? target.tap() : target.click();
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      class LocalUtterance extends EventTarget {
        voice: SpeechSynthesisVoice | null = null;
        lang = '';
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(readonly text: string) { super(); }
      }
      // No OS synthesizer or external service is called in this fixture.
      const localVoices = [
        { voiceURI: 'player-device-a', name: '端末音声 A', lang: 'ja-JP', localService: true, default: true },
        { voiceURI: 'player-device-b', name: '端末音声 B', lang: 'ja-JP', localService: true, default: false },
        { voiceURI: 'player-remote', name: '外部音声', lang: 'ja-JP', localService: false, default: false },
      ];
      const callbacks: Array<{ end: LocalUtterance['onend']; error: LocalUtterance['onerror'] }> = [];
      const engine = Object.assign(new EventTarget(), {
        speaking: false, pending: false, paused: false,
        getVoices: () => localVoices,
        speak(utterance: LocalUtterance) {
          engine.speaking = true;
          callbacks.push({ end: utterance.onend, error: utterance.onerror });
          const calls = JSON.parse(sessionStorage.getItem('qa-player-calls') ?? '[]');
          calls.push({ text: utterance.text, voice: utterance.voice?.voiceURI, local: utterance.voice?.localService, lang: utterance.lang });
          sessionStorage.setItem('qa-player-calls', JSON.stringify(calls));
        },
        cancel() {
          engine.speaking = false;
          sessionStorage.setItem('qa-player-cancels', String(Number(sessionStorage.getItem('qa-player-cancels') ?? 0) + 1));
        },
      });
      Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: engine });
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { configurable: true, value: LocalUtterance });
      // Reproduce an already-queued engine callback from the canceled first
      // utterance, even after the application clears its event properties.
      window.addEventListener('qa-player-late-callback', () => {
        callbacks[0]?.end?.();
        callbacks[0]?.error?.();
      });
      // Only the browser's viewport signal is mocked: neither the keyboard
      // state attributes nor the component layout are injected.
      const visual = window.visualViewport!;
      const actualHeight = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(visual), 'height')!.get!.bind(visual);
      let shrink = 0;
      Object.defineProperty(visual, 'height', { get: () => actualHeight() - shrink });
      window.addEventListener('qa-player-viewport', event => {
        shrink = (event as CustomEvent<number>).detail;
        visual.dispatchEvent(new Event('resize'));
      });
    });
    const owner = await registerAndSeedAgy(app, 'qa_player_owner');
    const nextOwner = await registerAndSeedAgy(app, 'qa_player_next_owner');
    const seed = async (account: typeof owner, label: string, text: string, id: string, thought?: string) => {
      const created = await account.client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: label });
      expect(created.status).toBe(201);
      const { id: chatId } = created.data.chat;
      app.ctx.db.createMessage({ userId: account.userId, chatId, id, role: 'assistant',
        status: 'completed', contentText: text, thoughtsText: thought });
      return chatId;
    };
    const first = '利用者に表示している回答です。';
    const next = '次の会話の回答です。';
    const nextOwnerBody = '新しくログインした利用者の回答です。';
    const firstId = await seed(owner, '読み上げの元の会話', first, 'qa-player-first', '読み上げない合成思考');
    const nextId = await seed(owner, '読み上げの別の会話', next, 'qa-player-next-chat');
    const nextOwnerId = await seed(nextOwner, '別アカウントの会話', nextOwnerBody, 'qa-player-next-owner');
    const external: string[] = [];
    const writes: string[] = [];
    await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== app.baseUrl, route => {
      external.push(route.request().url());
      return route.abort();
    });
    page.on('request', request => {
      const { pathname } = new URL(request.url());
      if ((!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) && /^\/api\/(?:chats|preferences)(?:\/|$)/.test(pathname)) ||
          /^\/api\/(?:speech|tts)(?:\/|$)/.test(pathname)) writes.push(request.method() + ' ' + pathname);
    });
    const calls = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('qa-player-calls') ?? '[]'));
    const cancels = () => page.evaluate(() => Number(sessionStorage.getItem('qa-player-cancels') ?? 0));
    const width = 390, height = 844;
    if (hasTouch) await page.setViewportSize({ width, height });
    const drawer = page.locator('#main-sidebar');
    const menu = page.getByRole('button', { name: 'メニューを開く', exact: true });
    const drawerClose = drawer.getByRole('button', { name: 'サイドバーを閉じる', exact: true });
    const settings = page.getByRole('dialog', { name: '設定', exact: true });
    const options = page.getByRole('dialog', { name: '回答の操作', exact: true });
    const player = page.locator('.chat-view').getByRole('region', { name: '端末の読み上げ', exact: true });
    const stop = player.getByRole('button', { name: '読み上げを停止', exact: true });
    const editor = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    const login = async (name: string) => {
      await page.getByLabel('ユーザー名').fill(name);
      await page.getByLabel('パスワード').fill('password123');
      await press(page.getByRole('button', { name: 'ログイン', exact: true }));
    };
    const openSettings = async () => {
      if (hasTouch && !(await drawerClose.isVisible())) await menu.tap();
      await press(drawer.getByRole('button', { name: '設定を開く', exact: true }));
      await expect(settings).toBeVisible();
    };
    const closeSettings = async () => {
      const back = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });
      if (await back.isVisible()) await press(back);
      await press(settings.getByRole('button', { name: '閉じる', exact: true }));
      await expect(settings).toHaveCount(0);
      if (hasTouch) await drawerClose.tap();
    };
    const start = async () => {
      await press(page.getByRole('button', { name: 'その他の回答操作', exact: true }));
      await press(options.getByRole('button', { name: '端末で読み上げる', exact: true }));
      await expect(options).toHaveCount(0);
      await expect(stop).toBeVisible();
    };
    const navigate = async (title: string, chatId: string, text: string) => {
      if (hasTouch && !(await drawerClose.isVisible())) await menu.tap();
      await press(drawer.getByRole('button', { name: title, exact: true }));
      await expect(page.locator('.messages-rail')).toContainText(text);
      expect(new URL(page.url()).searchParams.get('chatId')).toBe(chatId);
    };
    await page.goto(app.baseUrl + '/?chatId=' + firstId);
    await login('qa_player_owner');
    await expect(page.locator('.messages-rail')).toContainText(first);
    await openSettings();
    await press(settings.getByRole('button', { name: '表示と通知', exact: true }));
    await settings.getByRole('combobox', { name: '読み上げの音声', exact: true }).selectOption({ label: '端末音声 B (ja-JP)' });
    await closeSettings();
    expect(await calls()).toEqual([]);

    await test.step('a real drawer and settings dialog do not interrupt any playback', async () => {
      await start();
      await expect(player).not.toHaveAttribute('aria-modal', 'true');
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      await expect.poll(calls).toEqual([{ text: first, voice: 'player-device-b', local: true, lang: 'ja-JP' }]);
      if (hasTouch) {
        await page.screenshot({ path: info.outputPath('conversation-local-player.png'), animations: 'disabled' });
        await menu.tap();
        await expect(page.locator('main.main-pane')).toHaveAttribute('inert', '');
        expect(await cancels()).toBe(0);
        await drawerClose.tap();
        await expect(stop).toBeVisible();
      }
      await openSettings();
      expect(await cancels()).toBe(0);
      await closeSettings();
      await expect(stop).toBeVisible();
      expect(await cancels()).toBe(0);
      expect(await calls()).toHaveLength(1);
    });

    await test.step('the composer and stop button remain usable with the player present', async () => {
      const setViewport = (value: number) => page.evaluate(shrink =>
        window.dispatchEvent(new CustomEvent('qa-player-viewport', { detail: shrink })), value);
      await press(editor);
      if (hasTouch) {
        await setViewport(330);
        await expect(page.locator('html')).toHaveAttribute('data-viewport-pinned', 'true');
        const playerBox = (await player.boundingBox())!;
        const headerBox = (await page.locator('.chat-shell-header').boundingBox())!;
        const dock = (await page.locator('.composer-dock').boundingBox())!;
        expect(playerBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1);
        expect(playerBox.y + playerBox.height).toBeLessThan(dock.y);
      }
      await editor.fill('送信しない合成の下書き');
      await expect(editor).toHaveValue('送信しない合成の下書き');
      expect(await cancels()).toBe(0);
      await editor.blur();
      if (hasTouch) {
        await setViewport(0);
        await expect(page.locator('html')).not.toHaveAttribute('data-viewport-pinned', 'true');
      }
      await press(stop);
      await expect(player).toHaveCount(0);
      await expect.poll(cancels).toBe(1);
      expect(await calls()).toHaveLength(1);
    });

    await test.step('switch, reload and account change never resume an utterance', async () => {
      await start();
      await page.evaluate(() => window.dispatchEvent(new Event('qa-player-late-callback')));
      await expect(stop).toBeVisible();
      expect(await cancels()).toBe(1);
      await navigate('読み上げの別の会話', nextId, next);
      await expect(player).toHaveCount(0);
      await expect.poll(cancels).toBe(2);
      expect(await calls()).toHaveLength(2);
      await navigate('読み上げの元の会話', firstId, first);
      await expect(player).toHaveCount(0);
      expect(await calls()).toHaveLength(2);
      await start();
      await page.reload();
      await expect(page.locator('.messages-rail')).toContainText(first);
      await expect(player).toHaveCount(0);
      expect(await calls()).toHaveLength(3);
      const afterReload = await cancels();

      await start();
      await openSettings();
      await press(settings.getByRole('button', { name: 'Webアカウントと端末', exact: true }));
      await press(settings.getByText('Web セッション (qa_player_owner)', { exact: true }));
      await press(settings.getByRole('button', { name: 'ログアウト', exact: true }));
      await expect(page.getByLabel('ユーザー名')).toBeVisible();
      await expect(player).toHaveCount(0);
      await expect.poll(cancels).toBe(afterReload + 1);
      await login('qa_player_next_owner');
      await navigate('別アカウントの会話', nextOwnerId, nextOwnerBody);
      await expect(player).toHaveCount(0);
      expect(await calls()).toHaveLength(4);
      await start();
      expect((await calls()).at(-1)).toEqual({ text: nextOwnerBody, voice: 'player-device-a', local: true, lang: 'ja-JP' });
      await press(stop);
    });
    if (hasTouch) await test.step('leaving the transcript for mobile Tools stops the player, not the draft', async () => {
      await editor.fill('ツール画面を開いても残る下書き');
      await editor.blur();
      await start();
      const beforeStops = await cancels();
      const beforeCalls = (await calls()).length;
      await page.getByRole('button', { name: 'その他の操作', exact: true }).tap();
      await expect(page.getByRole('heading', { name: 'ツール', exact: true })).toBeVisible();
      await expect.poll(cancels).toBe(beforeStops + 1);
      await page.getByRole('button', { name: 'チャットに戻る', exact: true }).tap();
      await expect(editor).toHaveValue('ツール画面を開いても残る下書き');
      await expect(player).toHaveCount(0);
      expect(await calls()).toHaveLength(beforeCalls);
    });
    expect(writes).toEqual([]);
    expect(external).toEqual([]);
  } finally { await app.cleanup(); }
});
