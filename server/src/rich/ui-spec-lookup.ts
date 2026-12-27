import { componentEntries, COMPONENT_FIELD_LEGEND } from './intelligent-ui-components.js';

export const UI_SPEC_TOOL = 'ui_component_spec';
export const UI_SPEC_RESULT_BYTES = 4096;

// The actual native tool declaration contains all component definitions.
// The input enum lists the real and only lookup argument; it is not a
// fictitious component generation API. The handler is optional read-back.
export const UI_SPEC_TAGS = componentEntries.map(c => c.tag) as [string, ...string[]];
export const UI_SPEC_DESCRIPTION = [
  'AGY answer markup definitions. Write markup in the answer, not in tool calls. Call only to reread one component definition.',
  COMPONENT_FIELD_LEGEND,
  ...componentEntries.map(c => c.tag + ': ' + c.fields),
].join('\n');

// Static packaged definitions only. No guidance, path, URL, model execution,
// DB or writer.
export function lookupUiSpec(key: string): { text: string; isError?: true } {
  const value = componentEntries.find(c => c.tag === key);
  if (!value) return { isError: true, text: 'Unknown component. Use a tag from the declared key enum.' };
  const {name, tag, fields} = value;
  const text = JSON.stringify({name, tag, fields, legend: COMPONENT_FIELD_LEGEND});
  if (Buffer.byteLength(text) > UI_SPEC_RESULT_BYTES)
    return { isError: true, text: 'Packaged reference exceeds its output budget; do not guess its contents.' };
  return {text};
}
