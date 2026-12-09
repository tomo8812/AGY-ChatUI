import { openFreshDraft } from './helpers/chatShellActions.js';
import { expect, test, type Page } from '@playwright/test';
import crypto from 'node:crypto';
import { strToU8, zipSync } from 'fflate';
import type { RichDocumentV1 } from '../shared/rich-schema.js';
import { createTestServer, seedAuthenticatedMockProfile, TestApiClient } from '../server/tests/helpers/test-harness.js';
import {
  buildSyntheticDocx,
  buildSyntheticPdf,
  buildSyntheticPng,
  buildSyntheticSvg,
} from './fixtures/syntheticAssets.js';
import { assertNoLayoutViolations, auditContrastWcagAA, formatViolations } from './helpers/layoutAudit.js';

const PC_VIEWPORTS = [
  { name: 'PC-1280x720', width: 1280, height: 720 },
  { name: 'PC-1440x900', width: 1440, height: 900 },
  { name: 'PC-1600x900', width: 1600, height: 900 },
  { name: 'PC-1920x1080', width: 1920, height: 1080 },
  { name: 'PC-2560x1440', width: 2560, height: 1440 },
] as const;

const IPHONE_VIEWPORTS = [
  { name: 'iPhone-375x812', width: 375, height: 812 },
  { name: 'iPhone-390x844', width: 390, height: 844 },
  { name: 'iPhone-430x932', width: 430, height: 932 },
] as const;

function buildMinimalPptx(slideText: string): Buffer {
  const p = 'http://schemas.openxmlformats.org/presentationml/2006/main';
  const a = 'http://schemas.openxmlformats.org/drawingml/2006/main';
  const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships';
  return Buffer.from(
    zipSync(
      Object.fromEntries(
        Object.entries({
          'ppt/presentation.xml': `<p:presentation xmlns:p="${p}" xmlns:r="${r}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="5143500"/></p:presentation>`,
          'ppt/_rels/presentation.xml.rels': `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${r}/slide" Target="slides/slide1.xml"/></Relationships>`,
          'ppt/slides/slide1.xml': `<p:sld xmlns:p="${p}" xmlns:a="${a}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/></p:nvSpPr><p:txBody><a:p><a:r><a:t>${slideText}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
        }).map(([name, xml]) => [name, strToU8(xml)]),
      ),
    ),
  );
}

function buildLargeXlsx(rowCount: number): Buffer {
  const rowsXml = [
    '<row r="1"><c r="A1" t="inlineStr"><is><t>ID</t></is></c><c r="B1" t="inlineStr"><is><t>Item</t></is></c><c r="C1" t="inlineStr"><is><t>Amount</t></is></c></row>',
    ...Array.from({ length: rowCount }, (_, i) => {
      const r = i + 2;
      return `<row r="${r}"><c r="A${r}"><v>${i + 1}</v></c><c r="B${r}" t="inlineStr"><is><t>Record ${i + 1}</t></is></c><c r="C${r}"><v>${(i + 1) * 10}</v></c></row>`;
    }),
  ].join('');
  return Buffer.from(
    zipSync({
      '[Content_Types].xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
      ),
      '_rels/.rels': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
      ),
      'xl/workbook.xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Metrics" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
      ),
    }),
  );
}

function buildMinimalWav(durationSec = 1, sampleRate = 8000): Buffer {
  const numSamples = Math.floor(durationSec * sampleRate);
  const dataSize = numSamples * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataSize, 40);
  return buf;
}

async function loginBrowser(page: Page, baseUrl: string, username: string, password: string) {
  await page.goto(baseUrl);
  await page.getByLabel('ユーザー名').fill(username);
  await page.getByLabel('パスワード').fill(password);
  await page.getByRole('button', { name: 'ログイン' }).click();
  await page.locator('.header-bar').waitFor({ state: 'visible', timeout: 15_000 });
}

test('Artifact workspace & Rich UI (UX-02/UX-03/RICH-ARCH-04/PERF-04/PERF-06): all 14 formats across PC and iPhone boundary/representative viewports, light/dark WCAG AA themes, local vs explicit rich actions, virtual DOM bounds, and repeated-view release', async ({ page }, info) => {
  test.setTimeout(360_000);
  const isMobileProject = info.project.name === 'iphone-webkit';
  const viewports = isMobileProject ? IPHONE_VIEWPORTS : PC_VIEWPORTS;
  expect(viewports.length, 'G04 must retain the documented device matrix').toBe(isMobileProject ? 3 : 5);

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

    // Seed all 14 Artifact formats (including 60-page landscape PDF & 1,500-row XLSX for G03 continuous viewing, eviction & cache bounds)
    const landscapePdf = buildSyntheticPdf(
      Array.from({ length: 60 }, (_, idx) => ({
        width: 842,
        height: 595,
        label: `Landscape Report Page ${idx + 1}`,
      })),
    );
    const csvRows = ['id,name,score', ...Array.from({ length: 300 }, (_, i) => `${i + 1},Entry ${i + 1},${(i + 1) * 3}`)].join('\n');

    const createArt = async (relPath: string, content: Buffer, mimeType?: string) => {
      const { artifact } = await server.ctx.artifactService.createArtifact({
        userId,
        chatId,
        scopeKind: 'chat',
        relPath,
        mimeType,
        content,
        actorKind: 'ai',
        actorId: 'test',
        summary: `seed ${relPath}`,
      });
      return artifact;
    };

    const all14Artifacts = [
      await createArt('deck.pptx', buildMinimalPptx('Audit Slide Deck')),
      await createArt('doc.docx', buildSyntheticDocx()),
      await createArt('large-sheet.xlsx', buildLargeXlsx(1500)),
      await createArt('metrics.csv', Buffer.from(csvRows, 'utf8'), 'text/csv'),
      await createArt('landscape-report.pdf', landscapePdf, 'application/pdf'),
      await createArt('chart.png', buildSyntheticPng(320, 200), 'image/png'),
      await createArt('diagram.svg', Buffer.from(buildSyntheticSvg(800, 500), 'utf8'), 'image/svg+xml'),
      await createArt('preview.html', Buffer.from('<!doctype html><html><body><h1>Sandboxed HTML</h1><p>Audit ok</p></body></html>', 'utf8'), 'text/html'),
      await createArt('summary.md', Buffer.from('# Executive Summary\n\nAll 14 formats verified.\n', 'utf8'), 'text/markdown'),
      await createArt('sample.ts', Buffer.from('export function greet(name: string): string {\n  return `Hello, ${name}`;\n}\n', 'utf8'), 'text/typescript'),
      await createArt('changes.diff', Buffer.from('--- a/app.ts\n+++ b/app.ts\n@@ -1,2 +1,2 @@\n-const v = 1;\n+const v = 2;\n export { v };\n', 'utf8'), 'text/x-diff'),
      await createArt('flow.mmd', Buffer.from('graph LR\n  A[Start] --> B[Verify]\n  B --> C[Done]\n', 'utf8'), 'text/plain'),
      await createArt('tone.wav', buildMinimalWav(1), 'audio/wav'),
      await createArt('blob.bin', Buffer.from([0x00, 0x01, 0x02, 0x03, 0xff]), 'application/octet-stream'),
    ];

    // Seed 2 confirmed interactive RichBlockCards (G03 multiple blocks + 500-row virtual table + G06 local vs explicit actions)
    const richDoc1: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Interactive Audit Block',
      state: { multiplier: 2, activeTab: 'overview', note: '', includeBonus: false },
      computed: { score: '$state.multiplier * 25 + ($state.includeBonus ? 10 : 0)' },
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
            max: 20,
            step: 1,
          },
          {
            id: 'audit-text-input',
            type: 'text_input',
            bind: 'note',
            label: 'Local Note',
            placeholder: 'Type locally',
          },
          {
            id: 'audit-checkbox',
            type: 'checkbox',
            bind: 'includeBonus',
            label: 'Include Bonus',
          },
          {
            id: 'audit-btn-row',
            type: 'stack',
            direction: 'row',
            children: [
              {
                id: 'audit-reset-btn',
                type: 'button',
                label: 'Reset Multiplier',
                onClick: [{ type: 'set_state', key: 'multiplier', valueExpr: '2' }],
              },
              {
                id: 'audit-save-btn',
                type: 'button',
                label: 'Save Snapshot',
                onClick: [
                  {
                    type: 'save_to_artifact',
                    filenameExpr: '"rich-snapshot.md"',
                    format: 'md',
                    contentExpr: 'concat("# Snapshot\\nScore: ", $computed.score, "\\n")',
                  },
                ],
              },
            ],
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
                  {
                    id: 'audit-offscreen-spacer',
                    type: 'stack',
                    direction: 'col',
                    children: Array.from({ length: 30 }, (_, idx) => ({
                      id: `audit-spacer-note-${idx}`,
                      type: 'note' as const,
                      content: `Audit section ${idx + 1}: vertical spacing to place the dynamic SVG scene outside IntersectionObserver rootMargin.`,
                    })),
                  },
                  {
                    id: 'audit-offscreen-svg',
                    type: 'svg_scene',
                    viewBox: '0 0 320 60',
                    elements: [
                      {
                        id: 'offscreen-bg',
                        tag: 'rect',
                        attrs: { x: 0, y: 0, width: 320, height: 60, rx: 6, fill: '#1e293b' },
                      },
                      {
                        id: 'offscreen-label',
                        tag: 'text',
                        attrs: { x: 16, y: 36, fill: '#f8fafc', fontSize: 16 },
                        textContent: { expr: 'concat("Offscreen Score: ", $computed.score)' },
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
                    pageSize: 500,
                    columns: [
                      { key: 'id', label: 'ID', sortable: true },
                      { key: 'metric', label: 'Metric', sortable: true },
                    ],
                    rows: Array.from({ length: 10_000 }, (_, i) => ({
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
    const richDoc2: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Secondary Metrics Block',
      root: {
        id: 'sec-root',
        type: 'stack',
        direction: 'col',
        children: [
          { id: 'sec-kpi', type: 'kpi_card', label: 'Availability', value: '99.9%' },
          { id: 'sec-text', type: 'text', content: 'Secondary rich block coexists cleanly.' },
        ],
      },
    };
    const richDoc3: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Tertiary Telemetry Block',
      state: { threshold: 5 },
      computed: { limitVal: '$state.threshold * 100' },
      root: {
        id: 'ter-root',
        type: 'stack',
        direction: 'col',
        children: [
          { id: 'ter-kpi', type: 'kpi_card', label: 'Threshold Limit', value: { expr: 'concat($computed.limitVal, " ms")' } },
          { id: 'ter-slider', type: 'slider', bind: 'threshold', label: 'Threshold', min: 1, max: 10, step: 1 },
          {
            id: 'ter-table',
            type: 'data_table',
            columns: [
              { key: 'seq', label: 'Seq', sortable: true },
              { key: 'label', label: 'Series', sortable: true },
            ],
            rows: Array.from({ length: 500 }, (_, i) => ({
              seq: i + 1,
              label: `Series ${i + 1}`,
            })),
          },
        ],
      },
    };
    const richDoc4: RichDocumentV1 = {
      schemaVersion: 1,
      title: 'Quaternary Diagram Block',
      root: {
        id: 'quat-root',
        type: 'stack',
        direction: 'col',
        children: [
          { id: 'quat-kpi', type: 'kpi_card', label: 'Cache Hit Rate', value: '98.4%' },
          {
            id: 'quat-svg',
            type: 'svg_scene',
            viewBox: '0 0 280 48',
            elements: [
              { id: 'quat-bg', tag: 'rect', attrs: { x: 0, y: 0, width: 280, height: 48, rx: 6, fill: '#0f172a' } },
              { id: 'quat-txt', tag: 'text', attrs: { x: 14, y: 30, fill: '#e2e8f0', fontSize: 14 }, textContent: 'Quaternary SVG Scene' },
            ],
          },
        ],
      },
    };

    const serializeRichNode = (node: Record<string, unknown>): string => {
      const { type, children, headerAction, footer, items, trigger, content, svgScene, ...rest } = node;
      const attrs: string[] = [];
      for (const [k, v] of Object.entries(rest)) {
        if (v === undefined) continue;
        attrs.push(`${k}={${JSON.stringify(v)}}`);
      }
      if (type === 'tabs' && Array.isArray(items)) {
        const tabsMarkup = (items as Array<Record<string, unknown>>)
          .map((t) => {
            const tabAttrs = [`id=${JSON.stringify(String(t.id))}`, `label={${JSON.stringify(t.label)}}`];
            if (t.badge !== undefined) tabAttrs.push(`badge={${JSON.stringify(t.badge)}}`);
            const body = Array.isArray(t.content) ? (t.content as Array<Record<string, unknown>>).map(serializeRichNode).join('\n') : '';
            return `<ui:tab ${tabAttrs.join(' ')}>${body}</ui:tab>`;
          })
          .join('\n');
        return `<ui:tabs ${attrs.join(' ')}>${tabsMarkup}</ui:tabs>`;
      }
      if (content !== undefined) {
        attrs.push(`content={${JSON.stringify(content)}}`);
      }
      const childParts: string[] = [];
      if (headerAction && typeof headerAction === 'object') {
        childParts.push(`<ui:slot name="headerAction">${serializeRichNode(headerAction as Record<string, unknown>)}</ui:slot>`);
      }
      if (footer && typeof footer === 'object') {
        childParts.push(`<ui:slot name="footer">${serializeRichNode(footer as Record<string, unknown>)}</ui:slot>`);
      }
      if (trigger && typeof trigger === 'object') {
        childParts.push(`<ui:slot name="trigger">${serializeRichNode(trigger as Record<string, unknown>)}</ui:slot>`);
      }
      if (svgScene && typeof svgScene === 'object') {
        childParts.push(serializeRichNode(svgScene as Record<string, unknown>));
      }
      if (Array.isArray(children)) {
        for (const c of children) childParts.push(serializeRichNode(c as Record<string, unknown>));
      }
      if (type !== 'tabs' && items !== undefined) {
        attrs.push(`items={${JSON.stringify(items)}}`);
      }
      const open = `<ui:${String(type)}${attrs.length ? ' ' + attrs.join(' ') : ''}`;
      return childParts.length > 0 ? `${open}>\n${childParts.join('\n')}\n</ui:${String(type)}>` : `${open} />`;
    };
    const serializeRichDoc = (doc: RichDocumentV1): string => {
      const attrs: string[] = [];
      if (doc.title !== undefined) attrs.push(`title={${JSON.stringify(doc.title)}}`);
      if (doc.sources !== undefined) attrs.push(`sources={${JSON.stringify(doc.sources)}}`);
      if (doc.state !== undefined) attrs.push(`state={${JSON.stringify(doc.state)}}`);
      if (doc.computed !== undefined) attrs.push(`computed={${JSON.stringify(doc.computed)}}`);
      if (doc.referencedArtifactIds !== undefined) attrs.push(`referencedArtifactIds={${JSON.stringify(doc.referencedArtifactIds)}}`);
      return `<ui${attrs.length ? ' ' + attrs.join(' ') : ''}>\n${serializeRichNode(doc.root as unknown as Record<string, unknown>)}\n</ui>`;
    };

    const msgId = crypto.randomUUID();
    const now = Date.now();
    server.ctx.db.createMessage({
      id: msgId,
      chatId,
      userId,
      clientMessageId: null,
      role: 'assistant',
      contentText: [
        'Review the interactive metrics below:',
        '',
        serializeRichDoc(richDoc1),
        '',
        serializeRichDoc(richDoc2),
        '',
        serializeRichDoc(richDoc3),
        '',
        serializeRichDoc(richDoc4),
        '',
      ].join('\n'),
      thoughtsText: '',
      toolCalls: [],
      attachments: [],
      artifactIds: all14Artifacts.map((a) => a.id),
      status: 'completed',
      runId: null,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
    });

    // Attach HTTP + WebSocket monitors BEFORE login so the active WS connection and initial chunks are captured (G06, PERF-03)
    let recordingLocalInteraction = false;
    let recordingInitialScripts = true;
    const initialScriptUrls: string[] = [];
    const networkCalls: string[] = [];
    const wsSentPayloads: string[] = [];
    page.on('request', (req) => {
      if (recordingInitialScripts && req.resourceType() === 'script') initialScriptUrls.push(req.url());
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
    recordingInitialScripts = false;
    // PERF-03: Normal chat initial load must not pull heavy Artifact Workspace / Rich / Editor / PDF / Diagram chunks
    const forbiddenInitialChunks = initialScriptUrls.filter((u) =>
      /\/assets\/(ArtifactWorkspace|RichInlineBlock|DocxModule|GridModule|SourceEditor|pdf-|mermaid|cytoscape|elk-)/i.test(u),
    );
    expect(forbiddenInitialChunks).toEqual([]);
    if (isMobileProject) {
      const menuBtn = page.locator('.header-left button').first();
      if (await menuBtn.isVisible()) {
        await menuBtn.click();
      }
    }

    // Measure initial declarative RichInlineBlock display time (PERF-03)
    const richStart = Date.now();
    await page.locator('.sidebar .chat-item', { hasText: 'Viewport Audit Chat' }).first().click();
    const richBlocks = page.locator('[data-rich-inline="true"]');
    const richCard = richBlocks.nth(0);
    const richCard2 = richBlocks.nth(1);
    const richCard3 = richBlocks.nth(2);
    const richCard4 = richBlocks.nth(3);
    await richCard.waitFor({ state: 'visible', timeout: 15_000 });
    await richCard2.waitFor({ state: 'visible', timeout: 15_000 });
    await richCard3.waitFor({ state: 'visible', timeout: 15_000 });
    await richCard4.waitFor({ state: 'visible', timeout: 15_000 });
    const richInitialMs = Date.now() - richStart;

    // --- PERF-04 & RICH-ARCH-04: Local RichBlockCard interactions -> 0 HTTP API requests & 0 outbound WS frames,
    //     final state reflected cleanly across continuous slider updates without hang/corruption,
    //     and IntersectionObserver offscreen pause/resume ---
    await page.waitForTimeout(200);
    recordingLocalInteraction = true;

    // Ensure slider is in view and audit-offscreen-svg is well below viewport (>250px past fold) so IntersectionObserver pauses it
    const slider = richCard.locator('input[type="range"]').first();
    await slider.scrollIntoViewIfNeeded();
    await page.waitForTimeout(200);
    const offscreenSvg = richCard.locator('[data-rich-node-id="audit-offscreen-svg"]').first();
    const offscreenRectBefore = await offscreenSvg.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, vh: window.innerHeight, text: el.textContent ?? '' };
    });
    expect(offscreenRectBefore.top).toBeGreaterThan(offscreenRectBefore.vh + 220);
    expect(offscreenRectBefore.text).toContain('Offscreen Score: 50');

    // Perform continuous slider updates and verify final state reflects cleanly without hang or corruption
    const sliderStart = Date.now();
    for (let v = 1; v <= 15; v++) {
      await slider.fill(String(v));
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)));
    }
    const sliderElapsedMs = Date.now() - sliderStart;
    console.info(`[E2E-PERF-03/04 ${info.project.name}]`, JSON.stringify({
      richInitialMs,
      sliderElapsedMs,
    }));
    // Hang guard (not a frame-rate benchmark)
    expect(sliderElapsedMs).toBeLessThan(15_000);
    await expect(richCard).toContainText('375 pts');

    // Verify offscreen heavy SVG node did NOT re-render while outside viewport (IntersectionObserver paused it)
    const offscreenTextWhilePaused = await offscreenSvg.evaluate((el) => el.textContent ?? '');
    expect(offscreenTextWhilePaused).toContain('Offscreen Score: 50');

    // Scroll offscreen SVG into view -> MUST immediately wake up and render latest state (375)
    await offscreenSvg.scrollIntoViewIfNeeded();
    await expect(offscreenSvg).toContainText('Offscreen Score: 375', { timeout: 5_000 });

    // Return to top of richCard for remaining local controls
    await slider.scrollIntoViewIfNeeded();
    const textInput = richCard.getByLabel('Local Note');
    await textInput.fill('Pure local edit');
    const checkbox = richCard.getByLabel('Include Bonus');
    await checkbox.check();
    await expect(richCard).toContainText('385 pts');
    await richCard.getByRole('button', { name: 'Reset Multiplier' }).click();
    await expect(richCard).toContainText('60 pts');

    // Switch to 10,000-row virtualized data_table (pageSize=500) -> verify virtualization bounds DOM rows (<= 80),
    // scrolling updates rendered rows, and sorting actually changes row order locally (B04: PERF-04/06)
    await richCard.getByRole('tab', { name: 'Large Table' }).click();
    await expect(richCard).toContainText('Row 1');
    const renderedTableRows = await richCard.locator('tbody tr').count();
    expect(renderedTableRows).toBeGreaterThan(0);
    expect(renderedTableRows).toBeLessThanOrEqual(80); // 500-row page of 10,000 rows MUST be virtualized to viewport + overscan
    const tableScroller = richCard.locator('.rich-table-scroll').first();
    await tableScroller.evaluate((el) => {
      el.scrollTop = Math.floor(el.scrollHeight * 0.6);
    });
    await page.waitForTimeout(120);
    const scrolledRows = await richCard.locator('tbody tr').count();
    expect(scrolledRows).toBeGreaterThan(0);
    expect(scrolledRows).toBeLessThanOrEqual(80);
    const scrolledText = await richCard.locator('tbody').innerText();
    expect(scrolledText).not.toContain('Row 1\n');
    expect(/Row [1-4]\d\d/.test(scrolledText)).toBe(true);
    await tableScroller.evaluate((el) => {
      el.scrollTop = 0;
    });
    await page.waitForTimeout(80);
    const idSortBtn = richCard.getByRole('button', { name: /ID/ }).first();
    await expect(idSortBtn).toBeVisible();
    await idSortBtn.click(); // asc
    await idSortBtn.click(); // desc -> Row 10000 first
    await expect(richCard.locator('tbody')).toContainText('Row 10000', { timeout: 5_000 });
    await idSortBtn.click(); // back to asc -> Row 1 first
    await expect(richCard.locator('tbody')).toContainText('Row 1', { timeout: 5_000 });
    await richCard.getByRole('tab', { name: 'Overview' }).click();
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'dark';
      document.documentElement.dataset.theme = 'light';
    });
    await page.waitForTimeout(250);
    recordingLocalInteraction = false;
    expect(networkCalls).toEqual([]);
    expect(wsSentPayloads).toEqual([]);

    // --- G06: Explicit side-effect action (save_to_artifact) MUST NOT be blocked ---
    const saveResponsePromise = page.waitForResponse(
      (res) => res.url().includes(`/api/chats/${chatId}/artifacts`) && res.request().method() === 'POST',
      { timeout: 10_000 },
    );
    page.once('dialog', (d) => void d.accept());
    await richCard.getByRole('button', { name: 'Save Snapshot' }).click();
    const saveRes = await saveResponsePromise;
    expect(saveRes.status()).toBe(201);
    await expect(page.getByRole('dialog', { name: 'rich-snapshot.md' })).toBeVisible({ timeout: 10_000 });
    await page.keyboard.press('Escape');
    await page.locator('.artifact-workspace').waitFor({ state: 'hidden', timeout: 5_000 });

    // --- G03 / PERF-06: Continuous repeated viewing memory growth, release, & cache bound verification
    //     (3 passes × [60-page PDF full traversal + canvas eviction + 24M px pixel budget + close release,
    //      1,500-row XLSX actual virtual grid scrolling + DOM cap + close release,
    //      4 RichBlockCards with 500-row virtual tables scrolled], + CDP JSHeapUsedSize / Nodes / JSEventListeners) ---
    const cdp = !isMobileProject ? await page.context().newCDPSession(page) : null;
    interface BrowserPerfSnapshot {
      jsHeapMb: number;
      nodes: number;
      listeners: number;
    }
    const measureBrowserMetrics = async (collectGc: boolean): Promise<BrowserPerfSnapshot | null> => {
      if (!cdp) return null;
      await cdp.send('HeapProfiler.enable');
      if (collectGc) {
        await cdp.send('HeapProfiler.collectGarbage');
      }
      await cdp.send('Performance.enable');
      const { metrics } = await cdp.send('Performance.getMetrics');
      const getVal = (name: string) => metrics.find((m) => m.name === name)?.value ?? 0;
      return {
        jsHeapMb: getVal('JSHeapUsedSize') / (1024 * 1024),
        nodes: getVal('Nodes'),
        listeners: getVal('JSEventListeners'),
      };
    };

    const baselineMetrics = await measureBrowserMetrics(true);
    const passPeakMetrics: BrowserPerfSnapshot[] = [];
    const passSettledMetrics: BrowserPerfSnapshot[] = [];

    // 1 warmup pass (pass=0) + 3 measured passes (pass=1..3) for PERF-06 post-GC retained memory convergence
    for (let pass = 0; pass < 4; pass++) {
      // 1) Open 60-page landscape PDF and traverse start -> middle -> late -> end to exercise canvas eviction & 24M px budget
      const pdfPill = page.locator('.artifact-pill', { hasText: 'landscape-report.pdf' }).first();
      await pdfPill.scrollIntoViewIfNeeded();
      await pdfPill.click();
      await page.locator('.artifact-workspace').first().waitFor({ state: 'visible', timeout: 10_000 });
      await page.locator('.pdf-page-slot[data-page-number="1"] canvas').first().waitFor({ state: 'visible', timeout: 15_000 });

      for (const targetPage of [20, 40, 60]) {
        const slot = page.locator(`.pdf-page-slot[data-page-number="${targetPage}"]`).first();
        await slot.scrollIntoViewIfNeeded();
        await page.waitForTimeout(220);
      }
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              const c = document.querySelector<HTMLCanvasElement>('.pdf-page-slot[data-page-number="60"] canvas');
              return Boolean(c && c.width > 0 && c.height > 0);
            }),
          { timeout: 10_000 },
        )
        .toBe(true);

      const pdfMemoryStats = await page.evaluate(() => {
        const canvases = Array.from(document.querySelectorAll<HTMLCanvasElement>('.pdf-page-slot canvas'));
        const liveCanvases = canvases.filter((c) => c.width > 0 && c.height > 0);
        const totalBackingPixels = liveCanvases.reduce((sum, c) => sum + c.width * c.height, 0);
        return {
          totalSlots: document.querySelectorAll('.pdf-page-slot').length,
          liveCanvasCount: liveCanvases.length,
          totalBackingPixels,
        };
      });
      expect(pdfMemoryStats.totalSlots).toBe(60);
      expect(pdfMemoryStats.liveCanvasCount).toBeGreaterThan(0);
      expect(pdfMemoryStats.liveCanvasCount).toBeLessThan(25); // Offscreen pages evicted/released out of 60 pages
      expect(pdfMemoryStats.totalBackingPixels).toBeLessThanOrEqual(24_000_000);

      const peakSnap = await measureBrowserMetrics(false);
      if (peakSnap) passPeakMetrics.push(peakSnap);

      await page.keyboard.press('Escape');
      await page.locator('.artifact-workspace').waitFor({ state: 'hidden', timeout: 5_000 });
      // Verify PDF canvases are completely released from DOM on close
      expect(await page.locator('.pdf-page-slot canvas').count()).toBe(0);

      // 2) Open 1,500-row XLSX and actually scroll virtual grid (top -> middle -> bottom -> top)
      const xlsxPill = page.locator('.artifact-pill', { hasText: 'large-sheet.xlsx' }).first();
      await xlsxPill.scrollIntoViewIfNeeded();
      await xlsxPill.click();
      await expect(page.getByRole('dialog', { name: 'large-sheet.xlsx' })).toBeVisible({ timeout: 10_000 });
      const virtualGrid = page.locator('.workspace-virtual-grid').first();
      await virtualGrid.waitFor({ state: 'visible', timeout: 10_000 });
      await expect(virtualGrid).toContainText('Record 1', { timeout: 10_000 });

      const scrollTargets = [
        { label: 'data-mid', ratio: 750 / 1_048_576, expectPattern: /Record [678]\d\d/ },
        { label: 'data-end', ratio: 1485 / 1_048_576, expectPattern: /Record 1[45]\d\d/ },
        { label: 'sheet-bottom', ratio: 1.0, expectPattern: /1048576/ },
        { label: 'top', ratio: 0.0, expectPattern: /Record 1/ },
      ];
      for (const target of scrollTargets) {
        await virtualGrid.evaluate((el, r) => {
          el.scrollTop = Math.floor((el.scrollHeight - el.clientHeight) * r);
        }, target.ratio);
        await page.waitForTimeout(250);
        const gridDomRows = await virtualGrid.locator('[role="row"]').count();
        const gridDomCells = await virtualGrid.locator('[role="gridcell"]').count();
        // 1,500 populated rows inside 1,048,576-row Excel grid; 2D virtualization must keep live DOM tightly bounded
        expect(gridDomRows, `virtualGrid DOM rows at ${target.label}`).toBeGreaterThan(0);
        expect(gridDomRows, `virtualGrid DOM rows at ${target.label}`).toBeLessThan(80);
        expect(gridDomCells, `virtualGrid DOM cells at ${target.label}`).toBeGreaterThan(0);
        expect(gridDomCells, `virtualGrid DOM cells at ${target.label}`).toBeLessThan(1500);
        await expect(virtualGrid).toContainText(target.expectPattern, { timeout: 10_000 });
      }

      await page.keyboard.press('Escape');
      await page.locator('.artifact-workspace').waitFor({ state: 'hidden', timeout: 5_000 });
      expect(await page.locator('.workspace-virtual-grid').count()).toBe(0);

      // 3) Browse all 4 RichBlockCards including scrolling 500-row virtual tables and interacting with sliders
      await richCard.scrollIntoViewIfNeeded();
      await richCard.getByRole('tab', { name: 'Large Table' }).click();
      await expect(richCard).toContainText('Row 1');
      const richTable1 = richCard.locator('.rich-table-scroll, [data-rich-node-id="audit-table"]').first();
      await richTable1.evaluate((el) => {
        const scroller = el.querySelector<HTMLElement>('[style*="overflow"]') ?? el;
        scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForTimeout(120);
      expect(await richCard.locator('tbody tr').count()).toBeLessThanOrEqual(80);
      await richCard.getByRole('tab', { name: 'Overview' }).click();

      await richCard2.scrollIntoViewIfNeeded();
      await expect(richCard2).toContainText('99.9%');

      await richCard3.scrollIntoViewIfNeeded();
      await expect(richCard3).toContainText('Series 1');
      const terSlider = richCard3.locator('input[type="range"]').first();
      await terSlider.fill(String(3 + pass));
      await expect(richCard3).toContainText(`${(3 + pass) * 100} ms`);
      expect(await richCard3.locator('tbody tr').count()).toBeLessThanOrEqual(80);

      await richCard4.scrollIntoViewIfNeeded();
      await expect(richCard4).toContainText('98.4%');

      // B11: Unmount all RichBlockCards by switching to a fresh empty chat, verify full DOM release,
      // measure settled heap/DOM/listeners, then remount the main chat for the next pass.
      const ensureSidebarOpen = async () => {
        if (isMobileProject) {
          const sidebarVisible = await page.locator('.sidebar .chat-item').first().isVisible().catch(() => false);
          if (!sidebarVisible) {
            const menuBtn = page.locator('.header-left button').first();
            if (await menuBtn.isVisible()) {
              await menuBtn.click();
            }
          }
        }
      };
      await openFreshDraft(page);
      await expect(page.locator('.rich-block-card')).toHaveCount(0, { timeout: 10_000 });
      const settledSnap = await measureBrowserMetrics(true);
      if (settledSnap) {
        passSettledMetrics.push(settledSnap);
      }
      if ((await page.locator('.rich-block-card').count()) === 0) {
        await ensureSidebarOpen();
        const mainChatItem = page.locator('.sidebar .chat-item', { hasText: 'Viewport Audit Chat' }).first();
        await expect(mainChatItem).toBeVisible({ timeout: 10_000 });
        await mainChatItem.click();
        await expect(richCard).toBeVisible({ timeout: 10_000 });
      }
    }

    if (baselineMetrics !== null && passSettledMetrics.length === 4) {
      // passSettledMetrics[0] is warmup; [1..3] are measured rounds
      const measured = passSettledMetrics.slice(1);
      const delta12 = Number((measured[1].jsHeapMb - measured[0].jsHeapMb).toFixed(2));
      const delta23 = Number((measured[2].jsHeapMb - measured[1].jsHeapMb).toFixed(2));
      const slopeMbPerPass = Number(((measured[2].jsHeapMb - measured[0].jsHeapMb) / 2).toFixed(2));
      console.info(`[E2E-PERF-06-CDP ${info.project.name}]`, JSON.stringify({
        baselineHeapMb: Number(baselineMetrics.jsHeapMb.toFixed(2)),
        warmupHeapMb: Number(passSettledMetrics[0].jsHeapMb.toFixed(2)),
        measuredHeapsMb: measured.map((m) => Number(m.jsHeapMb.toFixed(2))),
        delta12,
        delta23,
        slopeMbPerPass,
        measuredNodes: measured.map((m) => m.nodes),
        measuredListeners: measured.map((m) => m.listeners),
      }));
      // Pre-established §20.2 PERF-06 SLOs: no proportional monotonic growth after warmup + GC
      expect(delta12).toBeLessThanOrEqual(20);
      expect(delta23).toBeLessThanOrEqual(20);
      expect(slopeMbPerPass).toBeLessThanOrEqual(15);
      // Peak viewer DOM releases cleanly after closing viewers + GC
      if (passPeakMetrics.length === 4) {
        expect(measured[2].nodes).toBeLessThanOrEqual(passPeakMetrics[3].nodes);
      }
      expect(measured[2].nodes - measured[1].nodes).toBeLessThanOrEqual(400);
      expect(measured[2].listeners - measured[1].listeners).toBeLessThanOrEqual(150);
    }

    // Helper (B18): switch theme and wait for CSS transitions (e.g. .btn 120ms background-color transition)
    // to fully settle so contrast is measured on the actual steady-state light/dark theme colors.
    const applyThemeAndSettle = async (theme: 'light' | 'dark') => {
      await page.evaluate(async (t) => {
        document.documentElement.dataset.theme = t;
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const anims = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
        await Promise.all(anims.map((a) => a.finished.catch(() => {})));
        await new Promise((r) => requestAnimationFrame(r));
      }, theme);
    };

    // --- UX-02 / UX-03: Audit chat + RichBlockCards across supported viewports in BOTH light & dark themes ---
    const themes: Array<'light' | 'dark'> = ['light', 'dark'];
    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const theme of themes) {
        await applyThemeAndSettle(theme);

        await assertNoLayoutViolations(page, {
          screen: 'chat-with-rich-block',
          viewport: `${vp.name}-${theme}`,
        });

        // UX-03: WCAG 2.1 AA contrast audit at minimum width boundary in both themes
        if (vp === viewports[0]) {
          const contrastViolations = await auditContrastWcagAA(page, {
            screen: 'chat-with-rich-block',
            viewport: `${vp.name}-${theme}`,
          });
          expect(contrastViolations, formatViolations(contrastViolations)).toEqual([]);
        }
      }
    }

    // --- G04: Audit ALL 14 formats across EVERY supported viewport (PC 5 / iPhone 3) in BOTH light & dark themes ---
    const formatChecks: Array<{ filename: string; viewerKind?: 'pdf' | 'image' | 'svg' }> = [
      { filename: 'deck.pptx' },
      { filename: 'doc.docx' },
      { filename: 'large-sheet.xlsx' },
      { filename: 'metrics.csv' },
      { filename: 'landscape-report.pdf', viewerKind: 'pdf' },
      { filename: 'chart.png', viewerKind: 'image' },
      { filename: 'diagram.svg', viewerKind: 'svg' },
      { filename: 'preview.html' },
      { filename: 'summary.md' },
      { filename: 'sample.ts' },
      { filename: 'changes.diff' },
      { filename: 'flow.mmd' },
      { filename: 'tone.wav' },
      { filename: 'blob.bin' },
    ];
    const auditedCombinations = new Set<string>();

    for (const fmt of formatChecks) {
      // Open at the tightest viewport for this device class
      await page.setViewportSize({ width: viewports[0].width, height: viewports[0].height });
      await applyThemeAndSettle('light');
      const pill = page.locator('.artifact-pill', { hasText: fmt.filename }).first();
      await pill.scrollIntoViewIfNeeded();
      await pill.click();

      const dialog = page.getByRole('dialog', { name: fmt.filename });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      expect(await page.locator('.viewer-modal').count()).toBe(0);
      if (fmt.viewerKind === 'pdf') {
        await page.locator('.pdf-page-slot[data-page-number="1"] canvas').first().waitFor({ state: 'visible', timeout: 15_000 });
      } else if (fmt.viewerKind === 'image' || fmt.viewerKind === 'svg') {
        // The dialog mounts before its lazy viewer module; measure the real
        // decoded preview, not the temporary loading placeholder.
        const surface = dialog.locator('.viewer-zoom-scroll');
        await expect(surface).toBeVisible({ timeout: 15_000 });
        const image = surface.locator('img.media-zoom-img');
        await expect(image).toBeVisible({ timeout: 15_000 });
        await expect.poll(
          () => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
          { timeout: 15_000 },
        ).toBe(true);
      }

      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        for (const theme of themes) {
          await applyThemeAndSettle(theme);

          await assertNoLayoutViolations(page, {
            screen: `format-${fmt.filename}`,
            viewport: `${vp.name}-${theme}`,
            expectModal: true,
            viewerKind: fmt.viewerKind,
          });

          // B09 (UX-03): WCAG 2.1 AA contrast audit inside Workspace for both light & dark themes at minimum width
          if (vp === viewports[0]) {
            const wsContrastViolations = await auditContrastWcagAA(page, {
              screen: `format-${fmt.filename}`,
              viewport: `${vp.name}-${theme}`,
            });
            expect(wsContrastViolations, formatViolations(wsContrastViolations)).toEqual([]);
          }
          auditedCombinations.add(`${fmt.filename} : ${vp.name} : ${theme}`);
        }
      }

      await page.keyboard.press('Escape');
      await page.locator('.artifact-workspace').waitFor({ state: 'hidden', timeout: 5_000 });
    }
    expect(auditedCombinations.size, 'G04 must actually audit every format, viewport, and theme').toBe(isMobileProject ? 84 : 140);
    await info.attach('g04-completed-layout-combinations', {
      body: JSON.stringify([...auditedCombinations]),
      contentType: 'application/json',
    });
  } finally {
    await server.cleanup();
  }
});
