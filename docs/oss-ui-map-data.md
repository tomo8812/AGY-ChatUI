# オフライン地図の陸地データを再生成する

`web/src/components/shared-ui/diagram/earth-50m.json` は、[Natural Earth](https://www.naturalearthdata.com/about/terms-of-use/) の公開領域データを [world-atlas 2.0.2](https://www.npmjs.com/package/world-atlas/v/2.0.2) 経由で取得し、描画用のパスに変換したものです。入力は `world-atlas/land-50m.json`、変換には [topojson-client 3.1.0](https://www.npmjs.com/package/topojson-client/v/3.1.0) を使います。いずれも生成時のみ必要で、アプリのランタイム依存には追加しません。出力には world-atlas の ISC 著作権表示と許諾文をそのまま含めます。

## 生成と照合

リポジトリのルートから Bash で実行します。依存の取得とファイルの生成は一時ディレクトリに限り、コミット済みの地図は上書きしません。Linux では `sha256sum`、macOS では `shasum -a 256` を使います。

```bash
repo="$(pwd -P)"
scratch="$(mktemp -d)"
cd "$scratch"
npm install --ignore-scripts --no-audit --no-fund --save-exact world-atlas@2.0.2 topojson-client@3.1.0
export EARTH_OUTPUT="$scratch/earth-50m.reproduced.json"
```

同じディレクトリで、以下のスニペットを `node` の標準入力に渡します（`node <<'NODE'` の直後に貼り付け、最後に行頭で `NODE` を入力します）。

```js
const fs = require('node:fs');
const tc = require('topojson-client');
const data = require('world-atlas/land-50m.json');
const land = tc.feature(data, data.objects.land);
const output = process.env.EARTH_OUTPUT;
if (!output) throw new Error('EARTH_OUTPUT must name a new output file');

let path = '';
for (const f of land.features) {
  const rings = f.geometry.type === 'MultiPolygon'
    ? f.geometry.coordinates.flat()
    : f.geometry.coordinates;
  for (const ring of rings) {
    let x, y, draw = '';
    for (const [lng, lat] of ring) {
      const u = Math.round((180 + lng) * 100);
      const v = Math.round((90 - lat) * 100);
      if (!draw) draw = 'M' + u + ' ' + v + 'l';
      else if (u !== x || v !== y) draw += ' ' + (u - x) + ' ' + (v - y);
      x = u;
      y = v;
    }
    if (draw.length > 13) path += draw + 'Z';
  }
}

fs.writeFileSync(output, JSON.stringify({
  source: 'Natural Earth v4.1.0 / world-atlas 2.0.2, equirectangular, 1/100 degree',
  license: fs.readFileSync(require.resolve('world-atlas/LICENSE'), 'utf8'),
  path,
}) + '\n', { flag: 'wx' });
```

```bash
original="$repo/web/src/components/shared-ui/diagram/earth-50m.json"
sha256sum node_modules/world-atlas/land-50m.json "$original" "$EARTH_OUTPUT"
cmp "$original" "$EARTH_OUTPUT"
```

| ファイル | SHA-256 |
| --- | --- |
| 入力 `world-atlas/land-50m.json` | `619477ff690c086885e45cb91707d783805561bd75ae8e437b7d4694b0204e0f` |
| 出力 `earth-50m.json` | `5ba13329cf7dde9c2cd1acc1af9f0ac497f06d31a871d1f99847e459a415719d` |

変換は正距円筒図法で、緯度・経度を 1/100 度刻みに丸めます。同じ座標が連続する場合は重複を除き、リングは相対座標パスで保存します。再生成結果が一致しない場合は、入力ハッシュと依存バージョンを先に確認してください。
