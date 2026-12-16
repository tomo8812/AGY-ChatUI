import { expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { isRichClockInput } from '../../shared/rich-schema.js';
import { buildBuiltinUiRulesMarkdown } from '../src/rich/builtin-ui-rules.js';
import { evaluateRichExpr } from '../src/rich/rich-expr-evaluator.js';
import { RICH_CAPABILITIES_CONTRACT, RICH_NODE_SPECS } from '../src/rich/rich-mcp-contract.js';
import { compileRichDynamicPlan, evaluateRichDynamicState, validateRichDocument } from '../src/rich/rich-validator.js';

const apply = (start: unknown, minutes: unknown) => evaluateRichExpr(
  'clockOffset($state.start, $state.minutes)', { state: { start, minutes }, computed: {} },
);

it.each([
  ['00:00', 0, '00:00'],
  ['00:01', -1, '00:00'],
  ['12:01', 29, '12:30'],
  ['23:59', 0, '23:59'],
  ['23:59', 1, '00:00 (+1d)'],
  ['23:40', 35, '00:15 (+1d)'],
  ['00:05', -12, '23:53 (-1d)'],
  ['10:00', 2880, '10:00 (+2d)'],
  ['00:00', -1440, '00:00 (-1d)'],
  ['23:59', 10080, '23:59 (+7d)'],
  ['00:00', -10080, '00:00 (-7d)'],
] as const)('shifts %s by %s minutes to %s without a date or local timezone', (start, minutes, expected) => {
  expect(apply(start, minutes)).toBe(expected);
});

it.each([
  ['', 10], ['24:00', 1], ['10:61', 1], ['7:02', 0], [' 07:02', 0], ['07:02\n', 0],
  ['07:02:30', 0], ['07:02+09:00', 0], ['０７:０２', 0], [null, 0], [700, 0], [[], 0],
  ['10:00', '30'], ['10:00', null], ['10:00', 30.5], ['10:00', 10081], ['10:00', -10081],
  ['10:00', NaN], ['10:00', Number.POSITIVE_INFINITY], ['10:00', {}],
] as [unknown, unknown][])('returns null rather than coercing %j or %j', (start, minutes) => {
  expect(apply(start, minutes)).toBeNull();
});

it('requires two arguments and rejects older unsupported call shapes', () => {
  const ctx = { state: {}, computed: {} };
  expect(evaluateRichExpr('clockOffset("10:00")', ctx)).toBeNull();
  expect(evaluateRichExpr('clockOffset("10:00", 30, 7)', ctx)).toBeNull();
  expect(isRichClockInput('')).toBe(true);
  expect(isRichClockInput('00:00')).toBe(true);
  expect(isRichClockInput('00:00\n')).toBe(false);
});

const source = (initial: string, controls = '') => [
  '<ui state={{start:' + initial + ', stages:[{id:"prep",label:"準備",offsetMinutes:0},{id:"finish",label:"焼き上がり",offsetMinutes:35}]}}',
  '    computed={{finish:"clockOffset($state.start, 35)"}}>',
  '  <ui:time_input bind="start" label="開始時刻" ' + controls + ' />',
  '  <ui:stack direction="row" repeat={{itemsExpr:"$state.stages",as:"stage",keyField:"id"}}>',
  '    <ui:text content={$item.label} />',
  '    <ui:text content={coalesce(clockOffset($state.start, $item.offsetMinutes), "未設定")} />',
  '  </ui:stack>',
  '</ui>',
].join('\n');

function example(initial: string, controls = '') {
  const parsed = parseDeclarativeUiBlock(source(initial, controls));
  if (!parsed.ok) throw Error(parsed.error);
  return parsed.document;
}

it('uses the existing parsed stack and repeat with only a clock input and a pure computed value', () => {
  const initial = example('"23:40"');
  const initialValidation = validateRichDocument(initial);
  expect(initialValidation.valid, JSON.stringify(initialValidation.issues)).toBe(true);
  const plan = compileRichDynamicPlan(initial);
  const shift = (start: unknown) => evaluateRichDynamicState(plan, { state: { ...initial.state, start } });
  expect(shift('23:40')).toMatchObject({ valid: true, computed: { finish: '00:15 (+1d)' } });
  expect(shift('09:00')).toMatchObject({ valid: true, computed: { finish: '09:35' } });
  expect(shift('')).toMatchObject({ valid: true, computed: { finish: null } });
  expect(shift('24:00')).toMatchObject({ valid: false });
  expect(shift(10)).toMatchObject({ valid: false });
});

it.each(['"24:00"', '"9:00"', '"09:00\\n"', 'true', '17', 'null', '["09:00"]'])(
  'rejects initial state %s for a clock binding', initial => {
    expect(validateRichDocument(example(initial)).issues).toContainEqual(expect.objectContaining({
      code: 'RICH_INVALID_SCHEMA', path: expect.stringMatching(/\.bind$/), severity: 'error',
    }));
  },
);

it('keeps onChange limited to the existing state-only actions', () => {
  const valid = example('"09:00"', 'onChange={[{type:"set_state", key:"start", valueExpr:"$state.start"}]}');
  const validCase = validateRichDocument(valid);
  expect(validCase.valid, JSON.stringify(validCase.issues)).toBe(true);
  const invalid = example('"09:00"', 'onChange={[{type:"submit_to_chat", textExpr:"$state.start"}]}');
  expect(validateRichDocument(invalid)).toMatchObject({ valid: false });
  expect(RICH_NODE_SPECS.time_input.props.onChange).toBe('StateAct[]?');
  expect(RICH_CAPABILITIES_CONTRACT.expressionContract.clockOffset).toContain('−10080..10080');
  expect(buildBuiltinUiRulesMarkdown()).toContain(source('"23:40"').split('\n')[3].trim());
});

it('validates the actual built-in planner example and computes both rendered stage labels and times', () => {
  const docs = buildBuiltinUiRulesMarkdown();
  const marker = 'Offline sequence whose step times move when the user changes the start:';
  const start = docs.indexOf('<ui state=', docs.indexOf(marker));
  const stop = docs.indexOf('</ui>', start) + 5;
  expect(start).toBeGreaterThan(0);
  const parsed = parseDeclarativeUiBlock(docs.slice(start, stop));
  if (!parsed.ok) throw Error(parsed.error);
  const result = validateRichDocument(parsed.document);
  expect(result.valid, JSON.stringify(result.issues)).toBe(true);
  const root = parsed.document.root;
  if (root.type !== 'stack') throw Error('Expected planner root stack');
  const repeat = root.children.find(node => node.type === 'stack' && !!node.repeat);
  if (repeat?.type !== 'stack' || !repeat.repeat) throw Error('Expected stage stack');
  const [label, time] = repeat.children;
  if (label?.type !== 'text' || time?.type !== 'text' ||
      typeof label.content !== 'object' || typeof time.content !== 'object') throw Error('Missing rendered expressions');
  const labelExpression = label.content.expr;
  const timeExpression = time.content.expr;
  const initial = parsed.document.state ?? {};
  const readRows = (clock: string) => {
    const context = { state: { ...initial, start: clock }, computed: {} };
    const items = evaluateRichExpr(repeat.repeat!.itemsExpr, context);
    if (!Array.isArray(items)) throw Error('Expected stage list');
    return items.map((item, index) => [
      evaluateRichExpr(labelExpression, { ...context, item, index }),
      evaluateRichExpr(timeExpression, { ...context, item, index }),
    ]);
  };
  expect(readRows('23:40')).toEqual([['Prepare', '23:40'], ['Finish', '00:15 (+1d)']]);
  expect(readRows('09:00')).toEqual([['Prepare', '09:00'], ['Finish', '09:35']]);
  expect(readRows('')).toEqual([['Prepare', 'Not set'], ['Finish', 'Not set']]);
});
