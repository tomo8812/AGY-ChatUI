import { describe, expect, it } from 'vitest';
import { nativeProgramBudget } from '../../web/src/components/openui/nativeProgramBudget';

const admit = (disabled = '', declarations = '', rules = '{required:true}', checked = 'false') =>
  nativeProgramBudget('root = Checkbox($v,"受付",true,'+rules+disabled+')\n$v = '+checked+declarations,
    false,{ snapshot:{} }).ok;

describe('Checkbox optional disabled', () => {
  it('retains old accepted calls and permits only optional booleans', () => {
    for (const checked of ['true','false']) {
      for (const option of ['',',true',',false',',null']) expect(admit(option,'','{required:true}',checked)).toBe(true);
    }
    expect(admit(',$locked','\n$locked = true')).toBe(true);
    for (const option of [',"true"',',1',',[]',',{locked:true}',',true,false']) expect(admit(option)).toBe(false);
    expect(admit(',$locked','\n$locked = "true"')).toBe(false);
  });
  it('retains the checked binding and rule validation', () => {
    expect(admit(',true','','{required:true}','"false"')).toBe(false);
    expect(admit(',true','','{required:"true"}')).toBe(false);
    expect(admit(',true','','{unregistered:true}')).toBe(false);
  });
});
