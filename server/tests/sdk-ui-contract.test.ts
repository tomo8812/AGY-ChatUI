import {describe, expect, it} from 'vitest';
import {sdkScopedClassName, verifySdkCssExports, replaceSdkSeam} from '../../web/build/sdk-ui-contract';

describe('v87 SDK class contract', () => {
  const file = '/web/node_modules/@openai/apps-sdk-ui/dist/es/components/Button/Button.module.css';
  const source = '.Button{display:flex}\n.ButtonInner{gap:4px}';
  it('uses the same CSS module export for SDK and v87 styles, without an extra alias', () => {
    expect(sdkScopedClassName('Button', file, source)).toBe('Button_Button');
    expect(sdkScopedClassName('ButtonInner', file, source)).toBe('Button_ButtonInner');
    // Verified by building the same independent CSS module using Vite's
    // unconfigured CSS Modules implementation (including CRLF).
    const external = '.Button{display:flex}\r\n.ButtonInner{gap:4px}\n.Another{color:red}';
    const plainFile = '/web/src/Button.module.css';
    expect(sdkScopedClassName('Button', plainFile, external)).toBe('_Button_109oi_1');
    expect(sdkScopedClassName('ButtonInner', plainFile, external)).toBe('_ButtonInner_109oi_3');
    expect(sdkScopedClassName('Another', plainFile, external)).toBe('_Another_109oi_4');
    expect(() => verifySdkCssExports(file, {Button:'Button_Button', ButtonInner:'Button_ButtonInner'})).not.toThrow();
    expect(() => verifySdkCssExports(file, {Button:'Button_Button'})).toThrow(/slot contract changed/);
    expect(() => verifySdkCssExports(file, {Button:'a Button_Button', ButtonInner:'Button_ButtonInner'})).toThrow();
  });
  it('refuses missing and ambiguous SDK extension points', () => {
    expect(replaceSdkSeam('a old b', file, 'old', 'new')).toBe('a new b');
    expect(() => replaceSdkSeam('a b', file, 'old', 'new')).toThrow(/found 0/);
    expect(() => replaceSdkSeam('old old', file, 'old', 'new')).toThrow(/found 2/);
    expect(replaceSdkSeam('old old', file, 'old', 'new', 2)).toBe('new new');
  });
});
