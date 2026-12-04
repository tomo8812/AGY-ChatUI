import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {describe,it,expect} from 'vitest';
import {assertProductionModulePaths,assertProductionModuleContent} from '../../web/build/production-boundary.js';

const ROOT=path.resolve(import.meta.dirname,'../..');
const WEB=path.join(ROOT,'web/src');
const WORKSPACE='web/src/components/ArtifactWorkspace/';
const REGISTRY=WORKSPACE+'modules/registry.ts';
const SHELL=WORKSPACE+'WorkspaceShell.tsx';
const MODULES=WORKSPACE+'modules/';
function walk(dir:string):string[]{
  return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{
    const file=path.join(dir,entry.name);
    return entry.isDirectory()?walk(file):/\.[jt]sx?$/.test(file)&&!file.endsWith('.d.ts')?[file]:[];
  });
}
const rel=(file:string)=>path.relative(ROOT,file).split(path.sep).join('/');
type Graph=Map<string,Set<string>>;
function graphFromSources(sources:Map<string,string>):Graph{
  const graph:Graph=new Map();
  for(const [file,source]of sources){
    const sf=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
    const edges=new Set<string>();graph.set(file,edges);
    function add(spec:string){
      if(!spec.startsWith('.'))return;
      const stem=path.posix.normalize(path.posix.join(path.posix.dirname(file),spec.replace(/\.js$/,'')));
      for(const resolved of [stem,stem+'.ts',stem+'.tsx',stem+'/index.ts',stem+'/index.tsx']){
        if(sources.has(resolved)){edges.add(resolved);break}
      }
    }
    function visit(node:ts.Node){
      if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)&&!node.importClause?.isTypeOnly){
        const bindings=node.importClause?.namedBindings;
        if(!node.importClause?.name&&bindings&&ts.isNamedImports(bindings)&&bindings.elements.length>0&&bindings.elements.every(e=>e.isTypeOnly))return;
        add(node.moduleSpecifier.text);
      }
      if(ts.isExportDeclaration(node)&&node.moduleSpecifier&&ts.isStringLiteral(node.moduleSpecifier)&&!node.isTypeOnly)add(node.moduleSpecifier.text);
      if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&node.arguments.length===1&&ts.isStringLiteral(node.arguments[0]))add(node.arguments[0].text);
      ts.forEachChild(node,visit);
    }
    visit(sf);
  }
  return graph;
}
function checkWorkspace(graph:Graph):string[]{
  const violations:string[]=[];
  const formats=[...graph.keys()].filter(file=>file.startsWith(MODULES)&&file!==REGISTRY);
  function reach(start:string,forbidden:Set<string>,allowRegistry:boolean){
    const visited=new Set<string>(),active=new Set<string>();
    function dfs(file:string,chain:string[]){
      if(allowRegistry&&file===REGISTRY)return;
      if(active.has(file)){violations.push('cycle: '+[...chain,file].join(' -> '));return}
      if(visited.has(file))return;
      if(forbidden.has(file)){violations.push('reverse/cross dependency: '+[...chain,file].join(' -> '));return}
      visited.add(file);active.add(file);
      for(const target of graph.get(file)??[])dfs(target,[...chain,file]);
      active.delete(file);
    }
    dfs(start,[]);
  }
  reach(SHELL,new Set(formats),true);
  for(const format of formats)reach(format,new Set(formats.filter(f=>f!==format)),false);
  return violations;
}
function checkPdfOwnership(sources:Map<string,string>):string[]{
  const out:string[]=[];
  const expected='web/src/components/shared-ui/document/PdfCanvasCore.tsx';
  const owners:string[]=[];
  for(const [file,source]of sources){
    const sf=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true,file.endsWith('x')?ts.ScriptKind.TSX:ts.ScriptKind.TS);
    function visit(node:ts.Node){
      if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword&&node.arguments.length===1&&ts.isStringLiteral(node.arguments[0])&&node.arguments[0].text==='pdfjs-dist')owners.push(file);
      if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)&&node.moduleSpecifier.text==='pdfjs-dist'&&!node.importClause?.isTypeOnly)owners.push(file);
      ts.forEachChild(node,visit);
    }
    visit(sf);
  }
  if(owners.length!==1||owners[0]!==expected)out.push('PDF.js ownership: '+owners.join(', '));
  return out;
}
const LEGACY_CSS_SELECTORS = [
  '.viewer-modal',
  '.viewer-body-pdf',
  '.pptx-viewer-wrap',
  '.viewer-title-group',
  '.viewer-footer',
  '.viewer-footer-actions',
  '.viewer-search-row',
  '.viewer-truncation-bar',
  '.viewer-code-pre',
  '.viewer-img',
  '.viewer-video',
  '.viewer-table-scroll',
  '.viewer-pagination',
  '.viewer-image-error',
  '.viewer-link-error',
  '.viewer-project-select',
  '.media-zoom-wrap',
  '.media-zoom-toolbar',
  '.media-zoom-scroll',
  '.media-zoom-canvas',
  '.code-viewer-controls',
];

function checkLegacyRemovalAndOwnership(sources: Map<string, string>, cssSources: Map<string, string>): string[] {
  const violations: string[] = [];

  // 1. Legacy ArtifactViewerModal & PR3A migration shims must not exist or be aliased
  for (const [file, source] of sources) {
    if (file.includes('ArtifactViewerModal')) {
      violations.push(`legacy-file: ${file}`);
    }
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    function visit(node: ts.Node) {
      if (ts.isIdentifier(node) && (node.text === 'ArtifactViewerModal' || node.text === 'prototypeModuleFor')) {
        violations.push(`legacy-symbol: ${file} references/exports ${node.text}`);
      }
      // Single canonical UnifiedViewerZoomShell definition
      if (
        (ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) &&
        node.name &&
        ts.isIdentifier(node.name) &&
        node.name.text === 'UnifiedViewerZoomShell' &&
        file !== 'web/src/components/UnifiedViewerZoomShell.tsx'
      ) {
        violations.push(`duplicate-zoom-shell: ${file}`);
      }
      // Single ownership of shared-ui chart/diagram/editor engines
      const spec =
        ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && !node.importClause?.isTypeOnly
          ? node.moduleSpecifier.text
          : ts.isCallExpression(node) &&
              node.expression.kind === ts.SyntaxKind.ImportKeyword &&
              node.arguments.length === 1 &&
              ts.isStringLiteral(node.arguments[0])
            ? node.arguments[0].text
            : null;
      if (spec) {
        if ((spec === 'd3-scale' || spec === 'd3-shape') && !file.startsWith('web/src/components/shared-ui/chart/')) {
          violations.push(`duplicate-chart-engine: ${file} imports ${spec}`);
        }
        if (spec === '@dagrejs/dagre' && !file.startsWith('web/src/components/shared-ui/diagram/')) {
          violations.push(`duplicate-diagram-engine: ${file} imports ${spec}`);
        }
        if (spec.startsWith('@codemirror/') && !file.startsWith('web/src/components/shared-ui/editor/')) {
          violations.push(`duplicate-editor-engine: ${file} imports ${spec}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }

  // 2. Legacy ArtifactViewerModal CSS selectors must not remain
  for (const [file, css] of cssSources) {
    for (const sel of LEGACY_CSS_SELECTORS) {
      const escaped = sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`${escaped}(?![\\w-])`);
      if (re.test(css)) {
        violations.push(`legacy-css: ${file} defines ${sel}`);
      }
    }
  }

  return violations;
}

const UX09_FORBIDDEN_RE =
  /\b(PR\s*[1-4][AB]?|ARCH-\d+|FUNC-\d+|MCP-\d+|PIN-\d+|RICH-\d+|RICH-ARCH-\d+|UX-\d+|PERF-\d+|SEC-\d+|NEG-\d+|ACP-\d+|artifact_list|artifact_capabilities|artifact_create|artifact_get_structure|artifact_read_range|artifact_edit|artifact_batch_edit|artifact_render|artifact_verify|artifact_export|artifact_history|artifact_restore|artifact_restore_bundle|edit_request_list|edit_request_get|edit_request_mark_applied|rich_capabilities|rich_validate|rich_create|rich_get|rich_update|rich_save_as_artifact|agy_artifact)\b/;

function collectRenderedStrings(expr: ts.Node, out: string[]): void {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    out.push(expr.text);
    return;
  }
  if (ts.isTemplateExpression(expr)) {
    out.push(expr.head.text);
    for (const span of expr.templateSpans) {
      collectRenderedStrings(span.expression, out);
      out.push(span.literal.text);
    }
    return;
  }
  if (ts.isConditionalExpression(expr)) {
    collectRenderedStrings(expr.whenTrue, out);
    collectRenderedStrings(expr.whenFalse, out);
    return;
  }
  if (ts.isBinaryExpression(expr) && (expr.operatorToken.kind === ts.SyntaxKind.BarBarToken || expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken || expr.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || expr.operatorToken.kind === ts.SyntaxKind.PlusToken)) {
    collectRenderedStrings(expr.left, out);
    collectRenderedStrings(expr.right, out);
    return;
  }
  if (ts.isParenthesizedExpression(expr)) {
    collectRenderedStrings(expr.expression, out);
  }
}

function checkUx09OutputBoundary(sources: Map<string, string>): string[] {
  const violations: string[] = [];
  for (const [file, source] of sources) {
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    function visit(node: ts.Node) {
      if (ts.isJsxText(node)) {
        const text = node.getText(sf).trim();
        if (text && UX09_FORBIDDEN_RE.test(text)) {
          violations.push(`ux09-jsx-text: ${file}: "${text.slice(0, 80)}"`);
        }
      } else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
        const strings: string[] = [];
        collectRenderedStrings(node.expression, strings);
        for (const text of strings) {
          if (UX09_FORBIDDEN_RE.test(text)) {
            violations.push(`ux09-jsx-expr: ${file}: "${text.slice(0, 80)}"`);
          }
        }
      } else if (ts.isJsxAttribute(node) && node.initializer) {
        const attrName = node.name.getText(sf);
        if (attrName === 'title' || attrName === 'aria-label' || attrName === 'placeholder' || attrName === 'alt') {
          if (ts.isStringLiteral(node.initializer)) {
            if (UX09_FORBIDDEN_RE.test(node.initializer.text)) {
              violations.push(`ux09-jsx-attr: ${file} ${attrName}="${node.initializer.text.slice(0, 80)}"`);
            }
          } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
            const strings: string[] = [];
            collectRenderedStrings(node.initializer.expression, strings);
            for (const text of strings) {
              if (UX09_FORBIDDEN_RE.test(text)) {
                violations.push(`ux09-jsx-attr-expr: ${file} ${attrName}="${text.slice(0, 80)}"`);
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }
  return violations;
}

function walkCss(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name);
    return entry.isDirectory() ? walkCss(file) : file.endsWith('.css') ? [file] : [];
  });
}

describe('Frontend Architecture Permanent Invariants (ARCH-11, ARCH-12, RICH-ARCH-01, UX-09, UX-10) & Inspector Meta-Tests (NEG-03, NEG-04, NEG-11)',()=>{
  it('Permanent Invariants (L1 — ARCH-11 / ARCH-12 / RICH-ARCH-01): registry-removal dependency graph and single engine/shell ownership',()=>{
    const sources=new Map(walk(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    const cssSources=new Map(walkCss(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    const graph=graphFromSources(sources);
    expect(graph.has(REGISTRY)).toBe(true);
    expect(checkWorkspace(graph)).toEqual([]);
    expect(checkPdfOwnership(sources)).toEqual([]);
    const permanentViolations = checkLegacyRemovalAndOwnership(sources, cssSources).filter(
      (v) => !v.startsWith('legacy-symbol:') && !v.startsWith('legacy-css:'),
    );
    expect(permanentViolations).toEqual([]);
  });
  it('Unified viewer boundary (L1 — ARCH-12): zero legacy ArtifactViewerModal, legacy CSS, transition shims, or deprecated PPTX wrapper',()=>{
    const sources=new Map(walk(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    const cssSources=new Map(walkCss(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    const migrationViolations = checkLegacyRemovalAndOwnership(sources, cssSources).filter(
      (v) => v.startsWith('legacy-symbol:') || v.startsWith('legacy-css:'),
    );
    expect(migrationViolations).toEqual([]);
    expect(fs.existsSync(path.join(WEB,'components/ArtifactViewerModal.tsx'))).toBe(false);
    const legacyArtifactsSrc = fs.readFileSync(path.join(ROOT, 'server/src/files/artifacts.ts'), 'utf8');
    expect(legacyArtifactsSrc).not.toContain('convertPresentationToPdfCached');
  });
  it('NEG-04 (L1 Meta-Test — ARCH-11 inspector false-negative prevention): catches transitive shell bypass, cross-format import, direct cycle, and format->registry->format cycle',()=>{
    const a=MODULES+'Alpha.tsx',b=MODULES+'Beta.tsx',helper=WORKSPACE+'helper.ts';
    const sources=new Map([[SHELL,"import './helper'"],[helper,"import './modules/Alpha'"],[a,"import './Beta'"],[b,"import '../helper'"],[REGISTRY,"import './Alpha';import './Beta'"]]);
    const violations=checkWorkspace(graphFromSources(sources));
    expect(violations.some(v=>v.includes('reverse/cross dependency')&&v.includes(helper))).toBe(true);
    const cycle=new Map([[SHELL,"import './helper'"],[helper,"import './WorkspaceShell'"],[REGISTRY,'']]);
    expect(checkWorkspace(graphFromSources(cycle)).some(v=>v.startsWith('cycle:'))).toBe(true);
    const registryCycle=new Map([[SHELL,"import './modules/registry'"],[REGISTRY,"import './Alpha';import './Beta'"],[a,"import './registry'"],[b,'']]);
    const registryViolations=checkWorkspace(graphFromSources(registryCycle));
    expect(registryViolations.some(v=>v.startsWith('cycle:')&&v.includes(REGISTRY)&&v.includes(a))).toBe(true);
    expect(registryViolations.some(v=>v.startsWith('reverse/cross dependency:')&&v.includes(REGISTRY)&&v.includes(b))).toBe(true);
  });
  it('NEG-03 (L1 Meta-Test — duplicate/legacy inspector false-negative prevention): detects duplicates injected alongside real canonical owners and legacy CSS',()=>{
    const realSources=new Map(walk(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    const realCss=new Map(walkCss(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    expect(checkPdfOwnership(realSources)).toEqual([]);
    expect(checkLegacyRemovalAndOwnership(realSources, realCss)).toEqual([]);

    const dupPdfSources = new Map(realSources);
    dupPdfSources.set('web/src/components/ArtifactWorkspace/modules/DuplicatePdf.tsx', "import('pdfjs-dist'); export const dup = 1;");
    expect(checkPdfOwnership(dupPdfSources).some(v => v.includes('DuplicatePdf.tsx'))).toBe(true);

    const mutatedSources = new Map(realSources);
    mutatedSources.set('web/src/components/LegacyAlias.tsx', 'const Modal = () => null; export { Modal as ArtifactViewerModal };');
    mutatedSources.set('web/src/components/CopyZoom.tsx', 'export function UnifiedViewerZoomShell() { return null; }');
    mutatedSources.set('web/src/components/ArtifactWorkspace/modules/BadChart.tsx', "import { scaleLinear } from 'd3-scale'; export const s = scaleLinear;");
    mutatedSources.set('web/src/components/ArtifactWorkspace/modules/BadEditor.tsx', "import { EditorView } from '@codemirror/view'; export const v = EditorView;");
    mutatedSources.set('web/src/components/ArtifactWorkspace/modules/BadDiagram.tsx', "import dagre from '@dagrejs/dagre'; export const d = dagre;");
    const mutatedCss = new Map(realCss);
    mutatedCss.set('web/src/styles/leaked.css', '.viewer-modal { max-width: 900px; }');

    const violations = checkLegacyRemovalAndOwnership(mutatedSources, mutatedCss);
    expect(violations.some(v => v.startsWith('legacy-symbol:'))).toBe(true);
    expect(violations.some(v => v.startsWith('duplicate-zoom-shell:'))).toBe(true);
    expect(violations.some(v => v.startsWith('duplicate-chart-engine:'))).toBe(true);
    expect(violations.some(v => v.startsWith('duplicate-editor-engine:'))).toBe(true);
    expect(violations.some(v => v.startsWith('duplicate-diagram-engine:'))).toBe(true);
    expect(violations.some(v => v.startsWith('legacy-css:'))).toBe(true);
  });
  it('UX-09 (L1 Permanent Output Boundary + Meta-Test): enforces output boundary across all web/src TSX files and catches injected internal leaks (static & dynamic)',()=>{
    const sources=new Map(walk(WEB).map(file=>[rel(file),fs.readFileSync(file,'utf8')]));
    expect(checkUx09OutputBoundary(sources)).toEqual([]);
    const leaked = new Map([
      ['web/src/components/Leaked.tsx', 'export const C = ({ ok }: { ok: boolean }) => <div title="PR3B debug" aria-label={ok ? "rich_capabilities" : "ok"}>ARCH-01 {`tool: ${"artifact_list"}`}</div>;'],
    ]);
    const violations = checkUx09OutputBoundary(leaked);
    expect(violations.some(v => v.startsWith('ux09-jsx-text:'))).toBe(true);
    expect(violations.some(v => v.startsWith('ux09-jsx-attr:'))).toBe(true);
    expect(violations.some(v => v.startsWith('ux09-jsx-attr-expr:'))).toBe(true);
    expect(violations.some(v => v.startsWith('ux09-jsx-expr:'))).toBe(true);
  });
  it('NEG-11 (L1 Meta-Test — UX-10 production graph inspector): rejects test assets while accepting user-facing code and external dependencies',()=>{
    const fixture=path.join(ROOT,'e2e/fixtures/syntheticAssets.ts');
    expect(()=>assertProductionModulePaths([fixture],ROOT)).toThrow('test-only modules');
    expect(()=>assertProductionModulePaths([path.join(ROOT,'web/src/components/ArtifactWorkspace/index.tsx'),path.join(ROOT,'node_modules/lib/tests/asset.js')],ROOT)).not.toThrow();
  });
  it('NEG-11 (L1 Meta-Test — UX-10 fixture-hygiene inspector): detects hard-coded sample content inside an otherwise ordinary product module',()=>{
    const module='web/src/components/Overview.tsx';
    expect(()=>assertProductionModuleContent(module, "const headline={city:'Tokyo',temperature:25,condition:'Sunny'}")).toThrow('fixed demo data');
    expect(()=>assertProductionModuleContent(module, "const prices=[{ticker:'TEST',price:42,change:2}]")).toThrow('fixed demo data');
    expect(()=>assertProductionModuleContent(module, "const sample={schemaVersion:1,root:{type:'text',content:'Fixed demo'}}")).toThrow('fixed demo data');
    expect(()=>assertProductionModuleContent(module, "const demoRows=[['Sample', 42]]")).toThrow('fixed demo data');
    expect(()=>assertProductionModuleContent(module, "const columns=['Temperature','Condition']; const view={schemaVersion:1,root:reply.root};")).not.toThrow();
  });
});
