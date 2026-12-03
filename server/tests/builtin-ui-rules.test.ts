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
import {
  RICH_ALL_ACTION_TYPES,
  RICH_ALL_NODE_TYPES,
  RICH_PERMITTED_FUNCTIONS,
} from '../src/rich/rich-mcp-contract.js';
import { ensureUserDirs } from '../src/files/workspace.js';

describe('Built-in Global Rules for Declarative Interactive UI', () => {
  it('has trigger: always_on frontmatter and covers all 56 components, 9 actions, and functions from SSOT', () => {
    const md = buildBuiltinUiRulesMarkdown();
    expect(md).toMatch(/^---\r?\ntrigger:\s*always_on\r?\n---/);

    expect(RICH_ALL_NODE_TYPES).toHaveLength(56);
    for (const nodeType of RICH_ALL_NODE_TYPES) {
      expect(md, `Built-in UI rules must document component "${nodeType}"`).toContain(nodeType);
    }

    expect(RICH_ALL_ACTION_TYPES).toHaveLength(9);
    for (const actionType of RICH_ALL_ACTION_TYPES) {
      expect(md, `Built-in UI rules must document action "${actionType}"`).toContain(actionType);
    }

    for (const fn of RICH_PERMITTED_FUNCTIONS) {
      expect(md, `Built-in UI rules must document expression function "${fn}"`).toContain(fn);
    }

    // Must not reference deprecated MCP-based Rich UI tools or agy-rich:// URLs
    for (const legacy of ['rich_create', 'rich_capabilities', 'rich_validate', 'rich_get', 'rich_save_as_artifact', 'agy-rich://']) {
      expect(md, `Built-in UI rules must not mention deprecated "${legacy}"`).not.toContain(legacy);
    }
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
});
