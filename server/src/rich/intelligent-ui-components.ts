import { props as COMPONENT_PROPS } from '../../../shared/component-props.js';

// The tag/attribute allowlist is shared with the answer parser. This table
// describes authoring semantics not expressible by an ordered list of slots:
// what belongs in each slot, defaults, units, and when a widget is useful.
// Do not expose renderer-only props or compatibility no-ops as capabilities.
type GuideEntry = readonly [purpose: string, fields: string];
type ComponentName = keyof typeof COMPONENT_PROPS;

const textStyle = 'color:色; weight:normal|medium|semibold|bold';
const toggle = 'disabled:bool（false）';
const date = '日付文字列 YYYY-MM-DD';
const point = '数値（SVG 座標）';
const paint = 'fill/stroke:色; strokeWidth:数値; opacity:0〜1';
const align = 'start|center|end';
const justify = align + '|between|around|evenly';
const rowAlign = align + '|stretch|baseline';
const wrap = 'bool または nowrap|wrap|wrap-reverse';
const numericSize = 'xs|sm|md|lg|xl';

export const COMPONENT_GUIDE = {
  Badge: ['短い状態・分類（本文の代わりにしない）', 'text!:文字（本文可）; color:secondary|success|warning|danger|info|discovery、neutralはsecondaryの別名、または対応CSS色（既定secondary）; icon:Lucide名; size:sm|md|lg（sm）; variant:soft|solid|outline（soft）; pill:bool（true）; weight:normal|medium|semibold|bold（medium）; padding:4px単位の数値/CSS長さの1〜4辺; maxWidth:数値pxまたはpx/pt/rem/%（狭い場合は省略）'],
  Blockquote: ['引用。出典名を別に付けるなら Quote', 'children!:引用文または本文の子要素'],
  Bold: ['文中の太字。通常の文章では Markdown 強調を優先', 'children!:短い文字または文中子要素'],
  Box: ['寸法や背景が必要なコンテナ。見た目を付けない整列なら Row/Col', 'children:部品列; direction:col|row（col）; gap/padding:4px単位の数値/CSS長さ（gap 1〜2値、padding 1〜4辺）; background:色; radius:none|xs|sm|md|lg|xl|full または長さ; border:bool またはCSSの枠指定; width/height:長さまたはauto; flex:非負数; align:' + rowAlign + '; justify:' + justify + '; wrap:' + wrap + '; options:{"minWidth":長さ,"maxWidth":長さ,"minHeight":長さ,"maxHeight":長さ,"aspectRatio":正数または"16/9","clip":bool,"scrollable":bool}（必要なキーだけ）'],
  Button: ['明示的な操作。表示切替は SegmentedControl、単なる状態は Badge', 'label!:文字（本文可）; action:操作式。指定しない場合はラベルの送信確認; variant:solid|outline|soft|ghost（solid）; color:primary|secondary|success|warning|danger|info|discovery（primary）; size:' + numericSize + '（lg）; icon:Lucide名; disabled/loading/block:bool（false、loading中は操作不可）; pill:bool（true）'],
  Caption: ['補助情報・単位・出典。主要結論は入れない', 'text!:文字（本文可）; ' + textStyle + '（既定色 secondary）'],
  Card: ['一つの比較候補や独立した操作群。各段落を囲わない', 'children!:部品列; variant:soft（枠なし）|outline（枠付き、既定も通常枠）。互換別名はoutlineと同じ表示なので使わない; gap/padding:4px単位の数値またはpx/rem/%（gap 1〜2値、padding 1〜4辺。paddingはsoft 12px、通常16px）; options:{"size":"sm|md|lg|full","width":数値px/px/rem/%または"auto","height":数値px/px/rem/%または"auto","background":色,"shadow":bool,"theme":"light|dark","justify":"' + justify + '","disableAutoSpacing":bool}（必要なキーだけ）'],
  Carousel: ['視覚資料や複数の暗記カードを順に見る。比較軸が揃うなら Table', 'children!:CarouselItem の列、または Flashcard だけの列; itemWidth:通常項目の幅px（240、80〜640）; gap:4px単位の数値またはCSS長さ（通常数値は3→12px、CarouselItem使用時は8px。暗記カード専用デッキでは省略）'],
  CarouselItem: ['Carousel の画像・カード1件; 幅は自然に収める', 'children!:内容; width:長さ; snapAlign:' + align + '（start）; variant:none|surface（none）'],
  Celebration: ['同じUI内での達成時だけ。見出しなどの装飾に使わない', 'when!:bool。false から true に変化した時だけ演出'],
  Chart: ['数値比較・傾向・構成比・関係。値が少ないなら本文や Table', 'type!:bar|line|area|pie|donut|scatter; data!:同じキーを持つオブジェクトの配列（実数値は数字、セル欠損は数値を捏造しない）; x:カテゴリキー（scatterは数値キー）; series:数値列キーの文字列配列（省略時は先頭行の数値列、円/ドーナツは1本目のみ）; format:number|percent（number、円/ドーナツのみ）; stacked:bool（false、棒/面のみ）; height:高さpx（120〜680、既定は通常246・円系270）; orientation:vertical|horizontal（vertical、棒のみ）'],
  Checkbox: ['独立したYes/No項目、複数可のチェックリスト', 'checked!:bool状態の参照; label!:文字; lineThrough:bool（false、チェック後に取消線）; rules:Rules（通常required）; ' + toggle],
  Circle: ['SVGの円', 'cx!/cy!/r!:' + point + '; ' + paint],
  Code: ['短いコード。Text内部のみインライン、単体ではコードブロック', 'code!:コード文字列（本文可）; language:言語識別子'],
  CodeBlock: ['複数行のコード。普通の本文なら Markdown フェンスでも可', 'code!:コード文字列（本文可）; language:言語識別子; showLineNumbers/wrap:bool（false）; copyable:bool（true）; title:互換用（描画されないので指定しない）'],
  Col: ['部品を縦に並べる。状態を同じルートへまとめられる', 'children!:部品列; gap:4px単位の数値またはCSS長さ（省略時は自動、0でなし）; align:' + align + '|stretch; justify:' + justify + '; width/height:長さ; border:bool（false）'],
  DatePicker: ['実在する日付を1つ選ぶ。期間・時刻指定ではない', 'value!:文字列状態の参照（' + date + '、未選択は空文字）; label:文字; min/max:' + date + '; rules:Rules（通常required）; clearable:bool（false）; ' + toggle],
  Divider: ['関連性が切り替わる場所の区切り。各段落には入れない', 'thickness:thin|thick（thin、1px/3px）; color:default|subtle|strong|info|success|warning|danger|discovery またはCSS色; size/spacing:長さ; flush:bool（false）'],
  Ellipse: ['SVGの楕円', 'cx!/cy!/rx!/ry!:' + point + '; ' + paint],
  Flashcard: ['短い問題と答えをタップで反転。説明本文には不要', 'front!/back!:各面の文字、または名前付きslot（例参照）; hint:表の短いヒント'],
  Flow: ['比率つきのタイルを詰めて並べる', 'children!:FlowItem の列; gap:長さ（数値px、16px）'],
  FlowItem: ['Flowのタイル1件', 'children!:部品列; aspectWidth/aspectHeight:正数（1:1）; span:正整数（1）; border:bool（false）'],
  Form: ['入力をまとめて検証。送信は明示的な Button と本文組立が必要', 'children!:フィールドと送信操作; direction:col|row（col）; gap:長さ（数値px、省略時は自動）'],
  G: ['SVGの図形群を変形する。通常のレイアウト用ではない', 'children!:SVG図形; transform:SVG変換文字列（例 translate(10 5)）; opacity:0〜1'],
  Grid: ['同じ重要度の部品を並列に提示。均等でなければ Col、表なら Table', 'children!:部品列; columns:整数（1〜12、3）; minChildWidth:幅の数値px（正数で狭い時に列を減らす）; gap:4px単位の数値またはCSS長さ（既定は縦16px/横12px）'],
  GridItem: ['Grid内で部品が複数の行・列にまたがる場合', 'children!:部品列; colSpan/rowSpan:正整数（省略時自動）'],
  HtmlView: ['安全なローカルの静的プレビュー。アプリや実行環境ではない', 'html!:HTML断片（本文可）; height:最大高px（1600まで、既定は内容に追従）; title:文字（HTML）。スクリプト・外部素材の読込・iframe・フォーム送信は不可'],
  Icon: ['意味を補足する小さい記号。操作は IconButton、意味は文字でも表示', 'name!:Lucideの名前（例 check, clock, info）; size:' + numericSize + '（省略は文字に追従。任意px指定は非対応）; color:意味色またはCSS色'],
  IconButton: ['意味が明瞭なアイコン操作。分かりにくいならラベル付き Button', 'icon!:Lucide名; action:操作式（省略時は何もしない）; label:読み上げ用の動詞を推奨; variant:outline|ghost|solid（ghost）; size:sm|md|lg; ' + toggle],
  Image: ['既にこの会話で利用可の画像を表示。外部サイトの画像取得ではない', 'src!:この会話でホストが発行した画像の /api/files/.../content URL（捏造しない）; alt!:代替説明; aspectRatio:0.2〜5（1.5）; radius:sm|md|lg|xl|full または数値px; fit:cover|contain（cover）'],
  Input: ['短い文字や数値を受け取る。段落は TextArea', 'value!:状態参照（type=numberは数値、他は文字列）; label/placeholder:文字; type:text|number|email|url|password|search（text、数値欄を空にすると値はnull）; rules:Rules; ' + toggle],
  Italic: ['文中の斜体。普通の本文なら Markdown 斜体', 'children!:文字または文中子要素'],
  Label: ['短い分類・項目ラベル。見出しは Title', 'text!:文字（本文可）; size:sm|md|lg（sm）; ' + textStyle + '（既定色 secondary、重み medium）'],
  Line: ['SVGの線分', 'x1!/y1!/x2!/y2!:' + point + '; stroke:色; strokeWidth:数値; opacity:0〜1'],
  Link: ['確認付きで実在するウェブページを開く。会話内ダウンロード用には通常のAGYファイルリンク', 'text!:リンク名（本文可）; url!:HTTP(S)の絶対URL'],
  List: ['項目または時系列。単なる箇条書きは Markdown で十分', 'items!:ListItemを子に並べる、またはJSON文字列配列; marker:bullet|number|none（bullet）; timeline:bool（false、trueで点を線で接続）; connector:solid|none（timelineから既定、明示値優先）; gap:長さ（数値px、通常0px・接続時16px）'],
  ListItem: ['Listの1項目。時系列では marker に時刻・日付を入れられる', 'title!:短い文字（子タグなしなら本文可）; description:短い補足; marker:bullet|number|none または短い記号/時刻; children:追記の部品列（その場合は title を属性で指定）'],
  Map: ['実在する場所の位置関係。地名からの検索や推測座標には使わない', 'markers!:MapMarkerを子に並べる; route:bool（false。trueなら配信完了後に表示中のマーカーが2点以上で、入力順の道路経路を自動検索。座標だけを経路サービスに送り、徒歩既定/自転車/車を選べる。公共交通非対応）; selected:選択ラベル用の文字列状態参照; height:目安の高さpx（200〜720、既定400。狭い画面では縮む）'],
  MapMarker: ['Mapの1地点。住所名だけ・仮の座標は不可', 'label!:地名; lat!:緯度−90〜90; lng!:経度−180〜180; category:グループ名; icon:絵文字1文字（省略時は番号）; openNow:bool またはnull（不明）; timeZone:IANA名; openingHours:週全体の[[曜日mon〜sun,"HH:mm","HH:mm"], …]（実営業時間がある場合、未記載曜日は休業）'],
  Markdown: ['他の部品の中で見出し・箇条書き・段落をまとめる。トップレベルなら普通の Markdown', 'text!:Markdown文字列（本文可。内部で別のUIタグは起動しない）'],
  Math: ['LaTeX式。文中の式と独立した式を区別', 'tex!:LaTeXだけ（本文可。$ や $$ で囲わない）; inline:bool（false。本文に埋め込む時は inline="true" を明記）'],
  Path: ['SVGの任意の輪郭', 'd!:SVGパス命令の文字列; ' + paint],
  Polygon: ['SVGの閉じた多角形', 'points!:座標ペア列の文字列（例 "0,0 10,0 5,10"）; ' + paint],
  Polyline: ['SVGの折れ線。グラフの数値なら Chart', 'points!:座標ペア列の文字列; ' + paint],
  Popover: ['補助情報をクリックで開く。必須の本文を隠さない', 'trigger!/content!:各文字列または名前付きslot（各1要素、複数はColにまとめる）; side:top|right|bottom|left（bottom）; align:' + align + '（center）; open:初期開閉bool（false）'],
  PopoverContent: ['Popoverのcontentスロット用の任意ラッパー', 'children!:文字または部品列'],
  PopoverTrigger: ['Popoverのtriggerスロット用の任意ラッパー', 'children!:短い文字または Icon 等の非操作部品（Buttonの入れ子は不可）'],
  Pressable: ['一枚のタイル全体が一つの操作。複数操作を内包しない', 'children!:部品列; action:操作式（省略時は何もしない）; selected:bool; padding:4px単位の数値またはCSS長さ; background:色; radius:トークンまたは長さ; border:boolまたはCSS枠; ' + toggle],
  Quote: ['出典つきの引用文', 'text!:引用文（本文可）; cite:出典名'],
  Radio: ['個別配置した1つの排他的選択肢。通常は RadioGroup', 'value!:文字列状態の参照（兄弟で共有）; option!:選択時の文字値; label:表示名（既定はoption）; ' + toggle],
  RadioGroup: ['候補を見渡しながら1つ選ぶ。長いリストなら Select', 'value!:文字列状態の参照; options!:Options（description/disabled可）; label:文字; variant:list|pills|cards（見た目を保証せず、list/cardsは既定縦、pillsまたは未指定は横）; rules:Rules（通常required）; direction:col|row; ' + toggle],
  Rect: ['SVGの長方形', 'x!/y!/width!/height!:' + point + '; rx:角丸数値; ' + paint],
  Row: ['短い部品を横並び。狭い画面では wrap または Col', 'children!:部品列; gap:4px単位の数値またはCSS長さ（省略時は自動、0でなし）; align:' + rowAlign + '; justify:' + justify + '; wrap:' + wrap + '; width/height:長さ; border:bool（false）'],
  SearchImage: ['この会話の画像をファイル名で絞る。ウェブ画像検索・画像生成ではない', 'query!:ファイル名に含まれる語（空白区切りはAND）; aspectRatio:0.2〜5（1.5）; radius:sm|md|lg|xl|full または数値px; fit:cover|contain（cover）'],
  SegmentedControl: ['2〜4個の短い表示切替。選択だけでは他の部品は変わらないので共通状態を参照させる', 'value!:文字列状態の参照; options!:Options（文字列またはvalue/label、disabled等のオプション属性なし）; block:bool（false）; ' + toggle],
  Select: ['一つの選択をコンパクトに。比較しながら選ぶなら RadioGroup', 'value!:文字列状態の参照（未選択は空文字）; options!:Options（disabled可）; label/placeholder:文字（既定のプレースホルダ Select...）; rules:Rules（通常required）; ' + toggle],
  Slider: ['連続的な数値調整。厳密な任意値を入力するなら Input', 'value!:数値状態の参照; min!/max!:数値（max>min）; step:正数（1）; label/unit:文字; marks:[{"value":数値,"label":文字}]（範囲内で重複なし）; ' + toggle],
  Spacer: ['空いた主軸の余りを広げる。固定余白は親のgapを優先', 'minSize:主軸で必要な最小長さ'],
  Strikethrough: ['廃止した値や訂正の表示', 'children!:短い文字または文中子要素'],
  Svg: ['図形を組み合わせたローカル図解。SVGファイル・HTMLやスクリプトの埋め込みではない', 'children!:G/Circle/Ellipse/Rect/Line/Path/Polyline/Polygon/SvgText; viewBox!: "x y 幅 高さ"（幅・高さは正数）; label:図の内容（無い場合は装飾扱い）; width/height:長さ（width既定100%）; preserveAspectRatio:SVGの比率指定'],
  SvgText: ['SVG内部の図形ラベル。本文には Text', 'text!:文字（本文可）; x!/y!:' + point + '; size:数値; fill:色; anchor:start|middle|end; weight:normal|medium|semibold'],
  Table: ['共通の軸で値を対比。文章全体は入れない', 'columns!:[表示見出しの文字列]; rows!:[[各列の値]]（同じ列順・列数）; columnAlignment:["auto"|"right", …]（数値列は自動で右寄せ）; sections:構造型の場合に限り指定し、TableSectionのみまたはTableRowのみを子に並べ、columns/rowsを省略; columnSizing:auto|equal（auto）; dividers:bool（true）'],
  TableCell: ['TableRowのセル1件。列の意味が一致するようにする', 'children!:文字または部品; header:bool（false、見出しセルはtrue）; align/valign:' + align + '（valignはstart）; colSpan/rowSpan:正整数（省略は1）; scope:col|row|colgroup|rowgroup（見出し時col）'],
  TableRow: ['TableSection内または Table 直下の行1件', 'children!:TableCellの列'],
  TableSection: ['Tableのヘッダー/本文/フッター', 'children!:TableRowの列; type:head|body|foot（body）'],
  Text: ['部品内の本文・動的な数値。トップレベルは通常のMarkdown', 'text!:文字/子を混ぜた本文または式; size:' + numericSize + '（md）; ' + textStyle + '（既定色 prose・normal）; italic/lineThrough/tabularNums/underline:bool（false）; maxLines:正数（行数で省略）; textAlign:' + align],
  TextArea: ['複数行の自由入力。単なるコピペ用の下書きなら WritingBlock', 'value!:文字列状態の参照; label/placeholder:文字; rows:行数（2〜20、3）; rules:Rules; ' + toggle],
  Timer: ['明示された所要時間のローカルカウントダウン。自動開始・通知や予約はしない', 'seconds!:非負の秒数状態の参照（端数は切り捨て）; label:文字'],
  Title: ['部品内の見出し・大きく見せる主要数値。普通の見出しは Markdown', 'text!:文字（本文可）; size:sm|md|lg|xl|2xl|3xl（md）; ' + textStyle + '（既定色 prose、重み semibold）'],
  Underline: ['文中の下線。リンクの偽装に使わない', 'children!:短い文字または文中子要素'],
  WritingBlock: ['下書きを読んでコピー、あるいは端末内で編集。永続ファイル/送信ではない', 'value!:下書きの文字（本文可）; title:短い見出し; editable:bool（false）; copyable:bool（true）'],
  YouTube: ['既知の動画を、ユーザーが接続を選んで再生する。検索や自動接続ではない', 'video!:11文字の動画IDまたはYouTubeの watch/共有/embed/shorts URL; title:文字（既定YouTube）'],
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
  ['フォーム値を確認して送る', '<form><define name="$count" value="2" /><input :value="$count" type="number" label="冊数" rules=\'{"required":true,"min":1}\' /><button :action="Action([@ToAssistant(&quot;冊数: &quot; + $count)])">入力内容を確認</button></form>'],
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
