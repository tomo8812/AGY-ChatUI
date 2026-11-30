import { expect, test, type Page } from '@playwright/test';
import type { RichDocumentV1, RichNode } from '../shared/rich-schema';

async function mountRich(
  page: Page,
  children: RichNode[],
  state: RichDocumentV1['state'] = {},
  sources?: RichDocumentV1['sources'],
) {
  const document: RichDocumentV1 = {
    schemaVersion: 1,
    state,
    sources,
    root: { id: 'root', type: 'stack', direction: 'col', children },
  };
  await page.addInitScript((value) => {
    (window as Window & { __pr3aFixtureRichDocument?: RichDocumentV1 }).__pr3aFixtureRichDocument = value;
  }, document);
  await page.goto('http://127.0.0.1:4174/?kind=rich');
}

test('C01: nested form renders without nested HTML <form> and submitting inner form does not trigger outer onSubmit', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  await mountRich(
    page,
    [
      {
        id: 'outer-status',
        type: 'text',
        content: { expr: '"outer:" + $state.outerCount + ",inner:" + $state.innerCount' },
      },
      {
        id: 'outer-form',
        type: 'form',
        onSubmit: [{ type: 'set_state', key: 'outerCount', valueExpr: '$state.outerCount + 1' }],
        children: [
          { id: 'outer-input', type: 'text_input', label: 'Outer Input', bind: 'outerVal' },
          {
            id: 'inner-form',
            type: 'form',
            onSubmit: [{ type: 'set_state', key: 'innerCount', valueExpr: '$state.innerCount + 1' }],
            children: [
              { id: 'inner-input', type: 'text_input', label: 'Inner Input', bind: 'innerVal' },
            ],
          },
        ],
      },
    ],
    { outerCount: 0, innerCount: 0, outerVal: '', innerVal: '' },
  );

  await expect(page.locator('[data-rich-node-id="outer-status"]')).toHaveText('outer:0,inner:0');
  // Must NOT generate invalid nested HTML <form><form>
  await expect(page.locator('form form')).toHaveCount(0);
  await expect(page.locator('form [role="form"]')).toHaveCount(1);

  // Submit inner form via button click -> ONLY innerCount increments
  await page.locator('[role="form"] button', { hasText: '送信' }).click();
  await expect(page.locator('[data-rich-node-id="outer-status"]')).toHaveText('outer:0,inner:1');

  // Submit inner form via Enter key in inner input -> ONLY innerCount increments
  await page.getByLabel('Inner Input').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-rich-node-id="outer-status"]')).toHaveText('outer:0,inner:2');

  // Submit outer form -> ONLY outerCount increments
  await page.locator('form > button[type="submit"]').click();
  await expect(page.locator('[data-rich-node-id="outer-status"]')).toHaveText('outer:1,inner:2');
});

test('C07, C08, C09: KPI delta=0 renders identically for literal/expr, number_input renders unit, pie/donut applies explicit colorToken', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  await mountRich(
    page,
    [
      {
        id: 'kpi-lit-zero',
        type: 'kpi_card',
        label: 'Literal Zero Delta',
        value: 100,
        delta: 0,
        deltaTone: 'positive',
      },
      {
        id: 'kpi-expr-zero',
        type: 'kpi_card',
        label: 'Expr Zero Delta',
        value: 100,
        delta: { expr: '0' },
        deltaTone: 'negative',
      },
      {
        id: 'kpi-null',
        type: 'kpi_card',
        label: 'No Delta',
        value: 100,
      },
      {
        id: 'weight-input',
        type: 'number_input',
        label: 'Weight',
        bind: 'weight',
        min: 0,
        max: 200,
        step: 1,
        unit: 'kg',
      },
      {
        id: 'donut-chart',
        type: 'chart',
        chartType: 'donut',
        title: 'Color Token Donut',
        series: [
          { key: 's1', label: 'Alpha', colorToken: 'accent', data: [{ x: 'Alpha', y: 60 }] },
          { key: 's2', label: 'Beta', colorToken: 'danger', data: [{ x: 'Beta', y: 40 }] },
        ],
      },
    ],
    { weight: 42 },
  );

  // C07: Literal 0 and expression 0 both render <span>0</span> with matching deltaTone class
  const litDelta = page.locator('[data-rich-node-id="kpi-lit-zero"] span.rich-tone-success');
  await expect(litDelta).toHaveCount(1);
  await expect(litDelta).toHaveText('0');

  const exprDelta = page.locator('[data-rich-node-id="kpi-expr-zero"] span.rich-tone-danger');
  await expect(exprDelta).toHaveCount(1);
  await expect(exprDelta).toHaveText('0');

  await expect(page.locator('[data-rich-node-id="kpi-null"] span.rich-tone-success, [data-rich-node-id="kpi-null"] span.rich-tone-danger')).toHaveCount(0);

  // C08: number_input displays unit 'kg' and keeps numeric binding working
  const unitSpan = page.locator('[data-rich-node-id="weight-input"] .rich-input-unit');
  await expect(unitSpan).toHaveText('kg');
  const numInput = page.locator('[data-rich-node-id="weight-input"] input[type="number"]');
  await expect(numInput).toHaveValue('42');

  // C09: pie/donut slices and legend swatches apply explicit colorTokens
  const paths = page.locator('[data-rich-node-id="donut-chart"] svg path');
  await expect(paths).toHaveCount(2);
  const fill0 = await paths.nth(0).getAttribute('fill');
  const fill1 = await paths.nth(1).getAttribute('fill');
  expect(fill0).toBe('var(--link-color)');
  expect(fill1).toBe('var(--danger)');

  const swatches = page.locator('[data-rich-node-id="donut-chart"] .rich-chart-legend i');
  await expect(swatches).toHaveCount(2);
  const bg0 = await swatches.nth(0).evaluate((el) => (el as HTMLElement).style.background);
  const bg1 = await swatches.nth(1).evaluate((el) => (el as HTMLElement).style.background);
  expect(bg0).toContain('var(--link-color)');
  expect(bg1).toContain('var(--danger)');
});

test('C02: svg_scene tooltip <title> and Mermaid SVG elements share the 10,000 SVG element ceiling', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  // 4,995 rects with tooltips = 9,990 SVG elements; adding a Mermaid diagram (>10 SVG elements) exceeds 10,000!
  await mountRich(
    page,
    [
      {
        id: 'big-scene',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: [
          {
            id: 'r',
            tag: 'rect',
            repeat: { itemsExpr: '$state.items', as: 'it', keyField: 'id' },
            attrs: { x: 0, y: 0, width: 1, height: 1 },
            tooltip: { expr: '"tip " + it.id' },
          },
        ],
      },
      {
        id: 'mmd',
        type: 'mermaid',
        code: 'flowchart LR\nA[Start] --> B[Middle] --> C[End]',
      },
    ],
    {
      items: Array.from({ length: 4995 }, (_, i) => ({ id: String(i) })),
    },
  );

  // Wait for Mermaid to attempt render and be blocked by the shared 10,000 SVG ceiling before DOM insertion
  await expect(page.locator('[data-rich-node-id="mmd"] .mermaid-warn')).toContainText('SVG要素数の上限');
  await expect(page.locator('[data-rich-node-id="mmd"] .mermaid-svg-wrap')).toHaveCount(0);
});

test('C02 (state update): Mermaid SVG accounting re-registers when state changes but evaluated Mermaid code stays identical', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  await mountRich(
    page,
    [
      {
        id: 'mmd-direct',
        type: 'mermaid',
        code: { expr: '$state.flag ? "flowchart LR\\nA[One] --> B[Two]" : "flowchart LR\\nA[One] --> B[Two]"' },
      },
      {
        id: 'mmd-md',
        type: 'markdown',
        content: {
          expr: '$state.flag ? "```mermaid\\nflowchart LR\\nC[Three] --> D[Four]\\n```" : "```mermaid\\nflowchart LR\\nC[Three] --> D[Four]\\n```"',
        },
      },
      {
        id: 'btn-flip',
        type: 'button',
        label: 'Flip Flag',
        onClick: [{ type: 'set_state', key: 'flag', valueExpr: '!$state.flag' }],
      },
      {
        id: 'btn-expand',
        type: 'button',
        label: 'Show Heavy Scene',
        onClick: [{ type: 'set_state', key: 'showHeavy', valueExpr: 'true' }],
      },
      {
        id: 'heavy-scene',
        type: 'svg_scene',
        visibleWhen: '$state.showHeavy',
        viewBox: '0 0 100 100',
        elements: [
          {
            id: 'r',
            tag: 'rect',
            repeat: { itemsExpr: '$state.items', as: 'it', keyField: 'id' },
            attrs: { x: 0, y: 0, width: 1, height: 1 },
            tooltip: { expr: '"tip " + it.id' },
          },
        ],
      },
    ],
    {
      flag: false,
      showHeavy: false,
      items: Array.from({ length: 4995 }, (_, i) => ({ id: String(i) })),
    },
  );

  // Both direct and Markdown-embedded Mermaid SVGs render initially
  await expect(page.locator('[data-rich-node-id="mmd-direct"] .mermaid-svg-wrap svg')).toBeVisible();
  await expect(page.locator('[data-rich-node-id="mmd-md"] .mermaid-svg-wrap svg')).toBeVisible();

  // Flip flag: invalidateKeys removes both Mermaid scopes while evaluated code strings remain identical
  await page.getByRole('button', { name: 'Flip Flag' }).click();
  await expect(page.locator('[data-rich-node-id="mmd-direct"] .mermaid-svg-wrap svg')).toBeVisible();
  await expect(page.locator('[data-rich-node-id="mmd-md"] .mermaid-svg-wrap svg')).toBeVisible();

  // Now show the 9,990-element svg_scene: because both Mermaids re-registered their SVG counts,
  // the combined total exceeds 10,000 and must trigger the shared SVG limit fallback (cannot coexist)
  await page.getByRole('button', { name: 'Show Heavy Scene' }).click();
  await expect(page.locator('[data-rich-node-id="heavy-scene"] svg')).toHaveCount(0);
});

test('C04 & C05: Markdown workspace resolves parent-relative pinned dependency images and opens linked relative files', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  const tinyPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8XQAAAAASUVORK5CYII=',
    'base64',
  );
  const requestedDepUrls: string[] = [];
  const resolvedLinkRefs: string[] = [];

  await page.addInitScript(() => {
    (window as Window & { __pr3aFixtureArtifact?: Record<string, unknown> }).__pr3aFixtureArtifact = {
      id: 'md-docs-report',
      userId: 'fixture-user',
      chatId: 'fixture-chat',
      messageId: null,
      runId: null,
      relPath: 'docs/report.md',
      filename: 'report.md',
      previewKind: 'markdown',
      mimeType: 'text/markdown',
      sizeBytes: 64,
      sha256: 'a'.repeat(64),
      revision: 2,
      dependencyManifestHash: 'deadbeef12345678',
      source: 'generated',
      diffPatch: null,
      createdAt: 1,
      updatedAt: 1,
    };
  });

  await page.route('**/api/files/md-docs-report/capabilities', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        format: 'markdown',
        directEditUiSupported: true,
        targetPinSupported: true,
        operations: [
          { operation: 'view', availability: 'supported', scope: 'ui_view_only' },
          { operation: 'replace_source', availability: 'supported', scope: 'mcp_and_ui' },
          { operation: 'target_pin', availability: 'supported', scope: 'mcp_and_ui' },
          { operation: 'target_pin:code_line_range', availability: 'supported', scope: 'mcp_and_ui' },
        ],
      }),
    });
  });

  await page.route('**/api/files/md-docs-report/**/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/markdown',
      headers: { 'X-Artifact-Revision': '2', 'X-Artifact-Sha256': 'a'.repeat(64) },
      body: '# Docs Report\n\n![Figure](figure.png)\n\n[Open Sibling](sibling.md)\n',
    });
  });
  await page.route('**/api/files/md-docs-report/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/markdown',
      headers: { 'X-Artifact-Revision': '2', 'X-Artifact-Sha256': 'a'.repeat(64) },
      body: '# Docs Report\n\n![Figure](figure.png)\n\n[Open Sibling](sibling.md)\n',
    });
  });

  await page.route('**/api/files/md-docs-report/revisions/2/dep**', async (route) => {
    requestedDepUrls.push(route.request().url());
    await route.fulfill({ status: 200, contentType: 'image/png', body: tinyPng });
  });

  await page.route('**/api/chats/fixture-chat/resolve-link**', async (route) => {
    const body = JSON.parse(route.request().postData() ?? '{}') as { reference?: string };
    const ref = body.reference ?? '';
    resolvedLinkRefs.push(ref);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        artifact: {
          id: 'linked-sibling-1',
          userId: 'fixture-user',
          chatId: 'fixture-chat',
          relPath: ref,
          filename: 'sibling.md',
          mimeType: 'text/markdown',
          sizeBytes: 18,
          sha256: 'b'.repeat(64),
          source: 'generated',
          previewKind: 'markdown',
          revision: 1,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        },
        previewUrl: '/api/files/linked-sibling-1/content?rev=1',
        downloadUrl: '/api/files/linked-sibling-1/content?rev=1&download=1',
      }),
    });
  });

  await page.route('**/api/files/linked-sibling-1/capabilities', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        format: 'markdown',
        directEditUiSupported: true,
        targetPinSupported: false,
        operations: [{ operation: 'view', availability: 'supported', scope: 'ui_view_only' }],
      }),
    });
  });
  await page.route('**/api/files/linked-sibling-1/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/markdown',
      headers: { 'X-Artifact-Revision': '1', 'X-Artifact-Sha256': 'b'.repeat(64) },
      body: '# Sibling Content\n',
    });
  });

  await page.goto('http://127.0.0.1:4174/?kind=markdown');

  // C04: Image resolves to parent-relative pinned revision dep URL (docs/figure.png, NOT root figure.png!)
  const img = page.locator('.workspace-source-preview img.md-inline-img');
  await expect(img).toBeVisible();
  const src = await img.getAttribute('src');
  expect(src).toContain('/api/files/md-docs-report/revisions/2/dep');
  expect(src).toContain('path=docs%2Ffigure.png');
  expect(src).toContain('d=deadbeef');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  expect(requestedDepUrls.length).toBeGreaterThanOrEqual(1);

  // C05: Clicking relative Markdown file link resolves docs/sibling.md and opens linked viewer modal
  await page.locator('.workspace-source-preview button.workspace-file-link', { hasText: 'Open Sibling' }).click();
  await expect.poll(() => resolvedLinkRefs).toContain('docs/sibling.md');
  await expect(page.getByText('Sibling Content')).toBeVisible();
});

test('C06: jumping to a saved edit request clears previous confirmed target in EditRequestPanel', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  await page.addInitScript(() => {
    (window as Window & { __pr3aFixtureArtifact?: Record<string, unknown> }).__pr3aFixtureArtifact = {
      id: 'code-c06',
      userId: 'fixture-user',
      chatId: 'fixture-chat',
      messageId: null,
      runId: null,
      relPath: 'main.ts',
      filename: 'main.ts',
      previewKind: 'code',
      mimeType: 'text/plain',
      sizeBytes: 40,
      sha256: 'c'.repeat(64),
      revision: 1,
      source: 'generated',
      diffPatch: null,
      createdAt: 1,
      updatedAt: 1,
    };
  });

  await page.route('**/api/files/code-c06/capabilities', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        format: 'code',
        directEditUiSupported: true,
        targetPinSupported: true,
        operations: [
          { operation: 'view', availability: 'supported', scope: 'ui_view_only' },
          { operation: 'replace_source', availability: 'supported', scope: 'mcp_and_ui' },
          { operation: 'target_pin', availability: 'supported', scope: 'mcp_and_ui' },
          { operation: 'target_pin:code_line_range', availability: 'supported', scope: 'mcp_and_ui' },
        ],
      }),
    });
  });

  await page.route('**/api/files/code-c06/**/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/plain',
      headers: { 'X-Artifact-Revision': '1', 'X-Artifact-Sha256': 'c'.repeat(64) },
      body: 'const a = 1;\nconst b = 2;\nconst c = 3;',
    });
  });
  await page.route('**/api/files/code-c06/content**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'text/plain',
      headers: { 'X-Artifact-Revision': '1', 'X-Artifact-Sha256': 'c'.repeat(64) },
      body: 'const a = 1;\nconst b = 2;\nconst c = 3;',
    });
  });

  await page.route('**/api/files/code-c06/range**', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        revision: 1,
        sha256: 'c'.repeat(64),
        text: 'const a = 1;\nconst b = 2;\nconst c = 3;',
        before: '',
        after: '',
        expectedSnippetHash: 'd'.repeat(64),
        contextBeforeHash: 'e'.repeat(64),
        contextAfterHash: 'f'.repeat(64),
        occurrenceIndex: 0,
      }),
    });
  });

  await page.route('**/api/chats/fixture-chat/edit-requests**', async (route) => {
    const url = route.request().url();
    if (url.endsWith('/location')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          request: {
            id: 'req-saved-b',
            artifactId: 'code-c06',
            selector: { kind: 'code_line_range', startLine: 2, endLine: 2 },
          },
          targetRevision: 1,
          reResolution: { status: 'resolved', resolvedRange: { startLine: 2, endLine: 2 } },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        requests: [
          {
            id: 'req-saved-b',
            userId: 'fixture-user',
            chatId: 'fixture-chat',
            artifactId: 'code-c06',
            artifactFilename: 'main.ts',
            baseRevision: 1,
            appliedRevision: null,
            status: 'pending',
            selector: { kind: 'code_line_range', startLine: 2, endLine: 2 },
            instruction: 'Fix line 2',
            createdAt: Date.now(),
            updatedAt: Date.now(),
          },
        ],
      }),
    });
  });

  await page.goto('http://127.0.0.1:4174/?kind=code');
  // Switch to Pin/Request mode
  await page.getByRole('button', { name: '依頼', exact: true }).click();
  // Select all & pin target A
  await page.getByRole('button', { name: '全選択' }).click();
  await page.getByRole('button', { name: '選択行を対象にする' }).click();

  // Confirmed target A should be shown in EditRequestPanel
  await expect(page.locator('.workspace-inspector')).toContainText('1–3 行');

  // Now click jump to saved request B -> old confirmed target A MUST be cleared from EditRequestPanel!
  await page.getByRole('button', { name: '対象へ移動' }).click();
  await expect(page.locator('.workspace-inspector')).not.toContainText('1–3 行');
});

test('C05 (real browser): KaTeX SVG-only accounting distinguishes HTML/MathML from SVG across math_block, markdown, and diagrams', async ({ page }, info) => {
  test.skip(info.project.name !== 'pc-chromium');

  // 1) Multiple SVG-free math_block formulas + SVG-free Markdown math + 10,000-element svg_scene (5,000 rects * 2 with tooltip)
  // Must ALL render cleanly because HTML/MathML KaTeX elements do NOT consume SVG budget.
  await mountRich(
    page,
    [
      {
        id: 'scene-10000',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: [
          {
            id: 'r',
            tag: 'rect',
            repeat: { itemsExpr: '$state.items', as: 'it', keyField: 'id' },
            attrs: { x: 0, y: 0, width: 1, height: 1 },
            tooltip: { expr: '"tip " + it.id' },
          },
        ],
      },
      {
        id: 'plain-math',
        type: 'math_block',
        repeat: { itemsExpr: '$state.plainFormulas', as: 'f', keyField: 'id' },
        tex: { expr: 'f.tex' },
      },
      {
        id: 'plain-md',
        type: 'markdown',
        content: 'Inline $x^2 + y^2 = z^2$ and block:\n\n$$\n\\frac{a+b}{c+d}\n$$\n',
      },
    ],
    {
      items: Array.from({ length: 5000 }, (_, i) => ({ id: String(i) })),
      plainFormulas: Array.from({ length: 8 }, (_, i) => ({
        id: `eq-${i}`,
        tex: `x_${i}^2 + y_${i}^2 = \\frac{${i + 1}}{2}`,
      })),
    },
  );

  await expect(page.locator('[data-rich-node-id="scene-10000"] svg')).toBeVisible();
  await expect(page.locator('.rich-math .katex')).toHaveCount(8);
  await expect(page.locator('[data-rich-node-id="plain-md"] .katex')).toHaveCount(2);

  // 2) SVG-bearing math_block (\sqrt{\frac{a+b}{c+d}} -> 2 SVG elements) + 9,998-element svg_scene = 10,000 (allowed)
  // Enabling SVG-bearing Markdown math (+2 SVG elements -> 10,002) exceeds the shared 10,000 ceiling!
  await mountRich(
    page,
    [
      {
        id: 'scene-9998',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: [
          {
            id: 'r',
            tag: 'rect',
            repeat: { itemsExpr: '$state.items', as: 'it', keyField: 'id' },
            attrs: { x: 0, y: 0, width: 1, height: 1 },
            tooltip: { expr: '"tip " + it.id' },
          },
        ],
      },
      {
        id: 'svg-math',
        type: 'math_block',
        tex: '\\sqrt{\\frac{a+b}{c+d}}',
      },
      {
        id: 'btn-add-md-svg',
        type: 'button',
        label: 'Enable Markdown SVG Math',
        onClick: [{ type: 'set_state', key: 'showMdSvg', valueExpr: 'true' }],
      },
      {
        id: 'md-svg-math',
        type: 'markdown',
        visibleWhen: '$state.showMdSvg',
        content: '$$\n\\sqrt{\\frac{x+y}{z+w}}\n$$\n',
      },
    ],
    {
      items: Array.from({ length: 4999 }, (_, i) => ({ id: String(i) })),
      showMdSvg: false,
    },
  );

  await expect(page.locator('[data-rich-node-id="scene-9998"] svg')).toBeVisible();
  await expect(page.locator('[data-rich-node-id="svg-math"] .rich-math svg')).toHaveCount(1);

  // Toggling SVG-bearing Markdown math pushes total to 10,002 > 10,000 -> fails closed
  await page.getByRole('button', { name: 'Enable Markdown SVG Math' }).click();
  await expect(page.locator('[data-rich-node-id="md-svg-math"] svg')).toHaveCount(0);
  await expect(page.locator('[role="alert"]')).toContainText('このコンテンツを表示できません。');
});


