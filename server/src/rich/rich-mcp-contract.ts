import { z } from 'zod';
import { RICH_PERMITTED_FUNCTIONS } from './rich-expr-evaluator.js';

/**
 * Single source of truth for the model-facing Rich UI MCP contract (`A16`, `MCP-17/18/19`).
 *
 * Shared across:
 * - `BuiltinArtifactMcpServer` (`rich_create` eager description + `inputSchema`, `rich_validate` schema, MCP `instructions`)
 * - `RichContentService.getCapabilities()` (`rich_capabilities`)
 *
 * Kept static, deterministic, and compact so all 21 built-in MCP tools fit comfortably within
 * Antigravity's eager tool budget without evicting any tool or invalidating prompt/KV caches.
 */

export const BUILTIN_MCP_INSTRUCTIONS = [
  'Built-in workspace artifact, target-pinned editing, and interactive Rich UI tools.',
  'Rich UI (rich_create): use when structured layout, charts, tables, diagrams, parameterized calculation, filtering, or interactive exploration genuinely improves comprehension or decisions; use ordinary prose/Markdown when sufficient. Match conversation language.',
  'Design & quality: fit components to data (chart for trends/quantities, data_table for exact comparisons/records, node_edge_diagram/mermaid/svg_scene for flows/architecture, timeline/steps for sequences, stat/kpi_card/progress for metrics, media_asset for chat artifact evidence/inline_svg, editable_draft/code_block/diff_block/math_block). Avoid duplicating identical data; keep controls near driven outputs; maintain clear hierarchy, restrained emphasis, mobile-safe responsive layouts (no horizontal overflow), and theme-aware tones/colorTokens.',
  'Honesty & embedding: preserve exact units, labels, provenance (sources), and uncertainty (missingReason/valueStatus); never fabricate data/sources. Combine rich blocks naturally with surrounding text using the exact referenceUrl ("agy-rich://<blockId>") returned by rich_create; never invent IDs or claim success if rich_create fails.',
].join('\n');

export const RICH_CREATE_DESCRIPTION = `Create inline interactive Rich UI (RichDocumentV1)->{blockId,referenceUrl}. Embed exact referenceUrl.
DOC:{schemaVersion:1,title?:RV<str>,sources?:[{id,name,url?,fetchedAt?,asOf?,timezone?,unit?,currency?,period?,valueStatus?:"preliminary"|"final"|"delayed"|"unavailable",delayNotice?}],state?:Record<str,val>,computed?:Record<str,expr>,referencedArtifactIds?:str[],root:Node}. RV<T>=T|{expr:str}.
BASE:{id,type,visibleWhen?:expr,repeat?:{itemsExpr,as,keyField?},layout?:{span?:n|{pc?,mobile?},align?:"start"|"center"|"end"|"stretch",justify?:"start"|"center"|"end"|"between"|"around",gap?|padding?:"none"|"xs"|"sm"|"md"|"lg",minWidthPx?,maxWidthPx?,grow?,shrink?,wrap?,hideOn?:"pc"|"mobile"},ariaLabel?:RV<str>}.
EXPR:$state.<k>,$computed.<k>,$item,$index,$theme,$<repeat.as>; ops +-*/% === !== < <= > >= && || ! ?: ??; plain obj/arr only; fns:${RICH_PERMITTED_FUNCTIONS.join(',')}. Controls bind must exist in state.
NODES:
Layout:stack(direction:"row"|"col"|{pc,mobile},children),grid(columns:n|{pc,mobile}|"auto-fit",minColWidthPx?,children),columns(ratios?,keepRowOnMobile?,children),container(variant?:"default"|"subtle"|"outline"|"accent",children),card(title?,subtitle?,variant?,headerAction?,footer?,children),divider(orientation?:"horizontal"|"vertical",label?),spacer(size:"xs"|"sm"|"md"|"lg"),scroll_area(axis:"x"|"y"|"both",maxHeightPx?,children),carousel(itemMinWidthPx?,showIndicators?,children),responsive_box(pc?,mobile?,children).
Display:text|caption|note|quote|emphasis(content,tone?,align?,mono?),heading(level:1..4,content,tone?),markdown(content;strict),icon(name,size?:"sm"|"md"|"lg",tone?,decorative?),badge|status(label,tone?,dot?),stat|kpi_card(label,value,unit?,delta?,deltaTone?:"neutral"|"positive"|"negative",missingLabel?,missingReason?,sourceId?,asOf?,fetchedAt?,children?),progress(value,max?,label?,showPercent?,tone?),list|checklist|steps|timeline(items?:[{id?,title,description?,meta?,status?,checked?,sourceId?,asOf?}],bindKey?,children?),data_table(columns:[{key,label,align?,format?,unit?,sortable?,missingLabel?}],rows,sortable?,searchable?,pageSize?,selectedRowBind?,onRowSelect?),source_attribution(sourceIds?,compact?).
Viz:mermaid(code;strict,zoomable?),svg_scene(viewBox:"0 0 W H",aspectRatio?,title?,interactiveRole?,zoomable?,defs?,elements:[{tag:g|rect|circle|ellipse|line|polyline|polygon|path|text|tspan,id?,visibleWhen?,repeat?,attrs?,textContent?,tooltip?,onClick?,children?}]),node_edge_diagram(diagramLayout:"dag_tb"|"dag_lr"|"radial"|"manual",nodes:[{id,label,sublabel?,group?,tone?,x?,y?}],edges:[{id?,from,to,label?,style?:"solid"|"dashed",directed?}],selectedNodeBind?,onNodeSelect?,zoomable?),chart(chartType:"line"|"bar"|"hbar"|"pie"|"donut"|"scatter"|"area"|"stacked_bar"|"stacked_area"|"combo",title?,heightPx?,legend?,connectNulls?,xAxis?,yAxis?,yAxisRight?,categories?,series:[{key,label,type?,yAxisId?,colorToken?,unit?,sourceId?,asOf?,data}],referenceLines?,selectedPointBind?,onPointSelect?).
Controls:button(label,variant?:"primary"|"secondary"|"ghost"|"danger",icon?,disabledWhen?,onClick),clickable|selectable_card(selectedWhen?,onClick,children),text_input|textarea(bind,label?,placeholder?,maxLength?),number_input|slider(bind,label?,min,max,step?,unit?),checkbox|toggle(bind,label),radio_group|select|segmented(bind,label?,options:[{value,label,disabled?}]),date_input(bind,label?,min?,max?),tabs(bind?,items:[{id,label,badge?,content:Node[]}]),collapsible(title,bind?,defaultOpen?,children),popover|tooltip(trigger:Node,content:RV<str>|Node[]),form(onSubmit,children).
Media:editable_draft(bind,label?,format?:"text"|"markdown"|"code",language?,saveAction?),code_block(code,language?,copyable?),diff_block(oldText,newText,language?),math_block(tex,displayMode?),media_asset(sourceKind:"artifact"|"inline_svg",artifactId?,svgScene?,alt,caption?).
ACTIONS:State:set_state{key,valueExpr},toggle_state{key},increment_state{key,deltaExpr?,min?,max?},reset_state{keys?}. Side-effect(button.onClick/form.onSubmit/editable_draft.saveAction only):copy_text{textExpr},open_external_url{urlExpr},open_artifact{artifactIdExpr},save_to_artifact{filenameExpr,format:"svg"|"md"|"txt"|"csv"|"json"|"code",contentExpr},submit_to_chat{textExpr,requireConfirm?}.
LIMITS:JSON<=4MB,state<=2MB,static<=2000,expanded<=10000,depth<=32,repeat<=5,points<=50000,svg<=10000,ast<=100000.`;

export const RICH_VALIDATE_DESCRIPTION =
  'Validate a RichDocumentV1 without saving (same schema/nodes/expressions/actions/limits as rich_create).';

const richValueStringSchema = z.union([
  z.string(),
  z.object({ expr: z.string().min(1) }),
]);

const richSourceEntrySchema = z
  .object({
    id: z.string().min(1),
    name: z.string().min(1),
  })
  .passthrough();

export const RICH_DOCUMENT_ZOD_SCHEMA = z
  .object({
    schemaVersion: z.literal(1),
    title: richValueStringSchema.optional(),
    sources: z.array(richSourceEntrySchema).optional(),
    state: z.record(z.unknown()).optional(),
    computed: z.record(z.string()).optional(),
    referencedArtifactIds: z.array(z.string()).optional(),
    root: z.object({ id: z.string().min(1), type: z.string().min(1) }).passthrough(),
  })
  .passthrough();

export const RICH_CAPABILITIES_CONTRACT = {
  topLevel: {
    schemaVersion: 'literal 1 (required)',
    title: 'RichValue<string> (optional)',
    sources: 'RichSourceEntry[] ({ id, name, url?, fetchedAt?, asOf?, timezone?, unit?, currency?, period?, valueStatus?, delayNotice? })',
    state: 'Record<string, RichStateValue> (optional initial client state)',
    computed: 'Record<string, string> (optional derived expression map)',
    referencedArtifactIds: 'string[] (optional)',
    root: 'RichNode (required root node)',
  },
  richValue: 'literal value OR { expr: string }',
  nodeBase: {
    id: 'string (required, unique in document)',
    type: 'string (required, one of nodeTypes)',
    visibleWhen: 'string expression (optional)',
    repeat: '{ itemsExpr: string; as: string; keyField?: string } (optional)',
    layout: '{ span?: number|{pc?,mobile?}; align?: "start"|"center"|"end"|"stretch"; justify?: "start"|"center"|"end"|"between"|"around"; gap?: "none"|"xs"|"sm"|"md"|"lg"; padding?: "none"|"xs"|"sm"|"md"|"lg"; minWidthPx?: number; maxWidthPx?: number; grow?: number; shrink?: number; wrap?: boolean; hideOn?: "pc"|"mobile" } (optional)',
    ariaLabel: 'RichValue<string> (optional)',
  },
  expressionContract: {
    contextVariables: ['$state', '$computed', '$item', '$index', '$theme', '$<repeat.as>'],
    operators: ['+', '-', '*', '/', '%', '===', '!==', '<', '<=', '>', '>=', '&&', '||', '!', '?:', '??'],
    memberAccess: 'dot and bracket lookup on plain objects/arrays only (prototype properties forbidden)',
    bind: 'state key string (must exist in document.state)',
  },
  nodeContracts: {
    stack: { direction: '"row"|"col"|{ pc: "row"|"col"; mobile: "row"|"col" }', children: 'RichNode[]' },
    grid: { columns: 'number|"auto-fit"|{ pc: number; mobile: number }', minColWidthPx: 'number?', children: 'RichNode[]' },
    columns: { ratios: 'number[]?', keepRowOnMobile: 'boolean?', children: 'RichNode[]' },
    container: { variant: '"default"|"subtle"|"outline"|"accent"?', children: 'RichNode[]' },
    card: { title: 'RichValue<string>?', subtitle: 'RichValue<string>?', variant: '"default"|"subtle"|"outline"|"accent"?', headerAction: 'RichNode?', footer: 'RichNode?', children: 'RichNode[]' },
    divider: { orientation: '"horizontal"|"vertical"?', label: 'RichValue<string>?' },
    spacer: { size: '"xs"|"sm"|"md"|"lg"' },
    scroll_area: { axis: '"x"|"y"|"both"', maxHeightPx: 'number?', children: 'RichNode[]' },
    carousel: { itemMinWidthPx: 'number?', showIndicators: 'boolean?', children: 'RichNode[]' },
    responsive_box: { pc: 'Partial<RichLayoutProps>?', mobile: 'Partial<RichLayoutProps>?', children: 'RichNode[]' },
    text: { content: 'RichValue<string>', tone: 'RichTone?', align: '"left"|"center"|"right"?', mono: 'boolean?' },
    caption: { content: 'RichValue<string>', tone: 'RichTone?', align: '"left"|"center"|"right"?', mono: 'boolean?' },
    note: { content: 'RichValue<string>', tone: 'RichTone?', align: '"left"|"center"|"right"?', mono: 'boolean?' },
    quote: { content: 'RichValue<string>', tone: 'RichTone?', align: '"left"|"center"|"right"?', mono: 'boolean?' },
    emphasis: { content: 'RichValue<string>', tone: 'RichTone?', align: '"left"|"center"|"right"?', mono: 'boolean?' },
    heading: { level: '1|2|3|4', content: 'RichValue<string>', tone: 'RichTone?' },
    markdown: { content: 'RichValue<string> (strict mode: no raw HTML, no external/data images)' },
    icon: { name: 'string', size: '"sm"|"md"|"lg"?', tone: 'RichTone?', decorative: 'boolean?' },
    badge: { label: 'RichValue<string>', tone: 'RichTone?', dot: 'boolean?' },
    status: { label: 'RichValue<string>', tone: 'RichTone?', dot: 'boolean?' },
    stat: { label: 'RichValue<string>', value: 'RichValue<string|number|null>', unit: 'RichValue<string>?', delta: 'RichValue<string|number|null>?', deltaTone: 'RichValue<"neutral"|"positive"|"negative">?', missingLabel: 'string?', missingReason: 'RichValue<string>?', sourceId: 'string?', asOf: 'RichValue<string>?', fetchedAt: 'RichValue<string>?', children: 'RichNode[]?' },
    kpi_card: { label: 'RichValue<string>', value: 'RichValue<string|number|null>', unit: 'RichValue<string>?', delta: 'RichValue<string|number|null>?', deltaTone: 'RichValue<"neutral"|"positive"|"negative">?', missingLabel: 'string?', missingReason: 'RichValue<string>?', sourceId: 'string?', asOf: 'RichValue<string>?', fetchedAt: 'RichValue<string>?', children: 'RichNode[]?' },
    progress: { value: 'RichValue<number>', max: 'RichValue<number>?', label: 'RichValue<string>?', showPercent: 'boolean?', tone: 'RichTone?' },
    list: { items: 'RichValue<RichListItem[]>?', bindKey: 'string?', children: 'RichNode[]?' },
    checklist: { items: 'RichValue<RichListItem[]>?', bindKey: 'string?', children: 'RichNode[]?' },
    steps: { items: 'RichValue<RichListItem[]>?', bindKey: 'string?', children: 'RichNode[]?' },
    timeline: { items: 'RichValue<RichListItem[]>?', bindKey: 'string?', children: 'RichNode[]?' },
    data_table: { columns: 'RichTableColumn[]', rows: 'RichValue<Record<string, RichPrimitive|RichCellObject>[]>', sortable: 'boolean?', searchable: 'boolean?', pageSize: 'number?', selectedRowBind: 'string?', onRowSelect: 'RichStateAction[]?' },
    source_attribution: { sourceIds: 'string[]?', compact: 'boolean?' },
    mermaid: { code: 'RichValue<string> (strict mode)', zoomable: 'boolean?' },
    svg_scene: { viewBox: 'string ("x y w h")', aspectRatio: 'string?', title: 'RichValue<string>?', interactiveRole: '"diagram"|"wireframe"|"interactive"?', zoomable: 'boolean?', defs: 'RichSvgDef[]?', elements: 'RichSvgElement[]' },
    node_edge_diagram: { diagramLayout: '"dag_tb"|"dag_lr"|"radial"|"manual"', nodes: 'RichValue<DiagramVertex[]>', edges: 'RichValue<DiagramEdge[]>', selectedNodeBind: 'string?', onNodeSelect: 'RichStateAction[]?', zoomable: 'boolean?' },
    chart: { chartType: '"line"|"bar"|"hbar"|"pie"|"donut"|"scatter"|"area"|"stacked_bar"|"stacked_area"|"combo"', title: 'RichValue<string>?', heightPx: 'number?', legend: '"top"|"bottom"|"none"?', connectNulls: 'boolean?', xAxis: 'RichAxisConfig?', yAxis: 'RichAxisConfig?', yAxisRight: 'RichAxisConfig?', categories: 'RichValue<(string|number)[]>?', series: 'RichChartSeries[]', referenceLines: 'RichReferenceLine[]?', selectedPointBind: 'string?', onPointSelect: 'RichStateAction[]?' },
    button: { label: 'RichValue<string>', variant: '"primary"|"secondary"|"ghost"|"danger"?', icon: 'string?', disabledWhen: 'string?', onClick: '[RichAction, ...RichAction[]]' },
    clickable: { selectedWhen: 'string?', onClick: '[RichStateAction, ...RichStateAction[]]', children: 'RichNode[]' },
    selectable_card: { selectedWhen: 'string?', onClick: '[RichStateAction, ...RichStateAction[]]', children: 'RichNode[]' },
    text_input: { bind: 'string', label: 'RichValue<string>?', placeholder: 'string?', maxLength: 'number?', onChange: 'RichStateAction[]?' },
    textarea: { bind: 'string', label: 'RichValue<string>?', placeholder: 'string?', maxLength: 'number?', onChange: 'RichStateAction[]?' },
    number_input: { bind: 'string', label: 'RichValue<string>?', min: 'RichValue<number>', max: 'RichValue<number>', step: 'RichValue<number>?', unit: 'string?', onChange: 'RichStateAction[]?' },
    slider: { bind: 'string', label: 'RichValue<string>?', min: 'RichValue<number>', max: 'RichValue<number>', step: 'RichValue<number>?', unit: 'string?', onChange: 'RichStateAction[]?' },
    checkbox: { bind: 'string', label: 'RichValue<string>', onChange: 'RichStateAction[]?' },
    toggle: { bind: 'string', label: 'RichValue<string>', onChange: 'RichStateAction[]?' },
    radio_group: { bind: 'string', label: 'RichValue<string>?', options: 'RichValue<{ value: string|number; label: string; disabled?: boolean }[]>', onChange: 'RichStateAction[]?' },
    select: { bind: 'string', label: 'RichValue<string>?', options: 'RichValue<{ value: string|number; label: string; disabled?: boolean }[]>', onChange: 'RichStateAction[]?' },
    segmented: { bind: 'string', label: 'RichValue<string>?', options: 'RichValue<{ value: string|number; label: string; disabled?: boolean }[]>', onChange: 'RichStateAction[]?' },
    date_input: { bind: 'string', label: 'RichValue<string>?', min: 'string?', max: 'string?', onChange: 'RichStateAction[]?' },
    tabs: { bind: 'string?', items: '{ id: string; label: RichValue<string>; badge?: RichValue<string>; content: RichNode[] }[]' },
    collapsible: { title: 'RichValue<string>', bind: 'string?', defaultOpen: 'boolean?', children: 'RichNode[]' },
    popover: { trigger: 'RichNode', content: 'RichValue<string>|RichNode[]' },
    tooltip: { trigger: 'RichNode', content: 'RichValue<string>|RichNode[]' },
    form: { onSubmit: '[RichAction, ...RichAction[]]', children: 'RichNode[]' },
    editable_draft: { bind: 'string', label: 'RichValue<string>?', format: '"text"|"markdown"|"code"?', language: 'string?', saveAction: 'save_to_artifact?' },
    code_block: { code: 'RichValue<string>', language: 'string?', copyable: 'boolean?' },
    diff_block: { oldText: 'RichValue<string>', newText: 'RichValue<string>', language: 'string?' },
    math_block: { tex: 'RichValue<string>', displayMode: 'boolean?' },
    media_asset: { sourceKind: '"artifact"|"inline_svg"', artifactId: 'RichValue<string>? (exact trimmed chat artifact ID)', svgScene: 'svg_scene?', alt: 'RichValue<string>', caption: 'RichValue<string>?' },
  },
  actionContracts: {
    set_state: { key: 'string', valueExpr: 'string' },
    toggle_state: { key: 'string' },
    increment_state: { key: 'string', deltaExpr: 'string?', min: 'number?', max: 'number?' },
    reset_state: { keys: 'string[]?' },
    copy_text: { textExpr: 'string' },
    open_external_url: { urlExpr: 'string (http/https only, user-confirmed)' },
    open_artifact: { artifactIdExpr: 'string (exact trimmed chat artifact ID)' },
    save_to_artifact: { filenameExpr: 'string', format: '"svg"|"md"|"txt"|"csv"|"json"|"code"', contentExpr: 'string' },
    submit_to_chat: { textExpr: 'string (user-confirmed)', requireConfirm: 'boolean?' },
  },
} as const;
