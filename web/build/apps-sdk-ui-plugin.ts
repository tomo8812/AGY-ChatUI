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

const CHATKIT_TAG_MAP: Record<string, string> = {
  button: 'Action',
  input: 'Field',
  textarea: 'Writing',
  select: 'Choice',
};

const WORKSPACE_TAG_MAP: Record<string, string> = {
  input: 'Field',
  textarea: 'Writing',
  select: 'Choice',
};

export function v87ChatKitTransformPlugin(webRoot: string): Plugin {
  const srcRoot = path.resolve(webRoot, 'src').replace(/\\/g, '/') + '/';
  const chatKitImport = path.resolve(webRoot, 'src/v87/chat.jsx').replace(/\\/g, '/');

  return {
    name: 'v87-chatkit-transform',
    enforce: 'post',
    transform(code, id) {
      const normalized = id.split('?')[0].replace(/\\/g, '/');
      if (!normalized.startsWith(srcRoot) || !/\.[jt]sx$/.test(normalized)) {
        return null;
      }
      const rel = normalized.slice(srcRoot.length);
      if (
        rel.startsWith('v87/') ||
        rel.startsWith('components/openui/') ||
        rel.startsWith('components/shared-ui/')
      ) {
        return null;
      }

      const isWorkspace = rel.startsWith('components/ArtifactWorkspace/');
      const tagMap = isWorkspace ? WORKSPACE_TAG_MAP : CHATKIT_TAG_MAP;
      const tagPattern = isWorkspace ? 'input|textarea|select' : 'button|input|textarea|select';
      const jsxTagRe = new RegExp(
        `(\\b(?:_?jsx|_?jsxs|_?jsxDEV)\\(\\s*)(["'\`])(${tagPattern})\\2(\\s*,)`,
        'g'
      );

      let transformed = code.replace(
        jsxTagRe,
        (_match, head: string, _quote: string, tag: string, comma: string) =>
          `${head}__V87ChatKit.${tagMap[tag]}${comma}`
      );

      if (!isWorkspace) {
        transformed = transformed
          .replace(
            /(\b(?:_?jsx|_?jsxs|_?jsxDEV)\(\s*)(["'`])span\2(\s*,\s*\{\s*className\s*:\s*["'`]owui-tool-spinner["'`])/g,
            '$1__V87ChatKit.LoadingIndicator$3, size: 16'
          )
          .replace(
            /(\b(?:_?jsx|_?jsxs|_?jsxDEV)\(\s*)(["'`])(?:span|div)\2(\s*,\s*\{\s*className\s*:\s*["'`](?:mcp-badge|sync-badge|question-badge|queue-status-pill))/g,
            '$1__V87ChatKit.Status$3'
          )
          .replace(
            /(\b(?:_?jsx|_?jsxs|_?jsxDEV)\(\s*)(["'`])(?:p|div)\2(\s*,\s*\{\s*className\s*:\s*["'`](?:error-box[^"'`]*|composer-notice is-error|question-notice|effort-change-error)["'`]\s*,\s*role\s*:\s*["'`]alert["'`])/g,
            '$1__V87ChatKit.Notice$3'
          )
          .replace(
            /(\b(?:_?jsx|_?jsxs|_?jsxDEV)\(\s*)(["'`])div\2(\s*,\s*\{\s*className\s*:\s*["'`](?:empty-box muted-(?:sm|xs)|project-source-empty|history-search-message|slash-palette-empty)["'`]\s*,\s*children\s*:)/g,
            '$1__V87ChatKit.EmptyMessage$3'
          );
      }

      if (transformed === code) {
        return null;
      }

      return {
        code: `import * as __V87ChatKit from ${JSON.stringify(chatKitImport)};\n` + transformed,
        map: null,
      };
    },
  };
}
