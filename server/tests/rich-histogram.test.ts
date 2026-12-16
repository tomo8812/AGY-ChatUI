import { expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { buildBuiltinUiRulesMarkdown } from '../src/rich/builtin-ui-rules.js';
import { createRichEvalBudget, evaluateRichExpr } from '../src/rich/rich-expr-evaluator.js';
import { RICH_CAPABILITIES_CONTRACT } from '../src/rich/rich-mcp-contract.js';
import { compileRichDynamicPlan, evaluateRichDynamicState, validateRichDocument } from '../src/rich/rich-validator.js';

type Dataset = unknown;
const apply = (values: Dataset, bins: unknown, range?: readonly [unknown, unknown], maxSteps?: number) =>
  evaluateRichExpr(
    range ? 'histogram($state.values, $state.bins, $state.low, $state.high)' : 'histogram($state.values, $state.bins)',
    { state: { values, bins, low: range?.[0], high: range?.[1] }, computed: {} },
    createRichEvalBudget(maxSteps),
  );

it('counts zero, treats null as missing, excludes values outside the range, and includes its last edge', () => {
  const samples = [null, -1, 0, 1, 2, 3, 4, 5, 6, 7];
  expect(apply(samples, 2, [0, 6])).toEqual({ status: 'ok', included: 7, outside: 2, missing: 1, rows: [
    { x: '[0, 3)', y: 3, low: 0, high: 3, upperInclusive: false },
    { x: '[3, 6]', y: 4, low: 3, high: 6, upperInclusive: true },
  ] });
  expect(apply(samples, 3, [0, 6])).toMatchObject({ included: 7, outside: 2, missing: 1, rows: [
    { x: '[0, 2)', y: 2 }, { x: '[2, 4)', y: 2 }, { x: '[4, 6]', y: 3 },
  ] });
});

it('distinguishes empty, missing-only, outside-only and equal samples without fabricated bins', () => {
  expect(apply([], 2)).toEqual({ status: 'empty', rows: [], included: 0, outside: 0, missing: 0 });
  expect(apply([null, null], 2)).toEqual({ status: 'all_missing', rows: [], included: 0, outside: 0, missing: 2 });
  expect(apply([null, -1, 3], 2, [0, 2])).toEqual({ status: 'all_outside', rows: [], included: 0, outside: 2, missing: 1 });
  expect(apply([-0, 0, null], 20)).toEqual({ status: 'single', rows: [
    { x: '[0, 0]', y: 2, low: 0, high: 0, upperInclusive: true },
  ], included: 2, outside: 0, missing: 1 });
  expect(apply([2, 2], 2, [0, 2])).toMatchObject({ rows: [{ y: 0 }, { y: 2 }] });
});

it('uses its actual edges, handles a finite span that overflows a subtraction, and rejects unrepresentable edges', () => {
  const min = -Number.MAX_VALUE;
  const max = Number.MAX_VALUE;
  expect(apply([min, 0, max], 2)).toMatchObject({ status: 'ok', rows: [
    { low: min, high: 0, y: 1 }, { low: 0, high: max, y: 2 },
  ] });
  expect(apply([0, Number.MIN_VALUE], 2)).toMatchObject({
    status: 'unrepresentable_range', rows: [], included: 2,
  });
  expect(apply([1, 1 + Number.EPSILON], 4)).toMatchObject({
    status: 'unrepresentable_range', rows: [], included: 2,
  });
  // A decimal observation is classified against the reported edge, not
  // a second arithmetic bin estimate that might round the other way.
  expect(apply([0.1, 0.2, 0.3, 0.4], 2, [0.1, 0.4])).toMatchObject({
    rows: [{ high: 0.25, y: 2 }, { low: 0.25, y: 2 }],
  });
});

it.each([
  [['0'], 2], [[true], 2], [[Number.POSITIVE_INFINITY], 2], [[NaN], 2], [[{}], 2], [[undefined], 2],
  [[0], '2'], [[0], 1], [[0], 21], [[0], 2.5], [[0], NaN],
] as [unknown[], unknown][])('rejects invalid values %j or bins %j', (data, bins) => {
  expect(apply(data, bins)).toBeNull();
});

it('bounds sample count and evaluation cost, and does not coerce or infer malformed range arguments', () => {
  const samples = Array.from({ length: 200 }, (_, i) => i);
  const result = apply(samples, 20, [0, 200]) as { rows: { y: number }[] };
  expect(result.rows).toHaveLength(20);
  expect(result.rows.reduce((sum, row) => sum + row.y, 0)).toBe(200);
  expect(apply([...samples, null], 2)).toBeNull();
  expect(apply(samples, 2, [2, 2])).toBeNull();
  expect(apply(samples, 2, [0, Infinity])).toBeNull();
  expect(apply(samples, 2, ['0', 199])).toBeNull();
  expect(() => apply(samples, 20, undefined, 25)).toThrow(/evaluation exceeded/);
  expect(evaluateRichExpr('histogram([1,2], 2, 0)', { state: {}, computed: {} })).toBeNull();
});

it('validates the actual built-in example and recomputes the same category rows for its chart and table', () => {
  const docs = buildBuiltinUiRulesMarkdown();
  const example = docs.indexOf('Offline distribution with adjustable bins and a table of the same counts:');
  const start = docs.indexOf('<ui state=', example);
  const end = docs.indexOf('</ui>', start) + 5;
  expect(example).toBeGreaterThanOrEqual(0);
  const parsed = parseDeclarativeUiBlock(docs.slice(start, end));
  if (!parsed.ok) throw Error(parsed.error);
  const validation = validateRichDocument(parsed.document);
  expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  const plan = compileRichDynamicPlan(parsed.document);
  expect(evaluateRichDynamicState(plan, { state: { ...parsed.document.state, bins: 4 } })).toMatchObject({
    valid: true, computed: { hist: { rows: [{ y: 3 }, { y: 0 }, { y: 1 }, { y: 1 }] } },
  });
  expect(evaluateRichDynamicState(plan, { state: { ...parsed.document.state, bins: 2 } })).toMatchObject({
    valid: true, computed: { hist: { rows: [{ y: 3 }, { y: 2 }] } },
  });
  expect(RICH_CAPABILITIES_CONTRACT.expressionContract.histogram).toContain('up to 200');
});
