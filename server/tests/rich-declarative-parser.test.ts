import { describe, expect, it } from 'vitest';
import {
  DECLARATIVE_UI_NODE_TYPES,
  parseDeclarativeUiBlock,
  splitMarkdownWithDeclarativeUi,
} from '../../shared/rich-declarative-parser.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';
import { RICH_ALL_NODE_TYPES } from '../src/rich/rich-mcp-contract.js';

describe('Declarative Interactive UI Parser & Streaming Splitter', () => {
  it('supports all 61 canonical RichNode types', () => {
    expect(DECLARATIVE_UI_NODE_TYPES.size).toBe(61);
    for (const type of RICH_ALL_NODE_TYPES) {
      expect(DECLARATIVE_UI_NODE_TYPES.has(type), `Missing node type ${type}`).toBe(true);
    }
  });

  it('validates scoped and literal countdowns and plain-text flashcards', () => {
    const valid = [
      '<ui:timer durationSeconds={150} label="抽出時間" />',
      '<ui state={{preset:900}}><ui:timer durationSeconds={$state.preset} /></ui>',
      '<ui:flashcard front="猫" back="Cat" hint="ペット" />',
      '<ui state={{word:"cat"}}><ui:flashcard front="猫" back={$state.word} /></ui>',
    ];
    const invalid = [
      '<ui:timer />',
      '<ui:timer durationSeconds={0} />',
      '<ui:timer durationSeconds={86401} />',
      '<ui:timer durationSeconds={30.5} />',
      '<ui:timer durationSeconds="30" />',
      '<ui state={{preset:0}}><ui:timer durationSeconds={$state.preset} /></ui>',
      '<ui:flashcard front="猫" />',
      '<ui:flashcard front="猫" back={2} />',
      '<ui:flashcard front="   " back="Cat" />',
    ];
    for (const raw of valid) {
      const parsed = parseDeclarativeUiBlock(raw);
      expect(parsed.ok, raw).toBe(true);
      if (parsed.ok) {
        const validated = validateRichDocument(parsed.document);
        expect(validated.valid, JSON.stringify(validated.issues)).toBe(true);
      }
    }
    for (const raw of invalid) {
      const parsed = parseDeclarativeUiBlock(raw);
      if (parsed.ok) expect(validateRichDocument(parsed.document).valid, raw).toBe(false);
    }
  });

  it('parses standalone component without <ui> wrapper and passes validateRichDocument', () => {
    const raw = `<ui:kpi_card label="Monthly Revenue" value="$124,000" delta="+14.2%" deltaTone="positive" />`;
    const parsed = parseDeclarativeUiBlock(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.schemaVersion).toBe(1);
    expect(parsed.document.root.type).toBe('kpi_card');
    const validation = validateRichDocument(parsed.document);
    expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  });

  it('parses scoped <ui> with state, computed, sliders, expressions, and chart cleanly', () => {
    const raw = `
<ui
  title="Loan Simulator"
  state={{ principal: 300000, rate: 4.5 }}
  computed={{ monthly: "round(($state.principal * ($state.rate / 1200)) / (1 - pow(1 + $state.rate / 1200, -360)), 0)" }}
>
  <ui:slider bind="rate" label="Annual Rate" min={1} max={10} step={0.1} unit="%" />
  <ui:kpi_card label="Monthly Payment" value={formatCurrency($computed.monthly, "USD")} />
  <ui:chart
    chartType="bar"
    categories={["Year 1", "Year 5"]}
    series={[{ key: "pay", label: "Payment", data: [100, 200] }]}
  />
</ui>`;
    const parsed = parseDeclarativeUiBlock(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.title).toBe('Loan Simulator');
    expect(parsed.document.root.type).toBe('stack');
    const validation = validateRichDocument(parsed.document);
    expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  });

  it('accepts explicit literal and scoped chart summaries as text, without coercing other types', () => {
    const chart = '<ui:chart chartType="bar" series={[{key:"a",label:"A",data:[1]}]} ';
    for (const value of ['summary="A leads" />', 'summary={$state.note} /></ui>']) {
      const raw = value.endsWith('</ui>') ? '<ui state={{note:"Current summary"}}>' + chart + value : chart + value;
      const parsed = parseDeclarativeUiBlock(raw);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(validateRichDocument(parsed.document).valid).toBe(true);
    }
    const parsed = parseDeclarativeUiBlock(chart + 'summary={42} />');
    if (parsed.ok) expect(validateRichDocument(parsed.document).valid).toBe(false);
  });

  it('parses named slots for card, tabs, popover/tooltip, and media_asset inline_svg', () => {
    const raw = `
<ui state={{ activeTab: "a", count: 1 }}>
  <ui:card title="Summary">
    <ui:slot name="headerAction">
      <ui:button label="Increment" onClick={{ type: "increment_state", key: "count", deltaExpr: "1" }} />
    </ui:slot>
    <ui:tabs bind="activeTab">
      <ui:tab id="a" label="Overview">
        <ui:text>Overview body</ui:text>
      </ui:tab>
      <ui:tab id="b" label="Details" badge={formatNumber($state.count)}>
        <ui:tooltip content="Helpful tip">
          <ui:badge label="Info" tone="info" />
        </ui:tooltip>
      </ui:tab>
    </ui:tabs>
    <ui:slot name="footer">
      <ui:caption>Footer caption</ui:caption>
    </ui:slot>
  </ui:card>
  <ui:media_asset sourceKind="inline_svg" alt="Simple box">
    <ui:svg_scene viewBox="0 0 100 60" elements={[{ tag: "rect", attrs: { x: 10, y: 10, width: 80, height: 40, fill: "var(--rich-series1)" } }]} />
  </ui:media_asset>
</ui>`;
    const parsed = parseDeclarativeUiBlock(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const validation = validateRichDocument(parsed.document);
    expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  });

  it('preserves angle brackets, arrows, and generics inside raw-text leaf components', () => {
    const raw = `
<ui:stack direction="col">
  <ui:heading level={2}>Architecture</ui:heading>
  <ui:mermaid>
graph LR
  A[Client] --> B[Server]
  </ui:mermaid>
  <ui:code_block language="ts">const list: Array<number> = [1, 2];</ui:code_block>
  <ui:math_block displayMode>x < y \\implies y > x</ui:math_block>
</ui:stack>`;
    const parsed = parseDeclarativeUiBlock(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const validation = validateRichDocument(parsed.document);
    expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  });

  it('interleaves Markdown and UI while ignoring code fences, inline code, and display math', () => {
    const md = [
      'Here is a summary:',
      '',
      '<ui:kpi_card label="Users" value="1,200" />',
      '',
      'Example syntax in a code block must NOT be executed:',
      '```html',
      '<ui:kpi_card label="Fake" value="0" />',
      '```',
      '',
      'Inline code `<ui:badge label="Not UI" />` and math $$a <ui:text>b</ui:text>$$ must stay literal.',
      '',
      '<ui:badge label="Real Badge" tone="success" />',
    ].join('\n');

    const segments = splitMarkdownWithDeclarativeUi(md);
    const uiSegments = segments.filter((s) => s.kind === 'ui');
    expect(uiSegments).toHaveLength(2);
    expect(uiSegments[0].document.root.type).toBe('kpi_card');
    expect(uiSegments[1].document.root.type).toBe('badge');

    const mdText = segments.filter((s) => s.kind === 'markdown').map((s) => s.text).join('\n');
    expect(mdText).toContain('<ui:kpi_card label="Fake" value="0" />');
    expect(mdText).toContain('`<ui:badge label="Not UI" />`');
  });

  it('keeps partial streaming tag prefixes private without hiding literal examples', () => {
    for (const fragment of ['<', '<u', '<ui', '<ui:', '<ui:chart', '<ui:chart categories={["東京"']) {
      const parts = splitMarkdownWithDeclarativeUi('説明です。\n\n' + fragment, { isStreaming: true });
      expect(parts).toMatchObject([{ kind: 'markdown', text: '説明です。\n\n' }, { kind: 'ui_pending' }]);
    }
    const multilineSource = '<ui:chart chartType="bar" series={[\n\n{ key: "secret", data: [1';
    expect(splitMarkdownWithDeclarativeUi(multilineSource, { isStreaming: true }))
      .toMatchObject([{ kind: 'ui_pending', raw: multilineSource }]);
    expect(splitMarkdownWithDeclarativeUi(multilineSource, { isStreaming: false }))
      .toMatchObject([{ kind: 'ui_invalid', raw: multilineSource }]);
    expect(splitMarkdownWithDeclarativeUi('3 <', { isStreaming: true })).toEqual([{ kind: 'markdown', text: '3 <' }]);
    expect(splitMarkdownWithDeclarativeUi('`<u`', { isStreaming: true }).every(part => part.kind === 'markdown')).toBe(true);
    expect(splitMarkdownWithDeclarativeUi('<u', { isStreaming: false })).toEqual([{ kind: 'markdown', text: '<u' }]);
    for (const stopped of ['<ui', '<ui:']) {
      expect(splitMarkdownWithDeclarativeUi(stopped)).toMatchObject([{ kind: 'ui_invalid', raw: stopped }]);
    }

  });

  it('groups complete chart snapshots only by explicit same-answer identity and chart type', () => {
    const bar = '<ui:chart chartType="bar" streamKey="sales" categories={["A"]} series={[{ key: "s", data: [1] }]} />';
    const next = bar.replace('["A"]', '["A", "B"]').replace('[1]', '[1, 2]');
    const other = bar.replace('streamKey="sales" ', '');
    const wrongType = next.replace('chartType="bar"', 'chartType="pie"');
    const openNext = bar.slice(0, -3);
    const pending = splitMarkdownWithDeclarativeUi(bar + '\n' + openNext, { isStreaming: true });
    expect(pending.filter(seg => seg.kind === 'ui')).toMatchObject([{ key: 'stream-chart-sales', chartRevisions: [{ root: { categories: ['A'] } }] }]);
    expect(pending.at(-1)?.kind).toBe('ui_pending');
    for (const isStreaming of [true, false]) {
      const parts = splitMarkdownWithDeclarativeUi([bar, '本文はそのまま。', next, other, wrongType].join('\n'), { isStreaming });
      const charts = parts.filter(seg => seg.kind === 'ui');
      expect(charts).toHaveLength(2);
      expect(charts[0].chartRevisions).toHaveLength(2);
      expect(charts[0].chartRevisions?.[1].root).toMatchObject({ categories: ['A', 'B'] });
      expect(charts[0].chartRevisions?.[1].root).not.toHaveProperty('streamKey');
      expect(charts[1].chartRevisions).toBeUndefined();
      expect(parts.filter(seg => seg.kind === 'ui_invalid')).toHaveLength(1);
      expect(parts.some(seg => seg.kind === 'markdown' && seg.text.includes('本文はそのまま。'))).toBe(true);
    }
  });

  it('groups successive complete line snapshots with stable independent series and validates each revision', () => {
    const first = '<ui:chart chartType="line" streamKey="support" title="日次CSAT" categories={["月", "火"]} ' +
      'series={[{key:"ja",label:"日本語",data:[73,81]},{key:"en",label:"英語",data:[79,null]}]} />';
    const update = first.replace('"火"]', '"火", "水"]').replace('[73,81]', '[73,81,90]').replace('[79,null]', '[79,null,92]');
    const invalid = update.replace('[73,81,90]', '[73,"untrusted",90]');
    const partial = update.slice(0, -5);
    const foreignType = update.replace('chartType="line"', 'chartType="bar"');
    const unkeyed = update.replace('streamKey="support" ', '');
    const pending = splitMarkdownWithDeclarativeUi([first, partial].join('\n'), { isStreaming: true });
    expect(pending.filter(seg => seg.kind === 'ui')).toMatchObject([
      { key: 'stream-chart-support', chartRevisions: [{ root: { chartType: 'line', categories: ['月', '火'] } }] },
    ]);
    expect(pending.at(-1)?.kind).toBe('ui_pending');

    for (const isStreaming of [true, false]) {
      const parts = splitMarkdownWithDeclarativeUi([first, '経過はこの位置で更新します。', update, invalid, foreignType, unkeyed].join('\n'), { isStreaming });
      const [firstChart, independent] = parts.filter(seg => seg.kind === 'ui');
      expect(firstChart.key).toBe('stream-chart-support');
      expect(firstChart.chartRevisions?.map(doc => validateRichDocument(doc).valid)).toEqual([true, true, false]);
      const latestValid = firstChart.chartRevisions?.filter(doc => validateRichDocument(doc).valid).at(-1);
      expect(latestValid?.root).toMatchObject({ chartType: 'line', categories: ['月', '火', '水'],
        series: [{ key: 'ja', data: [73, 81, 90] }, { key: 'en', data: [79, null, 92] }] });
      expect(latestValid?.root).not.toHaveProperty('streamKey');
      expect(parts.filter(seg => seg.kind === 'ui_invalid')).toMatchObject([{ error: 'Chart type changed in a snapshot' }]);
      expect(parts.some(seg => seg.kind === 'markdown' && seg.text.includes('経過はこの位置で更新します。'))).toBe(true);
      expect(independent.chartRevisions).toBeUndefined();
      const separateTurn = splitMarkdownWithDeclarativeUi(foreignType, { isStreaming });
      expect(separateTurn).toMatchObject([{ kind: 'ui', chartRevisions: [{ root: { chartType: 'bar' } }] }]);
    }
  });

  it('requires a standalone supported chart and an exact bounded token for a revision key', () => {
    const base = '<ui:chart chartType="line" streamKey="daily-satisfaction" series={[{key:"a",data:[1]}]} />';
    expect(parseDeclarativeUiBlock(base)).toMatchObject({ ok: true, chartStreamKey: 'daily-satisfaction' });
    for (const raw of [
      base.replace('"daily-satisfaction"', '"daily satisfaction"'),
      base.replace('"daily-satisfaction"', '"daily-satisfaction\n"'),
      base.replace('"daily-satisfaction"', '"' + 'a'.repeat(65) + '"'),
      base.replace('"daily-satisfaction"', '{["daily-satisfaction"]}'),
      base.replace('chartType="line"', 'chartType={["line"]}'),
      base.replace('chartType="line"', 'chartType="area"'),
      base.replace('/>', '><ui:text>child</ui:text></ui:chart>'),
      '<ui:badge streamKey="daily-satisfaction" label="not a chart" />',
    ]) expect(parseDeclarativeUiBlock(raw), raw).toMatchObject({ ok: false });
    const scoped = parseDeclarativeUiBlock('<ui>' + base + '</ui>');
    if (scoped.ok) expect(scoped.chartStreamKey).toBeUndefined();
  });

  it('holds only incomplete trailing UI tag as ui_pending while streaming and degrades to ui_invalid at EOF', () => {
    const partial = [
      'Intro text.',
      '<ui:badge label="Done" tone="success" />',
      'More text.',
      '<ui state={{ x: 1 }}><ui:slider bind="x" min={0} max={10',
    ].join('\n');

    const streamingSegs = splitMarkdownWithDeclarativeUi(partial, { isStreaming: true });
    expect(streamingSegs.filter((s) => s.kind === 'ui')).toHaveLength(1);
    expect(streamingSegs.filter((s) => s.kind === 'ui_pending')).toHaveLength(1);
    expect(streamingSegs.filter((s) => s.kind === 'ui_invalid')).toHaveLength(0);

    const finalSegs = splitMarkdownWithDeclarativeUi(partial, { isStreaming: false });
    expect(finalSegs.filter((s) => s.kind === 'ui')).toHaveLength(1);
    expect(finalSegs.filter((s) => s.kind === 'ui_invalid')).toHaveLength(1);
  });

  it('keeps closed children under their unfinished stream scope until its actual closing tag', () => {
    const first = '<ui:badge label="Earlier sibling" />';
    const scope = '<ui state={{ amount: 1 }}>';
    const body = '\n  <ui:slider bind="amount" min={0} max={10} />\n  <ui:text content="Amount" />\n';
    const close = '</ui>';

    for (let i = 0; i < body.length + close.length; i++) {
      const raw = scope + (body + close).slice(0, i);
      const segments = splitMarkdownWithDeclarativeUi(first + '\n' + raw, { isStreaming: true });
      expect(segments.filter((segment) => segment.kind === 'ui').map((segment) => segment.raw)).toEqual([first]);
      expect(segments.filter((segment) => segment.kind === 'ui_invalid'), raw).toHaveLength(0);
      expect(segments.find((segment) => segment.kind === 'ui_pending')).toMatchObject({ raw });
    }

    const segments = splitMarkdownWithDeclarativeUi(first + '\n' + scope + body + close + '\nAfter', { isStreaming: true });
    const ui = segments.filter((segment) => segment.kind === 'ui');
    expect(ui).toHaveLength(2);
    expect(ui[0].key).toBe(splitMarkdownWithDeclarativeUi(first).find((segment) => segment.kind === 'ui')?.key);
    expect(ui[1].document.state).toEqual({ amount: 1 });
    expect(validateRichDocument(ui[1].document).valid).toBe(true);

    const eof = splitMarkdownWithDeclarativeUi(first + '\n' + scope + body, { isStreaming: false });
    expect(eof.filter((segment) => segment.kind === 'ui')).toHaveLength(1);
    expect(eof.find((segment) => segment.kind === 'ui_invalid')).toMatchObject({ raw: scope + body });
  });

  it('recovers prose and independent siblings from a broken scope without promoting its owned child', () => {
    const opening = '<ui state={{ amount: 1 }}>\n  <ui:slider bind="amount" min={0} max={10} />\n';
    const badge = '<ui:badge label="Recovered" />';
    const explicitScope = '<ui><ui:badge label="Recovered" /></ui>';
    for (const [separator, sibling] of [
      ['\nLater prose.\n', badge],
      ['', explicitScope],
      ['</ui:wrong>\n', badge],
    ]) {
      for (const isStreaming of [true, false]) {
        const segments = splitMarkdownWithDeclarativeUi(opening + separator + sibling + '\nOutro', { isStreaming });
        expect(segments.filter((segment) => segment.kind === 'ui').map((segment) => segment.raw)).toEqual([sibling]);
        expect(segments.filter((segment) => segment.kind === 'ui_invalid')).toHaveLength(1);
        expect(segments.filter((segment) => segment.kind === 'ui_pending')).toHaveLength(0);
        if (separator.includes('Later prose.')) {
          expect(segments.some((segment) => segment.kind === 'markdown' && segment.text.includes('Later prose.'))).toBe(true);
        }
      }
    }
  });

  it.each([
    '<ui:text>Forgot closing text tag.',
    '<ui:card title="Forgot closing quote',
  ])('recovers a paragraph and complete independent scope after malformed nested syntax: %s', (malformed) => {
    const opening = '<ui>\n' + malformed + '\n\n';
    const sibling = '<ui><ui:badge label="Visible"/></ui>';
    const complete = opening + 'Normal conclusion.\n' + sibling;
    const streaming = splitMarkdownWithDeclarativeUi(complete, { isStreaming: true });
    expect(streaming).toMatchObject([{ kind: 'ui_pending', raw: complete }]);
    const final = splitMarkdownWithDeclarativeUi(complete, { isStreaming: false });
    expect(final).toMatchObject([
      { kind: 'ui_invalid', raw: opening },
      { kind: 'markdown', text: 'Normal conclusion.\n' },
      { kind: 'ui', raw: sibling },
    ]);
  });

  it('never recovers independent UI or prose from inside a normally delimited raw code body', () => {
    const code = 'First code line.\n\nNormal-looking conclusion.\n<ui><ui:badge label="Literal"/></ui>';
    const open = '<ui>\n<ui:code_block>\n';
    expect(splitMarkdownWithDeclarativeUi(open + code, { isStreaming: true })).toMatchObject([
      { kind: 'ui_pending' },
    ]);
    for (const isStreaming of [true, false]) {
      const whole = open + code + '\n</ui:code_block>\n</ui>';
      expect(splitMarkdownWithDeclarativeUi(whole, { isStreaming })).toMatchObject([
        { kind: 'ui', document: { root: { type: 'code_block', code } } },
      ]);
    }
  });

  it('resumes Markdown fence detection after a broken scope', () => {
    const broken = '<ui state={{ amount: 1 }}>\n  <ui:slider bind="amount" min={0} max={10} />\n';
    const fence = '  ```text\n<ui:button label="Literal" />\n  ```\n';
    const recovered = '<ui:badge label="Recovered" />';
    for (const isStreaming of [true, false]) {
      const segments = splitMarkdownWithDeclarativeUi(broken + fence + recovered, { isStreaming });
      expect(segments.filter((segment) => segment.kind === 'ui').map((segment) => segment.raw)).toEqual([recovered]);
      expect(segments.find((segment) => segment.kind === 'markdown')).toMatchObject({ text: fence });
    }
  });

  it('degrades malformed or unsupported UI blocks locally without breaking surrounding Markdown', () => {
    const md = [
      'Before.',
      '<ui:nonexistent_widget foo="bar" />',
      'Middle.',
      '<ui:badge label="Valid" tone="info" />',
      'After.',
    ].join('\n');

    const segs = splitMarkdownWithDeclarativeUi(md);
    expect(segs.filter((s) => s.kind === 'ui_invalid')).toHaveLength(1);
    expect(segs.filter((s) => s.kind === 'ui')).toHaveLength(1);
    const mdJoined = segs.filter((s) => s.kind === 'markdown').map((s) => s.text).join('');
    expect(mdJoined).toContain('Before.');
    expect(mdJoined).toContain('Middle.');
    expect(mdJoined).toContain('After.');
  });

  it('rejects prototype pollution attributes and raw HTML in markdown node', () => {
    const protoAttempt = parseDeclarativeUiBlock('<ui:text __proto__={{ polluted: true }}>hi</ui:text>');
    expect(protoAttempt.ok).toBe(false);

    const htmlInMd = parseDeclarativeUiBlock('<ui:markdown><script>alert(1)</script></ui:markdown>');
    expect(htmlInMd.ok).toBe(true);
    if (htmlInMd.ok) {
      const validation = validateRichDocument(htmlInMd.document);
      expect(validation.valid).toBe(false);
    }

    // Slash-separated raw HTML tag attributes (PR Lens finding) must be rejected while safe autolinks remain allowed
    for (const payload of [
      '<svg/onload=alert(1)>',
      '<img/src=x/onerror=alert(1)>',
      '<a/href="javascript:alert(1)">click</a>',
    ]) {
      const parsed = parseDeclarativeUiBlock(`<ui:markdown>${payload}</ui:markdown>`);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(validateRichDocument(parsed.document).valid).toBe(false);
      }
    }

    const safeAutolink = parseDeclarativeUiBlock('<ui:markdown>See <https://example.com> for details.</ui:markdown>');
    expect(safeAutolink.ok).toBe(true);
    if (safeAutolink.ok) {
      expect(validateRichDocument(safeAutolink.document).valid).toBe(true);
    }
  });

  it('does not execute UI tags inside indented code blocks, quoted fences, list fences, or multi-backtick inline code', () => {
    const md = [
      'Real UI before:',
      '<ui:badge label="RealFirst" tone="success" />',
      '',
      '    <ui:badge label="IndentedSpaces" />',
      '',
      '\t<ui:badge label="IndentedTab" />',
      '',
      '> Quoted fence example:',
      '> ```html',
      '> <ui:badge label="QuotedFence" />',
      '> ```',
      '',
      '- List item with fence:',
      '  ```xml',
      '  <ui:badge label="ListFence" />',
      '  ```',
      '',
      'Multi-backtick inline code: `` `<ui:badge label="InlineDouble" />` ``.',
      '',
      '<ui:badge label="RealLast" tone="info" />',
    ].join('\n');

    const segs = splitMarkdownWithDeclarativeUi(md);
    const uiSegs = segs.filter((s) => s.kind === 'ui');
    expect(uiSegs).toHaveLength(2);
    expect((uiSegs[0].document.root as { label?: string }).label).toBe('RealFirst');
    expect((uiSegs[1].document.root as { label?: string }).label).toBe('RealLast');

    const mdText = segs.filter((s) => s.kind === 'markdown').map((s) => s.text).join('\n');
    expect(mdText).toContain('IndentedSpaces');
    expect(mdText).toContain('IndentedTab');
    expect(mdText).toContain('QuotedFence');
    expect(mdText).toContain('ListFence');
    expect(mdText).toContain('InlineDouble');
  });

  it('does not let an unclosed or malformed UI declaration hide subsequent valid prose and UI (streaming and EOF)', () => {
    const md = [
      'Intro.',
      '<ui state={{ x: 1 }}>',
      'Subsequent normal paragraph.',
      '<ui:badge label="Recovered" tone="success" />',
      'Outro.',
    ].join('\n');

    for (const isStreaming of [true, false]) {
      const segs = splitMarkdownWithDeclarativeUi(md, { isStreaming });
      expect(segs.filter((s) => s.kind === 'ui_invalid')).toHaveLength(1);
      const uiSegs = segs.filter((s) => s.kind === 'ui');
      expect(uiSegs).toHaveLength(1);
      expect((uiSegs[0].document.root as { label?: string }).label).toBe('Recovered');
      const mdText = segs.filter((s) => s.kind === 'markdown').map((s) => s.text).join('');
      expect(mdText).toContain('Intro.');
      expect(mdText).toContain('Subsequent normal paragraph.');
      expect(mdText).toContain('Outro.');
    }
  });

  it('does not close a fenced code block on fence markers indented 4+ columns relative to its container', () => {
    const md = [
      '```markdown',
      'Example:',
      '    ```',
      '<ui:kpi_card label="InsideTopFence" value="1" />',
      '```',
      '',
      '> ```',
      '>     ```',
      '> <ui:kpi_card label="InsideQuoteFence" value="2" />',
      '> ```',
      '',
      '- ```',
      '      ```',
      '  <ui:kpi_card label="InsideListFence" value="3" />',
      '  ```',
      '',
      '<ui:kpi_card label="OutsideReal" value="4" />',
    ].join('\n');

    const segs = splitMarkdownWithDeclarativeUi(md);
    const uiSegs = segs.filter((s) => s.kind === 'ui');
    expect(uiSegs).toHaveLength(1);
    expect((uiSegs[0].document.root as { label?: string }).label).toBe('OutsideReal');

    const mdText = segs.filter((s) => s.kind === 'markdown').map((s) => s.text).join('');
    expect(mdText).toContain('InsideTopFence');
    expect(mdText).toContain('InsideQuoteFence');
    expect(mdText).toContain('InsideListFence');
  });

  it('keeps Markdown backslash-escaped UI tags as literal text while parsing unescaped double-backslash tags', () => {
    const md = [
      'Literal escaped: \\<ui:kpi_card label="Escaped" value="1" />',
      'Triple backslash escaped: \\\\\\<ui:kpi_card label="TripleEscaped" value="2" />',
      'Double backslash unescaped: \\\\<ui:kpi_card label="Unescaped" value="3" />',
    ].join('\n\n');

    const segs = splitMarkdownWithDeclarativeUi(md);
    const uiSegs = segs.filter((s) => s.kind === 'ui');
    expect(uiSegs).toHaveLength(1);
    expect((uiSegs[0].document.root as { label?: string }).label).toBe('Unescaped');

    const mdText = segs.filter((s) => s.kind === 'markdown').map((s) => s.text).join('');
    expect(mdText).toContain('\\<ui:kpi_card label="Escaped" value="1" />');
    expect(mdText).toContain('\\\\\\<ui:kpi_card label="TripleEscaped" value="2" />');
  });
});
