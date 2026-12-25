import { describe, expect, it } from 'vitest';
import { parseDeclarativeUiBlock } from '../../shared/rich-declarative-parser.js';
import { matchesSliderStep, sliderThumbValue } from '../../web/src/components/shared-ui/display/slider-step.js';
import { buildBuiltinUiComponentRulesMarkdown, buildBuiltinUiRulesMarkdown } from '../src/rich/builtin-ui-rules.js';
import { COMPONENT_GUIDE } from '../src/rich/intelligent-ui-components.js';
import { readComponent } from '../../shared/component-tags.js';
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
    // exactInput is a legacy Rich slider prop, not an attribute admitted
    // by the native answer parser. The latter's authoring contract lives in
    // the separate always-on component rule, not the design guideline.
    const [purpose, fields] = COMPONENT_GUIDE.Slider;
    const nativeFields = fields.split('; ').flatMap(field =>
      field.split(':', 1)[0].split('/').map(key => key.replace(/!$/, '')));
    expect(nativeFields).toEqual(['value', 'min', 'max', 'step', 'label', 'unit', 'marks', 'disabled']);
    const rules = buildBuiltinUiComponentRulesMarkdown();
    const sliderDefinition = '- `<slider>` (Slider) — ' + purpose + '。' + fields;
    expect(rules.split('\n')).toContain(sliderDefinition);
    expect(sliderDefinition).not.toContain('exactInput');
    expect(buildBuiltinUiRulesMarkdown()).not.toContain('`<slider>` (Slider)');
    const nativeSlider = '<col><define name="$v" value="2" /><slider :value="$v" min="0" max="10" /></col>';
    expect(readComponent(nativeSlider, 0)?.text).toContain('Slider($v,0,10)');
    expect(readComponent(nativeSlider.replace('max="10"', 'max="10" exactInput="true"'), 0)?.text).toBeUndefined();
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
