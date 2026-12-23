import { describe, expect, it } from 'vitest';
import { nativeProgramBudget } from '../../web/src/components/openui/nativeProgramBudget';

const admit = (options: string, name = 'Select') =>
  nativeProgramBudget('root = '+name+'($v,'+options+')\n$v = "a"', false, { snapshot: {} }).ok;

describe('Select option admission', () => {
  it('continues accepting labels or value/label records', () => {
    for (const options of ['["a","b"]','[{value:"a",label:"受付"}]']) {
      for (const component of ['Select','SegmentedControl','RadioGroup']) {
        expect(admit(options,component)).toBe(true);
      }
    }
  });
  it('admits a boolean disabled option in Select and RadioGroup', () => {
    for (const value of ['true','false']) {
      const options='["a",{value:"b",label:"会場",disabled:'+value+'}]';
      expect(admit(options)).toBe(true);
      expect(admit(options,'SegmentedControl')).toBe(false);
      expect(admit(options,'RadioGroup')).toBe(true);
    }
    for (const option of [
      '{value:"b",label:"会場",disabled:"true"}',
      '{value:"b",label:"会場",disabled:1}',
      '{value:"b",label:"会場",disabled:null}',
      '{value:"b",label:"会場",disabled:$v}',
      '{label:"会場",disabled:true}',
      '{value:"b",label:"会場",extra:true}',
    ]) expect(admit('['+option+']')).toBe(false);
  });
});
