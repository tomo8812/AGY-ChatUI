import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';
import {sdkScopedClassName, verifySdkCssExports, replaceSdkSeam} from './sdk-ui-contract';

const VIRTUAL_SDK_CSS = 'virtual:v87-sdk.css';
const RESOLVED_VIRTUAL_SDK_CSS = '\0' + VIRTUAL_SDK_CSS;

function compileScopedSdkCss(webRoot: string): string {
  const baseCss = path.resolve(webRoot, 'src/v87/base.css');
  const tmpOut = path.join(os.tmpdir(), `agy-v87-tokens-${process.pid}-${Date.now()}.css`);
  const cliBin = path.resolve(webRoot, '..', 'node_modules', '@tailwindcss', 'cli', 'dist', 'index.mjs');
  try {
    execFileSync(process.execPath, [cliBin, '-i', baseCss, '-o', tmpOut, '--minify'], {
      cwd: webRoot,
      stdio: 'pipe',
    });
    const tokens = fs.readFileSync(tmpOut, 'utf8').replace(/@font-face\{[^}]*\}/g, '');
    const base = tokens
      .replaceAll(':root', ':where(:scope)')
      .replaceAll(':where([data-theme', ':where(:scope[data-theme');
    const themeStart = tokens.indexOf('@layer theme{');
    const baseStart = tokens.indexOf('@layer base{');
    const utilStart = base.indexOf('@layer utilities{');
    const themeLayer = themeStart >= 0 && baseStart > themeStart
      ? tokens.slice(themeStart, baseStart).replace('@layer theme{', '@media all{')
      : '';
    const utilLayer = utilStart >= 0 ? base.slice(utilStart) : '';
    return (
      themeLayer +
      '\n@scope (.chat-choice,.chat-segments,[data-radix-popper-content-wrapper]){' +
      utilLayer +
      '}\n@scope (.oi-sdk){' +
      base +
      '}\n'
    );
  } finally {
    try {
      fs.unlinkSync(tmpOut);
    } catch {
      // ignore
    }
  }
}

export function appsSdkUiPlugin(webRoot: string): Plugin {
  let cachedCss: string | null = null;
  const portalPath = path.resolve(webRoot, 'src/v87/portal.js').replace(/\\/g, '/');
  const selectActivationPath = path.resolve(webRoot, 'src/v87/select-activation.js').replace(/\\/g, '/');

  return {
    name: 'v87-apps-sdk-ui',
    enforce: 'pre',
    // Vite's dev dependency optimizer otherwise bundles the raw SDK before
    // these scoped portal and CSS Modules transforms can see its source.
    config: () => ({
      css: {
        modules: {
          generateScopedName: sdkScopedClassName,
          getJSON: verifySdkCssExports,
        },
      },
      optimizeDeps: {
        exclude: ['@openai/apps-sdk-ui'],
        // Keep the SDK's CommonJS leaves (including usehooks-ts' debounce) interoperable.
        include: ['usehooks-ts', 'lodash/clamp', 'lodash/round', 'react-syntax-highlighter'],
      },
    }),
    resolveId(id) {
      if (id === VIRTUAL_SDK_CSS) return RESOLVED_VIRTUAL_SDK_CSS;
      return null;
    },
    load(id) {
      if (id === RESOLVED_VIRTUAL_SDK_CSS) {
        if (!cachedCss) cachedCss = compileScopedSdkCss(webRoot);
        return cachedCss;
      }
      return null;
    },
    transform(code, id) {
      const normalized = id.split('?')[0].replace(/\\/g, '/');
      if (/apps-sdk-ui\/dist\/es\/components\/.*\.css$/.test(normalized)) {
        // Unlayer SDK component CSS so it is not overridden by unlayered legacy stylesheets,
        // matching v87 build.mjs (@scope (.oi-sdk) promoting @layer components -> @media all).
        const promoted = code.replaceAll('@layer components', '@media all');
        return promoted === code ? null : { code: promoted, map: null };
      }
      if (/node_modules\/@openuidev\/(?:intelligent-ui-library|react-components)\/.*\.css$/.test(normalized)) {
        // Place lazy-loaded upstream OpenUI stylesheets in a cascade layer so they never
        // override unlayered v87 answer/card/box/theme styles when injected at runtime.
        return { code: `@layer openui-upstream {\n${code}\n}`, map: null };
      }
      // The answer catalog retains the pinned timer state/binding. v87 changes
      // only its two presentation buttons to the Apps SDK controls.
      if (normalized.endsWith('/node_modules/@openuidev/intelligent-ui-library/dist/components/Timer/Timer.mjs')) {
        let timer = replaceSdkSeam(code, normalized,
          'import { Button } from "../Button/Button.mjs";',
          'import { Button } from "@openai/apps-sdk-ui/components/Button";');
        timer = replaceSdkSeam(timer, normalized,
          'variant: "solid",\n\t\t\t\tsize: "sm",\n\t\t\t\ticon: running ? "pause" : "play",',
          'color: running ? "danger" : "success", variant: "solid", size: "lg",');
        timer = replaceSdkSeam(timer, normalized,
          'variant: "ghost",\n\t\t\t\tsize: "sm",\n\t\t\t\ticon: "rotate-ccw",',
          'variant: "outline", size: "lg",');
        return { code: timer, map: null };
      }
      if (
        !/apps-sdk-ui\/dist\/es\/components\/(?:Menu\/Menu|Popover\/Popover|Select\/Select|DatePicker\/(?:DatePicker|Calendar)|Slider\/Slider)\.js$/.test(
          normalized
        )
      ) {
        return null;
      }

      let source = code;
      const patch = (from: string, to: string, expected = 1) => {
        source = replaceSdkSeam(source, normalized, from, to, expected);
      };
      const importPortalHost = (contextImport: string) => {
        source = `${contextImport}import { PortalHost } from ${JSON.stringify(portalPath)};\n` + source;
      };

      if (normalized.endsWith('/Menu/Menu.js')) {
        // The composer is moved (not remounted) into a top-layer map or file viewer.
        // Render both SDK menu portals in its live host; outside a viewer keep Radix's default.
        const pin = 'DropdownMenu.Portal, { forceMount: true,';
        importPortalHost('');
        patch(pin, 'DropdownMenu.Portal, { container: useContext(PortalHost) || undefined, forceMount: true,', 2);
      } else if (normalized.endsWith('/Slider/Slider.js')) {
        patch(
          'RadixSlider.Thumb, { className: s.Thumb, ref: thumbRef }',
          'RadixSlider.Thumb, { className: s.Thumb, ref: thumbRef, "aria-disabled": disabled || undefined }'
        );
      } else if (normalized.endsWith('/Calendar.js')) {
        patch('onClick: handlePrevious,', '"aria-label": "前の月", onClick: handlePrevious,');
        patch('onClick: handleNext,', '"aria-label": "次の月", onClick: handleNext,');
      } else if (normalized.endsWith('/DatePicker.js')) {
        patch('Popover.Content, { minWidth', 'Popover.Content, { "aria-label": "日付を選択", minWidth');
      } else {
        importPortalHost('import { useContext as useHost } from "react";\n');
        patch(
          'Popover.Portal, { forceMount',
          'Popover.Portal, { container: useHost(PortalHost), forceMount'
        );
        if (normalized.endsWith('/Popover.js')) {
          patch('const ContentImpl = ({ children,', 'const ContentImpl = ({ "aria-label": label, children,');
          patch('RadixPopover.Content, { forceMount', 'RadixPopover.Content, { "aria-label": label, forceMount');
        } else {
          source =
            `import { useSelectActivation } from ${JSON.stringify(selectActivationPath)};\n` + source;
          patch(
            'onPointerUp: disabled ? undefined : handlePointerUp,',
            '...useSelectActivation(disabled ? undefined : handlePointerUp),'
          );
          patch(
            'onPointerUp: onPointerUp, onPointerMove: handlePointerMove,',
            '...useSelectActivation(onPointerUp), onPointerMove: handlePointerMove,'
          );
          patch(
            'className: s.Action, onPointerUp: handlePointerUp,',
            'className: s.Action, ...useSelectActivation(handlePointerUp),'
          );
          patch('className: s.MenuList, side:', 'className: s.MenuList, "aria-labelledby": triggerId, side:');
          patch(
            'const { searchEmptyMessage } = useSelectContext()',
            'const { searchEmptyMessage, triggerId, multiple } = useSelectContext()'
          );
          patch(
            'className: s.OptionsList, ref:',
            'className: s.OptionsList, role: "listbox", "aria-labelledby": triggerId, "aria-multiselectable": multiple || undefined, ref:'
          );
          patch(
            '"aria-selected": isHighlighted, "data-selected": isSelected',
            '"aria-selected": isSelected, "data-selected": isSelected'
          );
          patch(
            'placeholder: searchPlaceholder, onChange:',
            'placeholder: searchPlaceholder, "aria-label": searchPlaceholder || "検索", onChange:'
          );
        }
      }

      return { code: source, map: null };
    },
    transformIndexHtml: {
      order: 'post',
      handler(html) {
        // Enforce v87 stylesheet cascade order:
        // vendor-katex -> legacy app CSS (AdaptiveControls / index) -> Apps SDK UI (chat) -> v87 styles
        const linkRe = /[ \t]*<link\b[^>]*rel=["']stylesheet["'][^>]*>\r?\n?/gi;
        const links = html.match(linkRe);
        if (!links || links.length < 2) return html;
        const rank = (tag: string): number => {
          if (/vendor-katex/i.test(tag)) return 0;
          if (/v87-theme/i.test(tag)) return 40;
          if (/\/assets\/chat-[^"']+\.css/i.test(tag)) return 30;
          if (/\/assets\/index-[^"']+\.css/i.test(tag)) return 20;
          return 10;
        };
        const sorted = [...links].sort((a, b) => rank(a) - rank(b));
        let cursor = 0;
        return html.replace(linkRe, () => sorted[cursor++] ?? '');
      },
    },
  };
}
