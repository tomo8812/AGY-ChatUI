import { BuiltinReadinessError } from '../acp/builtin-readiness.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  RICH_CAPABILITIES_CONTRACT,
  RICH_ALL_NODE_TYPES,
  RICH_NODE_TYPES_BY_CATEGORY,
  RICH_PERMITTED_FUNCTIONS,
  formatActionsCompact,
  formatCategoryCompact,
  formatCompactNestedTypes,
  formatLimitsFromRichLimits,
} from './rich-mcp-contract.js';

export const BUILTIN_UI_RULE_FILENAME = 'agy-chatui-ui.md';
export const BUILTIN_UI_RULE_REL_PATH = `.gemini/config/rules/${BUILTIN_UI_RULE_FILENAME}`;

let cachedRulesMarkdown: string | null = null;

/**
 * Generates the built-in Antigravity Global Rule (`trigger: always_on`) for
 * declarative interactive UI in AGY-ChatUI.
 *
 * Derived directly from `rich-mcp-contract.ts` (single source of truth) so
 * component signatures, nested types, actions, expressions, and limits never
 * diverge from the runtime schema and validator.
 */
export function buildBuiltinUiRulesMarkdown(): string {
  if (cachedRulesMarkdown !== null) return cachedRulesMarkdown;

  const ops = RICH_CAPABILITIES_CONTRACT.expressionContract.operators.join(' ');
  const fns = RICH_PERMITTED_FUNCTIONS.join(', ');

  cachedRulesMarkdown = [
    '---',
    'trigger: always_on',
    '---',
    '',
    '# AGY-ChatUI Declarative Interactive UI',
    '',
    '## Tool-call descriptions',
    '- When a tool schema defines `toolSummary`, write its value in the user’s language. Briefly describe what the tool will do.',
    '- Keep field names, tool names, URLs, paths, commands, and other literals unchanged. Do not add fields the tool schema does not define.',
    '',
    '## When to Use',
    '- Use inline `<ui:...>` components when charts, sortable/searchable tables, diagrams, KPI summaries, timelines, interactive calculators/simulators, filters, tabs, or editable drafts materially improve comprehension, comparison, or decision-making.',
    '- Match the user conversation language for all labels, titles, units, and text.',
    '',
    '## When NOT to Use',
    '- Use normal Markdown prose, lists, tables, or code blocks when they are already clear and sufficient.',
    '- Never force UI for simple factual answers, short explanations, or plain text requests.',
    '',
    '## Design & Layout Rules',
    '- Mix `<ui:...>` naturally with surrounding Markdown prose; do not wrap the whole answer in UI or wrap every block in `<ui:card>` unless framing adds visual clarity.',
    '- Fit component to data: `chart` for trends/quantities, `data_table` for exact records/comparisons, `node_edge_diagram`/`mermaid`/`svg_scene` for flows/architecture, `timeline`/`steps` for sequences, `stat`/`kpi_card`/`progress` for metrics, `editable_draft`/`code_block`/`diff_block`/`math_block` for structured text/code/math, `media_asset` for chat artifact evidence or `inline_svg`.',
    '- Add compareBy="id" to a data_table if users should compare two or three options. Give each row a stable unique id (plain string or safe integer; it need not appear in columns). Keep units consistent within each column; use a descriptive first displayed column for each row name.',
    '- Use `plot_3d` for an offline rotatable scatter or wire plot: points=[{x:0,y:0,z:0,label:"Origin"},{x:2,y:3,z:5,label:"Target"}] segments=[{from:0,to:1}]. Use the same unit on all axes. Use up to 128 finite points and 256 index pairs; no mesh, external assets, arbitrary JS, or simulation.',
    '- Use `map` only for verified coordinates. This offline overview does not look up addresses or roads. Set route=true only for a suggested sequence, not navigation. For a user-started local countdown use `timer` (optional `completedBind` to show a local next step); use `flashcard` for a reversible plain-text prompt and answer.',
    '- Keep controls close to the outputs they drive; avoid duplicating identical data across prose and UI.',
    '- Set chart `summary` only when you can state a grounded takeaway for that exact snapshot. When streaming, supply the current takeaway on each revision or omit it; old summaries are not carried forward. Use axis labels and units where applicable.',
    '- Preserve exact units, labels, provenance (`sources`), and uncertainty (`missingReason`/`valueStatus`); never fabricate data or artifact IDs.',
    '- Keep layouts responsive and mobile-safe (avoid horizontal overflow); use theme-aware `tone` and `colorToken`.',
    '',
    '## Output Syntax',
    '- Emit `<ui:...>` tags directly inside Markdown. Never wrap UI in a fenced code block or output raw JSON documents.',
    '- Standalone component (no wrapper needed): `<ui:kpi_card label="ARR" value="$1.2M" delta="+14%" deltaTone="positive" />` or `<ui:stack direction="row">...</ui:stack>`.',
    '- To progressively present a standalone bar, line, pie or donut chart, emit a complete chart as soon as some values are known. For each meaningful update emit another complete standalone chart with the same `streamKey="short_unique_key"`, chartType, and series keys. The chart updates in place in this answer. Never add guessed values, expose the tags or reissue a chart unless you have a meaningful update. Leave streamKey out for static independent charts. For source citations or local controls, use the scoped UI below instead.',
    '- Scoped UI (use only when `state`, `computed`, `sources`, `title`, or `referencedArtifactIds` are needed):',
    '  `<ui state={...} computed={...} sources={[...]} title="..." referencedArtifactIds={[...]}>...</ui>`',
    '  Multiple direct children inside `<ui>` are automatically laid out in a vertical stack.',
    '- Attributes:',
    '  - String: `attr="text"` or `attr=\'text\'`',
    '  - Boolean shorthand: `sortable` (equivalent to `sortable={true}`)',
    '  - Structured/expression: `attr={...}` accepts JSON/JS literals (`42`, `true`, `[...]`, `{...}`) or a dynamic expression for `RV<T>` (e.g. `value={$computed.total}` or `value={{expr:"$computed.total"}}`).',
    '- Text body shorthand: `text`, `caption`, `note`, `quote`, `emphasis`, `heading`, `markdown`, `code_block`, `math_block`, and `mermaid` may pass their primary text (`content`/`code`/`tex`) as inner text instead of an attribute.',
    '- Named child slots:',
    '  - `card`: `<ui:slot name="headerAction">...</ui:slot>`, `<ui:slot name="footer">...</ui:slot>`, remaining children -> `children`.',
    '  - `tabs`: `<ui:tab id="id" label="Label" badge={...}>...children...</ui:tab>` -> `items`.',
    '  - `popover`/`tooltip`: `<ui:slot name="trigger">...</ui:slot>` and `<ui:slot name="content">...</ui:slot>` (or `content="..."` attribute with direct child as trigger).',
    '  - `media_asset`: direct child `<ui:svg_scene ... />` -> `svgScene`.',
    '',
    '## Common Attributes & Shared Types',
    '- All `<ui:*>` nodes accept: `id?:str` (optional; auto-generated if omitted), `visibleWhen?:str|expr`, `repeat?:RepeatSpec`, `layout?:LayoutProps`, `ariaLabel?:RV<str>`.',
    '- `RV<T>` = `T | {expr:str}` (in tag attributes, `attr={$expr}` is shorthand for `attr={{expr:"$expr"}}`).',
    ...formatCompactNestedTypes(),
    '',
    '## State & Expressions',
    '- Declare initial browser-local state on `<ui state={{ key: initialValue }}>` and derived values on `computed={{ key: "expr" }}` (acyclic).',
    '- Context variables: `$state.<k>`, `$computed.<k>`, `$item`, `$index`, `$theme` (`"light"|"dark"`), `$<repeat.as>`.',
    `- Operators: \`${ops}\` (plain objects/arrays only; prototype access forbidden).`,
    `- Functions: \`${fns}\`.`,
    '- For an adjustable same-clock plan, use `time_input` with an HH:mm or blank string state and `clockOffset(start, minutes)`. Minutes must be an integer from -10080 to 10080. It returns HH:mm, with a (+1d)/(-1d) day offset when needed, or null for blank/invalid input. Use coalesce for fallback text. Label the time basis; this does not convert timezones, reserve anything, or schedule reminders.',
    '- For a local histogram of already supplied samples, use `histogram(values, bins)` or `histogram(values, bins, min, max)`. Use up to 200 finite numbers or nulls and 2–20 bins. Display included, missing, and outside counts (null is not zero), and do not chart empty or unrepresentable ranges. Every interval is left-inclusive; only the final interval includes its upper bound. Equal inputs in an automatic range use one bin. No data fetch.',
    '- For a whole-unit allocation use `allocateWhole(total, weights)`: non-negative safe integers, 1–20 weights and at least one positive. The result is in input order; its sum equals total, and equal fractional remainders keep input order. Invalid input returns null. This does not send, pay, or bill anything.',
    '- Every control `bind` (and `selectedRowBind`/`selectedNodeBind`/`selectedPointBind`) must reference a key declared in `state`.',
    '- `repeat={{ itemsExpr: "$state.items", as: "row", keyField: "id" }}` repeats a node over an array.',
    '',
    `## Components (${RICH_ALL_NODE_TYPES.length})`,
    `### Layout (${RICH_NODE_TYPES_BY_CATEGORY.layout.length})`,
    `- ${formatCategoryCompact('layout')}`,
    `### Display (${RICH_NODE_TYPES_BY_CATEGORY.display.length})`,
    `- ${formatCategoryCompact('display')}`,
    `### Diagram (${RICH_NODE_TYPES_BY_CATEGORY.diagram.length})`,
    `- ${formatCategoryCompact('diagram')}`,
    `### Chart (${RICH_NODE_TYPES_BY_CATEGORY.chart.length})`,
    `- ${formatCategoryCompact('chart')}`,
    `### Control (${RICH_NODE_TYPES_BY_CATEGORY.control.length})`,
    `- ${formatCategoryCompact('control')}`,
    `### Media & Document (${RICH_NODE_TYPES_BY_CATEGORY.mediaDoc.length})`,
    `- ${formatCategoryCompact('mediaDoc')}`,
    '',
    '## Events & Actions',
    '- Event props accept an action array `Action[]` (or single action object). State changes run locally in the browser.',
    `- StateAct (allowed in any event): \`${formatActionsCompact('state')}\`.`,
    `- SideEffect (explicit user interaction ONLY — allowed ONLY in \`button.onClick\`, \`form.onSubmit\`, \`editable_draft.saveAction\`): \`${formatActionsCompact('sideEffect')}\`.`,
    '- `open_external_url` requires `http://` or `https://` and prompts confirmation. `submit_to_chat` prompts confirmation. `open_artifact` and `media_asset(artifact)` require an exact existing chat artifact ID.',
    '',
    '## Constraints & Limits',
    `- Limits: ${formatLimitsFromRichLimits()}.`,
    '- `markdown` forbids raw HTML and external images. `mermaid` runs in strict mode. `svg_scene` allows only whitelisted SVG tags/attrs and local `#id` refs.',
    '',
    '## Minimal Examples',
    'Standalone inline KPI row mixed with prose:',
    '<ui:grid columns={{ pc: 2, mobile: 1 }} layout={{ gap: "sm" }}>',
    '  <ui:kpi_card label="Monthly Payment" value="$2,147" delta="-$180 vs 30yr" deltaTone="positive" />',
    '  <ui:kpi_card label="Total Interest" value="$273,040" />',
    '</ui:grid>',
    '',
    '- On a slider, add `exactInput={true}` only when direct numeric entry is useful. Both controls use the same bound value, limits, and step starting at min.',
    '',
    'Offline sequence whose step times move when the user changes the start:',
    '<ui state={{start:"23:40", stages:[{id:"prep",label:"Prepare",offsetMinutes:0},{id:"finish",label:"Finish",offsetMinutes:35}]}}>',
    '  <ui:time_input bind="start" label="Start time (local plan)" />',
    '  <ui:stack direction="row" repeat={{itemsExpr:"$state.stages",as:"stage",keyField:"id"}}>',
    '    <ui:text content={$item.label} />',
    '    <ui:text content={coalesce(clockOffset($state.start, $item.offsetMinutes), "Not set")} />',
    '  </ui:stack>',
    '</ui>',
    '',
    'Offline distribution with adjustable bins and a table of the same counts:',
    '<ui state={{bins:4,samples:[0,0,2,5,null,9]}} computed={{hist:"histogram($state.samples, $state.bins, 0, 10)"}}>',
    '  <ui:slider bind="bins" label="Bins" min={2} max={10} step={1} />',
    '  <ui:chart title="Distribution" chartType="bar" series={[{key:"freq",label:"Count",data:{expr:"$computed.hist.rows"}}]} />',
    '  <ui:data_table columns={[{key:"x",label:"Interval"},{key:"y",label:"Count",format:"number"}]} rows={$computed.hist.rows} />',
    '  <ui:caption content={concat("Included: ", $computed.hist.included, " · Missing: ", $computed.hist.missing, " · Outside: ", $computed.hist.outside)} />',
    '</ui>',
    '',
    'Offline allocation of whole units, preserving the total:',
    '<ui state={{total:101,first:2,names:["Team A","Team B","Team C"]}} computed={{shares:"allocateWhole($state.total, [$state.first, 1, 1])"}}>',
    '  <ui:slider bind="first" label="Team A weight" min={1} max={5} step={1} exactInput={true} />',
    '  <ui:stack direction="col" repeat={{itemsExpr:"$computed.shares",as:"share"}}>',
    '    <ui:text content={concat(at($state.names, $index), ": ", $item)} />',
    '  </ui:stack>',
    '  <ui:caption content={concat("Allocated: ", sum($computed.shares), " / ", $state.total)} />',
    '</ui>',
    '',
    'Interactive scoped simulator with slider and chart:',
    '<ui state={{ rate: 4.5, principal: 300000 }} computed={{ monthly: "round(($state.principal * ($state.rate / 1200)) / (1 - pow(1 + $state.rate / 1200, -360)), 0)" }}>',
    '  <ui:slider bind="rate" label="Annual Rate" min={1} max={10} step={0.1} unit="%" />',
    '  <ui:kpi_card label="Estimated Monthly Payment" value={formatCurrency($computed.monthly, "USD")} />',
    '</ui>',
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
