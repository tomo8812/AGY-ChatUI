import { describe, expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { matchesSliderStep, sliderThumbValue } from '../../web/src/components/shared-ui/display/slider-step.js';
import { buildBuiltinUiRulesMarkdown } from '../src/rich/builtin-ui-rules.js';
import { validateRichDocument } from '../src/rich/rich-validator.js';

describe('explicit slider exact input contract', () => {
  it('documents and validates boolean opt-in on sliders only', () => {
    const node = (type: string, option: string) =>
      parseDeclarativeUiBlock(`<ui state={{"v":2}}><ui:${type} bind="v" min={0} max={10} ${option} /></ui>`);
    for (const option of ['', 'exactInput={false}', 'exactInput={true}']) {
      const parsed = node('slider', option);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(validateRichDocument(parsed.document).valid).toBe(true);
    }
    for (const [type, option] of [['slider', 'exactInput="true"'], ['number_input', 'exactInput={true}']]) {
      const parsed = node(type, option);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(validateRichDocument(parsed.document).issues.some(issue => issue.path.endsWith('.exactInput'))).toBe(true);
    }
    const rules = buildBuiltinUiRulesMarkdown();
    expect(rules).toContain('`<slider>` (Slider): value, min, max, step, label, unit, marks, disabled');
  });

  it('projects onto a min-anchored decimal step without silently accepting a neighbouring value', () => {
    expect(matchesSliderStep(-0.75, -1.25, 0.25)).toBe(true);
    expect(matchesSliderStep(-0.8, -1.25, 0.25)).toBe(false);
    expect(matchesSliderStep(123456789.123457, 123456789.123456, 0.000001)).toBe(true);
    expect(matchesSliderStep(0.3000000000000001, 0.1, 0.2)).toBe(false);
    expect(sliderThumbValue(0.2, 0.1, 0.52, 0.2)).toBe(0.3);
    expect(sliderThumbValue(0.52, 0.1, 0.52, 0.2)).toBe(0.5);
  });
});
