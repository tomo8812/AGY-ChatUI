# 回答内の整数配分

重みに応じて、時間枠や作業数などの整数単位を配れます。たとえば101単位を重み `[2,1,1]` で分けると `[51,25,25]`、先頭の重みを3へ変えると `[61,20,20]` です。どちらも合計は101です。端数を個別に丸めるだけでは合計がずれるため、切り捨て後の残りを、小数部分の大きい項目から1単位ずつ追加します。同じ端数の場合は元の入力順を使います。

```text
<ui state={{total:101,first:2,names:["チームA","チームB","チームC"]}}
    computed={{shares:"allocateWhole($state.total, [$state.first, 1, 1])"}}>
  <ui:slider bind="first" label="チームAの重み" min={1} max={5} step={1} exactInput={true} />
  <ui:stack direction="col" repeat={{itemsExpr:"$computed.shares",as:"share"}}>
    <ui:text content={concat(at($state.names, $index), ": ", $item)} />
  </ui:stack>
  <ui:caption content={concat("配布合計: ", sum($computed.shares), " / ", $state.total)} />
</ui>
```

受け付けるのは、0以上の安全な整数合計と、0以上の安全な整数の重み1〜20個です。少なくとも重み1個は正数が必要です。重み0の項目は0、合計0で正重みがあれば全項目0、不正な入力は `null` です。掛け算・集計・端数比較は整数のままなので、大きな入力の途中で小数近似に変わりません。これは一つの端数配分方法であり、どの重みを選ぶべきかは判断しません。

[thesysの資金配分例](https://github.com/thesysdev/open-intelligent-ui/blob/068982d3135664386641faab7f2c31feebb1969f/src/app/gallery/tool-programs.ts#L28-L50) と [CopilotKitの費用分割デモ](https://github.com/CopilotKit/OpenIntelligentUI/blob/a8bb8e3df242056ce5990a52c9429bd305fa04d7/apps/app/src/components/demo-gallery/demo-data.ts#L67-L74) の用途を参考にし、AGYの既存の宣言入力と局所計算で実現しました。送金・請求・保存・外部通信・メッセージ送信を行うものではありません。
