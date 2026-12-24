import { resolve } from 'node:path';
// The pinned upstream catalog exports its stateful registrations, not its
// controlled views. Reuse that very same installed ESM module (no copy, extra
// store or additional browser bundle). Missing after a bump must fail the build.
const source=resolve(import.meta.dirname,'../vendor/openui-intelligent-ui/src');
const checkedRenderer=resolve(import.meta.dirname,'../vendor/openui-react-lang/src/index.ts');
// Source workspace exports the actual SVG context and Markdown inline parser.
const svg=resolve(source,"components/Svg/Svg.tsx");
const markdown=resolve(source,"components/Markdown/markdownBlocks.tsx");
export const openUiMarkdownOptimizeDeps={
  exclude:['@agy/openui-svg-painter','@agy/openui-inline','@openuidev/intelligent-ui-library','@openuidev/react-lang'],
};
export const v1ViewAliases={
  "@openuidev/intelligent-ui-library":resolve(source,"index.ts"),
  "@openuidev/react-lang":checkedRenderer,
  "@agy/openui-verified-runtime":checkedRenderer,
  "@agy/openui-glyph":resolve(source,"components/Icon/Glyph.tsx"),
  "@agy/openui-svg-painter":svg,
  "@agy/openui-intelligent-theme":resolve(source,"components/ThemeProvider/ThemeProvider.tsx"),
  "@agy/openui-photo":resolve(source,"components/Photo/Photo.tsx"),
  "@agy/openui-field/Field":resolve(source,"components/Field/Field.tsx"),
  "@agy/openui-field/field.styles":resolve(source,"components/Field/field.styles.ts"),
  "@agy/openui-slots":resolve(source,"lib/schemas.ts"),
  "@agy/openui-props":resolve(source,"shared/props.ts"),
  "@agy/openui-strings":resolve(source,"shared/text.ts"),
  "@agy/openui-inline":markdown,
  "@agy/openui-field/controls":resolve(source,"lib/controls.ts"),
  ...Object.fromEntries(
  ['Row', 'Col', 'Grid', 'Card', 'Box', 'Text', 'Quote', 'Caption', 'Title', 'Slider', 'Checkbox'].map(name=>['@agy/v1-view/'+name,resolve(source,'components',name,name+'.tsx')])
)};
