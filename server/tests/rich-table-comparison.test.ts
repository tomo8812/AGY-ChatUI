import { describe, expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { richComparisonRowId, type RichDocumentV1 } from '../../shared/rich-schema.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';

const columns = [{ key: 'name', label: '候補' }, { key: 'price', label: '価格', format: 'number' }] as const;
const rows = [{ id: 7, name: '数値ID', price: 100 }, { id: '7', name: '文字列ID', price: 200 }];
const tableAttrs = 'id="candidates" columns={' + JSON.stringify(columns) + '}';

function parse(raw: string): RichDocumentV1 {
  const result = parseDeclarativeUiBlock(raw);
  if (!result.ok) throw new Error(result.error);
  return result.document;
}

function validateRows(nextRows: unknown, compareBy?: unknown) {
  return validateRichDocument({
    schemaVersion: 1,
    root: { id: 'candidates', type: 'data_table', columns, rows: nextRows,
      ...(compareBy === undefined ? {} : { compareBy }) },
  });
}

describe('opt-in rich table comparison', () => {
  it('accepts a hidden stable ID in declarative syntax and distinguishes number from string IDs', () => {
    const document = parse('<ui:data_table '+tableAttrs+' compareBy="id" rows={'+JSON.stringify(rows)+'} />');
    expect(document.root).toMatchObject({ type: 'data_table', columns, rows, compareBy: 'id' });
    expect(columns.map(column => column.key)).not.toContain('id');
    expect(validateRichDocument(document).valid).toBe(true);
    expect(rows.map(row => richComparisonRowId(row, 'id'))).toEqual(['n:7', 's:7']);
    expect(richComparisonRowId({ id: Number.MAX_SAFE_INTEGER }, 'id')).toBe('n:9007199254740991');
    expect(richComparisonRowId({ id: Number.MIN_SAFE_INTEGER }, 'id')).toBe('n:-9007199254740991');
  });

  it.each([
    ['duplicate string', [{ id: '7', name: 'A' }, { id: '7', name: 'B' }]],
    ['duplicate number', [{ id: 7, name: 'A' }, { id: 7, name: 'B' }]],
    ['missing field', [{ name: 'A' }]],
    ['empty string', [{ id: '', name: 'A' }]],
    ['whitespace ID', [{ id: '　 ', name: 'A' }]],
    ['boolean ID', [{ id: true, name: 'A' }]],
    ['null ID', [{ id: null, name: 'A' }]],
    ['formatted cell in place of ID', [{ id: { value: '7', tone: 'info' }, name: 'A' }]],
    ['fractional number', [{ id: 7.5, name: 'A' }]],
    ['unsafe integer', [{ id: Number.MAX_SAFE_INTEGER + 1, name: 'A' }]],
    ['ID over 128 characters', [{ id: 'a'.repeat(129), name: 'A' }]],
  ])('rejects %s only when comparison is opted in', (_case, invalidRows) => {
    const result = validateRows(invalidRows, 'id');
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({
      code: 'RICH_INVALID_SCHEMA', message: expect.stringContaining('unique, stable IDs'),
    }));
    expect(validateRows(invalidRows).valid).toBe(true);
  });

  it.each(['', 'x.y', ' x', '7id', '項目ID', 'a'.repeat(65), true, { expr: '$state.key' }])(
    'rejects invalid compareBy value %j even when there are no rows',
    key => {
      const result = validateRows([], key);
      expect(result.valid).toBe(false);
      expect(result.issues).toContainEqual(expect.objectContaining({ code: 'RICH_INVALID_SCHEMA', path: '$.root.compareBy' }));
    },
  );

  it('allows valid boundaries and does not take an inherited property as a row ID', () => {
    const key = '_' + 'x'.repeat(63);
    expect(validateRows([{ [key]: '項'.repeat(128), name: '上限内' }], key).valid).toBe(true);
    expect(validateRows([], 'item-ID_7').valid).toBe(true);
    expect(richComparisonRowId(Object.create({ id: 'inherited' }), 'id')).toBeUndefined();
    expect(validateRows([{ name: 'A' }], 'constructor').valid).toBe(false);
  });

  it('rejects invalid state updates atomically and allows changed values, reordering, and removals', () => {
    const document = parse('<ui state={{rows:'+JSON.stringify(rows)+'}}>'
      + '<ui:data_table '+tableAttrs+' compareBy="id" rows={$state.rows} /></ui>');
    expect(validateRichDocument(document).valid).toBe(true);
    const store = new RichStateStore(document);
    const initial = store.getSnapshot();
    const updates: unknown[] = [];
    store.subscribeKey('rows', () => updates.push(store.getStateValue('rows')));

    for (const invalid of [
      [rows[0], { ...rows[1], id: rows[0].id }],
      [rows[0], { name: 'IDなし', price: 150 }],
    ]) {
      expect(() => store.set('rows', invalid)).toThrow(/unique, stable IDs/);
      expect(store.getSnapshot()).toBe(initial);
    }
    expect(updates).toEqual([]);

    const reordered = [{ ...rows[1], price: 150 }, rows[0]];
    store.set('rows', reordered);
    expect(reordered.map(row => richComparisonRowId(row, 'id'))).toEqual(['s:7', 'n:7']);
    store.set('rows', [reordered[0]]);
    expect(updates).toEqual([reordered, [reordered[0]]]);
  });
});
