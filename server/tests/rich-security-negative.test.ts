import { afterEach, describe, expect, it } from 'vitest';
import type { RichDocumentV1 } from '../../shared/rich-schema.js';
import { evaluateRichExpr } from '../src/rich/rich-expr-evaluator.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import { createTestServer, registerAndSeedAgy } from './helpers/test-harness.js';

function makeValidDoc(overrides: Partial<RichDocumentV1> = {}): RichDocumentV1 {
  return {
    schemaVersion: 1,
    title: 'Interactive Simulation',
    sources: [
      { id: 'src-a', name: 'Source A', url: 'https://example.com/a', fetchedAt: '2026-11-24T00:00:00Z', asOf: '2026-11-23' },
      { id: 'src-b', name: 'Source B', fetchedAt: '2026-11-24T01:00:00Z', asOf: '2026-11-24', valueStatus: 'preliminary' },
    ],
    state: {
      rate: 5,
      principal: 1000,
      items: [
        { id: 'i1', label: 'Alpha', val: 10 },
        { id: 'i2', label: 'Beta', val: 20 },
      ],
    },
    computed: {
      interest: 'round($state.principal * ($state.rate / 100), 2)',
      total: '$state.principal + $computed.interest',
    },
    root: {
      id: 'root',
      type: 'stack',
      direction: 'col',
      children: [
        {
          id: 'slider-rate',
          type: 'slider',
          bind: 'rate',
          label: 'Rate (%)',
          min: 0,
          max: 20,
          step: 0.5,
          onChange: [{ type: 'set_state', key: 'rate', valueExpr: '$state.rate' }],
        },
        {
          id: 'kpi-total',
          type: 'kpi_card',
          label: 'Total',
          value: { expr: '$computed.total' },
          sourceId: 'src-a',
        },
        {
          id: 'kpi-missing',
          type: 'kpi_card',
          label: 'Unavailable Metric',
          value: null,
          missingReason: 'Market closed',
          sourceId: 'src-b',
        },
        {
          id: 'svg-vis',
          type: 'svg_scene',
          viewBox: '0 0 200 100',
          interactiveRole: 'diagram',
          elements: [
            {
              tag: 'rect',
              id: 'bar',
              attrs: {
                x: 10,
                y: 10,
                width: { expr: 'clamp($state.rate * 8, 10, 180)' },
                height: 30,
                fill: 'var(--accent)',
              },
            },
          ],
        },
        {
          id: 'btn-reset',
          type: 'button',
          label: 'Reset',
          onClick: [{ type: 'reset_state', keys: ['rate'] }],
        },
      ],
    },
    ...overrides,
  };
}

describe('Lightweight Rich UI Core Security & Negative Self-Tests (NEG-06..NEG-09, SEC-06..SEC-09, ACP-01)', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('evaluates Pure-TS AST expressions safely and blocks prototype traversal', () => {
    expect(
      evaluateRichExpr('round(clamp(sum($state.nums) / count($state.nums), 0, 100), 1)', {
        state: { nums: [10, 20, null, 30] },
        computed: {},
      })
    ).toBe(20);

    expect(() =>
      evaluateRichExpr('$state.__proto__', { state: {}, computed: {} })
    ).toThrow(/forbidden/i);

    expect(() =>
      evaluateRichExpr('$state.constructor', { state: {}, computed: {} })
    ).toThrow(/forbidden/i);

    expect(() =>
      evaluateRichExpr('eval("1+1")', { state: {}, computed: {} })
    ).toThrow(/not permitted/i);

    // Locale-aware formatting respects ctx.locale instead of hard-coding en-US
    expect(
      evaluateRichExpr('formatNumber(1234.5, 2)', { state: {}, computed: {}, locale: 'de-DE' })
    ).toBe(new Intl.NumberFormat('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(1234.5));
    expect(
      evaluateRichExpr('formatCurrency(1500, "EUR")', { state: {}, computed: {}, locale: 'de-DE' })
    ).toBe(new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(1500));
  });

  it('NEG-06: rejects static and post-evaluation dangerous SVG, markdown/mermaid/media external images, and side-effect actions in onChange', () => {
    // 1. Static dangerous SVG tag (<script> / <foreignObject>)
    const badSvgTag = makeValidDoc({
      root: {
        id: 'r',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: [{ tag: 'script' as never, textContent: 'alert(1)' }],
      },
    });
    expect(validateRichDocument(badSvgTag).valid).toBe(false);

    // 2. Post-evaluation dynamic SVG external url() via concat()
    const postEvalSvg = makeValidDoc({
      state: { host: 'evil.example' },
      computed: {},
      root: {
        id: 'r',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: [
          {
            tag: 'rect',
            attrs: {
              x: 0,
              y: 0,
              width: 50,
              height: 50,
              fill: { expr: 'concat("url(http://", $state.host, "/track.png)")' },
            },
          },
        ],
      },
    });
    const svgRes = validateRichDocument(postEvalSvg);
    expect(svgRes.valid).toBe(false);
    expect(svgRes.primaryErrorCode).toBe('RICH_POST_EVAL_UNSAFE_SVG');

    // 3. Post-evaluation Markdown external image URL via concat()
    const postEvalMd = makeValidDoc({
      state: { imgUrl: 'https://evil.example/pixel.png' },
      computed: {},
      root: {
        id: 'r',
        type: 'markdown',
        content: { expr: 'concat("Hello ![tracker](", $state.imgUrl, ")")' },
      },
    });
    const mdRes = validateRichDocument(postEvalMd);
    expect(mdRes.valid).toBe(false);
    expect(mdRes.primaryErrorCode).toBe('RICH_POST_EVAL_UNSAFE_MARKDOWN');

    // 3b. Markdown inline javascript:/data: links and raw <a> tags are rejected
    for (const payload of [
      '[click](javascript:alert(1))',
      '[click](data:text/html,<script>alert(1)</script>)',
      '<a href="javascript:alert(1)">click</a>',
    ]) {
      const badLinkDoc = makeValidDoc({
        computed: {},
        root: { id: 'r', type: 'markdown', content: payload },
      });
      expect(validateRichDocument(badLinkDoc).valid).toBe(false);
    }

    // 4. Mermaid attempting to weaken security or load external url()
    const badMermaid = makeValidDoc({
      computed: {},
      root: {
        id: 'r',
        type: 'mermaid',
        code: '%%{init:{"securityLevel":"loose"}}%%\ngraph TD\n  A-->B',
      },
    });
    expect(validateRichDocument(badMermaid).valid).toBe(false);

    // 5. media_asset referencing external URL (static & post-eval)
    const badMedia = makeValidDoc({
      state: { url: 'https://evil.example/photo.jpg' },
      computed: {},
      root: {
        id: 'r',
        type: 'media_asset',
        sourceKind: 'artifact',
        artifactId: { expr: '$state.url' },
        alt: 'external',
      },
    });
    const mediaRes = validateRichDocument(badMedia);
    expect(mediaRes.valid).toBe(false);
    expect(mediaRes.primaryErrorCode).toBe('RICH_POST_EVAL_FORBIDDEN_MEDIA');

    // 6. RichSideEffectAction injected inside slider.onChange or svg.onClick
    const sideEffectInOnChange = makeValidDoc({
      computed: {},
      root: {
        id: 'r',
        type: 'slider',
        bind: 'rate',
        min: 0,
        max: 10,
        onChange: [{ type: 'submit_to_chat', textExpr: '"pwned"' } as never],
      },
    });
    const seRes = validateRichDocument(sideEffectInOnChange);
    expect(seRes.valid).toBe(false);
    expect(seRes.primaryErrorCode).toBe('RICH_FORBIDDEN_SIDE_EFFECT');

    const sideEffectInSvgClick = makeValidDoc({
      computed: {},
      root: {
        id: 'r',
        type: 'svg_scene',
        viewBox: '0 0 100 100',
        elements: [
          {
            tag: 'rect',
            attrs: { x: 0, y: 0, width: 10, height: 10 },
            onClick: [{ type: 'open_external_url', urlExpr: '"https://evil.example"' } as never],
          },
        ],
      },
    });
    expect(validateRichDocument(sideEffectInSvgClick).primaryErrorCode).toBe('RICH_FORBIDDEN_SIDE_EFFECT');
  });

  it('NEG-07: rejects decorative/non-functional controls lacking bind or action', () => {
    const emptyButton = makeValidDoc({
      computed: {},
      root: {
        id: 'btn',
        type: 'button',
        label: 'Fake Button',
        onClick: [] as never,
      },
    });
    expect(validateRichDocument(emptyButton).primaryErrorCode).toBe('RICH_NONFUNCTIONAL_CONTROL');

    const unboundSlider = makeValidDoc({
      computed: {},
      root: {
        id: 's',
        type: 'slider',
        bind: '' as never,
        min: 0,
        max: 10,
      },
    });
    expect(validateRichDocument(unboundSlider).primaryErrorCode).toBe('RICH_NONFUNCTIONAL_CONTROL');
  });

  it('NEG-08 / SEC-06 (Abnormal Regression Gate & Exact Boundary Value Analysis): rejects computed cycles and enforces exact boundaries (N allowed, N+1 rejected) for expanded nodes (10,000), expanded SVG (10,000), state size (2MB), and AST steps (100,000)', () => {
    // 1. Computed cycle
    const cyclic = makeValidDoc({
      computed: {
        a: '$computed.b + 1',
        b: '$computed.a + 1',
      },
    });
    const cycRes = validateRichDocument(cyclic);
    expect(cycRes.valid).toBe(false);
    expect(cycRes.statusCode).toBe(400);
    expect(cycRes.primaryErrorCode).toBe('RICH_COMPUTED_CYCLE');

    // 2. Expanded node limit exact boundary: 10,000 allowed (1 root + 9,999 repeated), 10,001 rejected
    const makeExpandedNodeDoc = (repeatCount: number) =>
      makeValidDoc({
        state: { rows: Array.from({ length: repeatCount }, (_, i) => i) },
        computed: {},
        root: {
          id: 'r',
          type: 'stack',
          direction: 'col',
          children: [
            {
              id: 'rep',
              type: 'text',
              repeat: { itemsExpr: '$state.rows', as: 'x' },
              content: 'hi',
            },
          ],
        },
      });
    expect(validateRichDocument(makeExpandedNodeDoc(9_999)).valid).toBe(true);
    const expRes = validateRichDocument(makeExpandedNodeDoc(10_000));
    expect(expRes.valid).toBe(false);
    expect(expRes.primaryErrorCode).toBe('RICH_EXPANDED_NODE_LIMIT_EXCEEDED');

    // 3. Expanded SVG element limit exact boundary: 10,000 allowed (500 * 20), 10,001 rejected (+1 static rect)
    const staticSvgChildren = Array.from({ length: 20 }, (_, i) => ({
      tag: 'rect' as const,
      attrs: { x: i, y: 0, width: 1, height: 1 },
    }));
    const makeExpandedSvgDoc = (extraRect: boolean) =>
      makeValidDoc({
        state: { panels: Array.from({ length: 500 }, (_, i) => i) },
        computed: {},
        root: {
          id: 'r-svg',
          type: 'stack',
          direction: 'col',
          children: [
            {
              id: 'svg-rep',
              type: 'svg_scene',
              viewBox: '0 0 100 100',
              repeat: { itemsExpr: '$state.panels', as: 'p' },
              elements: staticSvgChildren,
            },
            ...(extraRect
              ? [
                  {
                    id: 'svg-extra',
                    type: 'svg_scene' as const,
                    viewBox: '0 0 10 10',
                    elements: [{ tag: 'rect' as const, attrs: { x: 0, y: 0, width: 1, height: 1 } }],
                  },
                ]
              : []),
          ],
        },
      });
    expect(validateRichDocument(makeExpandedSvgDoc(false)).valid).toBe(true);
    const svgExpRes = validateRichDocument(makeExpandedSvgDoc(true));
    expect(svgExpRes.valid).toBe(false);
    expect(svgExpRes.primaryErrorCode).toBe('RICH_EXPANDED_SVG_LIMIT_EXCEEDED');

    // 4. Runtime serialized state byte limit exact boundary: 2,097,152 bytes allowed, 2,097,153 bytes rejected
    const maxStateBytes = 2 * 1024 * 1024;
    const overheadBytes = Buffer.byteLength(JSON.stringify({ blob: '' }), 'utf8');
    const exactStateDoc = makeValidDoc({
      state: { blob: 'x'.repeat(maxStateBytes - overheadBytes) },
      computed: {},
      root: { id: 't-state-ok', type: 'text', content: 'ok' },
    });
    expect(Buffer.byteLength(JSON.stringify(exactStateDoc.state), 'utf8')).toBe(maxStateBytes);
    expect(validateRichDocument(exactStateDoc).valid).toBe(true);

    const overStateDoc = makeValidDoc({
      state: { blob: 'x'.repeat(maxStateBytes - overheadBytes + 1) },
      computed: {},
      root: { id: 't-state-over', type: 'text', content: 'ok' },
    });
    expect(Buffer.byteLength(JSON.stringify(overStateDoc.state), 'utf8')).toBe(maxStateBytes + 1);
    const stateRes = validateRichDocument(overStateDoc);
    expect(stateRes.valid).toBe(false);
    expect(stateRes.primaryErrorCode).toBe('RICH_STATE_TOO_LARGE');

    // 5. Cumulative AST step limit exact boundary (B14: SEC-06 / NEG-08):
    //    exact 100,000 steps MUST pass, exact 100,001 steps MUST be rejected with RICH_STEP_LIMIT_EXCEEDED.
    const makeTailDoc = (tailLen: number) => {
      const computed: Record<string, string> = {};
      for (let i = 1; i <= 19; i += 1) computed[`s${i}`] = 'sum($state.rows)';
      computed.tail = 'sum($state.tail)';
      return makeValidDoc({
        state: {
          rows: Array.from({ length: 5_000 }, () => 1),
          tail: Array.from({ length: tailLen }, () => 1),
        },
        computed,
        root: { id: 't-tail', type: 'text', content: { expr: 'concat($computed.s1, $computed.tail)' } },
      });
    };
    const tailProbeA = validateRichDocument(makeTailDoc(10));
    const tailProbeB = validateRichDocument(makeTailDoc(11));
    expect(tailProbeA.valid).toBe(true);
    expect(tailProbeB.valid).toBe(true);
    const stepPerTail = tailProbeB.stats.astStepsUsed - tailProbeA.stats.astStepsUsed;
    expect(stepPerTail).toBe(1);
    const exactTailLen = 10 + (100_000 - tailProbeA.stats.astStepsUsed);
    const exact100k = validateRichDocument(makeTailDoc(exactTailLen));
    expect(exact100k.valid).toBe(true);
    expect(exact100k.stats.astStepsUsed).toBe(100_000);

    const exact100kPlus1 = validateRichDocument(makeTailDoc(exactTailLen + 1));
    expect(exact100kPlus1.valid).toBe(false);
    expect(exact100kPlus1.primaryErrorCode).toBe('RICH_STEP_LIMIT_EXCEEDED');

    // 6. Popover/tooltip without trigger is handled cleanly without crashing evalNodePost
    const popoverMissingTrigger = makeValidDoc({
      root: {
        id: 'pop-1',
        type: 'popover',
        content: [{ id: 'pop-txt', type: 'text', content: 'details' }],
      } as unknown as RichDocumentV1['root'],
    });
    const popRes = validateRichDocument(popoverMissingTrigger);
    expect(popRes.primaryErrorCode).not.toBe('RICH_EVAL_ERROR');
  });

  it('RICH-08 (L1 Composability Property Verification): dynamically generated nested primitive compositions with shared state/computed DAGs propagate consistently without dedicated per-scenario code', () => {
    // Deterministic PRNG (Mulberry32) so property tests are 100% reproducible in CI
    let seed = 0x51a7c0de;
    const nextRand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const randInt = (min: number, max: number) => min + Math.floor(nextRand() * (max - min + 1));

    const CHART_KINDS = ['line', 'bar', 'area', 'scatter'] as const;

    for (let trial = 0; trial < 15; trial += 1) {
      const a0 = randInt(1, 20);
      const b0 = randInt(1, 10);
      const c0 = randInt(0, 5);
      const scale = randInt(2, 5);
      const chartKind = CHART_KINDS[trial % CHART_KINDS.length];
      const useGrid = trial % 2 === 0;

      const doc: RichDocumentV1 = {
        schemaVersion: 1,
        title: `Generated Composition #${trial}`,
        state: {
          a: a0,
          b: b0,
          c: c0,
          flag: trial % 2 === 0,
          unrelated: `keep-${trial}`,
        },
        computed: {
          hop1: `$state.a * ${scale} + $state.b`,
          hop2: '$computed.hop1 + ($state.flag ? $state.c * 10 : 0)',
          barWidth: 'clamp($computed.hop2, 10, 200)',
        },
        root: {
          id: `comp-root-${trial}`,
          type: useGrid ? 'grid' : 'stack',
          ...(useGrid ? { columns: 2 } : { direction: 'col' as const }),
          children: [
            {
              id: `card-ctrl-${trial}`,
              type: 'card',
              title: 'Controls',
              children: [
                { id: `sl-a-${trial}`, type: 'slider', bind: 'a', min: 1, max: 50, step: 1, label: 'A' },
                { id: `num-b-${trial}`, type: 'number_input', bind: 'b', min: 1, max: 50, label: 'B' },
                { id: `tog-flag-${trial}`, type: 'toggle', bind: 'flag', label: 'Flag' },
              ],
            },
            {
              id: `card-out-${trial}`,
              type: 'card',
              title: 'Synchronized Outputs',
              children: [
                {
                  id: `kpi-${trial}`,
                  type: 'kpi_card',
                  label: 'Total',
                  value: { expr: '$computed.hop2' },
                },
                {
                  id: `svg-${trial}`,
                  type: 'svg_scene',
                  viewBox: '0 0 220 40',
                  elements: [
                    {
                      tag: 'rect',
                      attrs: {
                        x: 0,
                        y: 8,
                        width: { expr: '$computed.barWidth' },
                        height: 24,
                        fill: '#3b82f6',
                      },
                    },
                  ],
                },
                {
                  id: `chart-${trial}`,
                  type: 'chart',
                  chartType: chartKind,
                  categories: ['Base', 'Hop1', 'Hop2'],
                  series: [
                    {
                      key: 'y',
                      label: 'Dynamic',
                      data: { expr: '[$state.a, $computed.hop1, $computed.hop2]' },
                    },
                  ],
                },
                {
                  id: `tbl-${trial}`,
                  type: 'data_table',
                  columns: [
                    { key: 'metric', label: 'Metric' },
                    { key: 'val', label: 'Value' },
                  ],
                  rows: [
                    { metric: 'Base', val: a0 },
                    { metric: 'Scale', val: scale },
                  ],
                },
              ],
            },
          ],
        },
      };

      const validation = validateRichDocument(doc);
      expect(validation.valid, `Generated trial #${trial} failed validation: ${JSON.stringify(validation.issues)}`).toBe(true);

      const store = new RichStateStore(doc);
      const evalOutputs = () => {
        const ctx = store.context();
        const evalVal = (v: unknown) =>
          v && typeof v === 'object' && 'expr' in v && typeof (v as { expr: unknown }).expr === 'string'
            ? evaluateRichExpr((v as { expr: string }).expr, ctx)
            : v;
        const results: Record<string, unknown> = {};
        const walk = (node: Record<string, unknown>) => {
          const id = String(node.id);
          if (typeof node.visibleWhen === 'string') {
            results[`${id}.visible`] = Boolean(evaluateRichExpr(node.visibleWhen, ctx));
          }
          if (node.type === 'text' || node.type === 'stat' || node.type === 'kpi_card') {
            results[`${id}.value`] = evalVal(node.value ?? node.content);
          } else if (node.type === 'progress') {
            results[`${id}.value`] = evalVal(node.value);
          } else if (node.type === 'chart' && Array.isArray(node.series)) {
            results[`${id}.series`] = (node.series as Array<Record<string, unknown>>).map((s) => evalVal(s.data));
          } else if (node.type === 'svg_scene' && Array.isArray(node.elements)) {
            results[`${id}.widths`] = (node.elements as Array<Record<string, unknown>>)
              .map((e) => (e.attrs && typeof e.attrs === 'object' ? (e.attrs as Record<string, unknown>).width : e.width))
              .filter((w) => w !== undefined)
              .map((w) => evalVal(w));
          } else if (node.type === 'data_table') {
            results[`${id}.rows`] = evalVal(node.rows);
          }
          if (Array.isArray(node.children)) {
            for (const ch of node.children) walk(ch as Record<string, unknown>);
          }
        };
        walk(doc.root as unknown as Record<string, unknown>);
        return results;
      };

      const initialOutputs = evalOutputs();
      let unrelatedHits = 0;
      let hop2Hits = 0;
      store.subscribeKey('unrelated', () => {
        unrelatedHits += 1;
      });
      store.subscribeProjection(['computed:hop2'], () => {
        hop2Hits += 1;
      });

      // Mutate multiple inputs and verify DAG invariants AND all dependent output node values
      const nextA = randInt(21, 45);
      const nextB = randInt(11, 30);
      const nextFlag = !(trial % 2 === 0);
      store.set('a', nextA);
      store.set('b', nextB);
      store.set('flag', nextFlag);

      const snap = store.getSnapshot();
      const updatedOutputs = evalOutputs();
      const expectedHop1 = nextA * scale + nextB;
      const expectedHop2 = expectedHop1 + (nextFlag ? c0 * 10 : 0);
      const expectedBarWidth = Math.max(10, Math.min(200, expectedHop2));

      expect(snap.computed.hop1).toBe(expectedHop1);
      expect(snap.computed.hop2).toBe(expectedHop2);
      expect(snap.computed.barWidth).toBe(expectedBarWidth);
      // Verify every dependent output node actually reflects the updated state/computed values
      expect(updatedOutputs[`chart-${trial}.series`]).toEqual([[nextA, expectedHop1, expectedHop2]]);
      expect(updatedOutputs[`chart-${trial}.series`]).not.toEqual(initialOutputs[`chart-${trial}.series`]);
      const svgWidthKey = Object.keys(updatedOutputs).find((k) => k.endsWith('.widths'));
      if (svgWidthKey) {
        expect(updatedOutputs[svgWidthKey]).toContain(expectedBarWidth);
      }
      const kpiKey = Object.keys(updatedOutputs).find((k) => k.startsWith(`kpi-`) || k.startsWith(`stat-`));
      if (kpiKey) {
        expect(updatedOutputs[kpiKey]).toBe(expectedHop2);
      }
      expect(hop2Hits).toBeGreaterThanOrEqual(2);
      expect(unrelatedHits).toBe(0);
    }
  });

  it('A09, A12, A17: enforces exact trimmed non-empty Artifact IDs, strict Markdown entity/multiline/HTML checks, and common diagram limits without custom 500/1000 cap', () => {
    // A09: whitespace-padded static media_asset, empty dynamic media_asset, and whitespace-padded open_artifact MUST fail validation
    const paddedStatic = makeValidDoc({
      root: { id: 'm1', type: 'media_asset', sourceKind: 'artifact', artifactId: ' art-1 ', alt: 'img' },
    });
    expect(validateRichDocument(paddedStatic, { authorizedArtifactIds: new Set(['art-1']) }).valid).toBe(false);

    const emptyDynamic = makeValidDoc({
      state: { targetId: '' },
      root: { id: 'm2', type: 'media_asset', sourceKind: 'artifact', artifactId: { expr: '$state.targetId' }, alt: 'img' },
    });
    expect(validateRichDocument(emptyDynamic, { authorizedArtifactIds: new Set(['art-1']) }).valid).toBe(false);

    const paddedAction = makeValidDoc({
      state: { targetId: ' art-1 ' },
      root: {
        id: 'b1',
        type: 'button',
        label: 'Open',
        onClick: [{ type: 'open_artifact', artifactIdExpr: '$state.targetId' }],
      },
    });
    expect(validateRichDocument(paddedAction, { authorizedArtifactIds: new Set(['art-1']) }).valid).toBe(false);

    // A12: character-entity javascript: URI, multiline reference image, and raw HTML tags rejected; normal Markdown + code spans allowed
    const entityLink = makeValidDoc({
      root: { id: 'md1', type: 'markdown', content: '[click](&#106;avascript:alert(1))' },
    });
    expect(validateRichDocument(entityLink).valid).toBe(false);

    const multilineRefImg = makeValidDoc({
      root: { id: 'md2', type: 'markdown', content: '![pic][ext]\n\n[ext]:\n  https://evil.example/a.png' },
    });
    expect(validateRichDocument(multilineRefImg).valid).toBe(false);

    const rawDetails = makeValidDoc({
      root: { id: 'md3', type: 'markdown', content: '<details><summary>Hi</summary></details>' },
    });
    expect(validateRichDocument(rawDetails).valid).toBe(false);

    const normalMd = makeValidDoc({
      root: { id: 'md4', type: 'markdown', content: '# Heading\n\n`<div>ok in code</div>` and [docs](https://example.com) and x < y.' },
    });
    expect(validateRichDocument(normalMd).valid).toBe(true);

    // A17: node_edge_diagram is governed by common SVG/array limits (not custom 500/1000 cap)
    // 100 vertices with 0 edges = 300 SVG elements <= 1000 -> allowed
    const okDiagram = makeValidDoc({
      root: {
        id: 'diag-ok',
        type: 'node_edge_diagram',
        diagramLayout: 'manual',
        nodes: Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, label: `N${i}`, x: i * 10, y: 0 })),
        edges: [],
      },
    });
    expect(validateRichDocument(okDiagram).valid).toBe(true);
  });

  it('NEG-09 & ACP-01: enforces strict cross-chat/cross-user scope isolation, 2-layer binding invariant, and explicit ArtifactService save in Base ChatUI', async () => {
    const srv = await createTestServer({ sandboxMode: 'off', installDocRuntime: '0' });
    cleanups.push(srv.cleanup);

    const { client: alice, userId: aliceId } = await registerAndSeedAgy(srv, 'alice', 'user:alice@gmail.com');
    const { client: bob } = await registerAndSeedAgy(srv, 'bob', 'user:bob@gmail.com');

    const chat1 = (await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Chat 1' })).data.chat.id;
    const chat2 = (await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Chat 2' })).data.chat.id;
    const bobChat = (await bob.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Bob Chat' })).data.chat.id;

    // Verify Pure-JS capabilities work in Base ChatUI without bwrap
    const capRes = await alice.request<{ runtimeMode: string; requiresBwrap: boolean }>('GET', '/api/rich/capabilities');
    expect(capRes.status).toBe(200);
    expect(capRes.data.runtimeMode).toBe('pure_js');
    expect(capRes.data.requiresBwrap).toBe(false);

    // Create assistant message in chat1 to test 2-layer binding invariant
    const assistantMsg = srv.ctx.db.createMessage({
      id: 'msg-assist-1',
      chatId: chat1,
      userId: aliceId,
      role: 'assistant',
      contentText: 'Answer',
      status: 'streaming',
    });

    // 1. Create block with tentativeMessageId -> MUST remain tentative_sole_turn, confirmedMessageId=null, NOT in message.richBlockIds!
    const created = srv.ctx.richContentService.createBlock({
      userId: aliceId,
      chatId: chat1,
      document: makeValidDoc(),
      tentativeMessageId: assistantMsg.id,
      actorKind: 'ai',
    });
    expect(created.block.bindingState).toBe('tentative_sole_turn');
    expect(created.block.confirmedMessageId).toBeNull();
    expect(created.block.tentativeMessageId).toBe(assistantMsg.id);
    expect(created.referenceUrl).toBe(`agy-rich://${created.block.id}`);
    expect(srv.ctx.db.getMessage(aliceId, assistantMsg.id)!.richBlockIds).toEqual([]);

    // 2. Cross-chat and cross-user access to block MUST be rejected (NEG-09 / SEC-09)
    const crossChat = await alice.request('GET', `/api/chats/${chat2}/rich-blocks/${created.block.id}`);
    expect(crossChat.status).toBe(404);
    const crossUser = await bob.request('GET', `/api/chats/${bobChat}/rich-blocks/${created.block.id}`);
    expect(crossUser.status).toBe(404);
    const ownChat = await alice.request<{ block: { id: string } }>('GET', `/api/chats/${chat1}/rich-blocks/${created.block.id}`);
    expect(ownChat.status).toBe(200);
    expect(ownChat.data.block.id).toBe(created.block.id);

    // 3. Only explicit ACP tool_call_update confirmation promotes to confirmed_by_tool_call and updates messages.rich_block_ids_json
    const confirmed = srv.ctx.richContentService.confirmBlockBinding({
      userId: aliceId,
      chatId: chat1,
      blockId: created.block.id,
      messageId: assistantMsg.id,
      toolCallId: 'tc-rich-create-1',
    });
    expect(confirmed?.bindingState).toBe('confirmed_by_tool_call');
    expect(confirmed?.confirmedMessageId).toBe(assistantMsg.id);
    expect(srv.ctx.db.getMessage(aliceId, assistantMsg.id)!.richBlockIds).toEqual([created.block.id]);

    // 4. Abolished PATCH update endpoint returns 404; explicit save-as-artifact through ArtifactService remains supported
    const removedPatch = await alice.request('PATCH', `/api/chats/${chat1}/rich-blocks/${created.block.id}`, {
      patchState: { rate: 8 },
    });
    expect(removedPatch.status).toBe(404);

    const savedArt = await alice.request<{ artifact: { id: string; relPath: string; revision: number } }>(
      'POST',
      `/api/chats/${chat1}/rich-blocks/${created.block.id}/save-as-artifact`,
      { filename: 'simulation.json', format: 'json' }
    );
    expect(savedArt.status).toBe(201);
    expect(savedArt.data.artifact.relPath).toBe('simulation.json');
    expect(savedArt.data.artifact.revision).toBe(1);
  }, 15_000);

  it('PERF-05: persists rich answers without a dedicated per-user storage quota and cascades deletion with chat history', async () => {
    const srv = await createTestServer({ sandboxMode: 'off' });
    cleanups.push(srv.cleanup);

    const { client: alice, userId: aliceId } = await registerAndSeedAgy(srv, 'rich_lifecycle_alice', 'lifecycle-code');
    const chatId = (await alice.request<{ chat: { id: string } }>('POST', '/api/chats', { title: 'Rich Lifecycle Chat' })).data.chat.id;

    const makePaddedDoc = (tag: string) => ({
      ...makeValidDoc(),
      title: `Rich Answer ${tag}`,
      root: {
        id: 'root',
        type: 'card' as const,
        children: [
          {
            id: 't1',
            type: 'text' as const,
            content: `${tag}:${'A'.repeat(16_000)}`,
          },
        ],
      },
    });

    // Multiple rich answers persist freely like normal chat answers without quota rejection or revision tables
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const created = srv.ctx.richContentService.createBlock({
        userId: aliceId,
        chatId,
        document: makePaddedDoc(`a${i}`),
        actorKind: 'ai',
      });
      ids.push(created.block.id);
    }
    expect(srv.ctx.richContentService.listBlocksForChat(aliceId, chatId)).toHaveLength(5);

    // Deleting the chat removes its rich blocks alongside normal chat messages
    const delRes = await alice.request('DELETE', `/api/chats/${chatId}`);
    expect(delRes.status).toBe(200);
    for (const id of ids) {
      expect(srv.ctx.richContentService.getBlock(aliceId, chatId, id)).toBeNull();
    }
  });
});

it('rejects invalid literal and evaluated chart points, ambiguous sources and graph references', () => {
  const doc = (root: unknown, state?: Record<string, unknown>, sources?: unknown[]) => ({ schemaVersion: 1, root, state, sources });
  const chart = { id: 'chart', type: 'chart', chartType: 'bar', series: [{ key: 'price', label: 'Price', data: [1, null] }] };
  const invalidPoint = [{ y: '1' }];
  const dated = { ...chart, xAxis: { type: 'time' }, categories: ['2026-11-27'] };
  expect(validateRichDocument(doc(chart)).valid).toBe(true);
  expect(validateRichDocument(doc(dated)).valid).toBe(true);
  expect(validateRichDocument(doc({ ...dated, categories: ['invalid date'] })).valid).toBe(false);
  expect(validateRichDocument(doc({ ...dated, series: [{ ...chart.series[0], data: { expr: '$state.points' } }] },
    { points: [{ x: 'invalid date', y: 4 }] })).valid).toBe(false);
  expect(validateRichDocument(doc({ ...chart, series: [chart.series[0], chart.series[0]] })).valid).toBe(false);
  expect(validateRichDocument(doc({ ...chart, series: [{ ...chart.series[0], data: invalidPoint }] })).valid).toBe(false);
  expect(validateRichDocument(doc({ ...chart, series: [{ ...chart.series[0], data: { expr: '$state.points' } }] },
    { points: invalidPoint })).valid).toBe(false);
  expect(validateRichDocument(doc(chart, {}, [{ id: 'a', name: 'First' }, { id: 'a', name: 'Second' }])).valid).toBe(false);
  expect(validateRichDocument(doc({ ...chart, series: [{ ...chart.series[0], sourceId: 'missing' }] })).valid).toBe(false);
  const diagram = { id: 'd', type: 'node_edge_diagram', diagramLayout: 'dag_tb', nodes: [{ id: 'a', label: 'A' }], edges: [] };
  expect(validateRichDocument(doc(diagram)).valid).toBe(true);
  expect(validateRichDocument(doc({ ...diagram, edges: [{ from: 'a', to: 'unknown' }] })).valid).toBe(false);
  expect(validateRichDocument(doc({ ...diagram, nodes: [...diagram.nodes, ...diagram.nodes] })).valid).toBe(false);
});

it('restricts editable drafts to a save action', () => {
  const draft = { id: 'draft', type: 'editable_draft', bind: 'source', format: 'code', language: 'typescript' };
  const doc = (saveAction: unknown) => ({ schemaVersion: 1, state: { source: 'const a = 1;' }, root: { ...draft, saveAction } });
  expect(validateRichDocument(doc({ type: 'save_to_artifact', format: 'code', filenameExpr: "'a.ts'", contentExpr: '$state.source' })).valid).toBe(true);
  expect(validateRichDocument(doc({ type: 'submit_to_chat', textExpr: '$state.source' })).valid).toBe(false);
});
