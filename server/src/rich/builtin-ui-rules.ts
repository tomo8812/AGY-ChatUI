import { BuiltinReadinessError } from '../acp/builtin-readiness.js';
import { INTELLIGENT_UI_GUIDELINE } from './intelligent-ui-guideline.js';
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
    INTELLIGENT_UI_GUIDELINE,
    '',
    '## Tool-call descriptions',
    '- When a tool schema defines `toolSummary`, write its value in the user’s language. Briefly describe what the tool will do.',
    '- Keep field names, tool names, URLs, paths, commands, and other literals unchanged. Do not add fields the tool schema does not define.',
    '',
    '## AGY-ChatUI のホスト・部品仕様',
    '- 外部リンク・外部操作はホストのユーザー確認に従う。画像は許可済みの実リソースだけ、YouTube は既知の動画だけを指定する。検索・地図経路は実データが必要で、HTML は安全なローカルプレビューに限る。',
    '- Row・Col・Grid の数値 gap、Card・Box の数値 gap/padding、Badge・Pressable の数値 padding、Carousel の数値 gap は 4px 単位（例: padding="16" は 64px）。ピクセル値を渡す場合は `padding="16px"`、`gap="8px"` のように指定する。',
    '- Flow・List・Form の数値 gap は px、Grid の minChildWidth は単位なしの数値 px、columns は整数。Slider の min/max/step・Timer の秒数は数値。',
    '- Card の `variant="soft"` は枠なし、`variant="outline"` は枠付き。',
    '- CodeBlock は言語名だけを指定し、独自の名称・ファイル名・title は付けない。Timer の残秒は `<col><define name="$left" value="60" /><timer :seconds="$left" label="残り時間" /></col>` のように状態を参照する。',
    '',
    '## 構文とリアクティブ状態',
    '- 装飾タグは **Markdown 本文の中に直接記述**する（コードフェンスやバッククォートで囲まない）。ブロック部品の前後に空行を置き、Markdown の段落・見出し・リストを途中で分断しない。文中に置けるのは Badge / Label / Icon / Bold / Italic / Underline / Strikethrough / Link / Math（`inline="true"`）のインライン部品だけ。',
    '- タグ名は kebab-case（例：`<code-block>`, `<segmented-control>`, `<list-item>`）でも PascalCase でも可。実在するタグ・属性だけを使い、開始/終了を正しく閉じる。値は二重引用符または単一引用符で囲む。真偽属性は `timeline` や `editable` のように省略記法可。値内の引用符・特殊文字は `&quot;` / `&amp;` / `&lt;` 等でエスケープする。JSON 配列・オブジェクトは `options=\'["A","B"]\'` のように記述する。',
    '- Markdown の記号は Markdown 段落の中で完結させる。コンポーネントの開始/終了をまたぐ Markdown 強調は避ける。タグ内部の箇条書き・見出しは対応するタグを使い、Markdown そのものを表示する必要がある場合だけ `<markdown>...</markdown>` を利用する。',
    '- 子要素や本文はコンポーネントのスロットに従う。List は ListItem、Map は MapMarker、Table の構造型は TableSection/TableRow/TableCell、Carousel の通常項目は CarouselItem を用いる（暗記カードは Flashcard を直接並べられる）。属性と本文の両方で同じスロットを指定しない。',
    '- **太字と数式**: Markdown の `**「方法を比較した」**という結果` のような句読点隣接も強調可能。通常文中の数式は `$x^2$` または `<math inline="true">x^2</math>` を用い、独立した数式だけを `$$` のブロックまたは `<math>x^2</math>` で表示する。',
    '- **ローカル状態と式バインディング**:',
    '  - 状態定義: `<define name="$copies" value="100" />`',
    '  - 定義と参照を同じルート部品内に置く。変数は一意に定義し、別々の Markdown/UI ブロックで状態を共有しない。',
    '  - 動的評価: 属性名の先頭に `:` を付ける（例：`:text="$copies * 120 + &quot;円&quot;"`, `:value="$copies"`）。通常の属性にはリテラルを渡す。',
    '  - 状態更新アクション: `<button :action="Action([@Set($copies, $copies + 1)])">追加</button>`。',
    '  - チャットへの送信アクション（ユーザー確認付き）: `<button :action="Action([@ToAssistant(&quot;送信する本文&quot;)])">確認する</button>`。ローカル値を変更する処理と、チャット送信・リンク等の外部操作を混同しない。',
    '- 名前付きスロットは `<slot name="trigger">...</slot>` 等を使う。例：Popover の trigger/content。',
    '',
    `## 利用可能なコンポーネント一覧（全 ${componentCount} 種）`,
    ...catalogLines,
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
