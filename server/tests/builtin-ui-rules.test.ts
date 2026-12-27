import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  BUILTIN_ANSWER_STYLE_RULE_FILENAME,
  BUILTIN_ANSWER_STYLE_RULE_REL_PATH,
  BUILTIN_UI_EXAMPLES_RULE_FILENAME,
  BUILTIN_UI_EXAMPLES_RULE_REL_PATH,
  BUILTIN_UI_COMPONENT_RULE_FILENAME,
  BUILTIN_UI_COMPONENT_RULE_REL_PATH,
  BUILTIN_UI_RULE_FILENAME,
  BUILTIN_UI_RULE_REL_PATH,
  buildBuiltinUiRulesMarkdown,
  buildBuiltinUiComponentRulesMarkdown,
  buildBuiltinAnswerStyleMarkdown,
  buildBuiltinUiExamplesMarkdown,
  getBuiltinUiRuleFiles,
  checkBuiltinUiRuleBudget,
  UI_RULE_ALWAYS_BYTES, UI_RULE_ALL_BYTES, UI_RULE_ALL_CHARS,
  syncBuiltinUiRulesToProfile,
} from '../src/rich/builtin-ui-rules.js';
import { props as COMPONENT_PROPS } from '../../shared/component-props.js';
import { COMPONENT_EXAMPLES, COMPONENT_GUIDE, componentEntries, COMPONENT_FIELD_LEGEND } from '../src/rich/intelligent-ui-components.js';
import { buildUiPracticeMarkdown, UI_PRACTICE_EXAMPLES } from '../src/rich/intelligent-ui-practice.js';
import { readComponent, groupInline } from '../../shared/component-tags.js';
import { splitMarkdownWithDeclarativeUi } from '../../shared/rich-declarative-parser.js';
import { nativeProgramBudget } from '../../web/src/components/openui/nativeProgramBudget';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { cardPresentation } from '../../web/src/v87/card-style.mjs';
import { ensureUserDirs } from '../src/files/workspace.js';

import { lookupUiSpec, UI_SPEC_RESULT_BYTES, UI_SPEC_DESCRIPTION, UI_SPEC_TAGS } from '../src/rich/ui-spec-lookup.js';
import { INTELLIGENT_UI_GUIDELINE } from '../src/rich/intelligent-ui-guideline.js';

function spec(key: string) {
  const {text, isError} = lookupUiSpec(key);
  expect(isError, key).toBeUndefined();
  expect(Buffer.byteLength(text), key).toBeLessThanOrEqual(UI_SPEC_RESULT_BYTES);
  return JSON.parse(text);
}

describe('Built-in Global Rules for Declarative Interactive UI', () => {
  it('has a native tool declaration covering all v87 components from shared/component-props.js', () => {
    const md = buildBuiltinUiComponentRulesMarkdown();
    expect(md).toContain('trigger: model_decision');

    const componentNames = Object.keys(COMPONENT_PROPS);
    expect(componentNames.length).toBeGreaterThanOrEqual(70);
    for (const componentName of componentNames) {
      const entry = componentEntries.find(c => c.name === componentName)!;
      const detail = spec(entry.tag);
      expect(detail).toMatchObject({name:componentName, tag:entry.tag, fields:entry.fields, legend: COMPONENT_FIELD_LEGEND});
      expect(detail).not.toHaveProperty('purpose');
      expect(UI_SPEC_DESCRIPTION).toContain(entry.tag + ': ' + entry.fields);
      expect(UI_SPEC_TAGS).toContain(entry.tag);
      expect(md).toContain('- ' + entry.tag + ': ' + entry.purpose);
      expect(UI_SPEC_DESCRIPTION).not.toContain(entry.purpose);
    }

    // Must not reference deprecated MCP-based Rich UI tools, legacy <ui:*> tags, or agy-rich:// URLs
    for (const legacy of ['rich_create', 'rich_capabilities', 'rich_validate', 'rich_get', 'rich_save_as_artifact', 'agy-rich://', '<ui:']) {
      expect(md, `Built-in UI rules must not mention deprecated "${legacy}"`).not.toContain(legacy);
    }
  });

  it('covers the same set of components as the shared parser, and every published example enters the native renderer', () => {
    const md = buildBuiltinUiComponentRulesMarkdown();
    expect(Object.keys(COMPONENT_GUIDE).sort()).toEqual(Object.keys(COMPONENT_PROPS).sort());
    for (const [name, [, fields]] of Object.entries(COMPONENT_GUIDE)) {
      // Each attribute heading must be present exactly once. Splitting on
      // separators deliberately ignores values and nested JSON keys.
      const headers = fields.split(';').flatMap(field => field.trim() === 'D' ? ['disabled'] : field.trim() === 'PAINT' ? ['fill','stroke','strokeWidth','opacity'] : field.trim().split(':', 1)[0].split('/').map(key => key.replace(/!$/, '')));
      expect(headers.sort(), name).toEqual(COMPONENT_PROPS[name].split(' ').sort());
    }
    for (const [i, [label, example]] of COMPONENT_EXAMPLES.entries()) {
      expect(buildBuiltinUiExamplesMarkdown()).toContain(example);
      expect(UI_SPEC_DESCRIPTION).not.toContain(example);
      const parts = splitMarkdownWithDeclarativeUi(example);
      const programs = parts.filter(part => part.kind === 'component');
      expect(programs.length, label).toBeGreaterThan(0);
      for (const {text} of programs) {
        expect(nativeProgramBudget(text, false, {snapshot:{}}), label + ': ' + text).toMatchObject({ok:true});
      }
    }
    // The Antigravity per-file UTF-8 limit is 24,000 bytes after includes.
    for (const { filename, markdown } of getBuiltinUiRuleFiles()) {
      expect(markdown, filename).toMatch(/^---\r?\ntrigger:\s*(always_on|model_decision)\r?\n/);
      expect(Buffer.byteLength(markdown, 'utf8'), filename).toBeLessThanOrEqual(24000);
    }
    expect(spec('box').fields).toContain('aspectRatio:num>0|positive decimal str|"n/d"(n,d>0)');
    expect(spec('svg-text').fields).toContain('size:num(12);fill:color(currentColor);anchor:start|middle|end(start);weight:normal|medium|semibold(normal)');
    expect(spec('html-view').fields).toContain('height:num px>0(clamp1600,omit=content fit)');
    expect(md).not.toContain('Intelligent UI デザイン・回答生成ガイドライン');
    expect(buildBuiltinUiRulesMarkdown()).toContain(BUILTIN_UI_COMPONENT_RULE_FILENAME);
  });

  it('delivers the practical answer-design guidance and admits all published usage examples', () => {
    const base = buildBuiltinUiRulesMarkdown();
    const contract = buildBuiltinUiComponentRulesMarkdown();
    expect(base).toContain(buildUiPracticeMarkdown());
    const examples = buildBuiltinUiExamplesMarkdown();
    expect(base.split('## UI の使い分け')).toHaveLength(2);
    expect(contract).not.toContain('## UI の使い分け');
    expect(base).toContain(BUILTIN_UI_EXAMPLES_RULE_FILENAME);
    expect(examples).not.toContain('ui_component_spec');
    expect(UI_PRACTICE_EXAMPLES).toHaveLength(10);
    for (const [i, [title, description, example]] of UI_PRACTICE_EXAMPLES.entries()) {
      expect(examples).toContain(title);
      expect(examples).toContain(description);
      expect(examples).toContain(example);
      expect(UI_SPEC_DESCRIPTION).not.toContain(example);
      expect(base).not.toContain(example);
      expect(contract).not.toContain(example);
      const parsed = splitMarkdownWithDeclarativeUi(example);
      expect(parsed, title).toHaveLength(1);
      expect(parsed[0], title).toMatchObject({kind:'component'});
      expect(nativeProgramBudget(parsed[0].text, false, {snapshot:{}}), title).toMatchObject({ok:true});
    }
    expect(Buffer.byteLength(base, 'utf8')).toBeLessThanOrEqual(24000);
  });

  it('keeps answer writing separate and gives content design positive, conditional UI guidance', () => {
    const answer = buildBuiltinAnswerStyleMarkdown();
    const ui = buildBuiltinUiRulesMarkdown();
    expect(answer).toContain('段落全体・定義文全体を太字にしない');
    expect(answer).toContain('重要な関係・理由・例外を落とさない');
    expect(answer).not.toContain('UI の使い分け');
    expect(answer).not.toContain('Svg');
    expect(ui).not.toContain('回答の組み立てと文章');
    expect(ui).toContain('関係や対応を文章だけで追う負担があるなら');
    expect(ui).toContain('狭幅では縦主経路、同じ段の並列のみ横');
    expect(ui).toContain('size×表示幅/viewBox幅');
    expect(ui).toContain('横方向に意味があれば維持');
    expect(ui).toContain('図や表を出しただけで読みやすいとはみなさない');
    expect(ui).not.toContain('主目的に合う構造を選び、明示された他の成果も省かない');
    expect(new Set(getBuiltinUiRuleFiles().map(r=>r.filename)).size).toBe(4);
  });

  it('bounds all rule files together even when both on-demand references are selected', () => {
    const files = getBuiltinUiRuleFiles();
    const bytes = files.reduce((n, f) => n + Buffer.byteLength(f.filename + '\n' + f.markdown), 0);
    expect(bytes).toBeLessThanOrEqual(UI_RULE_ALL_BYTES);
    expect(files.reduce((n,f)=>n+[...f.filename+'\n'+f.markdown].length,0)).toBeLessThanOrEqual(UI_RULE_ALL_CHARS);
    expect(files.filter(f => f.markdown.includes('trigger: always_on')).reduce((n,f)=>n+Buffer.byteLength(f.filename+'\n'+f.markdown),0)).toBeLessThanOrEqual(UI_RULE_ALWAYS_BYTES);
    const make = (body: string) => ({filename:'r.md', markdown:'---\ntrigger: always_on\n---\n' + body});
    expect(() => checkBuiltinUiRuleBudget([make('あ'.repeat(8000))])).toThrow(/single-file/);
    expect(() => checkBuiltinUiRuleBudget([make('a'.repeat(10000)), make('b'.repeat(10000))])).toThrow(/19,000/);
    expect(() => checkBuiltinUiRuleBudget([make('see @[more](x.md)')])).toThrow(/include/);
    expect(() => checkBuiltinUiRuleBudget([{filename:'x.md',markdown:'---\ntrigger: model_decision\n---\n'}])).toThrow(/activation/);
    expect(UI_SPEC_TAGS.length).toBe(Object.keys(COMPONENT_PROPS).length);
    const onDemand = (body:string) => ({filename:'r.md',markdown:'---\ntrigger: model_decision\ndescription: "Guide"\n---\n'+body});
    expect(() => checkBuiltinUiRuleBudget([onDemand('あ'.repeat(7500)),onDemand('い'.repeat(7500))])).toThrow(/total product/);
    expect(() => checkBuiltinUiRuleBudget([onDemand('a'.repeat(10000)),onDemand('b'.repeat(10000))])).toThrow(/total product/);
    for (const key of ['unknown', '../settings', 'constructor', '__proto__','guide','examples','catalog']) expect(lookupUiSpec(key).isError).toBe(true);
  });

  it('installs the exact replacement design guideline once, without legacy guidance', () => {
    const md = buildBuiltinUiRulesMarkdown();
    const guideline = INTELLIGENT_UI_GUIDELINE;
    expect(md.split(guideline)).toHaveLength(2);
    expect(buildBuiltinUiComponentRulesMarkdown()).not.toContain(guideline);
    expect(UI_SPEC_DESCRIPTION).not.toContain(guideline);
    // Fingerprint of the supplied text (UTF-8/LF, no trailing newline).
    expect(createHash('sha256').update(guideline).digest('hex'))
      .toBe('f85fd48b41846fea01337776a13a5d5b61a068d9bf9ba5c483c3a234c0cc8310');
    for (const retired of ['基本方針（積極的に見やすい UI を設計する）', '情報タイプ別の推奨コンポーネント',
      '見やすさとレイアウトの原則', '## 記述例']) expect(md).not.toContain(retired);
  });

  it('authors v87 spacing in explicit pixels, preserves visible card outlines and valid Japanese emphasis', () => {
    const md = buildBuiltinUiRulesMarkdown();
    expect(md).toContain('数値 gap/padding');
    expect(md).toContain('padding="16" は 64px');
    expect(UI_SPEC_DESCRIPTION).toContain('variant:soft');
    expect(buildBuiltinUiComponentRulesMarkdown()).toContain('**「方法を比較した」**という結果');
    expect(buildBuiltinUiComponentRulesMarkdown()).toContain('<math inline="true">x^2</math>');
    expect(md).toContain('padding="16px"');
    expect(md).toContain('gap="8px"');
    // The contract describes the renderer; the renderer is not changed to fit the prompt.
    expect(cardPresentation({variant:'soft', padding:16, gap:8}).style)
      .toMatchObject({padding:'64px', gap:'32px'});
    expect(cardPresentation({variant:'outline', padding:'16px', gap:'8px'}).style)
      .toMatchObject({padding:'16px', gap:'8px'});

    const timer = '<col><define name="$left" value="60" /><timer :seconds="$left" label="残り時間" /></col>';
    expect(buildBuiltinUiExamplesMarkdown()).toContain(timer);
    expect(readComponent(timer, 0)?.text).toContain('Timer($left,"残り時間")');
  });

  it('preserves native syntax, Markdown boundaries and local action contracts independently of the design policy', () => {
    const rules = buildBuiltinUiRulesMarkdown() + buildBuiltinUiComponentRulesMarkdown();
    expect(UI_SPEC_DESCRIPTION).toContain('minChildWidth:num px');
    expect(rules).toContain('別々の Markdown/UI ブロックで状態を共有しない');
    // Parser fixtures, not UI-design examples injected into every chat.
    const examples = [
      '「**同じ条件で比較すること**」を確認。<badge color="success">確認済み</badge>',
      '- 条件を確認する。',
      '<grid minChildWidth="220" gap="12px"><card variant="outline" padding="16px" gap="8px"><text>例</text></card></grid>',
      '<card variant="soft" padding="16px" gap="12px"><text>資料</text></card>',
      '<list timeline gap="12px"><list-item title="準備" /></list>',
      '<bold>「条件」</bold>を確認する。',
    ].join('\n\n');
    const segments = splitMarkdownWithDeclarativeUi(examples);
    const programs = segments.filter(seg => seg.kind === 'component');
    expect(programs.map(seg => seg.text.match(/^root = (\w+)/)?.[1])).toEqual(['Badge','Grid','Card','List','Bold']);
    for (const program of programs) expect(nativeProgramBudget(program.text), program.text).toMatchObject({ok:true});
    expect(programs.map(seg => seg.inline)).toEqual([true,false,false,false,true]);
    const blocks = groupInline(segments);
    const first = blocks[0];
    expect(first).toMatchObject({kind:'markdown',widgets:[{kind:'component',inline:true,text:expect.stringContaining('Badge(')}]});
    // Exercise the actual Markdown parse contract rather than searching source
    // strings: CJK quote boundaries keep emphasis and native inline widgets.
    if(first.kind !== 'markdown') throw Error('Expected ordinary prose before the comparison');
    const tree = fromMarkdown(first.text);
    expect(tree.children).toContainEqual(expect.objectContaining({type:'paragraph',children:expect.arrayContaining([
      expect.objectContaining({type:'strong',children:[expect.objectContaining({type:'text',value:'同じ条件で比較すること'})]})
    ])}));
    expect(tree.children).toContainEqual(expect.objectContaining({type:'list'}));
    expect(programs[1].text).toContain('220,"12px"');
    expect(programs[3].text).toContain('"12px"');
    const actionDemo = [
      '<col><define name="$copies" value="100" />',
      '<button :action="Action([@Set($copies, $copies + 1)])">追加</button>',
      '<button :action="Action([@ToAssistant(&quot;送信する本文&quot;)])">確認する</button>',
      '<text :text="$copies * 120 + &quot;円&quot;" />',
      '</col>',
    ].join('');
    for(const fragment of [
      '<button :action="Action([@Set($copies, $copies + 1)])">追加</button>',
      '<button :action="Action([@ToAssistant(&quot;送信する本文&quot;)])">確認する</button>',
      ':text="$copies * 120 + &quot;円&quot;"',
    ]) expect(rules).toContain(fragment);
    const actionProgram = readComponent(actionDemo,0)?.text;
    expect(actionProgram).toBeDefined();
    expect(nativeProgramBudget(actionProgram!)).toMatchObject({ok:true});
    const optionDemo = '<col><define name="$pick" value="&quot;A&quot;" /><radio-group :value="$pick" options=\'["A","B"]\' /></col>';
    const optionProgram = readComponent(optionDemo,0)?.text;
    expect(optionProgram).toContain('["A","B"]');
    expect(nativeProgramBudget(optionProgram!)).toMatchObject({ok:true});
  });

  it('syncBuiltinUiRulesToProfile creates, updates only built-in rule, is idempotent, and preserves user rules', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ui-rules-'));
    try {
      const profileDir = path.join(tmpDir, 'profile');
      const userRulePath = path.join(profileDir, '.gemini', 'config', 'rules', 'my-custom-rule.md');
      fs.mkdirSync(path.dirname(userRulePath), { recursive: true });
      fs.writeFileSync(userRulePath, '---\ntrigger: always_on\n---\nUser custom rule content\n', 'utf8');

      // First sync writes the built-in rule
      const first = syncBuiltinUiRulesToProfile(profileDir);
      expect(first.updated).toBe(true);
      expect(first.filePath).toBe(path.join(profileDir, BUILTIN_UI_RULE_REL_PATH));
      expect(fs.readFileSync(first.filePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());

      const componentFile = path.join(profileDir, BUILTIN_UI_COMPONENT_RULE_REL_PATH);
      expect(fs.readFileSync(componentFile, 'utf8')).toBe(buildBuiltinUiComponentRulesMarkdown());
      const answerFile = path.join(profileDir, BUILTIN_ANSWER_STYLE_RULE_REL_PATH);
      const exampleFile = path.join(profileDir, BUILTIN_UI_EXAMPLES_RULE_REL_PATH);
      expect(fs.readFileSync(answerFile, 'utf8')).toBe(buildBuiltinAnswerStyleMarkdown());
      expect(fs.readFileSync(exampleFile, 'utf8')).toBe(buildBuiltinUiExamplesMarkdown());

      // Second sync is a no-op
      const second = syncBuiltinUiRulesToProfile(profileDir);
      expect(second.updated).toBe(false);

      // Outdated built-in rule is updated on next sync
      fs.writeFileSync(first.filePath, 'outdated content', 'utf8');
      const third = syncBuiltinUiRulesToProfile(profileDir);
      expect(third.updated).toBe(true);
      expect(fs.readFileSync(first.filePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());

      // The sibling rule can also be repaired without changing the guide.
      fs.writeFileSync(componentFile, 'outdated component rule', 'utf8');
      const fourth = syncBuiltinUiRulesToProfile(profileDir);
      expect(fourth.updated).toBe(true);
      expect(fs.readFileSync(first.filePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());
      expect(fs.readFileSync(componentFile, 'utf8')).toBe(buildBuiltinUiComponentRulesMarkdown());

      // Each new sibling can also be repaired without mutating any other file.
      for (const ruleFile of [answerFile, exampleFile]) {
        fs.appendFileSync(ruleFile, '\nstale version', 'utf8');
        expect(syncBuiltinUiRulesToProfile(profileDir).updated).toBe(true);
        for (const { filename, markdown } of getBuiltinUiRuleFiles()) {
          expect(fs.readFileSync(path.join(profileDir, '.gemini', 'config', 'rules', filename), 'utf8')).toBe(markdown);
        }
      }
      expect(syncBuiltinUiRulesToProfile(profileDir).updated).toBe(false);
      // User's own rule file is completely untouched
      expect(fs.readFileSync(userRulePath, 'utf8')).toBe(
        '---\ntrigger: always_on\n---\nUser custom rule content\n'
      );
      const ruleFiles = fs.readdirSync(path.join(profileDir, '.gemini', 'config', 'rules')).sort();
      expect(ruleFiles).toEqual([BUILTIN_ANSWER_STYLE_RULE_FILENAME, BUILTIN_UI_COMPONENT_RULE_FILENAME, BUILTIN_UI_EXAMPLES_RULE_FILENAME, BUILTIN_UI_RULE_FILENAME, 'my-custom-rule.md'].sort());
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('does not replace a user rule or any old rule if a new reserved name collides', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rule-name-conflict-'));
    try {
      const rulesDir = path.join(tmpDir, '.gemini', 'config', 'rules');
      fs.mkdirSync(rulesDir, {recursive:true});
      const legacyPath=path.join(tmpDir, BUILTIN_UI_RULE_REL_PATH);
      fs.writeFileSync(legacyPath,'unchanged old rule');
      for (const name of [BUILTIN_ANSWER_STYLE_RULE_FILENAME, BUILTIN_UI_EXAMPLES_RULE_FILENAME]) {
        const userFile = path.join(rulesDir, name);
        fs.writeFileSync(userFile, '---\ntrigger: always_on\n---\nUser-written guidance\n');
        expect(() => syncBuiltinUiRulesToProfile(tmpDir)).toThrow(name);
        expect(fs.readFileSync(userFile,'utf8')).toContain('User-written guidance');
        expect(fs.readFileSync(legacyPath,'utf8')).toBe('unchanged old rule');
        fs.unlinkSync(userFile);
      }
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(true);
    } finally {
      fs.rmSync(tmpDir,{recursive:true,force:true});
    }
  });

  it('uses atomic no-clobber publication if a new rule name is created after preflight', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rule-name-race-'));
    const originalLink = fs.linkSync.bind(fs);
    const expectedRule = getBuiltinUiRuleFiles().find(r=>r.filename===BUILTIN_ANSWER_STYLE_RULE_FILENAME)!;
    const targetPath = path.join(tmpDir, BUILTIN_ANSWER_STYLE_RULE_REL_PATH);
    const legacy = path.join(tmpDir, BUILTIN_UI_RULE_REL_PATH);
    fs.mkdirSync(path.dirname(legacy), {recursive:true});
    fs.writeFileSync(legacy, 'old managed guide');
    const userRule = '---\ntrigger: always_on\n---\nConcurrent user content\n';
    const spy = vi.spyOn(fs,'linkSync').mockImplementationOnce((source,target)=>{
      expect(String(target)).toBe(targetPath);
      fs.writeFileSync(target, userRule, {flag:'wx'});
      originalLink(source,target);
    });
    try{
      expect(() => syncBuiltinUiRulesToProfile(tmpDir)).toThrow(BUILTIN_ANSWER_STYLE_RULE_FILENAME);
      expect(fs.readFileSync(targetPath,'utf8')).toBe(userRule);
      expect(fs.readFileSync(legacy,'utf8')).toBe('old managed guide');
      // Concurrent publication of an identical managed file is idempotent.
      fs.unlinkSync(targetPath);
      spy.mockImplementationOnce((source,target)=>{
        expect(String(target)).toBe(targetPath);
        fs.writeFileSync(target, expectedRule.markdown, {flag:'wx'});
        originalLink(source,target);
      });
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(true);
      expect(fs.readFileSync(targetPath,'utf8')).toBe(expectedRule.markdown);
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(false);
      expect(fs.readdirSync(path.dirname(targetPath)).some(name=>name.endsWith('.tmp'))).toBe(false);
    } finally {
      spy.mockRestore();
      fs.rmSync(tmpDir,{recursive:true,force:true});
    }
  });

  it('preserves the actual file when an owned rule is replaced concurrently during update', () => {
    const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-rule-update-race-'));
    const expected=getBuiltinUiRuleFiles().find(r=>r.filename===BUILTIN_ANSWER_STYLE_RULE_FILENAME)!;
    const target=path.join(tmpDir,BUILTIN_ANSWER_STYLE_RULE_REL_PATH);
    const originalRename=fs.renameSync.bind(fs);
    const recoveryRoot=path.join(tmpDir,'.agy-rule-recovery');
    const originalUser='---\ntrigger: always_on\n---\nReplaced by user\n';
    const newerUser='---\ntrigger: always_on\n---\nSecond user edit\n';
    const spy=vi.spyOn(fs,'renameSync');
    try{
      syncBuiltinUiRulesToProfile(tmpDir);
      fs.appendFileSync(target,'\nstale owned guide');
      spy.mockImplementationOnce((source,dest)=>{
        expect(String(source)).toBe(target);
        fs.writeFileSync(source,originalUser);
        originalRename(source,dest);
      });
      expect(()=>syncBuiltinUiRulesToProfile(tmpDir)).toThrow(BUILTIN_ANSWER_STYLE_RULE_FILENAME);
      expect(fs.readFileSync(target,'utf8')).toBe(originalUser);
      expect(fs.readdirSync(recoveryRoot)).toEqual([]);

      // A second user edit claims the name before restoration. Keep both
      // versions: never overwrite that newer file or lose the one just moved.
      fs.writeFileSync(target,expected.markdown+'\nstale owned guide');
      spy.mockImplementationOnce((source,dest)=>{
        expect(String(source)).toBe(target);
        fs.writeFileSync(source,originalUser);
        originalRename(source,dest);
        fs.writeFileSync(source,newerUser,{flag:'wx'});
      });
      expect(()=>syncBuiltinUiRulesToProfile(tmpDir)).toThrow('保管しています');
      expect(fs.readFileSync(target,'utf8')).toBe(newerUser);
      const recoveries=fs.readdirSync(recoveryRoot);
      expect(recoveries).toHaveLength(1);
      expect(fs.readFileSync(path.join(recoveryRoot,recoveries[0],'original'),'utf8')).toBe(originalUser);
      expect(()=>syncBuiltinUiRulesToProfile(tmpDir)).toThrow('保管しています');
      expect(fs.readFileSync(target,'utf8')).toBe(newerUser);
    } finally {
      spy.mockRestore();
      fs.rmSync(tmpDir,{recursive:true,force:true});
    }
  });

  it('recovers an interrupted update and converges with a concurrent identical managed update', () => {
    const tmpDir=fs.mkdtempSync(path.join(os.tmpdir(),'agy-rule-recovery-'));
    const expected=getBuiltinUiRuleFiles().find(r=>r.filename===BUILTIN_ANSWER_STYLE_RULE_FILENAME)!;
    const target=path.join(tmpDir,BUILTIN_ANSWER_STYLE_RULE_REL_PATH);
    const originalLink=fs.linkSync.bind(fs);
    const root=path.dirname(target);
    const recoveryRoot=path.join(tmpDir,'.agy-rule-recovery');
    const spy=vi.spyOn(fs,'linkSync');
    try{
      syncBuiltinUiRulesToProfile(tmpDir);
      fs.appendFileSync(target,'\nstale version');
      spy.mockImplementationOnce((source,dest)=>{
        expect(String(dest)).toBe(target);
        fs.writeFileSync(dest,expected.markdown,{flag:'wx'});
        originalLink(source,dest);
      });
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(false);
      expect(fs.readFileSync(target,'utf8')).toBe(expected.markdown);
      expect(fs.readdirSync(recoveryRoot)).toEqual([]);
      if(process.platform!=='win32') expect(fs.statSync(recoveryRoot).mode&0o777).toBe(0o700);
      expect(fs.readdirSync(root).sort()).toEqual(getBuiltinUiRuleFiles().map(r=>r.filename).sort());

      // A prior process was interrupted after moving a user's replacement.
      // The recovery must restore the unknown content, not generate over it.
      const deadDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-2147483647-unknown-'));
      const previous=path.join(deadDir,'original');
      const prior='---\ntrigger: always_on\n---\nInterrupted user content\n';
      fs.unlinkSync(target);
      fs.writeFileSync(previous,prior);
      expect(()=>syncBuiltinUiRulesToProfile(tmpDir)).toThrow(expected.filename);
      expect(fs.readFileSync(target,'utf8')).toBe(prior);
      expect(fs.existsSync(deadDir)).toBe(false);

      // A crash after publishing an identical managed rule leaves only
      // an obsolete owned recovery file. It is safe to remove on retry.
      fs.writeFileSync(target,expected.markdown);
      const ownedDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-2147483647-unknown-'));
      fs.writeFileSync(path.join(ownedDir,'original'),expected.markdown+'\nstale version');
      fs.writeFileSync(path.join(ownedDir,'published-sha256'),createHash('sha256').update(expected.markdown).digest('hex'));
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(false);
      expect(fs.existsSync(ownedDir)).toBe(false);

      // A -> B publication completed, but cleanup was interrupted; C starts
      // with a different expected payload. The journal proves B was the
      // previously published managed version, so ordinary C update proceeds.
      const rolledDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-2147483647-unknown-'));
      const versionB=expected.markdown+'\nprevious release B';
      fs.writeFileSync(path.join(rolledDir,'original'),expected.markdown+'\nrelease A');
      fs.writeFileSync(path.join(rolledDir,'published-sha256'),createHash('sha256').update(versionB).digest('hex'));
      fs.writeFileSync(target,versionB);
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(true);
      expect(fs.readFileSync(target,'utf8')).toBe(expected.markdown);
      expect(fs.existsSync(rolledDir)).toBe(false);

      // Two recovering processes scan the same interrupted journal. The
      // first restores and cleans it just before the second attempts link.
      const concurrentDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-2147483647-unknown-'));
      const concurrentOriginal=path.join(concurrentDir,'original');
      fs.writeFileSync(concurrentOriginal,expected.markdown);
      fs.unlinkSync(target);
      spy.mockImplementationOnce((source,dest)=>{
        expect(String(source)).toBe(concurrentOriginal);
        originalLink(source,dest); // first process completed the restoration
        fs.rmSync(concurrentDir,{recursive:true,force:true});
        originalLink(source,dest); // second process observes the missing original
      });
      expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(false);
      expect(fs.readFileSync(target,'utf8')).toBe(expected.markdown);
      expect(fs.existsSync(concurrentDir)).toBe(false);

      // Also cover a successful publication whose recovery is removed by
      // another process between the second link's EEXIST and journal reads.
      const cleanedDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-2147483647-unknown-'));
      const cleanedOriginal=path.join(cleanedDir,'original');
      fs.writeFileSync(cleanedOriginal,expected.markdown+'\nstale version');
      fs.writeFileSync(path.join(cleanedDir,'published-sha256'),createHash('sha256').update(expected.markdown).digest('hex'));
      const originalLstat=fs.lstatSync.bind(fs);
      const lstatSpy=vi.spyOn(fs,'lstatSync').mockImplementation(((file:fs.PathLike, options?: unknown)=>{
        if(String(file)===target && fs.existsSync(cleanedOriginal)) {
          fs.rmSync(cleanedDir,{recursive:true,force:true});
        }
        return originalLstat(file,options as never);
      }) as typeof fs.lstatSync);
      try { expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(false); }
      finally { lstatSpy.mockRestore(); }
      expect(fs.readFileSync(target,'utf8')).toBe(expected.markdown);
      expect(fs.existsSync(cleanedDir)).toBe(false);

      if(process.platform==='linux') {
        const stat=fs.readFileSync('/proc/'+process.pid+'/stat','utf8');
        const start=stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/)[19];
        // A live worker (including the same host PID) keeps its moved file.
        const liveDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-'+process.pid+'-'+start+'-'));
        fs.writeFileSync(path.join(liveDir,'original'),expected.markdown+'\nstale version');
        fs.unlinkSync(target);
        expect(syncBuiltinUiRulesToProfile(tmpDir).updated).toBe(true);
        expect(fs.readFileSync(target,'utf8')).toBe(expected.markdown);
        expect(fs.existsSync(liveDir)).toBe(true);
        fs.rmSync(liveDir,{recursive:true,force:true});
        // Same PID, different start time: actually an interrupted old worker.
        const reusedDir=fs.mkdtempSync(path.join(recoveryRoot,'agy-rule-recovery-'+expected.filename+'-'+process.pid+'-0-'));
        fs.writeFileSync(path.join(reusedDir,'original'),prior);
        fs.unlinkSync(target);
        expect(()=>syncBuiltinUiRulesToProfile(tmpDir)).toThrow(expected.filename);
        expect(fs.readFileSync(target,'utf8')).toBe(prior);
        expect(fs.existsSync(reusedDir)).toBe(false);
      }
    } finally {
      spy.mockRestore();
      fs.rmSync(tmpDir,{recursive:true,force:true});
    }
  });

  it('ensureUserDirs automatically installs built-in UI rule in new user profiles', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-user-env-rules-'));
    try {
      const { profileDir } = ensureUserDirs({
        profilesRoot: path.join(tmpDir, 'profiles'),
        workspacesRoot: path.join(tmpDir, 'workspaces'),
        projectsRoot: path.join(tmpDir, 'projects'),
        userId: 'user-1',
      });
      const rulePath = path.join(profileDir, BUILTIN_UI_RULE_REL_PATH);
      expect(fs.existsSync(rulePath)).toBe(true);
      expect(fs.readFileSync(path.join(profileDir, BUILTIN_UI_COMPONENT_RULE_REL_PATH), 'utf8')).toBe(buildBuiltinUiComponentRulesMarkdown());
      expect(fs.readFileSync(rulePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());
      expect(fs.readFileSync(path.join(profileDir, BUILTIN_ANSWER_STYLE_RULE_REL_PATH), 'utf8')).toBe(buildBuiltinAnswerStyleMarkdown());
      expect(fs.readFileSync(path.join(profileDir, BUILTIN_UI_EXAMPLES_RULE_REL_PATH), 'utf8')).toBe(buildBuiltinUiExamplesMarkdown());
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('delivers updated agy-chatui-ui.md to existing profiles and chats via both per-chat HOME and strict bwrap', async () => {
    const {
      buildAgyCommandSpec,
      ensurePerChatHomeDir,
      assertChatBuiltinProjection,
      SANDBOX_HOME_MOUNT,
    } = await import('../src/acp/env-isolation.js');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rules-runtime-'));
    try {
      const profileDir = path.join(tmpDir, 'profile');
      const workspaceDir = path.join(tmpDir, 'workspaces', 'chat-1');
      const mockBinDir = path.join(tmpDir, 'bin');
      fs.mkdirSync(path.join(profileDir, '.gemini', 'config', 'rules'), { recursive: true });
      fs.mkdirSync(workspaceDir, { recursive: true });
      fs.mkdirSync(mockBinDir, { recursive: true });
      const fakeBwrap = path.join(mockBinDir, 'bwrap');
      const fakeAgy = path.join(mockBinDir, 'agy');
      fs.writeFileSync(fakeBwrap, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      fs.writeFileSync(fakeAgy, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      // Existing environment with stale built-in rule and user custom rule
      const builtinRulePath = path.join(profileDir, BUILTIN_UI_RULE_REL_PATH);
      const userRulePath = path.join(profileDir, '.gemini', 'config', 'rules', 'user-rule.md');
      fs.writeFileSync(builtinRulePath, 'stale-v0-rule', 'utf8');
      fs.writeFileSync(userRulePath, '---\ntrigger: always_on\n---\nUser rule\n', 'utf8');

      // 1) Per-chat HOME path updates stale built-in rule and exposes it to existing chat
      const chatHome = ensurePerChatHomeDir(profileDir, workspaceDir, null);
      const chatRulePath = path.join(chatHome, BUILTIN_UI_RULE_REL_PATH);
      const installedRule = fs.readFileSync(chatRulePath, 'utf8');
      const componentRulePath = path.join(chatHome, BUILTIN_UI_COMPONENT_RULE_REL_PATH);
      expect(fs.readFileSync(componentRulePath, 'utf8')).toBe(buildBuiltinUiComponentRulesMarkdown());
      const answerRulePath = path.join(chatHome, BUILTIN_ANSWER_STYLE_RULE_REL_PATH);
      const exampleRulePath = path.join(chatHome, BUILTIN_UI_EXAMPLES_RULE_REL_PATH);
      expect(fs.readFileSync(answerRulePath, 'utf8')).toBe(buildBuiltinAnswerStyleMarkdown());
      expect(fs.readFileSync(exampleRulePath, 'utf8')).toBe(buildBuiltinUiExamplesMarkdown());
      for (const ruleFile of [answerRulePath, exampleRulePath]) {
        fs.appendFileSync(ruleFile, '\nstale sibling', 'utf8');
        expect(() => assertChatBuiltinProjection(profileDir, workspaceDir, tmpDir, true)).toThrow();
        syncBuiltinUiRulesToProfile(profileDir);
      }
      expect(() => assertChatBuiltinProjection(profileDir, workspaceDir, tmpDir, true)).not.toThrow();
      fs.writeFileSync(componentRulePath, 'stale component contract', 'utf8');
      expect(() => assertChatBuiltinProjection(profileDir, workspaceDir, tmpDir, true)).toThrow();
      syncBuiltinUiRulesToProfile(profileDir);
      expect(installedRule).toBe(buildBuiltinUiRulesMarkdown());
      expect(installedRule).toContain(buildUiPracticeMarkdown());
      const toolDescriptionRule = installedRule.split('## Tool-call descriptions\n')[1]?.split('\n## ')[0];
      expect(toolDescriptionRule).toContain('`toolSummary`, write its value in the user’s language');
      expect(toolDescriptionRule).not.toContain('`purpose`');
      expect(installedRule).toContain('Do not add fields the tool schema does not define.');
      expect(fs.readFileSync(path.join(chatHome, '.gemini', 'config', 'rules', 'user-rule.md'), 'utf8')).toContain(
        'User rule'
      );

      // 2) Strict bwrap path updates stale built-in rule and bind-mounts .gemini/config/rules
      fs.writeFileSync(builtinRulePath, 'stale-v1-rule', 'utf8');
      const spec = buildAgyCommandSpec({
        config: {
          nodeEnv: 'test',
          host: '127.0.0.1',
          port: 0,
          dataRoot: tmpDir,
          sessionSecret: 'test-secret',
          agyMode: 'cli',
          agyBin: fakeAgy,
          mockAgentPath: '',
          builtinSkillsDir: null,
          docRuntimeDir: null,
          maxConcurrentAcp: 2,
          maxAcpPerUser: 1,
          idleWorkerMs: 60_000,
          allowPublicSignup: true,
          secureCookies: 'never',
          sandboxMode: 'bwrap',
          bwrapBin: fakeBwrap,
          libreOfficeBin: null,
          artifactsCacheRoot: path.join(tmpDir, 'cache'),
        },
        subcommandArgs: ['acp'],
        profileDir,
        workspaceDir,
        enableSandboxBwrap: true,
      });

      expect(spec.sandboxed).toBe(true);
      expect(fs.readFileSync(builtinRulePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());
      expect(fs.readFileSync(path.join(profileDir, BUILTIN_UI_COMPONENT_RULE_REL_PATH), 'utf8')).toBe(buildBuiltinUiComponentRulesMarkdown());
      for (const { filename, markdown } of getBuiltinUiRuleFiles()) {
        expect(fs.readFileSync(path.join(profileDir, '.gemini', 'config', 'rules', filename), 'utf8')).toBe(markdown);
      }
      const argsStr = spec.args.join('\n');
      expect(argsStr).toContain(
        `--bind\n${fs.realpathSync(path.join(profileDir, '.gemini', 'config', 'rules'))}\n${SANDBOX_HOME_MOUNT}/.gemini/config/rules`
      );
      expect(fs.readFileSync(userRulePath, 'utf8')).toContain('User rule');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
