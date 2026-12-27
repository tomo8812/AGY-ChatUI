# V1 56 種の実際の描画先
基準 main 6e847162。native OpenUIは上流のcatalog/Renderer。既存V1は同じRendererにのみ登録したprivate AgyV1*を通る。上流の見た目と契約の両方が適合する場合は上流を直接使い、型名だけでモデル出力・stateを再解釈しない。括弧内件数は旧schema種別数であり、上流部品への置換完了率ではない。

|旧type|実際の描画・互換理由|
|---|---|
|stack|上流Row/Col。画面別の行/列をCSSで補足。|
|grid|上流Grid。自動幅と指定PC/スマホ列数のみ上書き。|
|columns|上流Gridを列比率とkeepRowOnMobileに接続。|
|container|上流Card、旧variantを変換。|
|card|上流Card。title/subtitleと副作用を持ち得るheader/footer slotは明示的に展開。|
|responsive_box|上流Col＋検証済み画面別レイアウト。|
|scroll_area|上流Box。旧axis/maxHeight契約を保持。|
|carousel|必要拡張。各項目の実幅による停止位置、キーボードHome/End、現在番号と読み上げ、overflow時のみ表示。|
|divider|上流react-components Separator。縦/横とラベル。|
|spacer|上流Boxのheight。標準Spacerは横方向の余剰を埋めるため、縦高さの同義ではない。|
|text|上流Text表示Viewへの文字列children。上流のLang Text関数をそのまま通すと旧プレーン文字列までリンクになるため。|
|caption|上流Caption表示Viewに同じ原文。|
|note|上流Text表示View、tone/alignを保持。|
|quote|上流Quote表示View。旧本文をMarkdownにしない。|
|emphasis|上流Textとstrong。意味上の強調を保持。|
|heading|上流Title。level1,2,3,4は上流のaria-levelと照合しsizeを選択。|
|markdown|AGYのstrictRich MarkdownContent。共有SVG・数式予算とサニタイズ契約を保つ。|
|icon|AGY許可アイコン表とdecorative/ariaLabel、不明名の表示。上流全Lucide名を自動許可しない。|
|badge|上流Tag。AGY tone/dotを変換。|
|status|上流Tag。AGY tone/dotを変換。|
|stat|必要拡張。0・欠測理由・単位・deltaTone・出典日時と子要素。|
|kpi_card|statと同じ単一の値/出典表示、カード表示。|
|progress|native progressのmax/valueとlabel/任意百分率。公開上流Intelligent catalogに同等種別なし。|
|list|必要拡張。出典/状態/メタデータと親stateに基づく項目表示。|
|checklist|同一listベース。編集可能bindと読み取り専用チェックを区別し、型付き配列と完了件数。|
|steps|同一listベースとolによる順序。|
|timeline|同一listベース、ステータスと出典。|
|data_table|必要拡張。並べ替え・絞込・ページング後も原行のindex、欠測/日時/出典と原行選択を維持。|
|source_attribution|必要拡張。AGYの出典名・取得/基準時刻・遅延、許可URLのみ。|
|mermaid|既存の厳格SVGと共有予算付きMermaidBlock。|
|svg_scene|既存の限定属性・名前空間・リソース予算・ノード操作の拡張。|
|node_edge_diagram|既存の汎用図表、選択/index・レイアウト・予算とZoom。|
|chart|必要拡張。V1の10種・軸・選択・欠測・出典・ストリーム差分更新・最後の安全なrevisionを保つ。|
|button|上流react-components Button。明示clickのみAGY action runnerに接続。|
|clickable|必要拡張。入れ子操作の二重送信防止、Enter/Spaceと制御済みstate配列。|
|selectable_card|clickableと同じ機構＋selectedWhen/aria-pressed。|
|text_input|上流react-components Input、controlled V1 string・maxlength・旧onChange。|
|textarea|上流react-components TextArea、V1 string・maxlength。|
|date_input|上流Input type=dateでブラウザのネイティブpicker、旧min/max/文字列値。|
|number_input|必要拡張。途中入力・厳密な小数step・未確定draftとフォーム送信時のvalidity。|
|slider|上流Sliderのnative inputは全V1範囲共通。旧正確入力・固定範囲・値が刻みに乗らない場合の「現在」と「つまみ」の読み上げは親が付与。一つの値から別の値に変わっても別rendererに切り替えない。|
|checkbox|上流Checkboxの制御型View。checked/onChangeのみV1 state。|
|toggle|上流SwitchItem。checkboxとswitchを別のaccessibility roleとして維持。|
|radio_group|上流RadioGroup/RadioItem。disabledと混在する文字/数字の値をインデックス経由で正確に対応。|
|select|プラットフォームのnative selectを維持。上流Lang版の文字列化で数1と文字列1が混ざるほか、カスタムリストにすると従来のOS picker/フォーム挙動が変わる。|
|segmented|上流RadioGroup/RadioItem。V1は単選択radio semanticsであり、button-pressedに置換しない。|
|tabs|上流Tabs/TabsList/TabsTrigger/TabsContent。forceMount+fieldset無効化で非表示フォームの未確定draftを維持し、切替直前のスクロール位置も保存。|
|collapsible|同じ非表示fieldset無効化と切替直前のアンカー保存。|
|popover|必要拡張。ボタンの元actionも実行、Escapeでフォーカス復帰、外部操作/Tabでは復帰しない。|
|tooltip|必要拡張。読み上げ用記述とhover/focus、対話ポップオーバーとの区別。|
|form|必要拡張。入れ子formをDOMに作らずinnerだけをvalidate。保存は明示イベント・確認後、チャット送信は検証と明示押下後。|
|editable_draft|上流TextAreaと既存CodeDraft/strictRichプレビュー。保存は許可された形式+確認。|
|code_block|既存CodeBlock。copyable=falseと既存ユーザーのコピー/ハイライト挙動を保つ。|
|diff_block|上と同じCodeBlockを前/後に使う。一つの原文・一つの変更案。|
|math_block|既存の許可されたKaTeX描画、厳格SVG予算と記号の読み上げ保持。|
|media_asset|所有者＋会話の両条件に一致したartifactだけを画像/音声/動画/明示openへ。インラインSVGは同じsvg_scene登録へ。|

検証層はパーサー・保存（実SQLiteの合成履歴）・prototypeコンポーネント・既存AGYチャットの7例の順に区別。未実機のWebKitはiPhone公式アプリとしてカウントしない。


## 入力から描画まで
- 保存済み／新しいV1回答本文 → MarkdownContentの旧形式分割 → RichInlineBlockの検証・認可・チャートrevision選択 → V1DocumentSurfaceの状態／範囲設定 → OpenUiSurface → 上流Renderer → V1の型別登録 → 上流の制御型Viewまたは上表の必要拡張。子の描画には同じ上流のrenderNodeを使い、Rendererインスタンスを再帰生成しない。
- 新しいOpenUI言語 → assistant回答専用入口 → nativeProgramBudget検査 → OpenUiSurface → 同じ上流Renderer → 上流catalog。新形式にV1専用コンポーネントを公開しない。
- 旧V1の明示的操作 → RichActionRunner → 必要な確認 → 所有者範囲内の既存コールバック。表示時にACP呼出しやDB書換えはしない。V1 stateによる再描画でも、共有予算超過時は文書単位で表示を止める。

## 移植境界の実行証拠
合成fixtureを実SQLiteに書き込み、閉じて再度開いたあと、UTF-8回答本文・role・status・thoughts・添付参照の不変を確認した。上流部品と見分けのつかないコピーを検査するのではなく、PC Chromium/iPhone相当WebKitで上流部品の実DOM、プレーン文字列をリンク化しないこと、state伝播、表示時の外部操作0を確認。旧全種と明示的な保存・送信・コピー・URL・アーティファクト操作、予算、図表、ネストフォームは既存試験でも検査する。

### 試験の数え方
| 検証経路 | 結果・除外 |
|---|---|
| V1コンポーネント一括回帰（旧描画撤去の判定に使用した固定版） | Chromium／iPhone相当WebKitで40件合格、12件は既存のPC専用指定によりiPhone側で除外。全56種と明示操作はChromiumで検査。WebKit側も汎用部品・表・図表・レスポンシブ等を検査。ワークスペースのソース編集・固定依存画像の別試験はこの集計に含めない。 |
| 旧レンダラー撤去後の最終固定版 | 型検査・ビルド合格。上流実部品・全56種と明示操作・可変レイアウト・操作性・KaTeX/SVG共有上限の代表8件合格、PC専用2件をiPhone側で除外。8件は一括40件に含まれる試験の再実行であり、合算しない。 |
| AGY画面の別操作試験 | 非表示フォームの未確定値と範囲入力（PC5／WebKit5）、矢印選択・長い日本語ラベル・スマホ相当の44pxタップ領域（PC1／WebKit1）。 |
| ユーザー提供の旧回答原文7例 | 単体カタログと別に、隔離AGY・模擬ACP・DBで各例の途中/確定配信と再ログイン後を比較。両端末で基準と候補とも5例を表示。2例は基準も候補も現行の検証で拒否され、別パッチ対象。試験合格数を「7例全部表示」と読み替えない。 |

いずれもローカル／模擬環境の証拠であり、GitHub Actionsや実機iPhone・公式ChatGPTとの比較を示さない。
