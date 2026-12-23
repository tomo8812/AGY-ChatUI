import { verifiedOpenUiRenderer } from './openui-store-boundary';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, normalize, resolve } from 'node:path';
// The pinned upstream catalog exports its stateful registrations, not its
// controlled views. Reuse that very same installed ESM module (no copy, extra
// store or additional browser bundle). Missing after a bump must fail the build.
const require=createRequire(import.meta.url);
const dist=dirname(require.resolve('@openuidev/intelligent-ui-library'));
const chartDist=dirname(require.resolve('@openuidev/react-components'));
const checkedRenderer=verifiedOpenUiRenderer();
// A named export only: PC MarkdownBlocks and PWA Konsta both call the exact
// already-installed block parser. Check the pinned module before exposing it.
const svg=resolve(dist,"components/Svg/Svg.mjs");
const markdown=resolve(dist,"components/Markdown/markdownBlocks.mjs");
export const openUiMarkdownExpose={
  name:'agy-openui-markdown-blocks',
  enforce:'pre' as const,
  // Verify the installed source before Vite strips source-map comments in dev.
  load(id:string){
    const file = normalize(id.split('?')[0]);
    if(file !== svg && file !== markdown) return;
    const code = readFileSync(file, 'utf8');
    if(file === svg){
      if(createHash('sha256').update(code).digest('hex') !== '0312dd85aaf47338972a10083e26ec943f15c95a1019569a10330d7c6322d117'){
        throw new Error('Unsupported OpenUI SVG context. Review the shape rendering path before upgrading.');
      }
      return code.replace('export { Svg, useInSvg };','export { InSvg, Svg, useInSvg };');
    }
    if(createHash('sha256').update(code).digest('hex')!=='030c1f15440a8348788672d99550943c7b2c8ff92accbb8634545d92fb756db3'){
      throw new Error('Unsupported OpenUI Markdown parser. Review its block contract before upgrading.');
    }
    return code.replace('export { MarkdownBlocks, inline };','export { MarkdownBlocks, blocks, inline };');
  },
};
export const openUiMarkdownOptimizeDeps={
  exclude:['@agy/openui-svg-painter','@agy/openui-inline','@openuidev/intelligent-ui-library'],
};
export const v1ViewAliases={
  "@openuidev/react-lang":checkedRenderer,
  "@agy/openui-verified-runtime":checkedRenderer,
  "@agy/openui-glyph":resolve(dist,"components/Icon/Glyph.mjs"),
  "@agy/openui-svg-painter":svg,
  "@agy/openui-intelligent-theme":resolve(dist,"components/ThemeProvider/ThemeProvider.mjs"),
  "@agy/openui-chart-number":resolve(chartDist,"components/Charts/shared/core/PortalTooltip/utils/index.mjs"),
  "@agy/openui-photo":resolve(dist,"components/Photo/Photo.mjs"),
  "@agy/openui-field/Field":resolve(dist,"components/Field/Field.mjs"),
  "@agy/openui-field/field.styles":resolve(dist,"components/Field/field.styles.mjs"),
  "@agy/openui-slots":resolve(dist,"lib/schemas.mjs"),
  "@agy/openui-props":resolve(dist,"shared/props.mjs"),
  "@agy/openui-color":resolve(dist,"shared/color.mjs"),
  "@agy/openui-strings":resolve(dist,"shared/text.mjs"),
  "@agy/openui-inline":markdown,
  "@agy/openui-field/controls":resolve(dist,"lib/controls.mjs"),
  ...Object.fromEntries(
  ['Row', 'Col', 'Grid', 'Card', 'Box', 'Text', 'Quote', 'Caption', 'Title', 'Slider', 'Checkbox'].map(name=>['@agy/v1-view/'+name,resolve(dist,'components',name,name+'.mjs')])
)};
