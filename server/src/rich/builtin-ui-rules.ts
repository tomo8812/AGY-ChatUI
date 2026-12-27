import { BuiltinReadinessError } from '../acp/builtin-readiness.js';
import { buildUiPracticeMarkdown, UI_PRACTICE_EXAMPLES } from './intelligent-ui-practice.js';
import { BASIC_ANSWER_STYLE } from './basic-answer-style.js';
import { INTELLIGENT_UI_GUIDELINE } from './intelligent-ui-guideline.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { componentEntries, COMPONENT_EXAMPLES } from './intelligent-ui-components.js';

export const BUILTIN_UI_RULE_FILENAME = 'agy-chatui-ui.md';
export const BUILTIN_UI_COMPONENT_RULE_FILENAME = 'agy-chatui-ui-component-contract.md';
export const BUILTIN_ANSWER_STYLE_RULE_FILENAME = 'agy-chatui-answer-style.md';
export const BUILTIN_UI_EXAMPLES_RULE_FILENAME = 'agy-chatui-ui-examples.md';
export const BUILTIN_ANSWER_STYLE_RULE_REL_PATH = `.gemini/config/rules/${BUILTIN_ANSWER_STYLE_RULE_FILENAME}`;
export const BUILTIN_UI_EXAMPLES_RULE_REL_PATH = `.gemini/config/rules/${BUILTIN_UI_EXAMPLES_RULE_FILENAME}`;
export const BUILTIN_UI_COMPONENT_RULE_REL_PATH = `.gemini/config/rules/${BUILTIN_UI_COMPONENT_RULE_FILENAME}`;
export const BUILTIN_UI_RULE_REL_PATH = `.gemini/config/rules/${BUILTIN_UI_RULE_FILENAME}`;

const managedRuleMarker = (filename: string) => '<!-- AGY-ChatUI managed: ' + filename + ' -->';
type BuiltinRuleFile = { filename: string; markdown: string; ownershipMarker?: string };
type RulePublication = 'create' | 'replace';

let cachedRulesMarkdown: string | null = null;

/**
 * Generates the built-in Antigravity Global Rule (`trigger: always_on`) for
 * AGY-ChatUI declarative UI components.
 *
 * Public tag names come from the shared parser catalog. The authoring guide
 * documents the host-specific features, field shapes and executable examples.
 */
export function buildBuiltinUiRulesMarkdown(): string {
  if (cachedRulesMarkdown !== null) return cachedRulesMarkdown;

  cachedRulesMarkdown = [
    '---',
    'trigger: always_on',
    '---',
    '',
    '回答はMarkdownに直接書く。UIで理解・比較・操作が楽になるときだけ部品を使う。',
    '',
    '## Tool-call descriptions',
    '- When a tool schema defines `toolSummary`, write its value in the user’s language. Briefly describe what the tool will do.',
    '- Keep field names, tool names, URLs, paths, commands, and other literals unchanged. Do not add fields the tool schema does not define.',
    '',
    '## AGY-ChatUI のホスト・部品仕様',
    '- UI の生成で任意ツール実行、チャット送信、ファイル更新は行われない。ローカル状態と外部操作を区別し、各部品の専用機能・ユーザー操作・ホスト確認の範囲で使う。',
    '- Row・Col・Grid の数値 gap、Card・Box の数値 gap/padding、Badge・Pressable の数値 padding、Carousel の数値 gap は 4px 単位（例: padding="16" は 64px）。ピクセル値を渡す場合は `padding="16px"`、`gap="8px"` のように指定する。',
    '## 構文とリアクティブ状態',
    '- 装飾タグは **Markdown 本文の中に直接記述**する（コードフェンスやバッククォートで囲まない）。ブロック部品の前後に空行を置き、Markdown の段落・見出し・リストを途中で分断しない。文中に置けるのは Badge / Label / Icon / Bold / Italic / Underline / Strikethrough / Link / Math（`inline="true"`）のインライン部品だけ。',
    '- 部品の属性名・必須（!）・値域・単位・既定値・子要素は内蔵MCP ui_component_spec のツール定義を参照する。呼出しは部品1件の仕様の読み直しが必要な時だけ。照会は描画・送信・保存を行わない。不確かな属性や機能を推測せず、必要ならMarkdownを使う。',
    '',
    INTELLIGENT_UI_GUIDELINE,
    '',
    buildUiPracticeMarkdown(),
    '',
    '詳しい記法・状態・各部品の使いどころは ' + BUILTIN_UI_COMPONENT_RULE_FILENAME + '、組み合わせ・構文の具体例は ' + BUILTIN_UI_EXAMPLES_RULE_FILENAME + ' を参照する。',
    '',
  ].join('\n');

  return cachedRulesMarkdown;
}

/**
 * Keep all design guidance in native rules, including each component purpose.
 * The historical filename is retained so existing profiles replace old rules.
 */
export function buildBuiltinUiComponentRulesMarkdown(): string {
  return [
    '---', 'trigger: model_decision',
    'description: "Detailed AGY markup authoring, local state and component usage guide; consult when composing structured or interactive answers."',
    '---', '', '## 詳しい記法・操作のコツ',
    '- CodeBlock は言語名だけを指定し、独自の名称・ファイル名は使わない。',
    '',
    '- タグ名は kebab-case（例：`<code-block>`, `<segmented-control>`, `<list-item>`）でも PascalCase でも可。実在するタグ・属性だけを使い、開始/終了を正しく閉じる。値は二重引用符または単一引用符で囲む。真偽属性は `timeline` や `editable` のように省略記法可。値内の引用符・特殊文字は `&quot;` / `&amp;` / `&lt;` 等でエスケープする。JSON 配列・オブジェクトは `options=\'["A","B"]\'` のように記述する。',
    '- Markdown の記号は Markdown 段落の中で完結させる。コンポーネントの開始/終了をまたぐ Markdown 強調は避ける。タグ内部の箇条書き・見出しは対応するタグを使い、Markdown そのものを表示する必要がある場合だけ `<markdown>...</markdown>` を利用する。',
    '- 子要素と本文は各部品のスロットに従う。同じスロットを属性と本文の両方で指定しない。',
    '- **太字と数式**: Markdown の `**「方法を比較した」**という結果` のような句読点隣接も強調可能。通常文中の数式は `$x^2$` または `<math inline="true">x^2</math>` を用い、独立した数式だけを `$$` のブロックまたは `<math>x^2</math>` で表示する。',
    '- **ローカル状態と式バインディング**:',
    '  - 状態定義: `<define name="$copies" value="100" />`',
    '  - 定義と参照を同じルート部品内に置く。変数は一意に定義し、別々の Markdown/UI ブロックで状態を共有しない。',
    '  - 動的評価: 属性名の先頭に `:` を付ける（例：`:text="$copies * 120 + &quot;円&quot;"`, `:value="$copies"`）。通常の属性にはリテラルを渡す。',
    '  - 状態更新アクション: `<button :action="Action([@Set($copies, $copies + 1)])">追加</button>`。',
    '  - チャットへの送信アクション（ユーザー確認付き）: `<button :action="Action([@ToAssistant(&quot;送信する本文&quot;)])">確認する</button>`。ローカル値を変更する処理と、チャット送信・リンク等の外部操作を混同しない。',
    '- 名前付きスロットは `<slot name="trigger">...</slot>` 等を使う。Popover の trigger/content と Flashcard の front/back はそれぞれ別名。スロット内の文字は Text 等の子要素に入れる。',
    '',
    '- 動的な入力値は部品仕様に従って型が合う状態を参照し、リテラルやラベルで代用しない。',
    '- Form の検証はRules仕様の範囲だけで使い、必要な条件を指定する。',
    '- Form 内の送信は検証を通る必要がある。チャットには @ToAssistant の第1引数で作った本文だけが送られる。フォームの全入力や context が自動で送られるとはみなさない。',
    '- 選択値を重複させず、切り替える表示も同じ状態を参照させる。',
    '',
    '', '## 部品ごとの使いどころ',
    ...componentEntries.map(c => '- ' + c.tag + ': ' + c.purpose), '',
  ].join('\n');
}

export function buildBuiltinAnswerStyleMarkdown(): string {
  return [
    '---', 'trigger: always_on', '---', '',
    managedRuleMarker(BUILTIN_ANSWER_STYLE_RULE_FILENAME), '',
    BASIC_ANSWER_STYLE, '',
  ].join('\n');
}

export function buildBuiltinUiExamplesMarkdown(): string {
  return [
    '---', 'trigger: model_decision',
    'description: "AGY authoring examples and practical patterns for layouts, diagrams, comparison, charts and interactive UI."',
    '---', '', managedRuleMarker(BUILTIN_UI_EXAMPLES_RULE_FILENAME), '',
    '## 構文例',
    ...COMPONENT_EXAMPLES.map(([title, markup]) => '### ' + title + '\n\n```text\n' + markup + '\n```'),
    '', '## 用途別の実践例',
    ...UI_PRACTICE_EXAMPLES.map(([title, description, markup]) => '### ' + title + '\n\n' + description + '\n\n```text\n' + markup + '\n```'), '',
  ].join('\n');
}

// Product-side bounds, not exact native model token measurements. Always-on
// text has a strict byte bound; all rules, including model_decision content,
// have separate byte and Unicode-scalar budgets. No native include expansion.
export const UI_RULE_ALWAYS_BYTES = 19000;
export const UI_RULE_ALL_BYTES = 40000;
export const UI_RULE_ALL_CHARS = 19000;
export function checkBuiltinUiRuleBudget(rules: readonly BuiltinRuleFile[]): void {
  let totalBytes = 0, alwaysBytes = 0, totalChars = 0;
  for (const {filename, markdown} of rules) {
    const front = /^---\ntrigger: (always_on|model_decision)\n(?:description: "[^"\n]+"\n)?---\n/.exec(markdown);
    if (!front || (front[1] === 'model_decision' && !front[0].includes('description: ')))
      throw new Error('Invalid built-in rule activation: ' + filename);
    if (/@\[/.test(markdown) || Buffer.byteLength(markdown) > 24000)
      throw new Error('Built-in rule exceeds the single-file budget or contains an include: ' + filename);
    const payload = filename + '\n' + markdown;
    const bytes = Buffer.byteLength(payload);
    totalBytes += bytes;
    totalChars += [...payload].length;
    if (front[1] === 'always_on') alwaysBytes += bytes;
  }
  if (alwaysBytes > UI_RULE_ALWAYS_BYTES) throw new Error('Built-in always-on rules exceed the 19,000-byte product budget.');
  if (totalBytes > UI_RULE_ALL_BYTES || totalChars > UI_RULE_ALL_CHARS)
    throw new Error('Built-in rules exceed the 40,000-byte / 19,000-character total product budget.');
}

export function getBuiltinUiRuleFiles(): BuiltinRuleFile[] {
  const rules = [
    {filename: BUILTIN_UI_RULE_FILENAME, markdown: buildBuiltinUiRulesMarkdown()},
    {filename: BUILTIN_UI_COMPONENT_RULE_FILENAME, markdown: buildBuiltinUiComponentRulesMarkdown()},
    {filename: BUILTIN_ANSWER_STYLE_RULE_FILENAME, markdown: buildBuiltinAnswerStyleMarkdown(),
      ownershipMarker: managedRuleMarker(BUILTIN_ANSWER_STYLE_RULE_FILENAME)},
    {filename: BUILTIN_UI_EXAMPLES_RULE_FILENAME, markdown: buildBuiltinUiExamplesMarkdown(),
      ownershipMarker: managedRuleMarker(BUILTIN_UI_EXAMPLES_RULE_FILENAME)},
  ];
  checkBuiltinUiRuleBudget(rules);
  return rules;
}

/**
 * Syncs the reserved AGY-ChatUI Global Rule files into the profile rules directory.
 *
 * - Creates `.gemini/config/rules` if absent.
 * - Atomically writes each reserved file only when missing or content differs.
 * - Never overwrites, deletes, merges, or modifies any user-authored rule files.
 */
export function syncBuiltinUiRulesToProfile(profileDir: string): { updated: boolean; filePath: string } {
  try {
    const rulesDir = path.join(profileDir, '.gemini', 'config', 'rules');
    fs.mkdirSync(rulesDir, { recursive: true, mode: 0o700 });
    // Preflight all names before replacing any existing rule. The two original
    // names predate ownership markers and retain their existing reservation.
    // For new names, an unmarked file could be a user's own rule.
    const rules = getBuiltinUiRuleFiles();
    recoverInterruptedRuleWrites(rulesDir, rules);
    const changes = rules.flatMap(rule => {
      const publication = planBuiltinUiRuleWrite(rulesDir, rule);
      return publication ? [{rule, publication}] : [];
    });
    // Publish new names before replacing existing rules. A concurrent name
    // collision must not overwrite the user's file or retire the old guides.
    changes.sort((a,b) => Number(a.publication === 'replace') - Number(b.publication === 'replace'));
    let updated = false;
    for (const {rule, publication} of changes) {
      if (writeBuiltinUiRule(rulesDir, rule, publication)) updated = true;
    }
    return {updated, filePath: path.join(rulesDir, BUILTIN_UI_RULE_FILENAME)};
  } catch (cause) {
    if (cause instanceof BuiltinReadinessError) throw cause;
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

function planBuiltinUiRuleWrite(rulesDir: string, rule: BuiltinRuleFile): RulePublication | null {
  const targetPath = path.join(rulesDir, rule.filename);
  let existing: string;
  try {
    existing = fs.readFileSync(targetPath, 'utf8');
  } catch (cause) {
    // Legacy reserved names keep the original missing/unreadable behavior.
    if (!rule.ownershipMarker) return 'replace';
    if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw cause;
    // A broken symlink can report ENOENT on read but still occupies the name.
    try {
      fs.lstatSync(targetPath);
    } catch (statError) {
      if ((statError as NodeJS.ErrnoException).code === 'ENOENT') return 'create';
      throw statError;
    }
    throw builtinRuleNameConflict(rule.filename);
  }
  if (existing === rule.markdown) return null;
  if (rule.ownershipMarker && !existing.split(/\r?\n/).includes(rule.ownershipMarker)) {
    throw builtinRuleNameConflict(rule.filename);
  }
  return 'replace';
}

function builtinRuleNameConflict(filename: string): BuiltinReadinessError {
  return new BuiltinReadinessError(
    'BUILTIN_RULES_UNAVAILABLE',
    '内蔵ルール「' + filename + '」と同名の既存ルールがあるため、上書きせずに停止しました。管理者にファイル名を確認してもらい、同じチャットで再試行してください。'
  );
}

function publishNewRule(tmpPath: string, targetPath: string, rulesDir: string, rule: BuiltinRuleFile): boolean {
  try {
    fs.linkSync(tmpPath, targetPath);
    return true;
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw cause;
    // An identical file installed by another worker is already up to date.
    // All other collisions must be retried or reported, never overwritten.
    if (planBuiltinUiRuleWrite(rulesDir, rule) === null) return false;
    throw builtinRulesUnavailable(cause);
  }
}

function recoveryPrefix(filename: string): string {
  return 'agy-rule-recovery-' + filename + '-';
}

function recoveryRoot(rulesDir: string): string {
  // Outside .gemini and the per-chat shared config/rules projection. No
  // recovered user content participates in native rule or skill discovery.
  return path.resolve(rulesDir, '..', '..', '..', '.agy-rule-recovery');
}

function assertPrivateRecoveryRoot(root: string): void {
  const stat=fs.lstatSync(root);
  if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077)!==0)) {
    throw new Error('Unsafe built-in rule recovery directory');
  }
}

function recoveryError(rulesDir: string, previous: string, rule: BuiltinRuleFile, cause?: unknown): BuiltinReadinessError {
  return new BuiltinReadinessError(
    'BUILTIN_RULES_UNAVAILABLE',
    '内蔵ルール「' + rule.filename + '」の更新が競合しました。既存内容を「' +
      path.relative(path.dirname(recoveryRoot(rulesDir)), previous) + '」に保管しています（プロファイル内）。管理者にルール配置を確認してもらい、同じチャットで再試行してください。',
    {cause},
  );
}

function cleanupRecovery(recoveryDir: string): void {
  // Never recursively remove unexpected content in a recovery directory.
  try { fs.rmSync(path.join(recoveryDir, 'original'), {force:true}); } catch { return; }
  try { fs.rmSync(path.join(recoveryDir, 'retained'), {force:true}); } catch { return; }
  try { fs.rmSync(path.join(recoveryDir, 'published-sha256'), {force:true}); } catch { return; }
  try { fs.rmdirSync(recoveryDir); } catch { /* cleanup does not invalidate publication */ }
}

function processStartId(pid: number): string {
  // Linux starttime distinguishes a reused PID from the interrupted worker.
  // On other hosts or inaccessible procfs, use conservative PID liveness.
  if (process.platform !== 'linux') return 'unknown';
  try {
    const stat=fs.readFileSync('/proc/' + pid + '/stat','utf8');
    const start=stat.slice(stat.lastIndexOf(')')+1).trim().split(/\s+/)[19];
    return /^\d+$/.test(start ?? '') ? start : 'unknown';
  } catch { return 'unknown'; }
}
const processIdentity=processStartId(process.pid);

function isRecoveryOwnerAlive(pid: number, expectedStart: string): boolean {
  const actualStart=processStartId(pid);
  if (expectedStart !== 'unknown' && actualStart !== 'unknown') return expectedStart===actualStart;
  try { process.kill(pid, 0); return true; }
  catch (cause) {
    // EPERM and any uncertain result are treated as alive, not abandoned.
    return (cause as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function payloadDigest(markdown: string): string {
  return crypto.createHash('sha256').update(markdown,'utf8').digest('hex');
}

function recoveryWasResolved(previous: string): boolean {
  try { fs.lstatSync(previous); return false; }
  catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return true;
    throw cause;
  }
}

function restoreInterruptedRule(rulesDir: string, dir: string, rule: BuiltinRuleFile): void {
  const previous=path.join(dir,'original');
  const target=path.join(rulesDir,rule.filename);
  for (let attempt=0; attempt<2; attempt++) {
    let moved: fs.Stats;
    try { moved=fs.lstatSync(previous); }
    catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== 'ENOENT') throw recoveryError(rulesDir, previous, rule, cause);
      cleanupRecovery(dir); return;
    }
    try {
      fs.linkSync(previous,target);
      cleanupRecovery(dir); return;
    } catch (cause) {
      // A second sync may have already restored and cleaned this journal.
      if (recoveryWasResolved(previous)) return;
      if ((cause as NodeJS.ErrnoException).code !== 'EEXIST') throw recoveryError(rulesDir, previous, rule, cause);
      try {
        const current=fs.lstatSync(target);
        if (current.dev===moved.dev && current.ino===moved.ino) {
          cleanupRecovery(dir); return;
        }
        const old=fs.readFileSync(previous,'utf8');
        // Compare against the *interrupted publisher's* expected version,
        // not today's rule. A successful B publication can precede C startup.
        const publishedHash=fs.readFileSync(path.join(dir,'published-sha256'),'utf8').trim();
        if (rule.ownershipMarker && old.split(/\r?\n/).includes(rule.ownershipMarker) &&
            /^[a-f0-9]{64}$/.test(publishedHash) &&
            payloadDigest(fs.readFileSync(target,'utf8'))===publishedHash) {
          cleanupRecovery(dir); return;
        }
      } catch (readError) {
        if (recoveryWasResolved(previous)) return;
        // A concurrent publisher may temporarily remove the target to update
        // it. Retry the non-overwriting restore; do not interpret a missing
        // journal digest as a successful publication.
        if ((readError as NodeJS.ErrnoException).code==='ENOENT' && attempt===0 && !fs.existsSync(target)) continue;
        throw recoveryError(rulesDir, previous, rule, readError);
      }
      throw recoveryError(rulesDir, previous, rule, cause);
    }
  }
}

function recoverInterruptedRuleWrites(rulesDir: string, rules: BuiltinRuleFile[]): void {
  const root = recoveryRoot(rulesDir);
  try { assertPrivateRecoveryRoot(root); }
  catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw cause;
  }
  for (const entry of fs.readdirSync(root, {withFileTypes:true})) {
    if (!entry.isDirectory()) continue;
    const rule = rules.find(r => r.ownershipMarker && entry.name.startsWith(recoveryPrefix(r.filename)));
    if (!rule) continue;
    const [pidText, start] = entry.name.slice(recoveryPrefix(rule.filename).length).split('-');
    const pid = Number(pidText);
    if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 0x7fffffff ||
        (start !== 'unknown' && !/^\d+$/.test(start ?? ''))) continue;
    const dir = path.join(root, entry.name);
    // An active publisher owns its recovery path. A failed restoration
    // marks it retained so subsequent sync reports it even in that process.
    if (!fs.existsSync(path.join(dir,'retained')) && isRecoveryOwnerAlive(pid,start)) continue;
    restoreInterruptedRule(rulesDir,dir,rule);
  }
}

function replaceOwnedRule(tmpPath: string, targetPath: string, rulesDir: string, rule: BuiltinRuleFile): boolean {
  // Node has no compare-and-replace or rename-exchange primitive. Moving the
  // actual path to a unique recovery directory first lets us inspect exactly
  // what would have been replaced, including a user's concurrent edit.
  const root = recoveryRoot(rulesDir);
  fs.mkdirSync(root,{ recursive:true, mode:0o700 });
  assertPrivateRecoveryRoot(root);
  const recoveryDir = fs.mkdtempSync(path.join(root, recoveryPrefix(rule.filename) + process.pid + '-' + processIdentity + '-'));
  const previous = path.join(recoveryDir, 'original');
  let keepRecovery = false;
  try {
    // Journal the payload actually about to be published before moving the
    // prior file, so interrupted cleaning remains safe across upgrades.
    fs.writeFileSync(path.join(recoveryDir,'published-sha256'),payloadDigest(rule.markdown),{flag:'wx', mode:0o600});
    try {
      fs.renameSync(targetPath, previous);
      keepRecovery = true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'ENOENT') {
        return publishNewRule(tmpPath, targetPath, rulesDir, rule);
      }
      throw cause;
    }
    try {
      const moved = fs.readFileSync(previous, 'utf8');
      if (!rule.ownershipMarker || !moved.split(/\r?\n/).includes(rule.ownershipMarker)) {
        throw builtinRuleNameConflict(rule.filename);
      }
      const updated = publishNewRule(tmpPath, targetPath, rulesDir, rule);
      keepRecovery = false; // only the confirmed old managed content is retired
      return updated;
    } catch (cause) {
      // Restore the actual prior file, not the preflight snapshot. If an
      // unrelated file has appeared again, preserve both and tell the user
      // where recovery content remains rather than clobbering that file.
      try {
        fs.linkSync(previous, targetPath);
        keepRecovery = false;
      } catch (restoreCause) {
        try { fs.writeFileSync(path.join(recoveryDir, 'retained'), '', {flag:'wx', mode:0o600}); }
        catch { /* Still keep the original recovery file. */ }
        throw recoveryError(rulesDir, previous, rule, restoreCause);
      }
      throw cause;
    }
  } finally {
    if (!keepRecovery) cleanupRecovery(recoveryDir);
  }
}

function writeBuiltinUiRule(rulesDir: string, rule: BuiltinRuleFile, planned: RulePublication): boolean {
  const targetPath = path.join(rulesDir, rule.filename);
  const tmpPath = path.join(
    rulesDir,
    `.${rule.filename}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  );
  try {
    fs.writeFileSync(tmpPath, rule.markdown, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    const publication = planned === 'create' ? planned : planBuiltinUiRuleWrite(rulesDir, rule);
    if (publication === null) return false;
    if (publication === 'create') return publishNewRule(tmpPath, targetPath, rulesDir, rule);
    if (rule.ownershipMarker) return replaceOwnedRule(tmpPath, targetPath, rulesDir, rule);
    // The original two reserved names keep their legacy replacement behavior.
    fs.renameSync(tmpPath, targetPath);
    return true;
  } finally {
    try { fs.rmSync(tmpPath, { force: true }); }
    catch { /* Ignore cleanup failures; the rule was published atomically. */ }
  }
}
