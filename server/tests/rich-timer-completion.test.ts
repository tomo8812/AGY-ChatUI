import { describe, expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { RichStateStore } from '../../web/src/components/shared-ui/RichStateStore.js';
import { RICH_NODE_SPECS } from '../src/rich/rich-mcp-contract.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';

function example(attributes: string, binding = 'ready') {
  const parsed = parseDeclarativeUiBlock(
    `<ui ${attributes}>
      <ui:timer id="tea" durationSeconds={3} completedBind="${binding}" />
      <ui:caption id="next" content="茶葉を取り出す" visibleWhen={$state.ready} />
    </ui>`,
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.document;
}

describe('local timer completion binding', () => {
  it.each([
    ['undeclared', 'state={{ready:false}}', 'missing', 'RICH_UNDECLARED_STATE_KEY'],
    ['number', 'state={{ready:0}}', 'ready', 'RICH_INVALID_SCHEMA'],
    ['string', 'state={{ready:"false"}}', 'ready', 'RICH_INVALID_SCHEMA'],
    ['computed', 'state={{ready:false}} computed={{derived:"$state.ready"}}', 'derived', 'RICH_UNDECLARED_STATE_KEY'],
  ])('rejects a %s binding', (_case, attributes, binding, code) => {
    const result = validateRichDocument(example(attributes, binding));
    expect(result.valid).toBe(false);
    expect(result.issues).toContainEqual(expect.objectContaining({
      code, path: expect.stringMatching(/\.completedBind$/), severity: 'error',
    }));
  });

  it.each([false, true])('accepts boolean state initially %s and publishes changes in both directions', initial => {
    const document = example(`state={{ready:${initial}}}`);
    expect(validateRichDocument(document).valid).toBe(true);
    const store = new RichStateStore(document);
    const changes: unknown[] = [];
    store.subscribeKey('ready', () => changes.push(store.getStateValue('ready')));
    expect(store.getStateValue('ready')).toBe(initial);
    store.set('ready', !initial);
    store.set('ready', initial);
    expect(changes).toEqual([!initial, initial]);
  });

  it('advertises no arbitrary completion action', () => {
    const props = RICH_NODE_SPECS.timer.props;
    expect(Object.keys(props).filter(name => /^on|action/i.test(name))).toEqual([]);
    expect(Object.values(props).join(' ')).not.toMatch(/Action|StateAct/);
  });
});
