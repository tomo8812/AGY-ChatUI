import { expect, test, type Page } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

const DURATION = 12;
const username = 'qa_rich_audio';

function wave(supported = true) {
  const rate = 8_000;
  const frames = DURATION * rate;
  const bytes = Buffer.alloc(44 + frames * 2);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(supported ? 1 : 0x6666, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(rate, 24);
  bytes.writeUInt32LE(rate * 2, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(bytes.length - 44, 40);
  return bytes;
}

async function withAudio(page: Page, supported: boolean, run: (assetId: string, origin: string) => Promise<void>) {
  const app = await createTestServer({ installDocRuntime: 'off' });
  try {
    const { userId, client } = await registerAndSeedAgy(app, username);
    const created = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: '音声の操作確認' });
    expect(created.status).toBe(201);
    const chatId = created.data.chat.id;
    const { artifact } = await app.ctx.artifactService.createArtifact({
      userId, chatId, scopeKind: 'chat', relPath: 'audio-test.wav', content: wave(supported), actorKind: 'user',
    });
    expect(artifact.previewKind).toBe('audio');
    app.ctx.db.createMessage({
      id: 'audio-answer', userId, chatId, role: 'assistant', status: 'completed',
      contentText: `<ui referencedArtifactIds={${JSON.stringify([artifact.id])}}><ui:media_asset sourceKind="artifact" artifactId="${artifact.id}" alt="案内音声" /></ui>`,
    });
    await page.goto(`${app.baseUrl}/?chatId=${chatId}`);
    await page.getByLabel('ユーザー名').fill(username);
    await page.getByLabel('パスワード').fill('password123');
    await page.getByRole('button', { name: 'ログイン', exact: true }).click();
    await run(artifact.id, new URL(app.baseUrl).origin);
  } finally {
    await app.cleanup();
  }
}

test('waveform-free audio plays, pauses, seeks, and retains the browser controls fallback', async ({page}, info) => {
  const phone = info.project.name === 'iphone-webkit';
  if (phone) await page.setViewportSize({width: 375, height: 812});
  await page.emulateMedia({colorScheme: 'light', reducedMotion: 'reduce'});
  await withAudio(page, true, async (id, origin) => {
    const original = page.locator('audio[aria-label="案内音声"]');
    const media = () => original.evaluate(el => {
      const audio = el as HTMLAudioElement;
      return {paused: audio.paused, duration: audio.duration, time: audio.currentTime, autoplay: audio.autoplay,
        error: audio.error?.code ?? null, src: audio.currentSrc};
    });
    await expect.poll(async () => (await media()).duration).toBe(DURATION);
    expect(await media()).toMatchObject({paused: true, time: 0, autoplay: false, error: null});
    const source = new URL((await media()).src);
    expect(source.origin).toBe(origin);
    expect(source.pathname).toBe(`/api/files/${id}/content`);

    if (process.env.AGY_AUDIO_BASELINE === '1') {
      await expect(original).toBeVisible();
      await original.screenshot({path: info.outputPath('audio-before-native-light.png')});
      return;
    }

    const player = page.getByRole('group', {name: '案内音声', exact: true});
    const play = player.getByRole('button', {name: '再生', exact: true});
    const pause = player.getByRole('button', {name: '一時停止', exact: true});
    const range = player.getByRole('slider', {name: '再生位置', exact: true});
    const fallback = player.getByRole('button', {name: '標準プレーヤー', exact: true});
    await expect(original).toBeHidden();
    await expect(range).toHaveAttribute('aria-valuetext', '0:00 / 0:12');
    for (const target of [play, range, fallback]) {
      const bounds = (await target.boundingBox())!;
      expect(bounds.width).toBeGreaterThanOrEqual(44);
      expect(bounds.height).toBeGreaterThanOrEqual(44);
    }
    if (phone) expect((await player.boundingBox())!.width).toBeLessThanOrEqual(375);
    await expect.poll(() => play.evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s');
    await player.screenshot({path: info.outputPath('audio-after-custom-light.png')});

    if (phone) await play.tap();
    else await play.click();
    await expect(pause).toBeVisible();
    await expect.poll(async () => (await media()).time).toBeGreaterThan(0.2);
    if (phone) await pause.tap();
    else await pause.click();
    await expect(play).toBeVisible();
    await expect.poll(async () => (await media()).paused).toBe(true);

    const track = (await range.boundingBox())!;
    const position = {x: Math.round(track.width * .67), y: Math.round(track.height / 2)};
    if (phone) await range.tap({position});
    else await range.click({position});
    await expect.poll(async () => (await media()).time).toBeGreaterThan(7);
    await expect.poll(async () => (await media()).time).toBeLessThan(9);
    await range.press('Home');
    await expect.poll(async () => (await media()).time).toBe(0);
    await range.press('ArrowRight');
    await expect.poll(async () => (await media()).time).toBeCloseTo(5, 1);
    await expect(range).toHaveAttribute('aria-valuetext', '0:05 / 0:12');
    await range.press('End');
    await expect.poll(async () => (await media()).time).toBeCloseTo(DURATION, 1);
    await expect(range).toHaveAttribute('aria-valuetext', '0:12 / 0:12');
    expect((await media()).error).toBeNull();
    await play.click();
    await expect.poll(async () => (await media()).time).toBeLessThan(2);
    await expect(pause).toBeVisible();
    await pause.click();

    await range.press('Home');
    await range.press('ArrowRight');
    await fallback.click();
    await expect(original).toBeVisible();
    await expect(original).toHaveAttribute('controls', '');
    await expect.poll(async () => (await media()).time).toBeCloseTo(5, 1);
    await player.screenshot({path: info.outputPath('audio-after-native-light.png')});
    await player.getByRole('button', {name: '通常表示に戻す', exact: true}).click();
    await expect(range).toHaveAttribute('aria-valuetext', '0:05 / 0:12');
    const light = await player.evaluate(el => getComputedStyle(el).backgroundColor);
    await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    await expect.poll(() => player.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(light);
    await player.screenshot({path: info.outputPath('audio-after-custom-dark.png')});
  });
});

test('unsupported audio keeps the same authorized media accessible through the standard player', async ({page}) => {
  test.skip(process.env.AGY_AUDIO_BASELINE === '1', 'Before build has no custom fallback');
  await withAudio(page, false, async (id, origin) => {
    const player = page.getByRole('group', {name: '案内音声', exact: true});
    const original = player.locator('audio');
    await expect(original).toBeVisible();
    await expect(player.getByRole('status')).toContainText('音声を読み込めませんでした');
    await expect(original).toHaveAttribute('controls', '');
    const source = new URL((await original.getAttribute('src'))!, origin);
    expect(source.origin).toBe(origin);
    expect(source.pathname).toBe(`/api/files/${id}/content`);
    await expect.poll(() => original.evaluate(el => (el as HTMLAudioElement).error?.code)).toBeGreaterThan(0);
    await expect(player.getByRole('slider')).toHaveCount(0);
  });
});
