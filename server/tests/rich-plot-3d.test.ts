import { describe, expect, it } from 'vitest';
import { parseDeclarativeUiBlock, splitMarkdownWithDeclarativeUi } from '../../shared/rich-declarative-parser.js';
import type { RichDocumentV1 } from '../../shared/rich-schema.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';

const points = [{ x: 0, y: 0, z: 0, label: '原点' }, { x: 2, y: -3, z: 5, label: '測定点' }];
const edge = { from: 0, to: 1 };

function literal(nextPoints: unknown = points, segments: unknown = [edge]) {
  return { schemaVersion: 1, root: { id: 'plot', type: 'plot_3d', points: nextPoints, segments } };
}

function parsed(raw: string): RichDocumentV1 {
  const result = parseDeclarativeUiBlock(raw);
  if (!result.ok) throw new Error(result.error);
  return result.document;
}

describe('offline 3D plot', () => {
  it('accepts declarative literals and local numeric selection state', () => {
    const raw = [
      '<ui state={{selected:-1,label:""}}>',
      '<ui:plot_3d id="plot" title="座標測定" points={'+JSON.stringify(points)+'} segments={'+JSON.stringify([edge])+'}',
      ' selectedPointBind="selected" onPointSelect={[{type:"set_state",key:"label",valueExpr:"$item.label"}]} />',
      '</ui>',
    ].join('');
    const document = parsed(raw);
    expect(document.root).toMatchObject({ type: 'plot_3d', points, segments: [edge], selectedPointBind: 'selected' });
    expect(validateRichDocument(document).valid).toBe(true);
    expect(splitMarkdownWithDeclarativeUi(raw.slice(0, -5), { isStreaming: true }).at(-1)?.kind).toBe('ui_pending');

    if (document.root.type !== 'plot_3d') throw new Error('expected a plot');
    const store = new RichStateStore(document);
    store.set('selected', 1, document.root.onPointSelect, { item: points[1], index: 1 });
    expect(store.getSnapshot().state).toMatchObject({ selected: 1, label: '測定点' });
    expect(validateRichDocument(parsed('<ui:plot_3d points={[{x:0,y:0,z:0}]} />')).valid).toBe(true);
  });

  it('validates expression-based data after updates and keeps the last valid plot on error', () => {
    const document = parsed('<ui state={{points:'+JSON.stringify(points)+',edges:'+JSON.stringify([edge])+'}}>'
      + '<ui:plot_3d points={$state.points} segments={$state.edges} /></ui>');
    expect(validateRichDocument(document).valid).toBe(true);
    const store = new RichStateStore(document);
    const before = store.getSnapshot();
    const changes: unknown[] = [];
    store.subscribeKey('points', () => changes.push(store.getStateValue('points')));

    for (const next of [[], [null], [points[0]]]) {
      // The third update contains valid points but breaks the retained edge.
      expect(() => store.set('points', next)).toThrow(/point|endpoint/i);
      expect(store.getSnapshot()).toBe(before);
    }
    expect(() => store.set('edges', [{ from: 0, to: 2 }])).toThrow(/point|endpoint/i);
    expect(store.getSnapshot()).toBe(before);
    expect(changes).toEqual([]);

    const valid = [points[0], { x: 4, y: 0, z: -2, label: '再測定' }];
    store.set('points', valid);
    expect(changes).toEqual([valid]);
  });

  it.each([
    ['non-finite coordinate', [{ ...points[0], y: Infinity }, points[1]], [edge]],
    ['out-of-bounds coordinate', [{ ...points[0], z: -1e9 - 1 }, points[1]], [edge]],
    ['string coordinate', [{ ...points[0], z: '1' }, points[1]], [edge]],
    ['long label', [{ ...points[0], label: '点'.repeat(101) }, points[1]], [edge]],
    ['arbitrary point property', [{ ...points[0], src: 'https://example.test/a.js' }, points[1]], [edge]],
    ['arbitrary edge property', points, [{ ...edge, title: 'unsupported' }]],
    ['out-of-range endpoint', points, [{ from: 0, to: 2 }]],
    ['negative endpoint', points, [{ from: -1, to: 1 }]],
    ['non-integer endpoint', points, [{ from: 0.5, to: 1 }]],
    ['self-referencing edge', points, [{ from: 1, to: 1 }]],
    ['missing points', [], []],
  ])('rejects %s', (_case, nextPoints, segments) => {
    expect(validateRichDocument(literal(nextPoints, segments)).valid).toBe(false);
  });

  it('accepts 128 points and 256 segments but rejects either cap exceeded', () => {
    const maxPoints = Array.from({ length: 128 }, (_, i) => ({ x: -1e9, y: i, z: 1e9 }));
    const maxEdges = Array.from({ length: 256 }, (_, i) => ({ from: i % 128, to: (i + 1 + Math.floor(i / 128)) % 128 }));
    expect(validateRichDocument(literal(maxPoints, maxEdges)).valid).toBe(true);
    expect(validateRichDocument(literal([...maxPoints, points[0]], maxEdges)).valid).toBe(false);
    expect(validateRichDocument(literal(maxPoints, [...maxEdges, edge])).valid).toBe(false);
  });

  it('rejects undeclared or nonnumeric selection targets', () => {
    const root = { ...literal().root, selectedPointBind: 'selected' };
    expect(validateRichDocument({ schemaVersion: 1, root }).issues).toContainEqual(expect.objectContaining({
      code: 'RICH_UNDECLARED_STATE_KEY', path: '$.root.selectedPointBind',
    }));
    expect(validateRichDocument({ schemaVersion: 1, root, state: { selected: false } }).issues).toContainEqual(expect.objectContaining({
      code: 'RICH_INVALID_SCHEMA', path: '$.root.selectedPointBind',
    }));
  });

  it.each([
    { type: 'open_external_url', urlExpr: '"https://example.test"' },
    { type: 'submit_to_chat', textExpr: '"do not send"' },
    { type: 'save_to_artifact', filenameExpr: '"plot.txt"', format: 'txt', contentExpr: '"do not save"' },
    { type: 'resolve_permission', optionId: 'allow_once' },
  ])('does not allow $type on point selection', action => {
    const result = validateRichDocument({ schemaVersion: 1, root: { ...literal().root, onPointSelect: [action] } });
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: action.type === 'resolve_permission' ? 'RICH_INVALID_ACTION' : 'RICH_FORBIDDEN_SIDE_EFFECT',
      path: '$.root.onPointSelect[0]',
    }));
  });
});
