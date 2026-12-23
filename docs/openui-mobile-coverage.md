# Open Intelligent UI モバイル対応台帳（旧R2候補の検証記録）

> この文書は旧候補 2897c1ff の記録です。23件という数字は現在のPWAのKonsta対応の範囲や完了率ではありません。現在の経路は[PC・スマホPWAの処理経路](openui-render-paths.md)を参照してください。

上流Webの52種とAGYが保持するデモ由来の汎用3種、全55件の実装を区別します。

- 固定した上流は [Open Intelligent UI 068982d](https://github.com/thesysdev/open-intelligent-ui/tree/068982d3135664386641faab7f2c31feebb1969f) のlockにある `@openuidev/intelligent-ui-library@0.0.1`。実登録 `library.toSpec().components` とグループ順で照合しています。
- [OpenUI SwiftUI ddaec487](https://github.com/thesysdev/openui/tree/ddaec487191b83cdc67dfe665b518485098eaeab/packages/libraries/intelligent-ui-swift/Sources/OpenUIIntelligentUI) の登録は50。SwiftUIパスはこの階層からです。HtmlView・YouTube、AGYの汎用3種はネイティブ同名登録がありません。
- [Konsta UI 5.6.0](https://github.com/konstaui/konsta/tree/31a0411b1420b55a02a4435dcac6226f8775d9fa) のReact実部品を使用。モバイル登録の表示だけ23種を置換し、リスト項目、YouTube、Map、SearchImageの既存操作・選択面にもKonstaを使用します。これらの共有実装を23種と二重計上しません。
- Konstaに同義の描画エンジンがないチャート、数式、SVGは元の機能・スキーマ・座標系を維持します。表示面のiOSテーマ適用と、Konsta公式部品への直置換は同一ではありません。天気・株価・スポーツ等の専用機能は追加していません。

| # | Web登録名 | SwiftUI原典 | スマホWebの実装 | 保持する機能・境界 |
|---|---|---|---|---|
| 1 | `Col` | `Layout/Col.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 既定の記事間隔と align。幅を端末に合わせても配置指定を別実装しない。 |
| 2 | `Row` | `Layout/Row.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | gap、align、justify、wrap。Konstaにモデル指定付きの行レイアウトはない。 |
| 3 | `Box` | `Layout/Box.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 幅、高さ、背景、輪郭、クリップなど検証済みスタイル指定。 |
| 4 | `Grid` | `Layout/Grid.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 指定列と minChildWidth からの狭幅列落ち。 |
| 5 | `Card` | `Layout/Card.swift` | 実部品：Konsta Card | HTMLの section、outline/soft、padding/gap の4px刻み、子のモデル順序。 |
| 6 | `Carousel` | `Layout/Carousel.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | CSS snap・横スワイプ・操作とストリームの項目順。Konstaに入力相当のカルーセルはない。 |
| 7 | `Popover` | `Layout/Popover.swift` | 実部品：Konsta Popover/Button＋元の確認 | トリガー内の誤操作を防ぎ、逃避キーで閉じてフォーカス復帰。 |
| 8 | `Divider` | `Layout/Divider.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 装飾だけの区切り（`Separator`）。Konstaの見出し付き区切りに置換しない。 |
| 9 | `Spacer` | `Layout/Spacer.swift` | 対応部品なし（構造・座標）：上流 | Flexの空白。見えないレイアウト制約のため別DOMは作らない。 |
| 10 | `Title` | `Text/Title.swift` | 実部品：Konsta BlockTitle＋上流のインラインレンダー | 上流6サイズに対応するh1〜h4、同じインライン文法と安全な任意色。 |
| 11 | `Text` | `Text/Text.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 複数インライン部品、リンク、行制限、字形指定。 |
| 12 | `Caption` | `Text/Caption.swift` | 実部品：Konsta BlockFooter＋上流のインラインレンダー | 段落・インライン文法と任意の内容色。 |
| 13 | `Label` | `Text/Label.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | フィールドの単純ラベルを保持。関連付けが必要な入力のラベルは操作班の入力にある。 |
| 14 | `Badge` | `Text/Badge.swift` | 実部品：Konsta Badge＋上流グリフ | 配色、小アイコン、ラベル。 |
| 15 | `Link` | `Text/Link.swift` | 実部品：Konsta Link | 絶対 http(s) のみリンク化。既存のホスト側確認が開く前に作用。リンク本文・ホスト名・外向き矢印を保持。 |
| 16 | `List` | `Text/List.swift` | 実部品：Konsta ListItem | Konsta Listルートは常に `ul` のため、上流契約の `ol/ul` とマーカー列を保ち各行を実Konstaに移行。番号、カスタムマーカー、タイムライン線、入れ子を保持。 |
| 17 | `ListItem` | `Text/ListItem.swift` | 実部品：上流本文＋リスト時Konsta行 | 単独時に意味のないリストを作らず、本文のMarkdown・説明・子を上流からレンダー。 |
| 18 | `Markdown` | `Text/Markdown.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 文法パーサー、数式、リンク、構造を再実装しない。 |
| 19 | `Quote` | `Text/Quote.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 引用と出典の構造・インライン文法を保持。 |
| 20 | `Code` | `Text/Code.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 内容・言語・既存エンジンを保持し、幅を超える場合は局所スクロール。 |
| 21 | `Math` | `Text/Math.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 数式エンジンとアクセシビリティを保持し、長い数式だけ局所スクロール。 |
| 22 | `Button` | `Inputs/Button.swift` | 実部品：Konsta Button | 外観、生成中無効、フォーム確認と状態。 |
| 23 | `IconButton` | `Inputs/IconButton.swift` | 実部品：Konsta Button＋上流グリフ | アイコン、ラベル、操作なしでは送信しない。 |
| 24 | `Pressable` | `Inputs/Pressable.swift` | 実部品：Konsta Block＋元の操作処理 | 内側の操作を二重起動せず、状態とキーボードを維持。 |
| 25 | `Input` | `Inputs/Input.swift` | 実部品：Konsta ListInput＋実入力 | 数値の有限変換、IME、自由値の長さ制限。 |
| 26 | `TextArea` | `Inputs/TextArea.swift` | 実部品：Konsta ListInput＋実textarea | 行数、複数行値、IME、自由値上限。 |
| 27 | `Select` | `Inputs/Select.swift` | 実部品：Konsta ListInput＋実select | 選択肢、ネイティブピッカー、ラベルとエラー属性。 |
| 28 | `SegmentedControl` | `Inputs/SegmentedControl.swift` | 実部品：Konsta Segmented/SegmentedButton | 選択肢、状態保持、aria-checked。 |
| 29 | `Slider` | `Inputs/Slider.swift` | 実部品：Konsta Range＋目盛り | min/max/step、aria-valuetext、表示単位、目盛り。 |
| 30 | `Checkbox` | `Inputs/Checkbox.swift` | 実部品：Konsta Checkbox＋実input | チェック、取消線、必須・エラー属性を実入力へ。 |
| 31 | `RadioGroup` | `Inputs/RadioGroup.swift` | 実部品：Konsta Radio＋fieldset | 単一選択、説明、ラベル、キーボード操作。 |
| 32 | `DatePicker` | `Inputs/DatePicker.swift` | 実部品：Konsta ListInput＋実date | 上下限、必須フォーム状態、ネイティブピッカー。 |
| 33 | `Timer` | `Inputs/Timer.swift` | 実部品：Konsta Block/Button＋状態処理 | 開始、停止、再開、初期値復元。 |
| 34 | `Form` | `Inputs/Form.swift` | 実部品：Konsta Block＋上流検証 | 登録と検証、明示確認前の送信なし。 |
| 35 | `Image` | `Media/Image.swift` | 対応部品なし（テーマ適用）：AGYの認可済み画像＋iOSテーマ | 同一会話に許可された画像のみ、アスペクト比・収め方とaltを保つ。Konstaに画像レンダラーはない。 |
| 36 | `Icon` | `Media/Icon.swift` | 実部品：Konsta Icon＋上流グリフ | 上流の名前、安全な色/サイズ、図形を保持。Konstaはアプリのグリフ辞書でなく受け口を提供するため、別の辞書は持たない。 |
| 37 | `Table` | `Media/Table.swift` | 実部品：Konsta Table / TableHead / TableBody / TableRow / TableCell | ヘッダーとセルの意味、列ごとの数値/通貨/パーセント整列、モデルの入れ子部品、インライン文法、ローカル横スクロールを保持。 |
| 38 | `Chart` | `Media/Chart.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | Chart 6種類と尺度・データ・凡例・選択・タッチ処理をそのまま保持。Konstaにチャート描画エンジンはなく、上流 ThemeProvider の色値を経由して明暗パレットだけ変更。 |
| 39 | `YouTube` | なし | 実部品：モバイル操作をKonsta Button/Link＋上流移植時の既存認可 | 接続前通信なし、利用者の選択と閉じる操作、ID検証、既存iframe機能を保持。新しい動画サービスを追加しない。 |
| 40 | `Flashcard` | `Play/Flashcard.swift` | 実部品：Konsta Card＋反転アニメーション | 表裏、aria-pressed、キーボード操作。 |
| 41 | `Celebration` | `Play/Celebration.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | イベント判定と演出を保持。Konstaに同等物なし。 |
| 42 | `Svg` | `Drawing/Svg.swift` | 対応部品なし（テーマ適用）：上流＋iOSテーマ | 画布と描画エンジンを保持。狭い幅に収める。 |
| 43 | `G` | `Drawing/G.swift` | 対応部品なし（構造・座標）：上流 | SVGグループと座標系を保持。 |
| 44 | `Circle` | `Drawing/Circle.swift` | 対応部品なし（構造・座標）：上流 | SVG円の指定を保持。 |
| 45 | `Ellipse` | `Drawing/Ellipse.swift` | 対応部品なし（構造・座標）：上流 | SVG楕円の指定を保持。 |
| 46 | `Rect` | `Drawing/Rect.swift` | 対応部品なし（構造・座標）：上流 | SVG長方形の指定を保持。 |
| 47 | `Line` | `Drawing/Line.swift` | 対応部品なし（構造・座標）：上流 | SVG線の指定を保持。 |
| 48 | `Path` | `Drawing/Path.swift` | 対応部品なし（構造・座標）：上流 | SVGパスの指定を保持。 |
| 49 | `Polyline` | `Drawing/Polyline.swift` | 対応部品なし（構造・座標）：上流 | SVG折れ線の指定を保持。 |
| 50 | `Polygon` | `Drawing/Polygon.swift` | 対応部品なし（構造・座標）：上流 | SVG多角形の指定を保持。 |
| 51 | `SvgText` | `Drawing/SvgText.swift` | 対応部品なし（構造・座標）：上流 | SVGテキストの指定を保持。 |
| 52 | `HtmlView` | なし | 対応部品なし（テーマ適用）：AGYの安全なHTMLプレビュー＋iOSテーマ | 表・開閉・安全なリンク・ローカル画像のみ。任意JS・外部埋込を有効にしない。 |
| 53 | `Map` | なし | 実部品：AGYの汎用Map＋Konsta Button | MapLibre/利用できない環境の代替描画、選択・拡大・復帰・同梱地図を保つ。選択・展開・復帰等のホスト操作はKonsta。地図の内蔵描画コントロールは描画エンジンに残す。 |
| 54 | `MapMarker` | なし | 対応部品なし（テーマ適用）：AGYの汎用Map＋iOSテーマ | 同じ地図のマーカー・範囲表示。外部の経路サービスなし。 |
| 55 | `SearchImage` | なし | 実部品：AGYの会話内画像＋Konsta ListInput | 同じ会話内だけの検索・画像選択。Konstaのフィールド内にネイティブselectを入れ、タッチと読み上げを保持。専用外部検索は足さない。 |

個々の比較試験を実施していない項目を「実比較で変更不要」とは判定していません。静的根拠・実操作・実機確認は別です。

## 確認範囲

- 旧AGY DSLは保存形式の互換アダプターを通り、新形式と同じ描画エンジンに接続されます。[旧形式モバイル互換台帳](mobile-konsta-v1-coverage.md) と専用試験を参照してください。
- 表示系の比較詳細：[表示系照合](openui-mobile-visual-coverage.md)。
- `e2e/openui-mobile-coverage.spec.ts` は実AGY入口のローカルSQLiteを使い、範囲、必須属性、フォーカス、フォーム境界と原文保持を検査します。
- iPhone相当WebKitは実機iPhone、VoiceOver、ネイティブSwiftUI、現行ChatGPT本体との一致を確認したものではありません。
