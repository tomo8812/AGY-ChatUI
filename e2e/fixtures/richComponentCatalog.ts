import type { RichDocumentV1, RichNode, RichAction } from '../../shared/rich-schema';

const text=(id:string,content:string):RichNode=>({id,type:'text',content});
const options=[{value:'a',label:'First'},{value:'b',label:'Second'}];
const button=(id:string,label:string,action:RichAction):Extract<RichNode,{type:'button'}>=>({id,type:'button',label,onClick:[action]});
export const richCatalogChildren:RichNode[]=[
  {id:'grid',type:'grid',columns:{pc:3,mobile:1},children:[text('grid-text','Grid item')]},
  {id:'columns',type:'columns',children:[text('columns-text','Columns item')]},
  {id:'container',type:'container',children:[text('container-text','Container item')]},
  {id:'card',type:'card',title:'Card title',footer:text('footer','Card footer'),children:[text('card-text','Card item')]},
  {id:'divider',type:'divider',label:'Divider'},
  {id:'spacer',type:'spacer',size:'sm'},
  {id:'scroll',type:'scroll_area',axis:'y',children:[text('scroll-text','Scroll item')]},
  {id:'carousel',type:'carousel',itemMinWidthPx:720,showIndicators:true,children:[text('carousel-first','Carousel first'),text('carousel-second','Carousel second')]},
  {id:'responsive',type:'responsive_box',pc:{padding:'lg',align:'end',maxWidthPx:480},mobile:{padding:'sm',align:'center',gap:'xs'},children:[text('responsive-text','Responsive item')]},
  ...(['caption','note','quote','emphasis'] as const).map(type=>({id:type,type,content:'Content '+type})),
  {id:'heading',type:'heading',level:3,content:'Section heading'},
  {id:'markdown',type:'markdown',content:'**Formatted Markdown**'},
  {id:'icon',type:'icon',name:'check',ariaLabel:'Done icon'},
  ...(['badge','status'] as const).map(type=>({id:type,type,label:'Label '+type,dot:true})),
  {id:'stat',type:'stat',label:'Stat',value:4},
  {id:'kpi',type:'kpi_card',label:'KPI',value:{expr:'$state.number'}},
  {id:'progress',type:'progress',label:'Capacity',value:{expr:'$state.number'},max:10,showPercent:true},
  ...(['list','checklist','steps','timeline'] as const).map(type=>({id:type,type,items:[{title:'Entry '+type,checked:false}]})),
  {id:'table',type:'data_table',columns:[{key:'name',label:'Name'},{key:'date',label:'Date',format:'date'},{key:'status',label:'Status',format:'badge'}],rows:[{name:{value:'Row item',tone:'info'},date:'2026-11-04',status:{value:'Ready',tone:'success'}}]},
  {id:'sources',type:'source_attribution',sourceIds:['source'],compact:true},
  {id:'mermaid',type:'mermaid',zoomable:true,code:'flowchart LR\nA[Start] --> B[End]'},
  {id:'svg',type:'svg_scene',zoomable:true,viewBox:'0 0 100 100',title:'Coverage',
    elements:[{id:'ring',tag:'circle',attrs:{cx:50,cy:50,r:{expr:'$state.number * 2'},fill:'#abc123'}}]},
  {id:'network',type:'node_edge_diagram',zoomable:true,diagramLayout:'dag_lr',nodes:[{id:'a',label:'Origin'},{id:'b',label:'Destination'}],
    edges:[{from:'a',to:'b',directed:true}],selectedNodeBind:'node'},
  {id:'chart',type:'chart',chartType:'bar',title:'Magnitude',categories:['Now'],xAxis:{unit:'week'},yAxis:{unit:'kg',format:'.1f'},referenceLines:[{axis:'y',value:1,label:'Target',tone:'warning'}],
    series:[{key:'series',label:'Readings',data:{expr:'[$state.number]'}}]},
  {id:'clickable',type:'clickable',onClick:[{type:'increment_state',key:'number'}],children:[text('increase','Increase')]},
  {id:'selectable',type:'selectable_card',selectedWhen:'$state.checked',onClick:[{type:'toggle_state',key:'checked'}],children:[text('select-card','Select card')]},
  {id:'text-input',type:'text_input',bind:'entry',label:'Short text'},
  {id:'textarea',type:'textarea',bind:'memo',label:'Long text'},
  {id:'number',type:'number_input',bind:'number',label:'Quantity',min:0,max:10},
  {id:'slider',type:'slider',bind:'number',label:'Level',min:0,max:10},
  {id:'check',type:'checkbox',bind:'checked',label:'Check entry'},
  {id:'toggle',type:'toggle',bind:'checked',label:'Toggle entry'},
  {id:'radio',type:'radio_group',bind:'choice',label:'Radio choice',options},
  {id:'select',type:'select',bind:'choice',label:'Pick choice',options},
  {id:'segmented',type:'segmented',bind:'choice',label:'Segment choice',options},
  {id:'date',type:'date_input',bind:'date',label:'Review date'},
  {id:'tabs',type:'tabs',items:[{id:'tab1',label:'Tab one',content:[text('tab-one','First tab body')]},
    {id:'tab2',label:'Tab two',content:[text('tab-two','Second tab body')]}]},
  {id:'collapsible',type:'collapsible',title:'Open details',children:[text('details','Detail body')]},
  {id:'popover',type:'popover',trigger:text('popover-trigger','Open popover'),content:'Popover body'},
  {id:'tooltip',type:'tooltip',trigger:text('tooltip-trigger','Open help'),content:'Help body'},
  {id:'form',type:'form',children:[text('form-label','Apply quantity')],onSubmit:[{type:'set_state',key:'number',valueExpr:'9'}]},
  {id:'draft',type:'editable_draft',bind:'draft',label:'Draft text',format:'markdown',
    saveAction:{type:'save_to_artifact',filenameExpr:'"draft.md"',format:'md',contentExpr:'$state.draft'}},
  {id:'code',type:'code_block',code:'const value = 2;',language:'js',copyable:false},
  {id:'diff',type:'diff_block',oldText:'old value',newText:'new value',language:'text'},
  {id:'math',type:'math_block',tex:'x^2+1'},
  {id:'media',type:'media_asset',sourceKind:'inline_svg',alt:'Media sample',
    svgScene:{id:'media-scene',type:'svg_scene',viewBox:'0 0 10 10',elements:[{tag:'rect',attrs:{width:10,height:10,fill:'#abc123'}}]}},
  {...button('copy-action','Copy result',{type:'copy_text',textExpr:'$state.entry'}),icon:'copy'},
  button('url-action','Open source link',{type:'open_external_url',urlExpr:'"https://example.test/source"'}),
  button('artifact-action','Open artifact',{type:'open_artifact',artifactIdExpr:'"fixture-artifact"'}),
  button('send-action','Send result',{type:'submit_to_chat',textExpr:'$state.memo'}),
  button('reset-action','Reset result',{type:'reset_state'}),
];

export const richCatalogDocument:RichDocumentV1={schemaVersion:1,title:'Review checklist',sources:[{id:'source',name:'Measurements'}],
  state:{number:2,entry:'Initial',memo:'Original memo',checked:false,choice:'a',date:'2026-11-04',draft:'Draft',node:''},
  root:{id:'root',type:'stack',direction:'col',children:richCatalogChildren}};

// Convert the same test inventory into the assistant's documented V1 syntax,
// so the component fixture can also traverse the real Markdown/SQLite entry.
function fixtureAttributes(record: Record<string, unknown>): string {
  return Object.entries(record).filter(([, value]) => value !== undefined)
    .map(([key, value]) => ' ' + key + '={' + JSON.stringify(value) + '}').join('');
}
function block(node: RichNode): string {
  const { type, children, headerAction, footer, trigger, items, svgScene, ...props } = node as unknown as Record<string, unknown>;
  const parts = Array.isArray(children) ? children.map(child => block(child as RichNode)) : [];
  if (svgScene) parts.push(block(svgScene as RichNode));
  for (const [name, child] of [['headerAction', headerAction], ['footer', footer], ['trigger', trigger]] as const) {
    if (child) parts.push('<ui:slot name="' + name + '">' + block(child as RichNode) + '</ui:slot>');
  }
  if (type === 'tabs' && Array.isArray(items)) {
    for (const {content, ...tab} of items as Array<{content: RichNode[]; id: string; label: string}>) {
      parts.push('<ui:tab' + fixtureAttributes(tab) + '>' + content.map(block).join('\n') + '</ui:tab>');
    }
  } else if (items !== undefined) props.items = items;
  const open = '<ui:' + String(type) + fixtureAttributes(props);
  return parts.length ? open + '>\n' + parts.join('\n') + '\n</ui:' + String(type) + '>' : open + ' />';
}
export const richCatalogMarkdown = '<ui' + fixtureAttributes({
  title: richCatalogDocument.title,
  sources: richCatalogDocument.sources,
  state: richCatalogDocument.state,
}) + '>\n' + block(richCatalogDocument.root) + '\n</ui>';
