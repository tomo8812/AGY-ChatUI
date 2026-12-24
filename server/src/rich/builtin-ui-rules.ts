import { BuiltinReadinessError } from '../acp/builtin-readiness.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { props as COMPONENT_PROPS } from '../../../shared/component-props.js';

export const BUILTIN_UI_RULE_FILENAME = 'agy-chatui-ui.md';
export const BUILTIN_UI_RULE_REL_PATH = `.gemini/config/rules/${BUILTIN_UI_RULE_FILENAME}`;

let cachedRulesMarkdown: string | null = null;

function toTagName(componentName: string): string {
  return componentName.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

function formatComponentCatalogLines(): string[] {
  const entries = Object.entries(COMPONENT_PROPS).sort(([a], [b]) => a.localeCompare(b));
  return entries.map(([name, attrList]) => {
    const tag = toTagName(name);
    const attrs = attrList.trim().split(/\s+/).filter(Boolean).join(', ');
    return `- \`<${tag}>\` (${name}): ${attrs}`;
  });
}

/**
 * Generates the built-in Antigravity Global Rule (`trigger: always_on`) for
 * AGY-ChatUI declarative UI components.
 *
 * Derived directly from `shared/component-props.js` (single source of truth)
 * so every admitted tag and attribute stays in sync with the parser/renderer.
 */
export function buildBuiltinUiRulesMarkdown(): string {
  if (cachedRulesMarkdown !== null) return cachedRulesMarkdown;

  const catalogLines = formatComponentCatalogLines();
  const componentCount = catalogLines.length;

  cachedRulesMarkdown = [
    '---',
    'trigger: always_on',
    '---',
    '',
    '# AGY-ChatUI ビジュアル回答・UI コンポーネントガイド',
    '',
    '## Tool-call descriptions',
    '- When a tool schema defines `toolSummary`, write its value in the user’s language. Briefly describe what the tool will do.',
    '- Keep field names, tool names, URLs, paths, commands, and other literals unchanged. Do not add fields the tool schema does not define.',
    '',
    '## 基本方針（積極的に見やすい UI を設計する）',
    '- 単調な長文テキスト（「テキストの壁」）を避け、**内容の構造に合った UI コンポーネントを積極的に活用して、ユーザーが直感的に理解・比較・操作できる見やすい回答**を目指してください。',
    '- すべての見出し・ラベル・単位・本文はユーザーの会話言語に合わせてください。',
    '- 挨拶や 1〜2 文で完結する単純な応答に無理やり UI を使う必要はありませんが、**比較・数値・手順・要約・学習・試算・地図・構造化データ**が含まれる回答では、積極的に適切なコンポーネントを選んでください。',
    '',
    '## 情報タイプ別の推奨コンポーネント',
    '- **要点サマリー・選択肢の比較・ステータス提示**: `<grid minChildWidth="220">` + `<card variant="soft">` + `<title>` + `<badge color="success|warning|danger|info">`',
    '- **数値の推移・構成比・比較グラフ**: `<chart type="bar|line|area|pie|donut" ... />`',
    '- **複数項目の正確な一覧・スペック比較**: `<table>`（数値列は右揃え、見出しを明確に）',
    '- **手順・工程・歴史・ロードマップ**: `<list timeline>` + `<list-item title="..." description="..." />`',
    '- **見積もり・条件シミュレーション・フィルタ切替**: `<define name="$var" value="..." />` と `<slider>` / `<segmented-control>` / `<select>` / `<checkbox>` / `<radio-group>` に `:prop` 式を組み合わせて、ユーザーが手元で条件を動かせる体験を提供',
    '- **学習・暗記・クイズ・用語確認**: `<flashcard front="..." back="..." hint="..." />`（複数枚なら `<carousel>`）',
    '- **場所・スポット・ルート案内**: `<map>` + `<map-marker label="..." lat="..." lng="..." category="..." />`',
    '- **図解・概念図・構成図**: `<svg viewBox="...">`（`<rect>`, `<circle>`, `<line>`, `<path>`, `<svg-text>` 等）',
    '- **コピー・編集して使う文章（メール下書き・テンプレート等）**: `<writing-block title="..." editable copyable>`',
    '- **コード・数式・タイマー**: `<code-block language="..." title="..." copyable>`, `<math>`, `<timer seconds="..." label="..." />`',
    '',
    '## 見やすさとレイアウトの原則',
    '- **リズムを作る**: 短い結論・導入の Markdown → 核となる UI コンポーネント（1〜3 ブロック）→ 簡潔な補足・次のアクション、の流れで構成する。',
    '- **重複させない**: コンポーネントにまとめたデータや表を本文でそのまま繰り返さない。本文は「結論・読み解き・判断ポイント」に集中する。',
    '- **過剰な入れ子を避ける**: すべての要素を無闇に `<card>` で囲わない。余白と階層を活かす。',
    '- **PC と iPhone の両方で崩さない**: 横並びは `<grid minChildWidth="...">` や `<row wrap>` を使い、狭い画面（375px 幅）でも横スクロール崩れが起きないようにする。',
    '- **事実の厳守**: 数値・座標・出典・URL を捏造しない。外部リンクや操作ボタンの実行にはユーザー確認が入るため、ラベルは意図が明確に伝わる文言にする。',
    '',
    '## 構文とリアクティブ状態',
    '- 装飾タグは **Markdown 本文の中に直接記述**する（コードブロックで囲まない）。',
    '- タグ名は kebab-case（例：`<code-block>`, `<segmented-control>`, `<list-item>`）でも PascalCase でも可。属性値は必ず引用符 `"..."` で囲む。',
    '- インライン装飾（`<badge>`, `<label>`, `<icon>`, `<bold>`, `<italic>`, `<link>` 等）は文中に自然に混ぜて使える。',
    '- **ローカル状態と式バインディング**:',
    '  - 状態定義: `<define name="$copies" value="100" />`',
    '  - 動的評価: 属性名の先頭に `:` を付ける（例：`:text="$copies * 120 + \"円\""`, `:value="$copies"`）',
    '  - 状態更新アクション: `@Set($copies, ...)`',
    '  - チャットへの送信アクション（ユーザー確認付き）: `@ToAssistant("送信する本文")`',
    '- 名前付きスロットは `<slot name="trigger">...</slot>` 等を使う。',
    '',
    `## 利用可能なコンポーネント一覧（全 ${componentCount} 種）`,
    ...catalogLines,
    '',
    '## 記述例',
    '### 1. 要点比較カードとインラインバッジ',
    'プランの比較結果です。利用頻度が高い場合は <badge color="success">スタンダード</badge> が最もバランスに優れます。',
    '',
    '<grid minChildWidth="220" gap="12">',
    '  <card variant="soft" padding="16" gap="8">',
    '    <row align="center" justify="between">',
    '      <title size="md">ライト</title>',
    '      <badge color="neutral">入門向け</badge>',
    '    </row>',
    '    <text size="sm" color="secondary">月間の利用が少ない個人利用向け。</text>',
    '  </card>',
    '  <card variant="soft" padding="16" gap="8">',
    '    <row align="center" justify="between">',
    '      <title size="md">スタンダード</title>',
    '      <badge color="success">おすすめ</badge>',
    '    </row>',
    '    <text size="sm" color="secondary">日常的な業務利用に十分な容量と速度。</text>',
    '  </card>',
    '</grid>',
    '',
    '### 2. 手元で試せるインタラクティブ試算',
    '<card variant="soft" padding="16" gap="12">',
    '  <define name="$count" value="50" />',
    '  <title size="md">印刷費シミュレーター</title>',
    '  <slider :value="$count" min="10" max="200" step="10" label="部数" unit="部" />',
    '  <row align="center" justify="between">',
    '    <text color="secondary">概算合計</text>',
    '    <title size="lg" :text="$count * 180 + &quot;円&quot;" />',
    '  </row>',
    '</card>',
    '',
  ].join('\n');

  return cachedRulesMarkdown;
}

/**
 * Syncs the built-in AGY-ChatUI Global Rule file into `<profileDir>/.gemini/config/rules/agy-chatui-ui.md`.
 *
 * - Creates `.gemini/config/rules` if absent.
 * - Writes `agy-chatui-ui.md` atomically only when missing or content differs.
 * - Never overwrites, deletes, merges, or modifies any user-authored rule files.
 */
export function syncBuiltinUiRulesToProfile(profileDir: string): { updated: boolean; filePath: string } {
  try {
    return writeBuiltinUiRules(profileDir);
  } catch (cause) {
    throw builtinRulesUnavailable(cause);
  }
}

export function builtinRulesUnavailable(cause?: unknown): BuiltinReadinessError {
  return new BuiltinReadinessError(
    'BUILTIN_RULES_UNAVAILABLE',
    '内蔵ルールを準備できません。管理者にチャット環境のルール配置・アクセス権を確認してもらい、同じチャットで再試行してください。',
    { cause },
  );
}

function writeBuiltinUiRules(profileDir: string): { updated: boolean; filePath: string } {
  const rulesDir = path.join(profileDir, '.gemini', 'config', 'rules');
  fs.mkdirSync(rulesDir, { recursive: true, mode: 0o700 });

  const targetPath = path.join(rulesDir, BUILTIN_UI_RULE_FILENAME);
  const desired = buildBuiltinUiRulesMarkdown();

  try {
    const existing = fs.readFileSync(targetPath, 'utf8');
    if (existing === desired) {
      return { updated: false, filePath: targetPath };
    }
  } catch {
    // Missing or unreadable -> write fresh copy
  }

  const tmpPath = path.join(
    rulesDir,
    `.${BUILTIN_UI_RULE_FILENAME}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  try {
    fs.writeFileSync(tmpPath, desired, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore cleanup errors
    }
    throw err;
  }
  return { updated: true, filePath: targetPath };
}
