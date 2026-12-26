import {describe, expect, it} from 'vitest';
import fs from 'node:fs';
import {sdkScopedClassName, verifySdkCssExports} from '../../web/build/sdk-ui-contract';

describe('v87 SDK class contract', () => {
  const file = '/web/vendor/apps-sdk-ui/src/components/Button/Button.module.css';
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
  it('owns the actual SDK source scopes; no build-time component replacement', () => {
    const result = fs.readFileSync(new URL('../../web/vendor/apps-sdk-ui/src/components/Button/Button.module.css', import.meta.url), 'utf8');
    expect(result).toContain('@scope (body) {');
    expect(result).toContain('@layer components');
    expect(result).toContain('@scope (:global(.oi-sdk)) to (:global([data-host-ui])) {');
    expect(result).toContain('@media all');
    const plugin = fs.readFileSync(new URL('../../web/build/apps-sdk-ui-plugin.ts', import.meta.url), 'utf8');
    expect(plugin).not.toMatch(/\b(?:transform|load|resolveId|transformIndexHtml)\s*[:(]/);
  });
});
