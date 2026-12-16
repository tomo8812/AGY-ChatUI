import type { RichAction, RichNode } from '../../../shared/rich-schema.js';
import { RICH_PERMITTED_FUNCTIONS } from './rich-expr-evaluator.js';
import { SVG_ATTRS, SVG_TAGS } from './rich-svg-contract.js';
import { RICH_LIMITS } from './rich-validator.js';

/**
 * Single source of truth for the Interactive UI component & action contract
 * (shared by built-in Global Rules `.gemini/config/rules/agy-chatui-ui.md`,
 * declarative UI parser, and schema/validator conformance tests).
 *
 * All component signatures, enums, nested types, action specs, permitted functions,
 * and limits are derived from `shared/rich-schema.ts`, `rich-expr-evaluator.ts`,
 * `rich-svg-contract.ts`, and `rich-validator.ts`.
 */

export const BUILTIN_MCP_INSTRUCTIONS = [
  'Built-in workspace artifact and target-pinned editing tools.',
  'Use artifact_* tools to create, read, edit, export, and manage workspace/chat/project artifacts.',
  'Use edit_request_* tools to inspect and resolve user-pinned target edit requests.',
].join('\n');

// ── 1. Canonical enum tuples (aligned 1:1 with shared/rich-schema.ts) ─────────

export const RICH_ENUMS = {
  tone: ['default', 'muted', 'info', 'success', 'warning', 'danger'] as const,
  colorToken: [
    'primary', 'secondary', 'accent', 'muted', 'info', 'success', 'warning', 'danger',
    'series1', 'series2', 'series3', 'series4', 'series5', 'series6',
  ] as const,
  valueStatus: ['preliminary', 'final', 'delayed', 'unavailable'] as const,
  align: ['start', 'center', 'end', 'stretch'] as const,
  justify: ['start', 'center', 'end', 'between', 'around'] as const,
  spaceSize: ['none', 'xs', 'sm', 'md', 'lg'] as const,
  spacerSize: ['xs', 'sm', 'md', 'lg'] as const,
  hideOn: ['pc', 'mobile'] as const,
  containerVariant: ['default', 'subtle', 'outline', 'accent'] as const,
  textAlign: ['left', 'center', 'right'] as const,
  iconSize: ['sm', 'md', 'lg'] as const,
  deltaTone: ['neutral', 'positive', 'negative'] as const,
  listStatus: ['pending', 'active', 'done', 'error', 'missing'] as const,
  tableFormat: ['text', 'number', 'currency', 'percent', 'date', 'badge'] as const,
  svgRole: ['diagram', 'wireframe', 'interactive'] as const,
  diagramLayout: ['dag_tb', 'dag_lr', 'radial', 'manual'] as const,
  edgeStyle: ['solid', 'dashed'] as const,
  chartType: [
    'line', 'bar', 'hbar', 'pie', 'donut', 'scatter', 'area', 'stacked_bar', 'stacked_area', 'combo',
  ] as const,
  chartSeriesType: ['line', 'bar', 'area', 'scatter'] as const,
  chartLegend: ['top', 'bottom', 'none'] as const,
  xAxisType: ['category', 'number', 'time'] as const,
  yAxisId: ['left', 'right'] as const,
  refLineAxis: ['x', 'y'] as const,
  buttonVariant: ['primary', 'secondary', 'ghost', 'danger'] as const,
  draftFormat: ['text', 'markdown', 'code'] as const,
  mediaSourceKind: ['artifact', 'inline_svg'] as const,
  saveFormat: ['svg', 'md', 'txt', 'csv', 'json', 'code'] as const,
} as const;

const enumUnion = (values: readonly string[]): string => values.map((v) => `"${v}"`).join('|');

// ── 2. Canonical nested-type contracts (zero unexpanded type names) ───────────

const SVG_TAG_LIST = [...SVG_TAGS];
const SVG_ATTR_LIST = [...SVG_ATTRS];

export const RICH_NESTED_TYPES = {
  RichValue: 'T|{expr:str}',
  RichTone: enumUnion(RICH_ENUMS.tone),
  RichColorToken: enumUnion(RICH_ENUMS.colorToken),
  RichSourceEntry: `{id:str,name:str,url?:str,fetchedAt?:str,asOf?:str,timezone?:str,unit?:str,currency?:str,period?:str,valueStatus?:${enumUnion(RICH_ENUMS.valueStatus)},delayNotice?:str}`,
  RichLayoutProps: `{span?:num|{pc?:num,mobile?:num},align?:${enumUnion(RICH_ENUMS.align)},justify?:${enumUnion(RICH_ENUMS.justify)},gap?:${enumUnion(RICH_ENUMS.spaceSize)},padding?:${enumUnion(RICH_ENUMS.spaceSize)},minWidthPx?:num,maxWidthPx?:num,grow?:num,shrink?:num,wrap?:bool,hideOn?:${enumUnion(RICH_ENUMS.hideOn)}}`,
  RichRepeatSpec: '{itemsExpr:str,as:str,keyField?:str}',
  RichCellObject: '{value:prim,missingReason?:str,sourceId?:str,asOf?:str,fetchedAt?:str,tone?:RichTone}',
  RichListItem: `{id?:str,title:str,description?:str,meta?:str,status?:${enumUnion(RICH_ENUMS.listStatus)},checked?:bool,sourceId?:str,asOf?:str}`,
  RichTableColumn: `{key:str,label:str,align?:${enumUnion(RICH_ENUMS.textAlign)},format?:${enumUnion(RICH_ENUMS.tableFormat)},unit?:str,sortable?:bool,missingLabel?:str}`,
  RichSvgDef:
    '{kind:"linearGradient",id:str,x1?:str,y1?:str,x2?:str,y2?:str,stops:[{offset:str,color:RV<str>,opacity?:RV<num>}]' +
    '}|{kind:"radialGradient",id:str,cx?:str,cy?:str,r?:str,stops:[{offset:str,color:RV<str>,opacity?:RV<num>}]' +
    '}|{kind:"marker",id:str,viewBox:str,refX:num,refY:num,markerWidth:num,markerHeight:num,orient?:"auto"|"auto-start-reverse"|num,pathD:str,fill?:RV<str>' +
    '}|{kind:"clipPath",id:str,shape:"rect"|"circle"|"polygon",attrs:Record<str,RV<str|num>>}',
  RichSvgElement: `{tag:${enumUnion(SVG_TAG_LIST)},id?:str,visibleWhen?:str,repeat?:RichRepeatSpec,attrs?:{${SVG_ATTR_LIST.join('|')}},textContent?:RV<str>,tooltip?:RV<str>,onClick?:StateAct[],children?:RichSvgElement[]}`,
  DiagramVertex: '{id:str,label:str,sublabel?:str,group?:str,tone?:RichTone,x?:num,y?:num}',
  DiagramEdge: `{id?:str,from:str,to:str,label?:str,style?:${enumUnion(RICH_ENUMS.edgeStyle)},directed?:bool}`,
  RichAxisXConfig: `{label?:str,type?:${enumUnion(RICH_ENUMS.xAxisType)},unit?:str,format?:str}`,
  RichAxisYConfig: '{label?:str,min?:RV<num>,max?:RV<num>,unit?:str,format?:str}',
  RichChartDatum: '{x?:str|num,y:num|null,label?:str,missingReason?:str,sourceId?:str,asOf?:str}',
  RichChartSeries: `{key:str,label:RV<str>,type?:${enumUnion(RICH_ENUMS.chartSeriesType)},yAxisId?:${enumUnion(RICH_ENUMS.yAxisId)},colorToken?:RichColorToken,unit?:str,sourceId?:str,asOf?:RV<str>,data:RV<(num|null|RichChartDatum)[]>}`,
  RichReferenceLine: `{axis:${enumUnion(RICH_ENUMS.refLineAxis)},value:RV<num|str>,label?:RV<str>,tone?:RichTone}`,
  RichOption: '{value:str|num,label:str,disabled?:bool}',
  RichTabItem: '{id:str,label:RV<str>,badge?:RV<str>,content:Node[]}',
} as const;

// ── 3. Canonical node & action specs (compile-time exhaustive vs shared/rich-schema.ts) ──

export type RichNodeCategory = 'layout' | 'display' | 'diagram' | 'chart' | 'control' | 'mediaDoc';

interface RichNodeSpec {
  readonly category: RichNodeCategory;
  readonly props: Readonly<Record<string, string>>;
}

const TEXT_DISPLAY_PROPS = {
  content: 'RV<str>',
  tone: 'RichTone?',
  align: `${enumUnion(RICH_ENUMS.textAlign)}?`,
  mono: 'bool?',
} as const;

const STAT_DISPLAY_PROPS = {
  label: 'RV<str>',
  value: 'RV<str|num|null>',
  unit: 'RV<str>?',
  delta: 'RV<str|num|null>?',
  deltaTone: `RV<${enumUnion(RICH_ENUMS.deltaTone)}>?`,
  missingLabel: 'str?',
  missingReason: 'RV<str>?',
  sourceId: 'str?',
  asOf: 'RV<str>?',
  fetchedAt: 'RV<str>?',
  children: 'Node[]?',
} as const;

const LIST_DISPLAY_PROPS = {
  items: 'RV<RichListItem[]>?',
  bindKey: 'str?',
  children: 'Node[]?',
} as const;

const OPTION_CONTROL_PROPS = {
  bind: 'str',
  label: 'RV<str>?',
  options: 'RV<RichOption[]>',
  onChange: 'StateAct[]?',
} as const;

export const RICH_NODE_SPECS = {
  // Layout
  stack: { category: 'layout', props: { direction: '"row"|"col"|{pc:"row"|"col",mobile:"row"|"col"}', children: 'Node[]' } },
  grid: { category: 'layout', props: { columns: 'num|"auto-fit"|{pc:num,mobile:num}', minColWidthPx: 'num?', children: 'Node[]' } },
  columns: { category: 'layout', props: { ratios: 'num[]?', keepRowOnMobile: 'bool?', children: 'Node[]' } },
  container: { category: 'layout', props: { variant: `${enumUnion(RICH_ENUMS.containerVariant)}?`, children: 'Node[]' } },
  card: {
    category: 'layout',
    props: {
      title: 'RV<str>?', subtitle: 'RV<str>?', variant: `${enumUnion(RICH_ENUMS.containerVariant)}?`,
      headerAction: 'Node?', footer: 'Node?', children: 'Node[]',
    },
  },
  divider: { category: 'layout', props: { orientation: '"horizontal"|"vertical"?', label: 'RV<str>?' } },
  spacer: { category: 'layout', props: { size: enumUnion(RICH_ENUMS.spacerSize) } },
  scroll_area: { category: 'layout', props: { axis: '"x"|"y"|"both"', maxHeightPx: 'num?', children: 'Node[]' } },
  carousel: { category: 'layout', props: { itemMinWidthPx: 'num?', showIndicators: 'bool?', children: 'Node[]' } },
  responsive_box: { category: 'layout', props: { pc: 'Partial<RichLayoutProps>?', mobile: 'Partial<RichLayoutProps>?', children: 'Node[]' } },

  // Display
  text: { category: 'display', props: TEXT_DISPLAY_PROPS },
  caption: { category: 'display', props: TEXT_DISPLAY_PROPS },
  note: { category: 'display', props: TEXT_DISPLAY_PROPS },
  quote: { category: 'display', props: TEXT_DISPLAY_PROPS },
  emphasis: { category: 'display', props: TEXT_DISPLAY_PROPS },
  heading: { category: 'display', props: { level: '1|2|3|4', content: 'RV<str>', tone: 'RichTone?' } },
  markdown: { category: 'display', props: { content: 'RV<str>(strict:no raw HTML/external img)' } },
  icon: { category: 'display', props: { name: 'str', size: `${enumUnion(RICH_ENUMS.iconSize)}?`, tone: 'RichTone?', decorative: 'bool?' } },
  badge: { category: 'display', props: { label: 'RV<str>', tone: 'RichTone?', dot: 'bool?' } },
  status: { category: 'display', props: { label: 'RV<str>', tone: 'RichTone?', dot: 'bool?' } },
  stat: { category: 'display', props: STAT_DISPLAY_PROPS },
  kpi_card: { category: 'display', props: STAT_DISPLAY_PROPS },
  progress: { category: 'display', props: { value: 'RV<num>', max: 'RV<num>?', label: 'RV<str>?', showPercent: 'bool?', tone: 'RichTone?' } },
  list: { category: 'display', props: LIST_DISPLAY_PROPS },
  checklist: { category: 'display', props: LIST_DISPLAY_PROPS },
  steps: { category: 'display', props: LIST_DISPLAY_PROPS },
  timeline: { category: 'display', props: LIST_DISPLAY_PROPS },
  data_table: {
    category: 'display',
    props: {
      columns: 'RichTableColumn[]', rows: 'RV<Record<str,prim|RichCellObject>[]>',
      sortable: 'bool?', searchable: 'bool?', pageSize: 'num?', compareBy: 'str?(one field with unique string or safe integer IDs)', selectedRowBind: 'str?', onRowSelect: 'StateAct[]?',
    },
  },
  source_attribution: { category: 'display', props: { sourceIds: 'str[]?', compact: 'bool?' } },

  // Diagram
  map: { category: 'diagram', props: {
    markers: 'RV<{label:str,lat:num,lng:num,category?:str}[]>(1..64)',
    title: 'RV<str>?', route: 'bool?(straight lines only)', selectedPointBind: 'str?(index)', onPointSelect: 'StateAct[]?',
  } },
  plot_3d: { category: 'diagram', props: {
    points: 'RV<{x:num,y:num,z:num,label?:str}[]>(1..128, |coordinate| <= 1e9)',
    segments: 'RV<{from:num,to:num}[]>?(0..256, distinct zero-based indices)',
    title: 'RV<str>?', selectedPointBind: 'str?(numeric index)', onPointSelect: 'StateAct[]?',
  } },
  mermaid: { category: 'diagram', props: { code: 'RV<str>(strict)', zoomable: 'bool?' } },
  svg_scene: {
    category: 'diagram',
    props: {
      viewBox: 'str("x y w h")', aspectRatio: 'str?', title: 'RV<str>?',
      interactiveRole: `${enumUnion(RICH_ENUMS.svgRole)}?`, zoomable: 'bool?',
      defs: 'RichSvgDef[]?', elements: 'RichSvgElement[]',
    },
  },
  node_edge_diagram: {
    category: 'diagram',
    props: {
      diagramLayout: enumUnion(RICH_ENUMS.diagramLayout), nodes: 'RV<DiagramVertex[]>', edges: 'RV<DiagramEdge[]>',
      selectedNodeBind: 'str?', onNodeSelect: 'StateAct[]?', zoomable: 'bool?',
    },
  },

  // Chart
  chart: {
    category: 'chart',
    props: {
      chartType: enumUnion(RICH_ENUMS.chartType), title: 'RV<str>?', summary: 'RV<str>?', heightPx: 'num?',
      legend: `${enumUnion(RICH_ENUMS.chartLegend)}?`, connectNulls: 'bool?',
      xAxis: 'RichAxisXConfig?', yAxis: 'RichAxisYConfig?', yAxisRight: 'RichAxisYConfig?',
      categories: 'RV<(str|num)[]>?', series: 'RichChartSeries[]', referenceLines: 'RichReferenceLine[]?',
      selectedPointBind: 'str?', onPointSelect: 'StateAct[]?',
    },
  },

  // Control
  button: {
    category: 'control',
    props: {
      label: 'RV<str>', variant: `${enumUnion(RICH_ENUMS.buttonVariant)}?`, icon: 'str?',
      disabledWhen: 'str?', onClick: '[Action,...Action[]]',
    },
  },
  clickable: { category: 'control', props: { selectedWhen: 'str?', onClick: '[StateAct,...StateAct[]]', children: 'Node[]' } },
  selectable_card: { category: 'control', props: { selectedWhen: 'str?', onClick: '[StateAct,...StateAct[]]', children: 'Node[]' } },
  text_input: { category: 'control', props: { bind: 'str', label: 'RV<str>?', placeholder: 'str?', maxLength: 'num?', onChange: 'StateAct[]?' } },
  textarea: { category: 'control', props: { bind: 'str', label: 'RV<str>?', placeholder: 'str?', maxLength: 'num?', onChange: 'StateAct[]?' } },
  number_input: { category: 'control', props: { bind: 'str', label: 'RV<str>?', min: 'RV<num>', max: 'RV<num>', step: 'RV<num>?', unit: 'str?', onChange: 'StateAct[]?' } },
  slider: { category: 'control', props: { bind: 'str', label: 'RV<str>?', min: 'RV<num>', max: 'RV<num>', step: 'RV<num>?', unit: 'str?', exactInput: 'bool?', onChange: 'StateAct[]?' } },
  checkbox: { category: 'control', props: { bind: 'str', label: 'RV<str>', onChange: 'StateAct[]?' } },
  toggle: { category: 'control', props: { bind: 'str', label: 'RV<str>', onChange: 'StateAct[]?' } },
  radio_group: { category: 'control', props: OPTION_CONTROL_PROPS },
  select: { category: 'control', props: OPTION_CONTROL_PROPS },
  segmented: { category: 'control', props: OPTION_CONTROL_PROPS },
  date_input: { category: 'control', props: { bind: 'str', label: 'RV<str>?', min: 'str?', max: 'str?', onChange: 'StateAct[]?' } },
  time_input: { category: 'control', props: { bind: 'str (declared HH:mm or empty string)', label: 'RV<str>?', onChange: 'StateAct[]?' } },
  tabs: { category: 'control', props: { bind: 'str?', items: 'RichTabItem[]' } },
  collapsible: { category: 'control', props: { title: 'RV<str>', bind: 'str?', defaultOpen: 'bool?', children: 'Node[]' } },
  popover: { category: 'control', props: { trigger: 'Node', content: 'RV<str>|Node[]' } },
  tooltip: { category: 'control', props: { trigger: 'Node', content: 'RV<str>|Node[]' } },
  form: { category: 'control', props: { onSubmit: '[Action,...Action[]]', children: 'Node[]' } },
  timer: { category: 'control', props: { durationSeconds: 'RV<num>(integer 1..86400, starts only by user action, local only)', label: 'RV<str>?', completedBind: 'str?(declared boolean; no external action)' } },
  flashcard: { category: 'control', props: { front: 'RV<str>(plain text)', back: 'RV<str>(plain text)', hint: 'RV<str>?' } },

  // Media & document
  editable_draft: {
    category: 'mediaDoc',
    props: {
      bind: 'str', label: 'RV<str>?', format: `${enumUnion(RICH_ENUMS.draftFormat)}?`,
      language: 'str?', saveAction: 'save_to_artifact?',
    },
  },
  code_block: { category: 'mediaDoc', props: { code: 'RV<str>', language: 'str?', copyable: 'bool?' } },
  diff_block: { category: 'mediaDoc', props: { oldText: 'RV<str>', newText: 'RV<str>', language: 'str?' } },
  math_block: { category: 'mediaDoc', props: { tex: 'RV<str>', displayMode: 'bool?' } },
  media_asset: {
    category: 'mediaDoc',
    props: {
      sourceKind: enumUnion(RICH_ENUMS.mediaSourceKind),
      artifactId: 'RV<str>?(exact chat artifact ID)', svgScene: 'svg_scene?', alt: 'RV<str>', caption: 'RV<str>?',
    },
  },
} as const satisfies Record<RichNode['type'], RichNodeSpec>;

interface RichActionSpec {
  readonly kind: 'state' | 'sideEffect';
  readonly fields: Readonly<Record<string, string>>;
}

export const RICH_ACTION_SPECS = {
  set_state: { kind: 'state', fields: { key: 'str', valueExpr: 'str' } },
  toggle_state: { kind: 'state', fields: { key: 'str' } },
  increment_state: { kind: 'state', fields: { key: 'str', deltaExpr: 'str?', min: 'num?', max: 'num?' } },
  reset_state: { kind: 'state', fields: { keys: 'str[]?' } },
  copy_text: { kind: 'sideEffect', fields: { textExpr: 'str' } },
  open_external_url: { kind: 'sideEffect', fields: { urlExpr: 'str(http/https,confirmed)' } },
  open_artifact: { kind: 'sideEffect', fields: { artifactIdExpr: 'str(chat artifact ID)' } },
  save_to_artifact: {
    kind: 'sideEffect',
    fields: { filenameExpr: 'str', format: enumUnion(RICH_ENUMS.saveFormat), contentExpr: 'str' },
  },
  submit_to_chat: { kind: 'sideEffect', fields: { textExpr: 'str(confirmed)', requireConfirm: 'bool?' } },
} as const satisfies Record<RichAction['type'], RichActionSpec>;

// ── 4. Derived node/action lists (shared with Global Rules and tests) ─────────

type RichNodeType = keyof typeof RICH_NODE_SPECS;
type RichActionType = keyof typeof RICH_ACTION_SPECS;

export const RICH_ALL_NODE_TYPES = Object.keys(RICH_NODE_SPECS) as [RichNodeType, ...RichNodeType[]];

const nodesForCategory = (cat: RichNodeCategory): RichNodeType[] =>
  (Object.entries(RICH_NODE_SPECS) as Array<[RichNodeType, RichNodeSpec]>)
    .filter(([, spec]) => spec.category === cat)
    .map(([type]) => type);

export const RICH_NODE_TYPES_BY_CATEGORY = {
  layout: nodesForCategory('layout'),
  display: nodesForCategory('display'),
  diagram: nodesForCategory('diagram'),
  chart: nodesForCategory('chart'),
  control: nodesForCategory('control'),
  mediaDoc: nodesForCategory('mediaDoc'),
} as const;

export const RICH_STATE_ACTION_TYPES = (Object.entries(RICH_ACTION_SPECS) as Array<[RichActionType, RichActionSpec]>)
  .filter(([, spec]) => spec.kind === 'state')
  .map(([type]) => type) as [string, ...string[]];

export const RICH_SIDE_EFFECT_ACTION_TYPES = (Object.entries(RICH_ACTION_SPECS) as Array<[RichActionType, RichActionSpec]>)
  .filter(([, spec]) => spec.kind === 'sideEffect')
  .map(([type]) => type) as [string, ...string[]];

export const RICH_ALL_ACTION_TYPES = Object.keys(RICH_ACTION_SPECS) as [RichActionType, ...RichActionType[]];

// ── 5. Derived RICH_CAPABILITIES_CONTRACT (zero hand-written duplication) ─────

const derivedNodeContracts = Object.fromEntries(
  Object.entries(RICH_NODE_SPECS).map(([type, spec]) => [type, spec.props])
) as unknown as Record<RichNodeType, Readonly<Record<string, string>>>;

const derivedActionContracts = Object.fromEntries(
  Object.entries(RICH_ACTION_SPECS).map(([type, spec]) => [type, spec.fields])
) as unknown as Record<RichActionType, Readonly<Record<string, string>>>;

export const RICH_CAPABILITIES_CONTRACT = {
  topLevel: {
    schemaVersion: 'literal 1 (required)',
    title: 'RV<str> (optional)',
    sources: 'RichSourceEntry[] (optional)',
    state: 'Record<str, RichStateValue> (optional initial client state)',
    computed: 'Record<str, str> (optional derived expression map)',
    referencedArtifactIds: 'str[] (optional)',
    root: 'Node (required root node)',
  },
  richValue: RICH_NESTED_TYPES.RichValue,
  nodeBase: {
    id: 'str (required, unique in document)',
    type: 'str (required, one of nodeTypes)',
    visibleWhen: 'str expression (optional)',
    repeat: `${RICH_NESTED_TYPES.RichRepeatSpec} (optional)`,
    layout: `${RICH_NESTED_TYPES.RichLayoutProps} (optional)`,
    ariaLabel: 'RV<str> (optional)',
  },
  expressionContract: {
    contextVariables: ['$state', '$computed', '$item', '$index', '$theme', '$<repeat.as>'],
    operators: ['+', '-', '*', '/', '%', '===', '!==', '<', '<=', '>', '>=', '&&', '||', '!', '?:', '??'],
    memberAccess: 'dot and bracket lookup on plain objects/arrays only (prototype properties forbidden)',
    bind: 'state key string (must exist in document.state)',
    clockOffset: 'clockOffset(HH:mm, integer minutes −10080..10080) → HH:mm with a (+1d)/(-1d) day offset when needed; invalid input returns null. No date, timezone, or clock access.',
    histogram: 'histogram(values,bins) or histogram(values,bins,min,max) accepts up to 200 finite numbers or nulls and 2–20 bins. Returns {status,rows,included,missing,outside}; each bin is [low,high), with the last upper edge included. Invalid input returns null. No data access.',
    allocateWhole: 'allocateWhole(total,weights) returns integer allocations in input order with sum equal to total, or null for invalid input. Non-negative safe integers only, 1–20 weights, at least one positive. Largest remainder; ties use input order. Calculation only.',
  },
  nestedTypes: RICH_NESTED_TYPES,
  nodeContracts: derivedNodeContracts,
  actionContracts: derivedActionContracts,
} as const;

// ── 6. Derived compact contract formatters (SSOT for Global Rules) ───────────

export function formatPropsCompact(props: Readonly<Record<string, string>>): string {
  return Object.entries(props)
    .map(([k, v]) => {
      const compactVal = v
        .replaceAll('RichTone', 'Tone')
        .replaceAll('RichColorToken', 'Color')
        .replaceAll('RichCellObject', 'Cell')
        .replaceAll('RichListItem', 'ListItem')
        .replaceAll('RichTableColumn', 'Col')
        .replaceAll('RichSvgDef', 'SvgDef')
        .replaceAll('RichSvgElement', 'SvgEl')
        .replaceAll('DiagramVertex', 'Vertex')
        .replaceAll('DiagramEdge', 'Edge')
        .replaceAll('RichAxisXConfig', 'AxisX')
        .replaceAll('RichAxisYConfig', 'AxisY')
        .replaceAll('RichChartDatum', 'Datum')
        .replaceAll('RichChartSeries', 'Series')
        .replaceAll('RichReferenceLine', 'RefLine')
        .replaceAll('RichOption', 'Opt')
        .replaceAll('RichTabItem', 'Tab')
        .replaceAll('RichLayoutProps', 'LayoutProps')
        .replaceAll('RichRepeatSpec', 'RepeatSpec');
      return compactVal.endsWith('?') ? `${k}?:${compactVal.slice(0, -1)}` : `${k}:${compactVal}`;
    })
    .join(', ');
}

export function formatCategoryCompact(category: RichNodeCategory): string {
  // Group identical-signature sibling node types (e.g. text|caption|note|quote|emphasis) compactly
  const grouped = new Map<string, string[]>();
  for (const type of RICH_NODE_TYPES_BY_CATEGORY[category]) {
    const sig = formatPropsCompact(RICH_NODE_SPECS[type].props);
    const list = grouped.get(sig);
    if (list) list.push(type);
    else grouped.set(sig, [type]);
  }
  return [...grouped.entries()].map(([sig, types]) => `${types.join('|')}(${sig})`).join('\n- ');
}

export function formatActionsCompact(kind: 'state' | 'sideEffect'): string {
  return (Object.entries(RICH_ACTION_SPECS) as Array<[RichActionType, RichActionSpec]>)
    .filter(([, spec]) => spec.kind === kind)
    .map(([type, spec]) => `${type}{${formatPropsCompact(spec.fields)}}`)
    .join('; ');
}

export function formatLimitsFromRichLimits(): string {
  const mb = (bytes: number) => `${Math.round(bytes / (1024 * 1024))}MB`;
  return [
    `json<=${mb(RICH_LIMITS.maxJsonBytes)}`,
    `state<=${mb(RICH_LIMITS.maxStateBytes)}`,
    `staticNodes<=${RICH_LIMITS.maxStaticNodes}`,
    `expandedNodes<=${RICH_LIMITS.maxExpandedNodes}`,
    `depth<=${RICH_LIMITS.maxTreeDepth}`,
    `repeatDepth<=${RICH_LIMITS.maxRepeatNestingDepth}`,
    `arrayPoints<=${RICH_LIMITS.maxArrayPoints}`,
    `staticSvg<=${RICH_LIMITS.maxStaticSvgElements}`,
    `expandedSvg<=${RICH_LIMITS.maxExpandedSvgElements}`,
    `exprLen<=${RICH_LIMITS.maxExprLength}`,
    `astSteps<=${RICH_LIMITS.maxAstSteps}`,
  ].join(', ');
}

export const COMPACT_TYPE_ALIASES: Readonly<Record<string, string>> = {
  RichTone: 'Tone',
  RichColorToken: 'Color',
  RichSourceEntry: 'Source',
  RichLayoutProps: 'LayoutProps',
  RichRepeatSpec: 'RepeatSpec',
  RichCellObject: 'Cell',
  RichListItem: 'ListItem',
  RichTableColumn: 'Col',
  RichSvgDef: 'SvgDef',
  RichSvgElement: 'SvgEl',
  DiagramVertex: 'Vertex',
  DiagramEdge: 'Edge',
  RichAxisXConfig: 'AxisX',
  RichAxisYConfig: 'AxisY',
  RichChartDatum: 'Datum',
  RichChartSeries: 'Series',
  RichReferenceLine: 'RefLine',
  RichOption: 'Opt',
  RichTabItem: 'Tab',
};

export function formatCompactNestedTypes(): string[] {
  return Object.entries(COMPACT_TYPE_ALIASES).map(([full, short]) => {
    const def = RICH_NESTED_TYPES[full as keyof typeof RICH_NESTED_TYPES]
      .replaceAll('RichTone', 'Tone')
      .replaceAll('RichColorToken', 'Color')
      .replaceAll('RichChartDatum', 'Datum')
      .replaceAll('RichRepeatSpec', 'RepeatSpec')
      .replaceAll('RichSvgElement', 'SvgEl');
    return `- \`${short}\` = \`${def}\``;
  });
}

export { RICH_PERMITTED_FUNCTIONS };
