# v17の操作ガイド：開始時刻から各工程の時刻を出す

回答内の「開始時刻」を変更すると、各工程の表示がその場で更新されます。`time_input` の `bind` は、`state` に宣言した24時間制 `HH:mm`（`00:00`〜`23:59`）または空文字の項目を指します。

`clockOffset(value, minutes)` は、その時刻に整数の分数（−10,080〜+10,080分）を加えます。日をまたぐと `00:15 (+1d)` や `23:50 (-1d)` のように、開始日からの日数を添えます。空欄や不正な入力では `null` を返すので、表示には `coalesce` で代替テキストを指定できます。

```text
<ui state={{start:"23:40",stages:[{id:"prep",label:"準備",minutes:-20},{id:"done",label:"完了予定",minutes:35}]}}>
  <ui:card title="工程の目安（同じ時計の時刻）">
    <ui:time_input bind="start" label="開始時刻" />
    <ui:stack direction="row" repeat={{itemsExpr:"$state.stages",as:"stage",keyField:"id"}}>
      <ui:text content={$item.label} />
      <ui:text content={coalesce(clockOffset($state.start, $item.minutes), "未設定")} />
    </ui:stack>
  </ui:card>
</ui>
```

例の初期値では「準備」が `23:20`、「完了予定」が `00:15 (+1d)` です。年月日付きの日時（`YYYY/MM/DD` など）、タイムゾーン変換、通知や外部の予定登録は扱いません。入力と計算は回答内で完結し、AGYへ自動送信しません。

ブラウザーでの検証結果は確定後に追記します。

検証：宣言・安全境界・パーサー等の単体79件合格。専用＋既存描画カタログはPC Chromium／iPhone相当WebKitで計8件合格（PC対象2件はiPhone側で対象外）。実機iPhoneの時刻ピッカーとVoiceOverは未検証です。
