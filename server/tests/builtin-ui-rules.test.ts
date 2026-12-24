import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  BUILTIN_UI_RULE_FILENAME,
  BUILTIN_UI_RULE_REL_PATH,
  buildBuiltinUiRulesMarkdown,
  syncBuiltinUiRulesToProfile,
} from '../src/rich/builtin-ui-rules.js';
import { props as COMPONENT_PROPS } from '../../shared/component-props.js';
import { readComponent, groupInline } from '../../shared/component-tags.js';
import { splitMarkdownWithDeclarativeUi } from '../../shared/rich-declarative-parser.js';
import { nativeProgramBudget } from '../../web/src/components/openui/nativeProgramBudget';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { cardPresentation } from '../../web/src/v87/card-style.mjs';
import { ensureUserDirs } from '../src/files/workspace.js';

describe('Built-in Global Rules for Declarative Interactive UI', () => {
  it('has trigger: always_on frontmatter and covers all v87 components from shared/component-props.js', () => {
    const md = buildBuiltinUiRulesMarkdown();
    expect(md).toMatch(/^---\r?\ntrigger:\s*always_on\r?\n---/);

    const componentNames = Object.keys(COMPONENT_PROPS);
    expect(componentNames.length).toBeGreaterThanOrEqual(70);
    for (const componentName of componentNames) {
      expect(md, `Built-in UI rules must document component "${componentName}"`).toContain(`(${componentName})`);
    }

    // Must not reference deprecated MCP-based Rich UI tools, legacy <ui:*> tags, or agy-rich:// URLs
    for (const legacy of ['rich_create', 'rich_capabilities', 'rich_validate', 'rich_get', 'rich_save_as_artifact', 'agy-rich://', '<ui:']) {
      expect(md, `Built-in UI rules must not mention deprecated "${legacy}"`).not.toContain(legacy);
    }
  });

  it('authors v87 spacing in explicit pixels, preserves visible card outlines and valid Japanese emphasis', () => {
    const md = buildBuiltinUiRulesMarkdown();
    expect(md).toContain('数値 gap/padding');
    expect(md).toContain('padding="16" は 64px');
    expect(md).toContain('variant="soft"` は枠なし');
    expect(md).toContain('「**方法を比較した**」という結果');
    expect(md).toContain('<bold>「方法を比較した」</bold>という結果');
    const samples = md.split('## 記述例')[1];
    const grid = readComponent(samples, samples.indexOf('<grid'));
    expect(grid?.text).toMatch(/,"outline","8px","16px"\)/);
    expect(grid?.text).toMatch(/,null,220,"12px"\)/);
    const simulator = readComponent(samples, samples.lastIndexOf('<card'));
    expect(simulator?.text).toMatch(/,"soft","12px","16px"\)/);
    expect(samples).not.toMatch(/(?:padding|gap)="\d+"/);
    // Authored v87 units are intentionally not clamped or reinterpreted to
    // work around a bad model example. The corrected guide emits px strings.
    expect(cardPresentation({variant:'soft', padding:16, gap:8}).style)
      .toMatchObject({padding:'64px', gap:'32px'});
    expect(cardPresentation({variant:'outline', padding:'16px', gap:'8px'}).style)
      .toMatchObject({padding:'16px', gap:'8px'});

    const timer = '<col><define name="$left" value="60" /><timer :seconds="$left" label="残り時間" /></col>';
    expect(md).toContain(timer);
    expect(readComponent(timer, 0)?.text).toContain('Timer($left,"残り時間")');
  });

  it('makes the generated authoring examples valid native programs and retains Markdown boundaries', () => {
    const rules = buildBuiltinUiRulesMarkdown();
    expect(rules).toContain('UI を使う個数や割合に目標を設けない');
    expect(rules).toContain('長い説明・利点と注意点だけなら普通の見出しと Markdown 箇条書き');
    expect(rules).toContain('時系列でない通常の箇条書き');
    expect(rules).toContain('Grid の minChildWidth は単位なしの数値 px');
    expect(rules).toContain('別々の Markdown/UI ブロックで状態を共有しない');
    const examples = rules.split('## 記述例')[1]!;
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

      // Second sync is a no-op
      const second = syncBuiltinUiRulesToProfile(profileDir);
      expect(second.updated).toBe(false);

      // Outdated built-in rule is updated on next sync
      fs.writeFileSync(first.filePath, 'outdated content', 'utf8');
      const third = syncBuiltinUiRulesToProfile(profileDir);
      expect(third.updated).toBe(true);
      expect(fs.readFileSync(first.filePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());

      // User's own rule file is completely untouched
      expect(fs.readFileSync(userRulePath, 'utf8')).toBe(
        '---\ntrigger: always_on\n---\nUser custom rule content\n'
      );
      const ruleFiles = fs.readdirSync(path.join(profileDir, '.gemini', 'config', 'rules')).sort();
      expect(ruleFiles).toEqual([BUILTIN_UI_RULE_FILENAME, 'my-custom-rule.md']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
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
      expect(fs.readFileSync(rulePath, 'utf8')).toBe(buildBuiltinUiRulesMarkdown());
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('delivers updated agy-chatui-ui.md to existing profiles and chats via both per-chat HOME and strict bwrap', async () => {
    const {
      buildAgyCommandSpec,
      ensurePerChatHomeDir,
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
      expect(installedRule).toBe(buildBuiltinUiRulesMarkdown());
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
