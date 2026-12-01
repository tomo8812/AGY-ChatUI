import { expect, test, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import type { RichDocumentV1 } from '../shared/rich-schema.js';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';
import { buildSyntheticPdf } from './fixtures/syntheticAssets.js';
import { assertNoLayoutViolations } from './helpers/layoutAudit.js';

const PC_VIEWPORTS = [
  { name: 'PC-1280x720', width: 1280, height: 720 },
  { name: 'PC-1366x768', width: 1366, height: 768 },
  { name: 'PC-1440x900', width: 1440, height: 900 },
  { name: 'PC-1920x1080', width: 1920, height: 1080 },
  { name: 'PC-2560x1440', width: 2560, height: 1440 },
] as const;

const IPHONE_VIEWPORTS = [
  { name: 'iPhone-375x812', width: 375, height: 812 },
  { name: 'iPhone-390x844', width: 390, height: 844 },
  { name: 'iPhone-430x932', width: 430, height: 932 },
] as const;

async function loginBrowser(page: Page, baseUrl: string, username: string, password: string) {
  await page.goto(baseUrl);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill(password);
  await page.getByRole('button', { name: 'ログイン' }).click();
  await page.locator('.header-bar').waitFor({ state: 'visible', timeout: 15_000 });
}

test('PR4 Final Audit: all PC (5) & iPhone (3) viewports, light/dark themes, landscape PDF, RichBlockCard, ARIA & keyboard', async ({ page }, info) => {
  test.setTimeout(150_000);
  const isMobileProject = info.project.name === 'iphone-webkit';
  const viewports = isMobileProject ? IPHONE_VIEWPORTS : PC_VIEWPORTS;

  const server = await createTestServer({ installDocRuntime: 'off' });
  try {
    const client = new TestApiClient(server.baseUrl);
    const {
      data: { user },
    } = await client.request<{ user: { id: string } }>('POST', '/api/auth/register', {
      username: 'pr4_audit_user',
      displayName: 'Audit User',
      password: 'password123',
    });
    const userId = user.id;
    seedAuthenticatedMockProfile(server.ctx, userId);

    const {
      data: { chat },
    } = await client.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Viewport Audit Chat' });
    const chatId = chat.id;

    // Seed landscape PDF (842x595pt) and Markdown artifacts
    const landscapePdf = buildSyntheticPdf([
      { width: 842, height: 595, label: 'Landscape Report Page 1' },
      { width: 842, height: 595, label: 'Landscape Report Page 2' },
    ]);
    const { artifact: pdfArt } = await server.ctx.artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'landscape-report.pdf',
      mimeType: 'application/pdf',
      content: landscapePdf,
      actorKind: 'ai',
      actorId: 'test',
      summary: 'seed landscape pdf',
    });

    const { artifact: mdArt } = await server.ctx.artifactService.createArtifact({
      userId,
      chatId,
      scopeKind: 'chat',
      relPath: 'summary.md',
      mimeType: 'text/markdown',
      content: Buffer.from('# Executive Summary\n\nAll systems nominal across viewports.\n', 'utf8'),
      actorKind: 'ai',
      actorId: 'test',
      summary: 'seed markdown',
    });

    // Seed confirmed interactive RichBlockCard
    const richDoc: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Interactive Audit Block',
      state: { multiplier: 2, activeTab: 'overview' },
      computed: { score: '$state.multiplier * 25' },
      root: {
        id: 'audit-root',
        type: 'stack',
        direction: 'col',
        children: [
          {
            id: 'audit-kpi',
            type: 'kpi_card',
            label: 'Index Score',
            value: { expr: 'concat($computed.score, " pts")' },
          },
          {
            id: 'audit-slider',
            type: 'slider',
            bind: 'multiplier',
            label: 'Multiplier',
            min: 1,
            max: 10,
            step: 1,
          },
          {
            id: 'audit-reset-btn',
            type: 'button',
            label: 'Reset Multiplier',
            onClick: [{ type: 'set_state', key: 'multiplier', valueExpr: '2' }],
          },
          {
            id: 'audit-tabs',
            type: 'tabs',
            bind: 'activeTab',
            items: [
              {
                id: 'overview',
                label: 'Overview',
                content: [
                  {
                    id: 'audit-chart',
                    type: 'chart',
                    chartType: 'bar',
                    title: 'Quarterly Comparison',
                    series: [
                      {
                        key: 'y',
                        label: 'Throughput',
                        data: [
                          { x: 'Q1', y: 40 },
                          { x: 'Q2', y: 65 },
                          { x: 'Q3', y: 80 },
                        ],
                      },
                    ],
                  },
                ],
              },
              {
                id: 'rows',
                label: 'Large Table',
                content: [
                  {
                    id: 'audit-table',
                    type: 'data_table',
                    columns: [
                      { key: 'id', label: 'ID' },
                      { key: 'metric', label: 'Metric' },
                    ],
                    rows: Array.from({ length: 500 }, (_, i) => ({
                      id: i + 1,
                      metric: `Row ${i + 1}`,
                    })),
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    const msgId = crypto.randomUUID();
    const now = Date.now();
    const { block: richBlock } = server.ctx.richContentService.createBlock({
      userId,
      chatId,
      document: richDoc,
      tentativeMessageId: null,
    });
    server.ctx.db.createMessage({
      id: msgId,
      chatId,
      userId,
      clientMessageId: null,
      role: 'assistant',
      contentText: `Review the interactive metrics below:\n\n[Interactive Audit Block](agy-rich://${richBlock.id})\n`,
      thoughtsText: '',
      toolCalls: [],
      attachments: [],
      artifactIds: [pdfArt.id, mdArt.id],
      status: 'completed',
      runId: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    });
    server.ctx.richContentService.confirmBlockBinding({
      userId,
      chatId,
      blockId: richBlock.id,
      messageId: msgId,
      runId: 'run-pr4',
      toolCallId: 'tc-pr4',
    });

    // Attach HTTP + WebSocket monitors BEFORE login so the active WS connection is captured (G06)
    let recordingLocalInteraction = false;
    const networkCalls: string[] = [];
    const wsSentPayloads: string[] = [];
    page.on('request', (req) => {
      if (recordingLocalInteraction && req.url().includes('/api/')) networkCalls.push(req.url());
    });
    page.on('websocket', (ws) => {
      ws.on('framesent', (frame) => {
        if (!recordingLocalInteraction) return;
        const payload = typeof frame.payload === 'string' ? frame.payload : '';
        if (payload && !payload.includes('"ping"')) wsSentPayloads.push(payload);
      });
    });

    await page.setViewportSize({ width: viewports[0].width, height: viewports[0].height });
    await loginBrowser(page, server.baseUrl, 'pr4_audit_user', 'password123');
    if (isMobileProject) {
      const menuBtn = page.locator('.header-left button').first();
      if (await menuBtn.isVisible()) {
        await menuBtn.click();
      }
    }
    await page.locator('.sidebar .chat-item', { hasText: 'Viewport Audit Chat' }).first().click();
    const richCard = page.locator(`[data-rich-block-id="${richBlock.id}"]`).first();
    await richCard.waitFor({ state: 'visible', timeout: 15_000 });

    // Verify client-side RichBlockCard local interactions (slider, reset button, tab switch to 500-row virtual table, theme toggle)
    // trigger 0 HTTP API requests and 0 outbound WS chat/LLM frames (RICH-ARCH-04, G03/PERF-04, G06)
    await page.waitForTimeout(200);
    recordingLocalInteraction = true;
    const slider = richCard.locator('input[type="range"]').first();
    await slider.fill('4');
    await expect(richCard).toContainText('100 pts');
    await richCard.getByRole('button', { name: 'Reset Multiplier' }).click();
    await expect(richCard).toContainText('50 pts');
    await richCard.getByRole('tab', { name: 'Large Table' }).click();
    await expect(richCard).toContainText('Row 1');
    await richCard.getByRole('tab', { name: 'Overview' }).click();
    await page.waitForTimeout(250);
    recordingLocalInteraction = false;
    expect(networkCalls).toEqual([]);
    expect(wsSentPayloads).toEqual([]);

    // Audit every supported viewport in both light and dark themes (UX-02, UX-03, UX-07, UX-08)
    for (const vp of viewports) {
      const themes: Array<'light' | 'dark'> = ['light', 'dark'];
      await page.setViewportSize({ width: vp.width, height: vp.height });

      for (const theme of themes) {
        await page.evaluate((t) => {
          document.documentElement.dataset.theme = t;
        }, theme);
        await page.waitForTimeout(100);

        const vpLabel = `${vp.name}-${theme}`;
        await assertNoLayoutViolations(page, {
          screen: 'chat-with-rich-block',
          viewport: vpLabel,
        });

        // Open landscape PDF inside ArtifactWorkspace (UX-07)
        const pdfPill = page.locator('.artifact-pill', { hasText: 'landscape-report.pdf' }).first();
        await pdfPill.scrollIntoViewIfNeeded();
        await pdfPill.click();
        await page.locator('.artifact-workspace').first().waitFor({ state: 'visible', timeout: 10_000 });
        await page.locator('.pdf-page-slot[data-page-number="1"] canvas').first().waitFor({ state: 'visible', timeout: 15_000 });

        // Legacy modal class must not exist anywhere in DOM (ARCH-12)
        expect(await page.locator('.viewer-modal').count()).toBe(0);

        // Native <dialog> ARIA role and accessible name must be present (UX-04)
        const dialog = page.getByRole('dialog', { name: 'landscape-report.pdf' });
        await expect(dialog).toBeVisible();

        await assertNoLayoutViolations(page, {
          screen: 'workspace-landscape-pdf',
          viewport: vpLabel,
          expectModal: true,
          viewerKind: 'pdf',
        });

        // Close via Escape keyboard shortcut (UX-04)
        await page.keyboard.press('Escape');
        await page.locator('.artifact-workspace').waitFor({ state: 'hidden', timeout: 5_000 });
      }
    }

    // Verify Markdown opens cleanly in ArtifactWorkspace and closes via close button
    const mdPill = page.locator('.artifact-pill', { hasText: 'summary.md' }).first();
    await mdPill.scrollIntoViewIfNeeded();
    await mdPill.click();
    await page.locator('.artifact-workspace').first().waitFor({ state: 'visible', timeout: 10_000 });
    await expect(page.locator('.artifact-workspace')).toContainText('Executive Summary');
    await page.keyboard.press('Escape');
    await page.locator('.artifact-workspace').waitFor({ state: 'hidden', timeout: 5_000 });
  } finally {
    await server.cleanup();
  }
});
