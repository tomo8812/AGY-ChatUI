# 回答内で区間数を変えられる度数分布

例：観測した所要時間を、「短い／中間／長い」などに先に固定するのでなく、表示中の区間数を変えて分布を比較できます。使うのは回答に既に含まれる数値だけです。区間を変更すると同じ回答内の棒と表が再計算され、別の回答、プロンプト送信、既存のAGY実行には影響しません。

```text
<ui state={{bins:4,samples:[0,0,2,5,null,9]}} computed={{hist:"histogram($state.samples, $state.bins, 0, 10)"}}>
  <ui:slider bind="bins" label="区間数" min={2} max={10} step={1} />
  <ui:chart title="観測値の分布" chartType="bar"
    series={[{key:"counts",label:"件数",data:{expr:"$computed.hist.rows"}}]} />
  <ui:data_table columns={[{key:"x",label:"区間"},{key:"y",label:"件数",format:"number"}]}
    rows={$computed.hist.rows} />
  <ui:caption content={concat("集計: ", $computed.hist.included, " / 欠測: ", $computed.hist.missing,
    " / 範囲外: ", $computed.hist.outside)} />
</ui>
```

- `histogram(values, bins)` は観測済みの最小・最大から範囲を決めます。`histogram(values, bins, min, max)` は範囲を明示します。nullを含め最大200件、区間数は2〜20の整数です。
- 区間は左端を含み、最後の区間だけ右端も含みます。0は観測値、`null` は欠測。固定範囲外の値は丸めて足さず、除外数を分けます。範囲内の全値が同じで自動範囲の場合は1区間にします。
- 入力が空、全欠測、全範囲外、または表現可能な数値の間に区間を作れない場合は、状態と件数を返し、図に渡す行は空になります。不正な引数を数値へ読み替えず `null` を返します。実際の回答では理由を読めるようにし、図がない理由を色だけで示しません。

参照は [thesysの標本と所要時間の度数分布](https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/app/gallery/tool-programs.ts#L104-L161) です。AGYでは純粋な式と既存のスライダー／表／棒／表示領域内だけ更新する仕組みを再利用しています。本番の測定データ収集、外部検索、任意のコードの実行を追加していません。
