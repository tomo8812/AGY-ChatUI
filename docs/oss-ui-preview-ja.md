# Windowsで再現UIを試す

既存版とは別に、WSL2のUbuntuでソースZIPを試せます。Node.js 24が必要です。ビルド済みのWebファイルは同梱しておらず、本番ビルドや公式 `agy` のインストールは不要です。

## 1. ZIPを展開する

Ubuntu側のホーム（`~`）に、新しいフォルダーとして展開してください。既存版の作業フォルダー・DB・認証データには上書きしません。Ubuntuの端末で、展開した `package.json` と `package-lock.json` があるフォルダーを開いて実行します。

```bash
node --version          # v24.x.x（WSL側にインストールしたNode.js）
npm ci --include=dev
```

既存の開発者は、同梱のパッチがあればZIPの代わりに使えます。別のチェックアウトをベース `b49a719297d01668d3705bb948c8ad3e24e9fe1d` にそろえ、`git apply --check /path/to/preview.patch` が通ってから `git apply /path/to/preview.patch` を実行し、続けて `npm ci --include=dev` を実行してください。

## 2. 2つの端末で起動する

どちらも展開したプロジェクトのルートで実行します。

**端末1：モックのバックエンド**

```bash
AGY_MODE=mock HOST=127.0.0.1 PORT=3000 \
  DATA_ROOT="$PWD/data" DB_PATH="$PWD/data/antigravity-chat.db" \
  ALLOW_PUBLIC_SIGNUP=1 INSTALL_DOC_RUNTIME=0 npm run dev
```

**端末2：フロントエンド**

```bash
npm --workspace=web run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

両方が起動したら、次の応答に `"agyMode":"mock"` があることを確認し、Windowsのブラウザーで **http://127.0.0.1:5173** を開きます。3000はAPIとWebSocketの転送先です。他のサービスが3000や5173を使っている場合は、片方だけポートを変えず、競合しない環境で試してください。既存版も同じホスト名で開いている場合は別のブラウザープロファイルを使います。ポートが異なってもCookieは分離されません。

```bash
curl -fsS http://127.0.0.1:5173/api/health
```

## 3. 試用する

試用専用のユーザーを新規登録し、Antigravityの初期画面で **Gemini API Key** タブに `mock-preview` と入力します。これはモック用の文字列です。Google認証を開始したり、実際の鍵や本番用のパスワードを入力したりしないでください。チャットで短いメッセージを送ると、模擬応答と画面操作を確認できます。応答品質や実 `agy` の動作を確認する手順ではありません。

## 4. 地図・タイマー・暗記カード・3D・比較表を試す

モックは入力した文を返信に引用します。下の内容を**空行も含めてそのまま**新規チャットの入力欄に貼り、送信してください。返信に操作できるウィジェットが出ます。東京駅を選び、タイマーを開始し、カードをめくり、3次元図を回転し、比較表で2件以上を選べます。通常の文章を送るだけでは、これらのUIは表示されません。

```text
オフラインUI試用

<ui>
<ui:map title="駅の位置" markers={[{"label":"大阪駅","lat":34.7025,"lng":135.4959},{"label":"東京駅","lat":35.6812,"lng":139.7671}]} />
<ui:timer label="5秒タイマー" durationSeconds={5} />
<ui:flashcard front="猫" back="Cat" />
<ui:plot_3d title="3次元の観測地点" points={[{"x":0,"y":0,"z":0,"label":"起点"},{"x":2,"y":4,"z":1,"label":"高台"},{"x":4,"y":1,"z":3,"label":"湖畔"}]} segments={[{"from":0,"to":1},{"from":1,"to":2}]} />
<ui:data_table compareBy="id" columns={[{"key":"place","label":"地点"},{"key":"score","label":"観測値","format":"number"}]} rows={[{"id":"a","place":"起点","score":17},{"id":"b","place":"高台","score":32},{"id":"c","place":"湖畔","score":24}]} />
</ui>

試用おわり
```

終了するときは両端末で `Ctrl+C`。試用データは展開先の `data/` に残ります。LAN公開や外部転送は不要です。

**確認済みの範囲：** Linux上の一時DBで登録と `mock-preview` による認証を確認し、Chromiumで上記サンプルの送信・表示・操作を確認しました。外部APIは使っていません。Windows／WSL2実機でのZIP展開・上記起動手順・Windowsブラウザーへの転送は未実測です。
