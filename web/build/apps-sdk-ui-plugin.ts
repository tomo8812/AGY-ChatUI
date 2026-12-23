import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Plugin } from 'vite';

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
    const themeLayer = themeStart >= 0 && baseStart > themeStart ? tokens.slice(themeStart, baseStart) : '';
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
      if (
        !/apps-sdk-ui\/dist\/es\/components\/(?:Popover\/Popover|Select\/Select|DatePicker\/(?:DatePicker|Calendar)|Slider\/Slider)\.js$/.test(
          normalized
        )
      ) {
        return null;
      }

      let source = code;
      const patch = (from: string, to: string) => {
        if (!source.includes(from)) {
          throw new Error(`SDK adapter changed (${normalized}): ${from}`);
        }
        source = source.replace(from, to);
      };

      if (normalized.endsWith('/Slider/Slider.js')) {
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
        source =
          `import { useContext as useHost } from "react";\nimport { PortalHost } from ${JSON.stringify(portalPath)};\n` +
          source;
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
  };
}
