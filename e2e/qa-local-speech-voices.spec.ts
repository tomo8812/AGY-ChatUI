import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const username = 'qa_local_speech_voices';
const selectedVoice = '検証用の端末音声B (ja-JP)';
const sample = 'これは、端末の読み上げ音声の試聴です。';
const press = (target: Locator, hasTouch: boolean) => hasTouch ? target.tap() : target.click();

async function openSpeechSettings(page: Page, hasTouch: boolean) {
  const sidebar = page.locator('#main-sidebar');
  if (hasTouch && !(await sidebar.evaluate(node => node.classList.contains('open')))) {
    await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
  }
  await press(sidebar.getByRole('button', { name: '設定を開く', exact: true }), hasTouch);
  const settings = page.getByRole('dialog', { name: '設定', exact: true });
  await press(settings.getByRole('button', { name: '表示と通知', exact: true }), hasTouch);
  const speech = settings.getByRole('region', { name: '端末の読み上げ', exact: true });
  await expect(speech).toBeVisible();
  return { settings, speech, voices: speech.getByRole('combobox', { name: '読み上げの音声', exact: true }) };
}

async function closeSettings(page: Page, settings: Locator, hasTouch: boolean) {
  const back = settings.getByRole('button', { name: '設定一覧に戻る', exact: true });
  if (await back.isVisible()) await press(back, hasTouch);
  await press(settings.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
  await expect(settings).toBeHidden();
  const drawerClose = page.locator('#main-sidebar').getByRole('button', { name: 'サイドバーを閉じる', exact: true });
  if (hasTouch && await drawerClose.isVisible()) await drawerClose.tap();
}

test('the local voice is tried with sample text, remembered, and used only for the displayed answer', async ({ page, hasTouch }, info) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.addInitScript(() => {
      const voices = [
        { voiceURI: 'qa-device-a', name: '検証用の端末音声A', lang: 'ja-JP', localService: true, default: true },
        { voiceURI: 'qa-device-b', name: '検証用の端末音声B', lang: 'ja-JP', localService: true, default: false },
        { voiceURI: 'qa-cloud', name: '検証用クラウド音声', lang: 'ja-JP', localService: false, default: false },
      ];
      let currentVoices = voices;
      let current: TestUtterance | undefined;
      class TestUtterance extends EventTarget {
        voice: SpeechSynthesisVoice | null = null;
        lang = '';
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
        constructor(readonly text: string) { super(); }
      }
      const speech = Object.assign(new EventTarget(), {
        paused: false,
        pending: false,
        speaking: false,
        getVoices: () => currentVoices,
        speak(value: TestUtterance) {
          speech.speaking = true;
          current = value;
          const spoken = JSON.parse(sessionStorage.getItem('qa-local-say') ?? '[]');
          spoken.push({ text: value.text, voice: value.voice?.voiceURI, lang: value.lang });
          sessionStorage.setItem('qa-local-say', JSON.stringify(spoken));
        },
        cancel() {
          speech.speaking = false;
          current = undefined;
          const stops = Number(sessionStorage.getItem('qa-local-stop') ?? '0');
          sessionStorage.setItem('qa-local-stop', String(stops + 1));
        },
      });
      Object.defineProperty(window, 'speechSynthesis', { value: speech, configurable: true });
      Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: TestUtterance, configurable: true });
      window.addEventListener('qa-remove-selected-voice', () => {
        currentVoices = voices.filter(voice => voice.voiceURI !== 'qa-device-b');
        speech.dispatchEvent(new Event('voiceschanged'));
      });
      window.addEventListener('qa-restore-selected-voice', () => {
        currentVoices = voices;
        speech.dispatchEvent(new Event('voiceschanged'));
      });
      window.addEventListener('qa-finish-speech', () => {
        const finished = current;
        current = undefined;
        speech.speaking = false;
        finished?.onend?.();
      });
    });
    const { userId, client } = await registerAndSeedAgy(app, username);
    const first = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '読み上げの会話' });
    const second = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '別の会話' });
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    const primary = '公開してよい回答の本文です。';
    app.ctx.db.createMessage({ id: 'speech-target', userId, chatId: first.data.chat.id, role: 'assistant',
      status: 'completed', contentText: primary, thoughtsText: '発話しない内部思考' });
    app.ctx.db.createMessage({ id: 'speech-same-thread', userId, chatId: first.data.chat.id, role: 'assistant',
      status: 'completed', contentText: '先に再生せず確認する同じ会話の本文。', createdAt: Date.now() + 1 });
    const secondary = '別会話の本文 <speak> は平文です。';
    app.ctx.db.createMessage({ id: 'speech-other', userId, chatId: second.data.chat.id, role: 'assistant',
      status: 'completed', contentText: secondary });
    const foreign: string[] = [];
    await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== app.baseUrl, route => {
      foreign.push(route.request().url());
      return route.abort();
    });
    await page.goto(new URL('/?chatId=' + first.data.chat.id, app.baseUrl).href);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await expect(page.locator('.messages-rail')).toContainText(primary);
    await expect(page.locator('.header-connection-state')).toHaveCount(0);
    const conversationRequests: string[] = [];
    let watchRequests = true;
    page.on('request', request => {
      if (!watchRequests) return;
      const { pathname } = new URL(request.url());
      if (/^\/api\/(?:chats(?:\/|$)|tts(?:\/|$)|preferences(?:\/|$))/.test(pathname)) {
        conversationRequests.push(request.method() + ' ' + pathname);
      }
    });
    const spoken = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('qa-local-say') ?? '[]'));
    const stops = () => page.evaluate(() => Number(sessionStorage.getItem('qa-local-stop') ?? 0));
    let { settings, speech, voices } = await openSpeechSettings(page, hasTouch);
    await expect(voices.getByRole('option', { name: '自動（本文の言語に合わせる）', exact: true })).toHaveJSProperty('selected', true);
    await expect(voices.getByRole('option', { name: '検証用の端末音声A (ja-JP)', exact: true })).toBeAttached();
    await expect(voices.getByRole('option', { name: /クラウド/ })).toHaveCount(0);
    expect(await spoken()).toEqual([]);
    const autoSample = { text: sample, voice: 'qa-device-a', lang: 'ja-JP' };
    await press(speech.getByRole('button', { name: '音声を試聴', exact: true }), hasTouch);
    await expect.poll(spoken).toEqual([autoSample]);
    await press(speech.getByRole('button', { name: '試聴を停止', exact: true }), hasTouch);
    await voices.selectOption({ label: selectedVoice });
    expect(await spoken()).toEqual([autoSample]);
    await press(speech.getByRole('button', { name: '音声を試聴', exact: true }), hasTouch);
    const manualSample = { text: sample, voice: 'qa-device-b', lang: 'ja-JP' };
    await expect.poll(spoken).toEqual([autoSample, manualSample]);
    const stopsBefore = await stops();
    await press(speech.getByRole('button', { name: '試聴を停止', exact: true }), hasTouch);
    await expect.poll(stops).toBe(stopsBefore + 1);
    await expect(speech.getByRole('button', { name: '音声を試聴', exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath('local-speech-settings.png'), animations: 'disabled' });
    await closeSettings(page, settings, hasTouch);

    // Reload legitimately fetches the chat. Do not count that load as
    // traffic caused by an audio preference or an explicit read-aloud.
    watchRequests = false;
    await page.reload();
    await expect(page.locator('.messages-rail')).toContainText(primary);
    await expect(page.locator('.header-connection-state')).toHaveCount(0);
    watchRequests = true;
    ({ settings, speech, voices } = await openSpeechSettings(page, hasTouch));
    await expect(voices.getByRole('option', { name: selectedVoice, exact: true })).toHaveJSProperty('selected', true);
    await closeSettings(page, settings, hasTouch);
    const actions = page.getByRole('group', { name: '回答の操作', exact: true });
    const more = (index = 0) => actions.nth(index).getByRole('button', { name: 'その他の回答操作', exact: true });
    const openMore = (index = 0) => press(more(index), hasTouch);
    const options = page.getByRole('dialog', { name: '回答の操作', exact: true });
    const read = options.getByRole('button', { name: '端末で読み上げる', exact: true });
    const player = page.locator('.chat-view').getByRole('region', { name: '端末の読み上げ', exact: true });
    const stop = player.getByRole('button', { name: '読み上げを停止', exact: true });
    const readPrimary = { text: primary, voice: 'qa-device-b', lang: 'ja-JP' };
    const expected = [autoSample, manualSample, readPrimary];

    await openMore();
    const countBefore = await stops();
    await press(read, hasTouch);
    await expect(options).toHaveCount(0);
    await expect(player).toBeVisible();
    await expect(player.locator('..')).toHaveAttribute('data-desktop-surface', 'thread');
    await expect.poll(spoken).toEqual(expected);
    const playerBox = (await player.boundingBox())!;
    const headerBox = (await page.locator('.chat-shell-header').boundingBox())!;
    expect(playerBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height);
    if (hasTouch) await expect(page.locator('.messages-rail')).toHaveCSS('margin-block-start', '0px');
    expect((await stop.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: info.outputPath('conversation-read-aloud.png'), animations: 'disabled' });
    await press(actions.first().getByRole('button', { name: '回答を共有', exact: true }), hasTouch);
    const sharing = page.getByRole('dialog', { name: '回答を共有', exact: true });
    await press(sharing.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
    await expect(stop).toBeVisible();
    expect(await stops()).toBe(countBefore);

    await openMore(1);
    await expect(read).toBeDisabled();
    await expect(options.getByRole('status')).toContainText('別の回答を読み上げています');
    await press(options.getByRole('button', { name: '閉じる', exact: true }), hasTouch);
    await stop.focus();
    await stop.press('Enter');
    await expect(player).toHaveCount(0);
    await expect.poll(stops).toBe(countBefore + 1);
    await expect(more()).toBeFocused();

    await openMore();
    await expect(read).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('qa-remove-selected-voice')));
    await expect(read).toHaveCount(0);
    await expect(options.getByRole('status')).toHaveText('保存した音声を利用できません。設定から選び直してください。');
    expect(await spoken()).toEqual(expected);
    expect(conversationRequests).toEqual([]);

    await page.evaluate(() => window.dispatchEvent(new Event('qa-restore-selected-voice')));
    await press(read, hasTouch);
    await expect(stop).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('qa-finish-speech')));
    await expect(player.getByRole('status')).toHaveText('読み上げが終わりました');
    await expect(stop).toHaveCount(0);
    await press(player.getByRole('button', { name: '読み上げを閉じる', exact: true }), hasTouch);
    await expect(player).toHaveCount(0);

    await openMore();
    await press(read, hasTouch);
    await expect(stop).toBeVisible();
    await page.evaluate(() => {
      const original = Object.getOwnPropertyDescriptor(document, 'visibilityState');
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      if (original) Object.defineProperty(document, 'visibilityState', original);
      else Reflect.deleteProperty(document, 'visibilityState');
    });
    await expect(player).toHaveCount(0);
    expect(await stops()).toBe(countBefore + 2);

    await openMore();
    await press(read, hasTouch);
    await expect(stop).toBeVisible();
    watchRequests = false;
    if (hasTouch) await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
    await press(page.locator('#main-sidebar').getByRole('button', { name: '別の会話', exact: true }), hasTouch);
    await expect(page.locator('.messages-rail')).toContainText('別会話の本文');
    await expect(player).toHaveCount(0);
    expect(await stops()).toBe(countBefore + 3);
    expect(await spoken()).toEqual([...expected, readPrimary, readPrimary, readPrimary]);
    await openMore();
    await press(read, hasTouch);
    await expect(stop).toBeVisible();
    expect((await spoken()).at(-1)).toEqual({text: secondary.replaceAll('<', '＜').replaceAll('>', '＞'), voice:'qa-device-b', lang:'ja-JP'});
    // A separate authenticated API client for this owner deletes the chat; this
    // ends playback without needing to click or reopen the conversation.
    expect((await client.request('DELETE', '/api/chats/' + second.data.chat.id)).status).toBe(200);
    await expect(player).toHaveCount(0);
    await expect.poll(stops).toBe(countBefore + 4);

    if (hasTouch) {
      const drawer = page.locator('#main-sidebar');
      if (!await drawer.evaluate(node => node.classList.contains('open'))) {
        await page.getByRole('button', { name: 'メニューを開く', exact: true }).tap();
      }
    }
    await press(page.locator('#main-sidebar').getByRole('button', { name: '読み上げの会話', exact: true }), hasTouch);
    await expect(page.locator('.messages-rail')).toContainText(primary);
    await openMore();
    await press(read, hasTouch);
    await expect(stop).toBeVisible();
    expect((await client.request('POST', '/api/auth/logout-all', {})).status).toBe(200);
    await expect(page.getByRole('button', { name: 'ログイン', exact: true })).toBeVisible();
    await expect(player).toHaveCount(0);
    await expect.poll(stops).toBe(countBefore + 5);
    expect(foreign).toEqual([]);
  } finally {
    await app.cleanup();
  }
});
