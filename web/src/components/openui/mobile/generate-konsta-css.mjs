// Run from any directory: node web/src/components/openui/mobile/generate-konsta-css.mjs
// Downloaded dependencies are pinned by package-lock.json; this build never fetches anything.
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import postcss from 'postcss';

const require = createRequire(import.meta.url);
const konsta = path.dirname(require.resolve('konsta/package.json'));
const outputs = new URL('./konsta-ios.generated.css', import.meta.url);
// Follow the pinned implementations down to the actual color/class helpers, Glass
// wrappers, and icons they use. No full Tailwind preflight or whole-package scan.
// Find the named package imports actually used in production components. Derive
// the dependency graph from the pinned package, not a second handwritten list.
const sourceDir = fileURLToPath(new URL('../../../', import.meta.url));
const modules = new Map();
const entry = await readFile(path.join(konsta, 'react/konsta-react.js'), 'utf8');
const moduleTree = ts.createSourceFile('konsta-react.js', entry, ts.ScriptTarget.Latest);
for (const node of moduleTree.statements) {
  if (!ts.isImportDeclaration(node)) continue;
  const module = path.join(konsta, 'react', node.moduleSpecifier.text);
  const binding = node.importClause;
  if (binding?.name) modules.set(binding.name.text, module);
  if (binding?.namedBindings && ts.isNamedImports(binding.namedBindings)) {
    for (const item of binding.namedBindings.elements) modules.set(item.name.text, module);
  }
}
const used = new Set();
for (const name of (await readdir(sourceDir, { recursive: true })).sort()) {
  if (!/\.tsx?$/.test(name) || name.includes('__proof__')) continue;
  const input = await readFile(path.join(sourceDir, name), 'utf8');
  if (!input.includes('konsta/react')) continue;
  const tree = ts.createSourceFile(name, input, ts.ScriptTarget.Latest);
  for (const node of tree.statements) {
    if (!ts.isImportDeclaration(node) || node.moduleSpecifier.text !== 'konsta/react' || node.importClause?.isTypeOnly) continue;
    const bindings = node.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) throw new Error('Use named imports from konsta/react: ' + name);
    for (const item of bindings.elements) {
      if (!item.isTypeOnly) used.add((item.propertyName ?? item.name).text);
    }
  }
}
const files = new Map();
async function visit(file) {
  if (files.has(file)) return;
  const content = await readFile(file, 'utf8');
  files.set(file, { content, extension: 'js' });
  for (const match of content.matchAll(/from ['"](\.[^'"]+\.js)['"]/g)) {
    await visit(path.resolve(path.dirname(file), match[1]));
  }
}
for (const name of [...used].sort()) {
  const entry = modules.get(name);
  if (!entry) throw new Error('Missing module for Konsta export: ' + name);
  await visit(entry);
}
const candidates = new Scanner({ sources: [] }).scanFiles([...files.values()]);
const compiler = await compile(
  `@import "tailwindcss/theme.css";
@import "tailwindcss/utilities.css" source(none);
@import "konsta/react/theme.css";`,
  { base: import.meta.dirname, onDependency() {} },
);
const root = postcss.parse(compiler.build([...new Set(candidates)].sort()));
const mobileShell = 'html[data-layout-mode=mobile]';
const shell = ':is(.agy-openui-ios,' + mobileShell + ')';
const keyframes = new Map();
root.walkAtRules(/^(?:-webkit-)?keyframes$/, (rule) => {
  const name = rule.params;
  const scoped = `agy-openui-ios-${name}`;
  keyframes.set(name, scoped);
  rule.params = scoped;
});
root.walkDecls(/^(?:-webkit-)?animation(?:-name)?$/, (decl) => {
  decl.value = decl.value.replace(/[-\w]+/g, (name) => keyframes.get(name) ?? name);
});
root.walkDecls((decl) => {
  decl.prop = decl.prop.replace(/^--tw-/, '--agy-oiu-tw-');
  decl.value = decl.value.replace(/var\(--tw-/g, 'var(--agy-oiu-tw-');
});
root.walkAtRules('property', (rule) => {
  rule.params = rule.params.replace(/^--tw-/, '--agy-oiu-tw-');
});
root.walkRules((rule) => {
  // Use AGY's resolved dark/iOS mode, including for portals, without changing
  // desktop html/body classes. Keep the standalone OpenUI gallery’s own scope.
  rule.selector = rule.selector.replace(/\.dark(?![\w\\-])/g, ':is(.dark,' + mobileShell + '[data-theme=dark])')
    .replace(/\.k-ios(?![\w\\-])/g, ':is(.k-ios,' + mobileShell + ')');
  // Keep frame rules and CSS nesting relative to already scoped selectors.
  let parent = rule.parent;
  while (parent?.type !== 'root') {
    if (!parent || parent.type === 'rule' || /keyframes$/.test(parent.name ?? '')) return;
    parent = parent.parent;
  }
  rule.selector = postcss.list.comma(rule.selector).flatMap((selector) => {
    if (selector === ':root' || selector === ':host' || selector === 'body') return [shell];
    return [`:where(${shell}):is(${selector})`, `:where(${shell}) ${selector}`];
  }).filter((value, index, all) => all.indexOf(value) === index).join(', ');
});
// Konsta v5 assumes Tailwind's Preflight. On WebKit, the user-agent's
// 2px outset border otherwise survives appearance:none on Button (including
// clear and filled controls). Apply the upstream border reset to real Konsta
// buttons only at zero specificity; outline utilities still set their own
// width, and neither the desktop nor model-rendered HTML is reset wholesale.
const buttonBase = postcss.rule({selector: ':where('+shell+' button.k-button)'});
buttonBase.append({prop:'border',value:'0 solid'});
root.prepend(buttonBase);
// OpenUI's optional intelligent-color overrides are normally unset. Its own
// views read shared/tokens, which resolve the lower-level mode-specific theme.
// Reuse those exact expressions for the generated mobile leaves too, without
// repainting stock Konsta controls or defining fake upstream overrides.
const kitDist = path.dirname(require.resolve('@openuidev/intelligent-ui-library'));
const {tokens} = await import(pathToFileURL(path.join(kitDist, 'shared/tokens.mjs')));
const palette = postcss.rule({selector: ':where(.agy-openui-ios, .agy-openui-ios [data-openui-intelligent-mode])'});
for (const key of ['border','borderStrong','canvas','surface','ink','muted','faint','success']) {
  if (typeof tokens[key] !== 'string') throw new Error('Missing OpenUI theme token ' + key);
  palette.append({prop: '--agy-oiu-color-'+key.replace(/[A-Z]/g, s=>'-'+s.toLowerCase()),value:tokens[key]});
}
root.prepend(palette);
const generated = '/* Generated from Konsta 5.6.0 (MIT) and Tailwind CSS; do not edit directly. */\n' + root.toString();
await writeFile(outputs, generated);
