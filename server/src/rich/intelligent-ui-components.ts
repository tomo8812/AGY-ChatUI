import { props as COMPONENT_PROPS } from '../../../shared/component-props.js';

// The tag/attribute allowlist is shared with the answer parser. This table
// describes authoring semantics not expressible by an ordered list of slots:
// what belongs in each slot, defaults, units, and when a widget is useful.
// Do not expose renderer-only props or compatibility no-ops as capabilities.
type GuideEntry = readonly [purpose: string, fields: string];
type ComponentName = keyof typeof COMPONENT_PROPS;

// Shared notation, repeated in both the actual MCP declaration and read-back.
export const COMPONENT_FIELD_LEGEND =
  '! required; (body)=body allowed; ref=state reference; parentheses default or notes. ' +
  'U=num 4px ticks or CSS length; A=start|center|end; J=A|between|around|evenly; ' +
  'WRAP=bool|nowrap|wrap|wrap-reverse; W=normal|medium|semibold|bold; SZ=xs|sm|md|lg|xl; ' +
  'PAINT=fill/stroke:color;strokeWidth:num;opacity:0..1; D=disabled:bool(false). ' +
  'Options=JSON str[] or [{value:str,label:str}] (unique value; description/disabled only where specified). ' +
  'Rules=JSON in Form only: required/email/url/numeric:bool, min/max:num, minLength/maxLength:int>=0, pattern:short limited regex mainly literal chars/classes.';

export const COMPONENT_GUIDE = {
  Badge: ['短い状態・分類（本文の代わりにしない）', "text!:str(body);color:secondary|success|warning|danger|info|discovery or CSS(secondary,neutral alias secondary);icon:Lucide;size:sm|md|lg(sm);variant:soft|solid|outline(soft);pill:bool(true);weight:W(medium);padding:U(1-4 sides);maxWidth:num px|px/pt/rem/%(ellipsis if narrow)"],
  Blockquote: ['引用。出典名を別に付けるなら Quote', "children!:quote or body nodes"],
  Bold: ['文中の太字。通常の文章では Markdown 強調を優先', "children!:short str/inline nodes"],
  Box: ['寸法や背景が必要なコンテナ。見た目を付けない整列なら Row/Col', "children:nodes;direction:col|row(col);gap/padding:U(gap 1-2,padding 1-4);background:color;radius:none|SZ|full or length;border:bool/CSS border;width/height:length|auto;flex:num>=0;align:A|stretch|baseline;justify:J;wrap:WRAP;options:{minWidth,maxWidth,minHeight,maxHeight:length,aspectRatio:num>0|positive decimal str|\"n/d\"(n,d>0),clip,scrollable:bool}(optional keys)"],
  Button: ['明示的な操作。表示切替は SegmentedControl、単なる状態は Badge', "label!:str(body);action:action expr(omit=send label to chat on click);variant:solid|outline|soft|ghost(solid);color:primary|secondary|success|warning|danger|info|discovery(primary);size:SZ(lg);icon:Lucide;disabled/loading/block:bool(false,loading disables);pill:bool(true)"],
  Caption: ['補助情報・単位・出典。主要結論は入れない', "text!:str(body);color:color(secondary);weight:W"],
  Card: ['一つの比較候補や独立した操作群。各段落を囲わない', "children!:nodes;variant:soft(no border)|outline(border,default normal border,aliases render outline,omit aliases);gap/padding:num 4px ticks or px/rem/%(gap 1-2,padding 1-4,padding soft12px,normal16px);options:{size:sm|md|lg|full,width,height:num px|px/rem/%|auto,background:color,shadow:bool,theme:light|dark,justify:J,disableAutoSpacing:bool}(optional keys)"],
  Carousel: ['視覚資料や複数の暗記カードを順に見る。比較軸が揃うなら Table', "children!:CarouselItem[] or Flashcard[] exclusively;itemWidth:ordinary item px(240,80..640);gap:U(ordinary3=12px,CarouselItem8px,omitted in flashcard deck)"],
  CarouselItem: ['Carousel の画像・カード1件; 幅は自然に収める', "children!:content;width:length;snapAlign:A(start);variant:none|surface(none)"],
  Celebration: ['同じUI内での達成時だけ。見出しなどの装飾に使わない', "when!:bool(effect only false->true)"],
  Chart: ['数値比較・傾向・構成比・関係。値が少ないなら本文や Table', "type!:bar|line|area|pie|donut|scatter;data!:objects with same keys(real numbers,no invented missing cells);x:category key(numeric for scatter);series:str[] numeric keys(omit=first row numeric keys,pie/donut use first);format:number|percent(number,pie/donut only);stacked:bool(false,bar/area only);height:px(120..680,normal246/pie270);orientation:vertical|horizontal(vertical,bar only)"],
  Checkbox: ['独立したYes/No項目、複数可のチェックリスト', "checked!:ref(bool);label!:str;lineThrough:bool(false,checked strikethrough);rules:Rules(usually required);D"],
  Circle: ['SVGの円', "cx!/cy!/r!:SVG num;PAINT"],
  Code: ['短いコード。Text内部のみインライン、単体ではコードブロック', "code!:code str(body);language:identifier"],
  CodeBlock: ['複数行のコード。普通の本文なら Markdown フェンスでも可', "code!:code str(body);language:identifier;showLineNumbers/wrap:bool(false);copyable:bool(true);title:unused compatibility(omit)"],
  Col: ['部品を縦に並べる。状態を同じルートへまとめられる', "children!:nodes;gap:U(omit=auto,0=none);align:A|stretch;justify:J;width/height:length;border:bool(false)"],
  DatePicker: ['実在する日付を1つ選ぶ。期間・時刻指定ではない', "value!:ref(str)(YYYY-MM-DD,unselected=\"\");label:str;min/max:YYYY-MM-DD;rules:Rules(usually required);clearable:bool(false);D"],
  Divider: ['関連性が切り替わる場所の区切り。各段落には入れない', "thickness:thin|thick(thin=1px/thick=3px);color:default|subtle|strong|info|success|warning|danger|discovery or CSS color;size/spacing:length;flush:bool(false)"],
  Ellipse: ['SVGの楕円', "cx!/cy!/rx!/ry!:SVG num;PAINT"],
  Flashcard: ['短い問題と答えをタップで反転。説明本文には不要', "front!/back!:str per side or named slot;hint:short front hint"],
  Flow: ['比率つきのタイルを詰めて並べる', "children!:FlowItem[];gap:length(num px,16px)"],
  FlowItem: ['Flowのタイル1件', "children!:nodes;aspectWidth/aspectHeight:num>0(1:1);span:int>0(1);border:bool(false)"],
  Form: ['入力をまとめて検証。送信は明示的な Button と本文組立が必要', "children!:fields+submit operation;direction:col|row(col);gap:length(num px,omit=auto)"],
  G: ['SVGの図形群を変形する。通常のレイアウト用ではない', "children!:SVG shapes;transform:SVG transform str(e.g. translate(10 5));opacity:0..1"],
  Grid: ['同じ重要度の部品を並列に提示。均等でなければ Col、表なら Table', "children!:nodes;columns:int(1..12,3);minChildWidth:num px>0(reduce columns when narrow);gap:U(default vertical16px/horizontal12px)"],
  GridItem: ['Grid内で部品が複数の行・列にまたがる場合', "children!:nodes;colSpan/rowSpan:int>0(omit=auto)"],
  HtmlView: ['安全なローカルの静的プレビュー。アプリや実行環境ではない', "html!:HTML fragment(body,no script/external resource/iframe/form submission);height:num px>0(clamp1600,omit=content fit);title:str(HTML)"],
  Icon: ['意味を補足する小さい記号。操作は IconButton、意味は文字でも表示', "name!:Lucide name(e.g.check,clock,info);size:SZ(omit=inherits text,arbitrary px unsupported);color:semantic/CSS color"],
  IconButton: ['意味が明瞭なアイコン操作。分かりにくいならラベル付き Button', "icon!:Lucide;action:action expr(omit=no-op);label:accessible verb recommended;variant:outline|ghost|solid(ghost);size:sm|md|lg;D"],
  Image: ['既にこの会話で利用可の画像を表示。外部サイトの画像取得ではない', "src!:host-issued image URL /api/files/.../content in current chat(no invented ID);alt!:alt str;aspectRatio:0.2..5(1.5);radius:sm|md|lg|xl|full or num px;fit:cover|contain(cover)"],
  Input: ['短い文字や数値を受け取る。段落は TextArea', "value!:ref(number type numeric,others str);label/placeholder:str;type:text|number|email|url|password|search(text,blank number=null);rules:Rules;D"],
  Italic: ['文中の斜体。普通の本文なら Markdown 斜体', "children!:str/inline nodes"],
  Label: ['短い分類・項目ラベル。見出しは Title', "text!:str(body);size:sm|md|lg(sm);color:color(secondary);weight:W(medium)"],
  Line: ['SVGの線分', "x1!/y1!/x2!/y2!:SVG num;stroke:color;strokeWidth:num;opacity:0..1"],
  Link: ['確認付きで実在するウェブページを開く。会話内ダウンロード用には通常のAGYファイルリンク', "text!:link text(body);url!:absolute HTTP(S) URL"],
  List: ['項目または時系列。単なる箇条書きは Markdown で十分', "items!:ListItem children or JSON str[];marker:bullet|number|none(bullet);timeline:bool(false,true connects dots);connector:solid|none(default from timeline,explicit wins);gap:length(num px,normal0/connected16)"],
  ListItem: ['Listの1項目。時系列では marker に時刻・日付を入れられる', "title!:short str(body if no child tags);description:short note;marker:bullet|number|none or short symbol/time;children:extra nodes(title attr required then)"],
  Map: ['実在する場所の位置関係。地名からの検索や推測座標には使わない', "markers!:MapMarker children;route:bool(false,true with >=2 visible markers after streaming searches roads in input order,sends coords only,walk default/bike/car,no transit);selected:ref(str) selected label;height:target px(200..720,400,shrinks on narrow)"],
  MapMarker: ['Mapの1地点。住所名だけ・仮の座標は不可', "label!:place;lat!:-90..90;lng!:-180..180;category:group;icon:one emoji(default number);openNow:bool|null(unknown);timeZone:IANA name;openingHours:weekly [[mon..sun,\"HH:mm\",\"HH:mm\"],...](actual data only,missing day closed when given)"],
  Markdown: ['他の部品の中で見出し・箇条書き・段落をまとめる。トップレベルなら普通の Markdown', "text!:Markdown str(body,nested UI tags not active)"],
  Math: ['LaTeX式。文中の式と独立した式を区別', "tex!:LaTeX only(body,no $ or $$);inline:bool(false,true explicitly for inline)"],
  Path: ['SVGの任意の輪郭', "d!:SVG path command str;PAINT"],
  Polygon: ['SVGの閉じた多角形', "points!:coord pairs str(e.g.\"0,0 10,0 5,10\");PAINT"],
  Polyline: ['SVGの折れ線。グラフの数値なら Chart', "points!:coord pair str;PAINT"],
  Popover: ['補助情報をクリックで開く。必須の本文を隠さない', "trigger!/content!:str each or named slots(single node each,wrap multiple in Col);side:top|right|bottom|left(bottom);align:A(center);open:initial bool(false)"],
  PopoverContent: ['Popoverのcontentスロット用の任意ラッパー', "children!:str/nodes"],
  PopoverTrigger: ['Popoverのtriggerスロット用の任意ラッパー', "children!:short str/non-interactive node e.g.Icon(no nested Button)"],
  Pressable: ['一枚のタイル全体が一つの操作。複数操作を内包しない', "children!:nodes;action:action expr(omit=no-op);selected:bool;padding:U;background:color;radius:token/length;border:bool/CSS border;D"],
  Quote: ['出典つきの引用文', "text!:quote(body);cite:source"],
  Radio: ['個別配置した1つの排他的選択肢。通常は RadioGroup', "value!:ref(str)(shared by siblings);option!:selected str value;label:str(default option);D"],
  RadioGroup: ['候補を見渡しながら1つ選ぶ。長いリストなら Select', "value!:ref(str);options!:Options(description/disabled supported);label:str;variant:list|pills|cards(no promised appearance,list/cards default col,pills/omit row);rules:Rules(usually required);direction:col|row;D"],
  Rect: ['SVGの長方形', "x!/y!/width!/height!:SVG num;rx:corner num;PAINT"],
  Row: ['短い部品を横並び。狭い画面では wrap または Col', "children!:nodes;gap:U(omit=auto,0=none);align:A|stretch|baseline;justify:J;wrap:WRAP;width/height:length;border:bool(false)"],
  SearchImage: ['この会話の画像をファイル名で絞る。ウェブ画像検索・画像生成ではない', "query!:filename terms(space-separated AND);aspectRatio:0.2..5(1.5);radius:sm|md|lg|xl|full or num px;fit:cover|contain(cover)"],
  SegmentedControl: ['2〜4個の短い表示切替。選択だけでは他の部品は変わらないので共通状態を参照させる', "value!:ref(str);options!:Options(str or value/label,no disabled/other option attrs);block:bool(false);D"],
  Select: ['一つの選択をコンパクトに。比較しながら選ぶなら RadioGroup', "value!:ref(str)(unselected=\"\");options!:Options(disabled OK);label/placeholder:str(default placeholder Select...);rules:Rules(usually required);D"],
  Slider: ['連続的な数値調整。厳密な任意値を入力するなら Input', "value!:ref(num);min!/max!:num(max>min);step:num>0(1);label/unit:str;marks:[{value:num,label:str}](unique in range);D"],
  Spacer: ['空いた主軸の余りを広げる。固定余白は親のgapを優先', "minSize:minimum main-axis length"],
  Strikethrough: ['廃止した値や訂正の表示', "children!:short str/inline nodes"],
  Svg: ['図形を組み合わせたローカル図解。SVGファイル・HTMLやスクリプトの埋め込みではない', "children!:G/Circle/Ellipse/Rect/Line/Path/Polyline/Polygon/SvgText;viewBox!:\"x y width height\"(w,h>0);label:diagram text(absent=decorative);width/height:length(width default100%);preserveAspectRatio:SVG ratio spec"],
  SvgText: ['SVG内部の図形ラベル。本文には Text', "text!:str(body);x!/y!:SVG num;size:num(12);fill:color(currentColor);anchor:start|middle|end(start);weight:normal|medium|semibold(normal)"],
  Table: ['共通の軸で値を対比。文章全体は入れない', "columns!:[heading str];rows!:[[cell values]](same order/count);columnAlignment:[\"auto\"|\"right\",...](numeric auto right);sections:structural form only, TableSection[] or TableRow[] exclusively and omit columns/rows;columnSizing:auto|equal(auto);dividers:bool(true)"],
  TableCell: ['TableRowのセル1件。列の意味が一致するようにする', "children!:str/node;header:bool(false,true heading);align/valign:A(valign start);colSpan/rowSpan:int>0(omit1);scope:col|row|colgroup|rowgroup(header col)"],
  TableRow: ['TableSection内または Table 直下の行1件', "children!:TableCell[]"],
  TableSection: ['Tableのヘッダー/本文/フッター', "children!:TableRow[];type:head|body|foot(body)"],
  Text: ['部品内の本文・動的な数値。トップレベルは通常のMarkdown', "text!:str/body mixed with child nodes or expr;size:SZ(md);color:color(prose);weight:W(normal);italic/lineThrough/tabularNums/underline:bool(false);maxLines:num>0(ellipsis by row count);textAlign:A"],
  TextArea: ['複数行の自由入力。単なるコピペ用の下書きなら WritingBlock', "value!:ref(str);label/placeholder:str;rows:int 2..20(3);rules:Rules;D"],
  Timer: ['明示された所要時間のローカルカウントダウン。自動開始・通知や予約はしない', "seconds!:ref(num>=0)(floor);label:str"],
  Title: ['部品内の見出し・大きく見せる主要数値。普通の見出しは Markdown', "text!:str(body);size:sm|md|lg|xl|2xl|3xl(md);color:color(prose);weight:W(semibold)"],
  Underline: ['文中の下線。リンクの偽装に使わない', "children!:short str/inline nodes"],
  WritingBlock: ['下書きを読んでコピー、あるいは端末内で編集。永続ファイル/送信ではない', "value!:draft str(body);title:short heading;editable:bool(false);copyable:bool(true)"],
  YouTube: ['既知の動画を、ユーザーが接続を選んで再生する。検索や自動接続ではない', "video!:11-character ID or YouTube watch/share/embed/shorts URL;title:str(YouTube)"],
} satisfies Record<ComponentName, GuideEntry>;

// All these shipped examples are parsed by the same production entry as
// ordinary answers. The authorization URL is deliberately schematic; models
// must replace it with the host-issued URL before displaying a real image.
export const COMPONENT_EXAMPLES = [
  ['文中（状態・数式）', '完了 <badge color="success">確認済み</badge>。保存は <math inline="true">x^2</math> 件。'],
  ['比較カード', '<grid columns="2" minChildWidth="180" gap="12px"><card variant="soft" padding="16px" gap="8px"><title>方式A</title><text>短い比較ポイント</text></card><card variant="outline"><title>方式B</title><text>同じ評価軸</text></card></grid>'],
  ['日時と出来事', '<list timeline gap="12px"><list-item marker="09:00" title="受付" description="入口で集合" /><list-item marker="10:00">開始</list-item></list>'],
  ['行列データ', '<table columns=\'["品名","個数"]\' rows=\'[["封筒",3],["ノート",7]]\' />'],
  ['列をまたぐセル', '<table><table-section type="body"><table-row><table-cell colSpan="2">2列共通</table-cell></table-row><table-row><table-cell>封筒</table-cell><table-cell align="end">3</table-cell></table-row></table-section></table>'],
  ['系列を指定する横棒（例示データ）', '<chart type="bar" orientation="horizontal" x="品名" series=\'["個数"]\' data=\'[{"品名":"封筒","個数":3},{"品名":"ノート","個数":7}]\' />'],
  ['数値の調整と即時計算', '<col><define name="$count" value="2" /><slider :value="$count" min="1" max="5" label="冊数" unit="冊" /><text :text="$count * 120 + &quot;円&quot;" /></col>'],
  ['選択肢と表示切替', '<col><define name="$view" value="&quot;A&quot;" /><segmented-control :value="$view" options=\'["A","B"]\' /><text :text="$view == &quot;A&quot; ? &quot;概要&quot; : &quot;詳細&quot;" /></col>'],
  ['フォーム値を送る', '<form><define name="$count" value="2" /><input :value="$count" type="number" label="冊数" rules=\'{"required":true,"min":1}\' /><button :action="Action([@ToAssistant(&quot;冊数: &quot; + $count)])">入力内容を送信</button></form>'],
  ['手元で反転する暗記カード', '<carousel><flashcard front="日本の首都は？" back="東京" /><flashcard front="日本の通貨は？" back="円" /></carousel>'],
  ['名前付きスロット', '<popover><slot name="trigger"><icon name="info" /></slot><slot name="content"><text>用語の補足</text></slot></popover>'],
  ['既存画像（FILE_IDは実在のホスト発行IDに差し替え）', '<image src="/api/files/FILE_ID/content" alt="会話に添付された比較写真" fit="contain" />'],
  ['地点と座標（経路を自動検索するには route="true"）', '<map><map-marker label="東京駅" lat="35.68124" lng="139.7671" category="駅" /></map>'],
  ['ローカルの図解', '<svg viewBox="0 0 100 60" label="円の位置"><circle cx="25" cy="30" r="8" fill="#4488cc" /><svg-text x="42" y="34">開始</svg-text></svg>'],
  ['コードの本文', '<code-block language="js" wrap="true">\nconsole.log("hello");\n</code-block>'],
  ['ローカルのカウントダウン', '<col><define name="$left" value="60" /><timer :seconds="$left" label="残り時間" /></col>'],
] as const;

export function componentTag(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

// Derive both the MCP lookup and the complete reference from the parser's allowlist.
export const componentEntries = Object.keys(COMPONENT_PROPS).sort().map(name => {
  const entry = (COMPONENT_GUIDE as Partial<Record<string, GuideEntry>>)[name];
  if (!entry) throw new Error(`Missing Intelligent UI component guide: ${name}`);
  const [purpose, fields] = entry;
  return { name, tag: componentTag(name), purpose, fields };
});
