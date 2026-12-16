import { expect, test, type Locator, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';
import { composerAction, composerActions } from './helpers/chatShellActions.js';

type CaptureFixture = {
  requests: MediaStreamConstraints[]; trackStops: number; recorderStarts: number; recorderStops: number;
  created: string[]; revoked: string[]; grant: () => void; deny: () => void;
};
type FixtureWindow = Window & { voiceFixture: CaptureFixture };
const MIME = 'audio/webm';
const SAMPLE = 'synthetic recording bytes for testing the local preview and upload';

async function installMediaFixture(page: Page, oversized = false) {
  await page.addInitScript(({ mime, sample, exceeded }) => {
    const state: CaptureFixture = { requests: [], trackStops: 0, recorderStarts: 0, recorderStops: 0,
      created: [], revoked: [], grant: () => {}, deny: () => {} };
    (window as FixtureWindow).voiceFixture = state;
    const devices = {
      getUserMedia(constraints: MediaStreamConstraints) {
        state.requests.push(constraints);
        return new Promise((resolve, reject) => {
          state.grant = () => resolve({ getTracks: () => [{ stop: () => { state.trackStops++; } }] });
          state.deny = () => reject(new DOMException('simulated permission denial', 'NotAllowedError'));
        });
      },
    };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices });
    class Recorder {
      static isTypeSupported(type: string) { return type.startsWith(mime); }
      state = 'inactive';
      mimeType = mime;
      ondataavailable: ((event: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      start() { this.state = 'recording'; state.recorderStarts++; }
      stop() {
        this.state = 'inactive'; state.recorderStops++;
        queueMicrotask(() => {
          this.ondataavailable?.({ data: new Blob([exceeded ? new Uint8Array(5 * 1024 * 1024 + 1) : sample], { type: mime }) });
          this.onstop?.();
        });
      }
    }
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: Recorder });
    const create = URL.createObjectURL.bind(URL), revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = blob => { const url = create(blob); if (blob instanceof Blob && blob.type === mime) state.created.push(url); return url; };
    URL.revokeObjectURL = url => { state.revoked.push(url); revoke(url); };
  }, { mime: MIME, sample: SAMPLE, exceeded: oversized });
}

const click = (control: Locator, hasTouch: boolean) => hasTouch ? control.tap() : control.click();
const action = (dialog: Locator, name: string) => dialog.getByRole('button', { name, exact: true });
const counter = (page: Page) => page.evaluate(() => {
  const { requests, trackStops, recorderStarts, recorderStops, created, revoked } = (window as FixtureWindow).voiceFixture;
  return { requests, trackStops, recorderStarts, recorderStops, created, revoked };
});
async function openRecorder(page: Page, hasTouch: boolean) {
  await click(composerActions(page), hasTouch);
  const entry = composerAction(page, '録音を添付');
  await expect(entry).toBeEnabled();
  await click(entry, hasTouch);
  const dialog = page.getByRole('dialog', { name: '録音を添付', exact: true });
  await expect(action(dialog, '録音を開始')).toBeVisible();
  return dialog;
}

async function seededVoiceChat(app: Awaited<ReturnType<typeof createTestServer>>, page: Page, home = false) {
  const username = 'qa_voice_attachment';
  const { client, userId } = await registerAndSeedAgy(app, username);
  const create = async (title: string) => {
    const result = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title });
    expect(result.status).toBe(201);
    return result.data.chat.id;
  };
  const chatId = await create('音声メモ'), otherId = await create('別の会話');
  app.ctx.db.createMessage({ id: 'qa-voice-other', userId, chatId: otherId, role: 'assistant', status: 'completed',
    contentText: '別の会話の本文' });
  const uploads: string[] = [], sends: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'POST') return;
    const url = new URL(request.url());
    if (url.origin !== new URL(app.baseUrl).origin) return;
    if (/^\/api\/chats\/[^/]+\/attachments$/.test(url.pathname)) uploads.push(url.pathname);
    if (/^\/api\/chats\/[^/]+\/messages$/.test(url.pathname)) sends.push(url.pathname);
  });
  const initialUrl = new URL(home ? '/' : '/?chatId=' + chatId, app.baseUrl).href;
  await page.goto(initialUrl);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill('password123');
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'メッセージ', exact: true })).toBeEnabled();
  await expect(page).toHaveURL(initialUrl);
  return { userId, chatId, otherId, uploads, sends };
}

test('voice recording previews locally and attaches once without sending', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await installMediaFixture(page);
    const { userId, chatId, uploads, sends } = await seededVoiceChat(app, page);
    expect((await counter(page)).requests).toEqual([]);
    const dialog = await openRecorder(page, hasTouch);
    expect((await counter(page)).requests).toEqual([]);
    await click(action(dialog, '録音を開始'), hasTouch);
    await expect(dialog.getByRole('status')).toHaveText('マイクの許可を待っています。');
    expect((await counter(page)).requests).toEqual([{ audio: true, video: false }]);
    await page.evaluate(() => (window as FixtureWindow).voiceFixture.grant());
    await expect(dialog.getByRole('status')).toHaveText('録音中');
    await click(action(dialog, '録音を停止'), hasTouch);
    const player = dialog.locator('audio[aria-label="録音を試聴"]');
    await expect(player).toHaveAttribute('src', /^blob:/);
    const url = (await player.getAttribute('src'))!;
    expect(await player.evaluate(async (audio: HTMLAudioElement) => (await fetch(audio.src)).text())).toBe(SAMPLE);
    expect(await counter(page)).toMatchObject({ trackStops: 1, recorderStarts: 1, recorderStops: 1, created: [url], revoked: [] });
    expect(uploads).toEqual([]);
    expect(sends).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId)).toEqual([]);

    const uploaded = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/attachments'));
    await click(action(dialog, '下書きに添付'), hasTouch);
    const response = await uploaded;
    expect(response.status()).toBe(201);
    const { attachments } = await response.json();
    expect(attachments).toHaveLength(1);
    const attachment = attachments[0];
    expect(attachment).toMatchObject({ filename: expect.stringMatching(/^録音-.+\.webm$/), mimeType: MIME, sizeBytes: SAMPLE.length });
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: `${attachment.filename} を添付から除外`, exact: true })).toBeVisible();
    expect((await counter(page)).revoked).toContain(url);
    expect(await page.evaluate(async src => fetch(src).then(() => true, () => false), url)).toBe(false);
    expect(uploads).toEqual([`/api/chats/${chatId}/attachments`]);
    expect(sends).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId)).toEqual([]);

    await page.getByRole('textbox', { name: 'メッセージ', exact: true }).fill('録音メモを送ります。');
    await click(page.getByRole('button', { name: '送信', exact: true }), hasTouch);
    await expect.poll(() => app.ctx.db.listMessages(userId, chatId).filter(message => message.role === 'user')).toEqual([
      expect.objectContaining({ attachments: [expect.objectContaining({ artifactId: attachment.artifactId, mimeType: MIME })] }),
    ]);
    expect(sends).toEqual([`/api/chats/${chatId}/messages`]);
    expect(uploads).toHaveLength(1);
  } finally { await app.cleanup(); }
});

test('an upload failure in a fresh draft retains the clip and retries on the same adopted chat', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await installMediaFixture(page);
    const { userId, uploads, sends } = await seededVoiceChat(app, page, true);
    const field = page.getByRole('textbox', { name: 'メッセージ', exact: true });
    await field.fill('下書きは消さない。');
    await field.blur();
    const dialog = await openRecorder(page, hasTouch);
    await click(action(dialog, '録音を開始'), hasTouch);
    await page.evaluate(() => (window as FixtureWindow).voiceFixture.grant());
    await click(action(dialog, '録音を停止'), hasTouch);
    const player = dialog.locator('audio[aria-label="録音を試聴"]');
    await expect(player).toHaveAttribute('src', /^blob:/);
    const src = await player.getAttribute('src');
    await page.route('**/api/chats/*/attachments', route => route.fulfill({ status: 503,
      json: { error: 'TEMPORARY', message: '一時的に添付できません。' } }), { times: 1 });
    await click(action(dialog, '下書きに添付'), hasTouch);
    await expect(dialog.getByRole('status')).toHaveText('追加できませんでした。録音はこの画面に残っています。');
    await expect(player).toHaveAttribute('src', src!);
    await expect(page).toHaveURL(/\?chatId=/);
    const adopted = new URL(page.url()).searchParams.get('chatId')!;
    expect(uploads).toEqual([`/api/chats/${adopted}/attachments`]);
    expect((await counter(page)).revoked).not.toContain(src);

    await click(action(dialog, '下書きに添付'), hasTouch);
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: /^録音-.+\.webm を添付から除外$/ })).toBeVisible();
    await expect(field).toHaveValue('下書きは消さない。');
    expect(uploads).toEqual(Array(2).fill(`/api/chats/${adopted}/attachments`));
    expect(sends).toEqual([]);
    expect(await counter(page)).toMatchObject({ recorderStarts: 1, created: [src], revoked: [src] });
    expect(app.ctx.db.listMessages(userId, adopted)).toEqual([]);
  } finally { await app.cleanup(); }
});

test('native Chromium MediaRecorder can encode a synthetic Web Audio stream with no physical device', async ({ page, hasTouch, browserName }) => {
  test.skip(browserName !== 'chromium', 'Native encoder smoke check is scoped to desktop Chromium');
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await page.addInitScript(() => {
      const state = { clock: () => 0, stopped: false };
      Object.assign(window, { qaSyntheticAudio: state });
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: {
        async getUserMedia() {
          const context = new AudioContext();
          const oscillator = context.createOscillator();
          const destination = context.createMediaStreamDestination();
          oscillator.frequency.value = 440;
          oscillator.connect(destination); // Never connect to the device/speakers.
          const track = destination.stream.getAudioTracks()[0];
          const stop = track.stop.bind(track);
          track.stop = () => { state.stopped = true; stop(); oscillator.stop(); void context.close(); };
          await context.resume();
          oscillator.start();
          state.clock = () => context.currentTime;
          return destination.stream;
        },
      } });
    });
    const { uploads, sends } = await seededVoiceChat(app, page);
    const hasEncoder = await page.evaluate(() => ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg']
      .some(mime => typeof MediaRecorder === 'function' && MediaRecorder.isTypeSupported(mime)));
    test.skip(!hasEncoder, 'This Chromium build provides no supported native audio encoder');
    const dialog = await openRecorder(page, hasTouch);
    await click(action(dialog, '録音を開始'), hasTouch);
    await expect(dialog.getByRole('status')).toHaveText('録音中');
    await page.waitForFunction(() => (window as Window & { qaSyntheticAudio: { clock: () => number } }).qaSyntheticAudio.clock() >= 0.25);
    await click(action(dialog, '録音を停止'), hasTouch);
    const player = dialog.locator('audio[aria-label="録音を試聴"]');
    await expect(player).toHaveAttribute('src', /^blob:/);
    const recording = await player.evaluate(async (audio: HTMLAudioElement) => {
      const blob = await (await fetch(audio.src)).blob();
      return { type: blob.type, size: blob.size };
    });
    expect(recording.type).toMatch(/^audio\/(mp4|webm|ogg)$/);
    expect(recording.size).toBeGreaterThan(100);
    expect(await page.evaluate(() => (window as Window & { qaSyntheticAudio: { stopped: boolean } }).qaSyntheticAudio.stopped)).toBe(true);
    await click(action(dialog, '録音を破棄'), hasTouch);
    await expect(player).toHaveCount(0);
    expect(uploads).toEqual([]);
    expect(sends).toEqual([]);
  } finally { await app.cleanup(); }
});

test('denied and late microphone permissions never capture or attach audio to a closed or replaced draft', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await installMediaFixture(page);
    const { userId, chatId, otherId, uploads, sends } = await seededVoiceChat(app, page);
    const dialog = await openRecorder(page, hasTouch);
    expect((await counter(page)).requests).toEqual([]);
    await click(action(dialog, '録音を開始'), hasTouch);
    await page.evaluate(() => (window as FixtureWindow).voiceFixture.deny());
    await expect(dialog.getByRole('status')).toHaveText('マイクへのアクセスが許可されていません。');
    await expect(action(dialog, '録音を開始')).toBeVisible();
    expect(await counter(page)).toMatchObject({ recorderStarts: 0, trackStops: 0, created: [] });

    await click(action(dialog, '録音を開始'), hasTouch);
    await expect(dialog.getByRole('status')).toHaveText('マイクの許可を待っています。');
    await click(action(dialog, '閉じる'), hasTouch);
    await expect(dialog).toBeHidden();
    await page.evaluate(() => (window as FixtureWindow).voiceFixture.grant());
    await expect.poll(async () => (await counter(page)).trackStops).toBe(1);

    await openRecorder(page, hasTouch);
    await click(action(dialog, '録音を開始'), hasTouch);
    await expect(dialog.getByRole('status')).toHaveText('マイクの許可を待っています。');
    // The native dialog blocks sidebar clicks. Browser history can still
    // select a different chat in the same document while permission is pending.
    await page.evaluate(({ from, to }) => {
      history.replaceState({}, '', '/?chatId=' + to);
      history.pushState({}, '', '/?chatId=' + from);
    }, { from: chatId, to: otherId });
    await page.goBack();
    await expect(page.getByText('別の会話の本文', { exact: true })).toBeVisible();
    await expect(dialog).toBeHidden();
    await page.evaluate(() => (window as FixtureWindow).voiceFixture.grant());
    await expect.poll(async () => (await counter(page)).trackStops).toBe(2);
    const final = await counter(page);
    expect(final.requests).toHaveLength(3);
    expect(final).toMatchObject({ recorderStarts: 0, recorderStops: 0, created: [], revoked: [] });
    expect(uploads).toEqual([]);
    expect(sends).toEqual([]);
    expect(app.ctx.db.listMessages(userId, chatId)).toEqual([]);
    expect(app.ctx.db.listMessages(userId, otherId).map(message => message.id)).toEqual(['qa-voice-other']);
  } finally { await app.cleanup(); }
});

test('a synthetic recording over 5 MiB is discarded at stop without offering upload', async ({ page, hasTouch }) => {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    await installMediaFixture(page, true);
    const { uploads, sends } = await seededVoiceChat(app, page);
    const dialog = await openRecorder(page, hasTouch);
    await click(action(dialog, '録音を開始'), hasTouch);
    await page.evaluate(() => (window as FixtureWindow).voiceFixture.grant());
    await click(action(dialog, '録音を停止'), hasTouch);
    await expect(dialog.getByRole('status')).toHaveText('録音が5 MiBを超えたため、保存しませんでした。短く録り直してください。');
    await expect(action(dialog, '録音を開始')).toBeVisible();
    await expect(action(dialog, '下書きに添付')).toHaveCount(0);
    await expect(dialog.locator('audio')).toHaveCount(0);
    expect(await counter(page)).toMatchObject({ recorderStarts: 1, recorderStops: 1, trackStops: 1, created: [] });
    expect(uploads).toEqual([]);
    expect(sends).toEqual([]);
  } finally { await app.cleanup(); }
});
