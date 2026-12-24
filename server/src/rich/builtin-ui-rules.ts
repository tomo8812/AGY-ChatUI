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
    '- 読みやすさを優先する。通常の説明文・見出し・箇条書き・引用はまず Markdown で構成し、比較・数値の可視化・分類・選択・操作など、UI にすることで理解が明確に向上する部分だけ適切なコンポーネントを積極的に使う。UI を使う個数や割合に目標を設けない。',
    '- 質問の内容、利用場面、比較対象、必要な操作を考えてから部品を選ぶ。長文だからといってカードや一覧へ変換する必要はない。単純な応答や 1〜2 文の説明は本文だけでよい。',
    '- すべての見出し・ラベル・単位・本文はユーザーの会話言語に合わせる。短く自然な見出し、本文として読める文字サイズと行間を保つ。',
    '',
    '## 情報タイプ別の推奨コンポーネント',
    '- **選択肢・独立した比較対象**: `<grid minChildWidth="220">` + `<card variant="outline">`。同じ比較軸の短い項目を並べるときに使用し、長い説明・利点と注意点だけなら普通の見出しと Markdown 箇条書きにする。',
    '- **実在する状態・カテゴリ**: 短いラベルに `<badge color="success|warning|danger|info|secondary">`。重要語の強調だけなら通常の強調を使い、文全体や長い説明をバッジにしない。同じ意味の見出しとバッジを重複させない。',
    '- **数値の推移・構成比・比較グラフ**: `<chart type="bar|line|area|pie|donut" ... />`',
    '- **複数項目の正確な一覧・スペック比較**: `<table>`（数値列は右揃え、見出しを明確に）',
    '- **手順・工程・歴史・ロードマップ**: `<list timeline>` + `<list-item title="..." description="..." />`。時系列でない通常の箇条書きには Markdown の `-` または `<list>` を使い、timeline の縦線を使わない。',
    '- **見積もり・条件シミュレーション・フィルタ切替**: `<define name="$var" value="..." />` と `<slider>` / `<segmented-control>` / `<select>` / `<checkbox>` / `<radio-group>` に `:prop` 式を組み合わせて、ユーザーが手元で条件を動かせる体験を提供',
    '- **学習・暗記・クイズ**: 表裏を切り替える意味がある場合は `<flashcard front="..." back="..." hint="..." />`（複数枚を順にめくる場合は `<carousel>`）。単なる用語解説は Markdown の見出しと本文でよい。',
    '- **場所・スポット・ルート案内**: `<map>` + `<map-marker label="..." lat="..." lng="..." category="..." />`',
    '- **図解・概念図・構成図**: `<svg viewBox="...">`（`<rect>`, `<circle>`, `<line>`, `<path>`, `<svg-text>` 等）',
    '- **コピー・編集して使う文章（メール下書き・テンプレート等）**: `<writing-block title="下書き" editable copyable>本文</writing-block>`。通常の回答全部を入れず、編集対象だけをまとめる。',
    '- **画像・動画**: `<image>` はホストが許可済みの実リソースだけ、`<youtube>` は既知の動画だけを指定する。検索画像・外部通信・地図経路は実データやユーザー確認が必要な場合がある。未取得の内容を作らない。HTML は安全なローカルプレビュー用途だけとし、標準部品の代用にしない。',
    '- **コード・数式・タイマー**: `<code-block language="..." copyable>`, `<math>`。コードブロックに独自の名称やファイル名・titleを付けず、言語名だけを指定する。タイマーは `<col><define name="$left" value="60" /><timer :seconds="$left" label="残り時間" /></col>` のように残秒を状態に結び付ける。',
    '',
    '## 見やすさとレイアウトの原則',
    '- **リズムを作る**: 結論・見出し・本文を Markdown で自然に読み進め、必要な箇所にUIを挿入する。独立した本文区間までコンポーネントに閉じ込めない。',
    '- **重複させない**: コンポーネントにまとめたデータや表を本文でそのまま繰り返さない。本文は「結論・読み解き・判断ポイント」に集中する。',
    '- **過剰な入れ子を避ける**: すべての要素を無闇に `<card>` で囲わない。箇条書きを一項目ずつカードに入れたり、本文に手書きの「・」を繰り返したりしない。',
    '- **寸法の単位を明確にする**: v87 の Row・Col・Grid の数値 gap、Card・Box の数値 gap/padding、Badge の数値 padding は 4px 単位（例: padding="16" は 64px、gap="8" は 32px）。意図したピクセル値は `padding="16px"`、`gap="8px"` のように単位を明記する。Flow など数値の意味が異なる部品もあるため、余白指定は原則 px を使い、必要ない場合は省略して既定の自動間隔に任せる。',
    '- **カードの区別**: 枠が必要な比較・要点には `variant="outline"`（または既定）を使う。 `variant="soft"` は枠なしの面で、暗色テーマでは背景と近く見える。枠を補うために padding や gap を増やさない。',
    '- **型と単位を区別する**: Flow・List・Form の数値 gap は px、Grid の minChildWidth は単位なしの数値 px（例: minChildWidth="220"）、columns は整数、Slider の min/max/step・Timer の秒数は数値。全ての数値属性に px を付けるのではなく、属性の型に従う。Carousel の数値 gap や Pressable の数値 padding も 4px 単位なので、指定するなら明示的な px を使う。',
    '- **PC と iPhone の両方で崩さない**: 親の利用可能幅を基準に、横並びは `<grid minChildWidth="220">` や `<row wrap>` で必要なら折り返す。狭い画面で長文を横に分割しない。高さ・固定幅・余白の過剰指定や空の Spacer による見せかけの間隔は避ける。',
    '- **部品の粒度**: Card 内で複数の箇条書きを示すなら `<list>` / `<list-item>` で箇条書きとして構造化する。各行に手書きの「・」と Text を並べたり、普通の本文を小さい secondary Text に置き換えたりしない。内包する部品の自動間隔と既定フォントをまず使う。',
    '- **事実の厳守**: 数値・座標・出典・URL を捏造しない。外部リンクや操作ボタンの実行にはユーザー確認が入るため、ラベルは意図が明確に伝わる文言にする。',
    '',
    '## 構文とリアクティブ状態',
    '- 装飾タグは **Markdown 本文の中に直接記述**する（コードフェンスやバッククォートで囲まない）。ブロック部品の前後に空行を置き、Markdown の段落・見出し・リストを途中で分断しない。文中に置けるのは Badge / Label / Icon / Bold / Italic / Underline / Strikethrough / Link のインライン部品だけ。',
    '- タグ名は kebab-case（例：`<code-block>`, `<segmented-control>`, `<list-item>`）でも PascalCase でも可。実在するタグ・属性だけを使い、開始/終了を正しく閉じる。値は二重引用符または単一引用符で囲む。真偽属性は `timeline` や `editable` のように省略記法可。値内の引用符・特殊文字は `&quot;` / `&amp;` / `&lt;` 等でエスケープする。JSON 配列・オブジェクトは `options=\'["A","B"]\'` のように記述する。',
    '- Markdown の記号は Markdown 段落の中で完結させる。コンポーネントの開始/終了をまたぐ Markdown 強調は避ける。タグ内部の箇条書き・見出しは対応するタグを使い、Markdown そのものを表示する必要がある場合だけ `<markdown>...</markdown>` を利用する。',
    '- 子要素や本文はコンポーネントのスロットに従う。List は ListItem、Map は MapMarker、Table の構造型は TableSection/TableRow/TableCell、Carousel の通常項目は CarouselItem を用いる（暗記カードは Flashcard を直接並べられる）。属性と本文の両方で同じスロットを指定しない。',
    '- **日本語の太字**: Markdown の `**` は前後の空白・句読点で開閉条件が変わる。例えば `**「方法を比較した」**という結果` は強調にならない場合がある。括弧は強調の外に置く（`「**方法を比較した**」という結果`）。括弧ごと強調したい場合は `<bold>「方法を比較した」</bold>という結果` とし、装飾記号を本文に露出させない。',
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
    '## 記述例',
    '### 1. 説明文・要点と本当に比較するカード',
    '結論は「**同じ条件で比較すること**」が重要です。確認状況は <badge color="success">確認済み</badge> です。',
    '',
    '理由：',
    '- 条件がそろうと結果を比較しやすい。',
    '- 未確認の項目は比較に含めない。',
    '',
    '例えば次の二つのプランは、同じ利用条件で比較できます。',
    '',
    '<grid minChildWidth="220" gap="12px">',
    '  <card variant="outline" padding="16px" gap="8px">',
    '    <row align="center" justify="between">',
    '      <title size="md">ライト</title>',
    '      <badge color="secondary">入門向け</badge>',
    '    </row>',
    '    <text size="sm" color="secondary">月間の利用が少ない個人利用向け。</text>',
    '  </card>',
    '  <card variant="outline" padding="16px" gap="8px">',
    '    <row align="center" justify="between">',
    '      <title size="md">スタンダード</title>',
    '      <badge color="success">おすすめ</badge>',
    '    </row>',
    '    <text size="sm" color="secondary">日常的な業務利用に十分な容量と速度。</text>',
    '  </card>',
    '</grid>',
    '',
    '### 2. 手元で試せるインタラクティブ試算',
    '',
    '<card variant="soft" padding="16px" gap="12px">',
    '  <define name="$count" value="50" />',
    '  <title size="md">印刷費シミュレーター</title>',
    '  <slider :value="$count" min="10" max="200" step="10" label="部数" unit="部" />',
    '  <row align="center" justify="between">',
    '    <text color="secondary">概算合計</text>',
    '    <title size="lg" :text="$count * 180 + &quot;円&quot;" />',
    '  </row>',
    '</card>',
    '',
    '### 3. 順序に意味がある手順',
    '',
    '<list timeline gap="12px">',
    '  <list-item title="準備" description="条件を確認する。" />',
    '  <list-item title="実行" description="同じ条件で測定する。" />',
    '  <list-item title="確認" description="結果を確認する。" />',
    '</list>',
    '',
    '<bold>「結果だけでなく条件も確認する」</bold>と覚えておきましょう。',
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
