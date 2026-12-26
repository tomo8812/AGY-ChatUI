import { expect, test } from '@playwright/test';
import { createTestServer, registerAndSeedAgy } from '../server/tests/helpers/test-harness.js';

for (const engine of ['maplibre', 'svg'] as const) {
  test(`v87 ${engine} map has one active zoom control and retains its renderer`, async ({ page }) => {
    test.setTimeout(90_000);
    if (engine === 'svg') {
      await page.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function(type: string, ...args: unknown[]) {
          if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
          return (original as Function).call(this, type, ...args);
        } as typeof HTMLCanvasElement.prototype.getContext;
      });
    } else {
      const supported = await page.evaluate(() => {
        const gl = document.createElement('canvas').getContext('webgl2');
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
        return Boolean(gl);
      });
      test.skip(!supported, 'This browser has no WebGL2 context; the SVG lifecycle is tested separately');
    }

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const server = await createTestServer({ installDocRuntime: 'off' });
    try {
      const username = 'map_control_' + engine;
      const { client, userId } = await registerAndSeedAgy(server, username);
      const created = await client.request<{chat:{id:string}}>('POST', '/api/chats', {title:'Control lifecycle'});
      expect(created.status).toBe(201);
      const chatId = created.data.chat.id, now = Date.now();
      server.ctx.db.createMessage({
        id: 'map-controls-answer', chatId, userId, clientMessageId:null, role:'assistant',
        contentText:'<map><map-marker label="北の入口" lat="35.71" lng="139.77"/><map-marker label="南の広場" lat="35.69" lng="139.76"/></map>',
        thoughtsText:'', toolCalls:[], attachments:[], artifactIds:[], status:'completed', runId:null,
        errorMessage:null, createdAt:now, updatedAt:now,
      });
      // Exercise a real MapLibre renderer without contacting map/route providers.
      await page.route(/^https?:\/\/(?!127\.0\.0\.1|localhost).*/, route=>route.abort());
      await page.route('https://tiles.openfreemap.org/styles/liberty', route=>route.fulfill({
        json:{version:8,sources:{},layers:[{id:'background',type:'background',paint:{'background-color':'#ddd'}}]},
      }));

      await page.goto(server.baseUrl+'/?chatId='+chatId);
      await page.getByLabel('ユーザー名').fill(username);
      await page.getByLabel('パスワード').fill('password123');
      await page.getByRole('button',{name:'ログイン',exact:true}).click();

      const map = page.locator('.agy-openui-map');
      await expect(map).toHaveAttribute('data-map-engine', engine, {timeout:30_000});
      // v87's SDK buttons are 2.75rem, not a fixed pixel dimension.
      const sdkSize = await page.evaluate(() => (2.75 * parseFloat(getComputedStyle(document.documentElement).fontSize)) + 'px');
      const native = map.locator('.maplibregl-ctrl-group');
      const inline = map.locator('.oi-map-inline-zoom');
      const rail = map.locator('.oi-map-rail .oi-map-zoom');
      const renderer = map.locator(engine === 'maplibre' ? 'canvas.maplibregl-canvas' : 'svg.agy-openui-map-canvas');
      const original = await renderer.elementHandle();
      expect(original).not.toBeNull();
      const assertOneRenderer = async () => {
        await expect(renderer).toHaveCount(1);
        expect(await renderer.evaluate((el, initial) => el === initial, original!)).toBe(true);
      };
      const assertInline = async () => {
        await expect(native).toHaveCount(engine === 'maplibre' ? 1 : 0);
        await expect(inline).toHaveCount(engine === 'svg' ? 1 : 0);
        await expect(rail).toHaveCount(0);
        await expect(map.locator('.oi-map-controls')).toHaveCount(1);
        const zoom = engine === 'maplibre' ? native.getByRole('button', {name:'拡大', exact:true})
          : inline.getByRole('button',{name:'地図を拡大', exact:true});
        await expect(zoom).toHaveCSS('width', engine === 'maplibre' ? '28px' : sdkSize);
        await expect(zoom).toHaveCSS('height', engine === 'maplibre' ? '28px' : sdkSize);
        // Native zoom controls are reachable without a mouse hover.
        if(engine==='maplibre' && await page.evaluate(()=>document.documentElement.dataset.pointerHover==='false'))
          await expect(native).toHaveCSS('opacity','1');
      };
      const pin = engine === 'maplibre'
        ? map.locator('.iui-map-marker[aria-label="北の入口"]')
        : renderer.locator('[aria-label="北の入口"]');
      const otherPin = engine === 'maplibre'
        ? map.locator('.iui-map-marker[aria-label="南の広場"]')
        : renderer.locator('[aria-label="南の広場"]');
      const pinDistance = async () => {
        const positions = await Promise.all([pin, otherPin].map(loc => loc.evaluate(el => {
          const rect = el.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        })));
        return Math.hypot(positions[0].x - positions[1].x, positions[0].y - positions[1].y);
      };
      await expect(pin).toBeVisible();
      await assertInline();
      await map.getByRole('button',{name:'地図を全画面表示'}).click();

      for (let i = 0; i < 2; i++) {
        await expect(rail).toHaveCount(1);
        await expect(native).toHaveCount(0); // no CSS-hidden duplicate
        await expect(inline).toHaveCount(0);
        await expect(map.locator('.oi-map-controls')).toHaveCount(1);
        await assertOneRenderer();
        await expect(rail.getByRole('button',{name:'地図を拡大'})).toBeEnabled();
        await expect(rail.getByRole('button',{name:'地図を拡大'})).toHaveCSS('width',sdkSize);
        await expect(rail.getByRole('button',{name:'地図を拡大'})).toHaveCSS('height',sdkSize);
        // Recenter first to settle the expanded frame before comparing pin spacing.
        await map.getByRole('button',{name:'全地点を表示'}).click();
        const beforeZoom = await pinDistance();
        await rail.getByRole('button',{name:'地図を拡大'}).click();
        await expect.poll(pinDistance).toBeGreaterThan(beforeZoom);
        await expect(rail.getByRole('button',{name:'地図を縮小'})).toBeEnabled();
        await rail.getByRole('button',{name:'地図を縮小'}).click();
        await map.getByRole('button',{name:'全地点を表示'}).click();
        await pin.press('Enter');
        await expect(pin).toHaveAttribute('aria-pressed','true');
        await map.getByRole('button',{name:'地図を閉じる'}).click();
        await assertInline();
        await assertOneRenderer();
        await expect(pin).toHaveAttribute('aria-pressed','true');
        if (i === 0) await map.getByRole('button',{name:'地図を全画面表示'}).click();
      }
      await original?.dispose();
    } finally {
      await server.cleanup();
    }
  });
}
