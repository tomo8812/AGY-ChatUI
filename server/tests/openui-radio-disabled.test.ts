import { describe, expect, it } from 'vitest';
import { nativeProgramBudget } from '../../web/src/components/openui/nativeProgramBudget';
const admit = (options: string, name = 'RadioGroup') =>
  nativeProgramBudget('root = '+name+'($v,'+options+')\n$v = "am"', false, { snapshot: {} }).ok;
describe('RadioGroup item disabled', () => {
  it('retains legacy strings and option descriptions', () => {
    expect(admit('["am","pm"]')).toBe(true);
    expect(admit('[{value:"am",label:"午前",description:"入口"}]')).toBe(true);
  });
  it('allows only explicit boolean values without expanding other item types', () => {
    for(const disabled of ['true','false']) {
      const opts='[{value:"pm",label:"午後",description:"入口",disabled:'+disabled+'}]';
      expect(admit(opts)).toBe(true);
      expect(admit(opts,'Select')).toBe(true);
      expect(admit(opts,'SegmentedControl')).toBe(false);
    }
    for(const opts of [
      '[{value:"pm",label:"午後",disabled:1}]',
      '[{value:"pm",label:"午後",disabled:"true"}]',
      '[{value:"pm",label:"午後",disabled:null}]',
      '[{value:"pm",label:"午後",description:true,disabled:true}]',
      '[{label:"午後",disabled:true}]'
    ]) expect(admit(opts)).toBe(false);
  });
});
