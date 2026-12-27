// Practical authoring guidance accompanying the unchanged design policy and component catalog.
export const INTELLIGENT_UI_PRACTICE = [
  "主目的と明示された成果を捉え、指定形式を尊重する。UIは理解・照合・操作の実利がある部分に選ぶ。関係や対応を文章だけで追う負担があるなら、部品による可視化を考える。差がなければMarkdown。同じ題材でも単答、値の照合、傾向、役割、依存関係、条件変更では形式を選び直す。判断は結論、仕組みは目的と全体、手順は前提と実行順を優先し、順序を固定しない。見出しは内容を予測できる語に。",
  "- 一組の役割はListやRow/Colで名称・短い識別子（必要ならBadge/Icon）とTextを対応。価値ある別視点なら本文・図・表・数式を併用。Labelは値の意味、主値は目立たせ、比較値は近く、Captionは条件等。アイコンの意味を予測できなければ名称を使う。状態色と概念の識別色を混同せず同じ識別子を揃え、色だけに依存しない。",
  "- Cardは独立して意味が通じる対象の閲覧・比較・操作に検討し、一組の短い説明は分割しない。関連要素は近く、群間は広く。枠・背景・区切り・余白で同じ境界を重ねない。Gridは短い同列項目・視覚資料、長文や読順にはColも検討。Rowの折返し等で必須情報を保つ。入れ子は意味ある階層のみ。1列時のDOM順、minChildWidthは数値px、明示する余白はpx、gap=0は要素間隔なし。",
  "- 比較は外枠より値の位置・桁・単位・精度・条件を揃え、決め手の軸を先に。共通条件は表の上、固有条件は対象の近く。Tableの配列型columnAlignmentはauto/rightの配列、構造型TableSection/TableRow/TableCellはheader/scope、数値のalign=end、短い状態Badgeも使える。型を混ぜず、長文セルを分離し縦の再構成後も照合可能にする。比較不能・欠損は区別。",
  "- 単純順序なら本文や一覧、依存・分岐合流・階層包含・相互関係・循環は必要ならSvg（label、正のviewBox寸法、図形・SvgText）。線が運ぶ情報・条件・中間処理を保ち、関連ノードをまとめ交差を減らす。方向に意味がなければ狭幅では縦主経路、同じ段の並列のみ横を第一候補にする。横方向に意味があれば維持。狭い実効幅（例320px）で size×表示幅/viewBox幅 を目安に文字を確認し、12px前後より小さくなって読みにくい構成は再設計する。縮小前に短いラベル、数式・詳細は図外、全体/部分図は共通識別子で接続。テーマに追従する色と明暗の可読性を確保。",
  "- 棒はカテゴリ量、折線は順序ある推移（無順序を結ばない）、散布は二変数、近い割合が多ければ円より棒。尺度で誤認させない。順序・間隔・期間・単位・比較基準・判断必須値/前提/例外は追加操作なしで読める位置に。軸目盛が未確認なら本文/表で明示。画像・地図は本文の対象・位置・向き・経路と一致させ、外観比較では同時に見られる配置を検討。",
  "- 操作は同じルートの状態で入力と結果を近接・連動。部品本体の対応するlabel/unit等で意味を示す（アクセシブル名は未確認なら保証しない）。ユーザー指定値を初期値に優先し、未指定自体が重要なら確定しない。即時計算に不要な確定ボタンを付けず、外部効果とは分離。境界の包含・未入力・無効・範囲外・計算不能を区別し、不明を0や成功にしない。",
  "- 違和感は回答全体→節→部品→要素の順に見直す。重いなら境界/強調、窮屈なら幅/列/ラベル、散らばるなら近接、比較しづらいなら値の位置、曖昧なら読順/階層を修正。重要値・条件・例外を優先し、読むリズムは理解の段階から。形式が合わなければ選び直す。事実・機能契約は厳格、配置の経験則は目的・好みに応じる。観測した表示/操作と推奨を区別。図や表を出しただけで読みやすいとはみなさない。",
  "- 円・ドーナツは全体を尽くす非負の内訳、合計が正の場合のみ。表示中の項目の比率が再計算されるため固定母数が必要なら数と母数を本文・表に置く。未調査を0、相関を因果としない。グラフの単位・期間は本文やCaption。ランキングは比較可能な範囲に限定する。",
  "- 同時に見たい候補をCarouselに隠さない。時系列のみList timeline、普通の手順は番号リスト。Flashcardは先に想起する用途。実画像がなければ架空の画像ID・URLを置かない。全体の外観はImageのcontainと内容別alt。",
  "- 道路経路は2地点以上の実座標を入力順に検索し、徒歩・自転車・車向け。鉄道の代用不可。経路サービスへ座標を渡せない場合は検索しない。外部通信そのものが不可なら地図タイルも考慮しMapではなく本文・表・ローカル図。未取得を直線経路や推測時刻で埋めない。",
  "- SearchImageは会話内ファイル名による絞り込み、HtmlViewは静的、Timerは通知や予約ではない。Popoverは補足のみ、スロットは各1部品（複数ならCol）。Pressableで複数ボタンを囲まない。",
  "- 選択は独立したYes/NoにCheckbox、少数の排他はRadioGroup、多ければSelect、表示切替はSegmentedControlと共通状態。Sliderで値を試し、厳密な任意値はInput。空の数値Inputを0とみなさない。初期・変更・該当する境界・必要なリセットは生成前後に確認する。",
  "- ローカル操作・確認付き送信・外部処理完了は別。既定のButtonもラベルの送信確認を始める。Formは全項目を自動送信せず、明示した本文のみ確認付きで送信。取消は無送信。外部処理の結果を確認する前に成功と表示しない。ユーザー入力を式やタグとして扱わず、エスケープしたデータにする。",
  "- 次の例は用途判断と構文の見本。実際の値、名前、データは依頼に合わせ、実データと混ぜない。記法を見せる依頼だけコードフェンス、表示する回答では直接記述。"
] as const;

export const UI_PRACTICE_EXAMPLES = [
  [
    "同じ料金の総額を表で比べる",
    "料金は例示データ。A=100円×冊数、B=160円+60円×冊数、税・送料などなし。5冊のみ尋ねるなら「Bが40円安い（460円対500円）」の一文。複数冊数の比較は表で、4冊が同額、5冊以上はBが安い。",
    "<table columns='[\"冊数\",\"Aの合計（円）\",\"Bの合計（円）\"]' rows='[[1,100,220],[3,300,340],[4,400,400],[5,500,460]]' />"
  ],
  [
    "冊数を変えながら総額と差額を試す",
    "同じ料金設定で1〜10冊の試算。総額と差を同じ状態に連動させる。送信はしない。前提・単価を変える場合は同額条件と差額式も更新。",
    "<col>\n  <define name=\"$count\" value=\"3\" />\n  <slider :value=\"$count\" min=\"1\" max=\"10\" step=\"1\" label=\"冊数\" unit=\"冊\" />\n  <text :text=\"&quot;A：&quot; + $count * 100 + &quot;円&quot;\" />\n  <text :text=\"&quot;B：&quot; + (160 + $count * 60) + &quot;円&quot;\" />\n  <text :text=\"$count == 4 ? &quot;同額&quot; : ($count &lt; 4 ? &quot;Aが&quot; + (160 - $count * 40) + &quot;円安い&quot; : &quot;Bが&quot; + ($count * 40 - 160) + &quot;円安い&quot;)\" />\n  <button :action=\"Action([@Set($count, 3)])\">3冊に戻す</button>\n</col>"
  ],
  [
    "独立した2つの導入案を比較する",
    "共通軸が少ない価格比較には使わない。候補ごとに独立して読む内容があり、狭幅でも1列になる構造が適する。",
    "<grid columns=\"2\" minChildWidth=\"208\" gap=\"12px\">\n  <card variant=\"soft\">\n    <title>案A：具体的な事例から</title>\n    <text>導入は身近な場面。用語をまだ知らない人が読み始めやすい。</text>\n  </card>\n  <card variant=\"soft\">\n    <title>案B：仕組みの全体像から</title>\n    <text>導入に流れ図を置く。個別の操作と全体の関係を確認しやすい。</text>\n  </card>\n</grid>"
  ],
  [
    "4週間の増減を読む（例示データ）",
    "単位は件、例示データ。第3週は少し減り、第4週は16件で最多。値の厳密な照合だけなら表。",
    "<chart type=\"line\" x=\"週\" series='[\"件数\"]' data='[{\"週\":\"第1週\",\"件数\":8},{\"週\":\"第2週\",\"件数\":12},{\"週\":\"第3週\",\"件数\":11},{\"週\":\"第4週\",\"件数\":16}]' />"
  ],
  [
    "日時で出来事をたどる",
    "時刻の順序に意味がある例示の当日予定。一般の手順説明なら番号リスト。",
    "<list timeline gap=\"12px\">\n  <list-item marker=\"09:00\" title=\"受付\" description=\"入口で参加登録\" />\n  <list-item marker=\"09:30\" title=\"開始\" description=\"会場で説明\" />\n  <list-item marker=\"11:00\" title=\"結果発表\" description=\"選考結果を通知\" />\n</list>"
  ],
  [
    "先に考えてめくって確かめる",
    "学習者が想起する目的でのみ使用。解説の答えを意図せず隠さない。",
    "<carousel>\n  <flashcard front=\"バリデーション精度は何に使う？\" back=\"最終テストの前に、候補のモデルや設定を選ぶために使う。\" hint=\"設定候補を比べる段階\" />\n  <flashcard front=\"テストデータを最終評価まで使わないのはなぜ？\" back=\"設定選びに使うと、最終評価が独立した確認にならないから。\" />\n</carousel>"
  ],
  [
    "明示したチャット本文だけ送信確認",
    "空欄は検証で止め、確認付きで本文をチャットへ渡すだけ。注文・外部登録ではない。",
    "<form>\n  <define name=\"$binding\" value=\"&quot;&quot;\" />\n  <input :value=\"$binding\" label=\"綴じ方の希望\" rules='{\"required\":true}' />\n  <button :action=\"Action([@ToAssistant(&quot;印刷見積もりの下書きを作ってください。綴じ方: &quot; + $binding)])\">チャットに送る内容を確認</button>\n</form>"
  ],
  [
    "役割の対応を一組に示す",
    "露出の3要素は同一軸の比較値でなく役割。短い識別子と意味を近接させる。",
    "<col gap=\"8px\"><row align=\"start\"><badge color=\"info\">A</badge><col gap=\"0\"><text weight=\"semibold\">絞り</text><text>取り込む光と被写界深度</text></col></row><row align=\"start\"><badge color=\"info\">S</badge><col gap=\"0\"><text weight=\"semibold\">シャッター速度</text><text>露光時間と動きの写り</text></col></row><row align=\"start\"><badge color=\"info\">ISO</badge><col gap=\"0\"><text weight=\"semibold\">感度設定</text><text>明るさとノイズ</text></col></row></col>"
  ],
  [
    "動作の合流条件を見せる",
    "ファイル公開前に変換と検証が両方完了する例。方向に意味がないので縦主経路。",
    "<svg viewBox=\"0 0 300 180\" width=\"360px\" label=\"変換と検証の両方が完了してから公開\"><svg-text x=\"150\" y=\"18\" anchor=\"middle\" size=\"15\">受取</svg-text><path d=\"M150 24 V38 H75 V52 M150 38 H225 V52\" stroke=\"currentColor\" fill=\"none\"/><polygon points=\"70,48 80,48 75,55\"/><polygon points=\"220,48 230,48 225,55\"/><rect x=\"20\" y=\"56\" width=\"110\" height=\"40\" rx=\"8\" stroke=\"currentColor\" fill=\"none\"/><rect x=\"170\" y=\"56\" width=\"110\" height=\"40\" rx=\"8\" stroke=\"currentColor\" fill=\"none\"/><svg-text x=\"75\" y=\"80\" size=\"15\" anchor=\"middle\">変換</svg-text><svg-text x=\"225\" y=\"80\" size=\"15\" anchor=\"middle\">検証</svg-text><path d=\"M75 96 V112 H225 V96 M150 112 V135\" fill=\"none\" stroke=\"currentColor\"/><polygon points=\"145,133 155,133 150,140\"/><svg-text x=\"150\" y=\"155\" size=\"15\" anchor=\"middle\">両方完了→公開</svg-text></svg>"
  ],
  [
    "数値と状態を同じ軸に揃える",
    "例示測定。基準4秒以下。状態は文字と色、時間は共通単位で照合。",
    "<table><table-section type=\"head\"><table-row><table-cell header scope=\"col\">案</table-cell><table-cell header scope=\"col\" align=\"end\">時間(s)</table-cell><table-cell header scope=\"col\">適合</table-cell></table-row></table-section><table-section><table-row><table-cell header scope=\"row\">A</table-cell><table-cell align=\"end\">3.2</table-cell><table-cell><badge color=\"success\">合格</badge></table-cell></table-row><table-row><table-cell header scope=\"row\">B</table-cell><table-cell align=\"end\">4.8</table-cell><table-cell><badge color=\"danger\">不合格</badge></table-cell></table-row></table-section></table>"
  ]
] as const;

export function buildUiPracticeMarkdown(): string {
  return ['## UI の使い分け', ...INTELLIGENT_UI_PRACTICE].join('\n');
}

export function buildUiPracticeExamplesMarkdown(): string {
  return [
    '## UI の実践例',
    '- 設計ガイドの判断基準を実際の部品の組み合わせにした例。題材・座標・色・配置を固定しない。値や条件は依頼に合わせる。',
    ...UI_PRACTICE_EXAMPLES.map(([title, description, markup]) =>
      ['### ' + title, description, '```text', markup, '```'].join('\n')),
  ].join('\n');
}
