import { expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { buildBuiltinUiRulesMarkdown } from '../src/rich/builtin-ui-rules.js';
import { createRichEvalBudget, evaluateRichExpr } from '../src/rich/rich-expr-evaluator.js';
import { RICH_CAPABILITIES_CONTRACT } from '../src/rich/rich-mcp-contract.js';
import { compileRichDynamicPlan, evaluateRichDynamicState, validateRichDocument } from '../src/rich/rich-validator.js';

const apply = (total: unknown, weights: unknown, budget?: number) => evaluateRichExpr(
  'allocateWhole($state.total, $state.weights)', { state: { total, weights }, computed: {} },
  createRichEvalBudget(budget),
);

it.each([
  [101, [2, 1, 1], [51, 25, 25]],
  [101, [2, 1, 2], [41, 20, 40]],
  [101, [1, 1, 1], [34, 34, 33]],
  [1, [0, 1, 1], [0, 1, 0]],
  [100, [0, 1, 0, 1], [0, 50, 0, 50]],
  [0, [1, 1, 0], [0, 0, 0]],
  [3, [29], [3]],
])('preserves %d whole units, input order and exact ties', (total, weights, expected) => {
  expect(apply(total, weights)).toEqual(expected);
  expect(expected.reduce((sum, units) => sum + units, 0)).toBe(total);
});

it('does not lose fractional priority when a safe-integer product or weight sum exceeds Number precision', () => {
  const m = Number.MAX_SAFE_INTEGER;
  expect(apply(m, [m, m])).toEqual([4_503_599_627_370_496, 4_503_599_627_370_495]);
  expect(apply(m, [m, m - 1, 1])).toEqual([4_503_599_627_370_496, 4_503_599_627_370_495, 0]);
  expect(apply(m, [0, m, 0])).toEqual([0, m, 0]);
});

it.each([
  [-1, [1]], [1.2, [1]], ['5', [1]], [Infinity, [1]], [Number.MAX_SAFE_INTEGER + 1, [1]],
  [0, []], [0, [0, 0]], [10, [1, -1]], [10, [NaN]], [10, ['2']], [10, [null]], [10, [1.2]],
  [10, [Number.MAX_SAFE_INTEGER + 1]], [10, { 0: 1 }], [10, Array(21).fill(1)],
] as [unknown, unknown][])('rejects %j and %j rather than coercing or misallocating', (total, weights) => {
  expect(apply(total, weights)).toBeNull();
});

it('bounds work, never mutates weights, and rejects extra arguments', () => {
  const weights = Object.freeze(Array(20).fill(1));
  expect(apply(19, weights)).toEqual([...Array(19).fill(1), 0]);
  expect(weights).toEqual(Array(20).fill(1));
  expect(() => apply(19, weights, 20)).toThrow(/evaluation exceeded/);
  expect(evaluateRichExpr('allocateWhole(101, [2,1], 0)', { state: {}, computed: {} })).toBeNull();
});

it('validates the built-in example and evaluates changes without creating an action', () => {
  const docs = buildBuiltinUiRulesMarkdown();
  const example = docs.indexOf('Offline allocation of whole units, preserving the total:');
  const start = docs.indexOf('<ui state=', example);
  const end = docs.indexOf('</ui>', start) + 5;
  expect(example).toBeGreaterThanOrEqual(0);
  const parsed = parseDeclarativeUiBlock(docs.slice(start, end));
  if (!parsed.ok) throw Error(parsed.error);
  const validation = validateRichDocument(parsed.document);
  expect(validation.valid, JSON.stringify(validation.issues)).toBe(true);
  const plan = compileRichDynamicPlan(parsed.document);
  expect(evaluateRichDynamicState(plan, { state: { ...parsed.document.state, first: 2 } })).toMatchObject({
    valid: true, computed: { shares: [51, 25, 25] },
  });
  expect(evaluateRichDynamicState(plan, { state: { ...parsed.document.state, first: 3 } })).toMatchObject({
    valid: true, computed: { shares: [61, 20, 20] },
  });
  expect(RICH_CAPABILITIES_CONTRACT.expressionContract.allocateWhole).toContain('sum equal to total');
});
