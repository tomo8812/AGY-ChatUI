import { describe, expect, it } from 'vitest';
import { parseDeclarativeUiBlock, splitMarkdownWithDeclarativeUi } from '../../shared/rich-declarative-parser.js';
import { isRichMapMarkers } from '../../shared/rich-schema.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';

const point = { label: '札幌', lat: 43.06, lng: 141.35 };
function valid(input: string) {
  const parsed = parseDeclarativeUiBlock(input);
  return parsed.ok && validateRichDocument(parsed.document).valid;
}
describe('offline map', () => {
  it('supports validated markers in literal and state-bound contexts', () => {
    const raw = '<ui state={{choice:-1,points:['+JSON.stringify(point)+']}}><ui:map route markers={$state.points} selectedPointBind="choice" /></ui>';
    expect(valid(raw)).toBe(true);
    expect(valid('<ui:map markers={['+JSON.stringify(point)+']} />')).toBe(true);
    expect(splitMarkdownWithDeclarativeUi(raw.slice(0,-5),{isStreaming:true}).at(-1)?.kind).toBe('ui_pending');
  });
  it('retains the last paintable markers after invalid updates and resumes on a valid update', () => {
    const store = new RichStateStore({
      schemaVersion: 1,
      state: { points: [point] },
      root: { id: 'map', type: 'map', markers: { expr: '$state.points' } },
    });
    const before = store.getSnapshot();
    const painted: unknown[] = [];
    store.subscribeKey('points', () => painted.push(store.getStateValue('points')));
    expect(isRichMapMarkers(before.state.points)).toBe(true);

    for (const markers of [[], [null], [{ ...point, lat: 91 }]]) {
      expect(isRichMapMarkers(markers)).toBe(false);
      expect(() => store.set('points', markers)).toThrow(/markers/);
      expect(store.getSnapshot()).toBe(before);
    }
    expect(painted).toEqual([]);

    const recovered = [{ label: '京都', lat: 35.01, lng: 135.77 }];
    expect(isRichMapMarkers(recovered)).toBe(true);
    store.set('points', recovered);
    expect(store.getStateValue('points')).toEqual(recovered);
    expect(painted).toEqual([recovered]);
  });
  it('rejects malformed or unlimited markers, invalid state and implicit external actions', () => {
    for(const markers of [[],[null],[{...point,lat:-91}],[{...point,lng:181}],[{...point,label:' '}],
      [{...point,url:'https://example.org'}],Array(65).fill(point)]) {
      expect(valid('<ui:map markers={'+JSON.stringify(markers)+'} />')).toBe(false);
    }
    const good = JSON.stringify([point]);
    expect(valid('<ui:map markers={'+good+'} selectedPointBind="undeclared" />')).toBe(false);
    expect(valid('<ui:map markers={'+good+'} onPointSelect={[{type:"open_external_url",url:"https://example.org"}]} />')).toBe(false);
  });
});
