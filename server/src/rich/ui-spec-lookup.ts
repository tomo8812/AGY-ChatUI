import { componentEntries, COMPONENT_EXAMPLES } from './intelligent-ui-components.js';
import { UI_PRACTICE_EXAMPLES } from './intelligent-ui-practice.js';
import { INTELLIGENT_UI_GUIDELINE } from './intelligent-ui-guideline.js';

export const UI_SPEC_TOOL = 'ui_component_spec';
export const UI_SPEC_RESULT_BYTES = 4096;

const examples = [
  ...COMPONENT_EXAMPLES.map(([title, markup], i) => ({ key: 'syntax-' + (i + 1), title, markup })),
  ...UI_PRACTICE_EXAMPLES.map(([title, description, markup], i) => ({ key: 'design-' + (i + 1), title, description, markup })),
];

// Keep the user-supplied policy verbatim; each chapter fits a single lookup.
const guide = INTELLIGENT_UI_GUIDELINE.split(/\n\n(?=\d+\. [^\n]+\n\n)/).map((body, i) => ({
  key: 'guide-' + i, title: body.split('\n', 1)[0], body,
}));

// Static packaged references only. No path, URL, model-generated code, DB or writer.
export function lookupUiSpec(key: string): { text: string; isError?: true } {
  const name = key.trim().toLowerCase();
  let value: unknown;
  if (name === 'catalog') value = componentEntries.map(c => c.tag);
  else if (name === 'guide') value = guide.map(({key, title}) => ({key, title}));
  else if (name === 'examples') value = examples.map(({key, title}) => ({key, title}));
  else value = componentEntries.find(c => c.tag === name || c.name.toLowerCase() === name)
    ?? examples.find(e => e.key === name) ?? guide.find(g => g.key === name);
  if (!value) return { isError: true, text: 'Unknown reference. Request catalog, guide or examples to list valid keys.' };
  const text = JSON.stringify(value);
  if (Buffer.byteLength(text) > UI_SPEC_RESULT_BYTES)
    return { isError: true, text: 'Packaged reference exceeds its output budget; do not guess its contents.' };
  return {text};
}
