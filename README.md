# Geolonia 住所データツール v2

[![NPM Version](https://img.shields.io/npm/v/%40geolonia%2Fjapanese-addresses-v2)](https://www.npmjs.com/package/@geolonia/japanese-addresses-v2)

全国の住所データを HTTP API として公開するためのツールを公開いたします。

本データは、デジタル庁が整備する「[アドレス・ベース・レジストリ](https://www.digital.go.jp/policies/base_registry_address)」を元に加工し、様々なアプリケーションから便利に使えるように整理したものとなります。

以前、「[Geolonia 住所データ](https://github.com/geolonia/japanese-addresses)」を管理していましたが、v2は従来版と比べて下記の違いがあります。

* 住居表示住所データに対応（番地・号までのデータが含まれる）
* 地番住所データに対応（住居表示住所が導入されていない地域のデータが含まれる）

[リリースノート](https://github.com/geolonia/japanese-addresses-v2/releases)

## API

このデータを使用した API をご提供しています。現在、制限無しで無料公開をしていますが、様子を見ながら公開の停止や変更などを行うことがあります。商用稼働は、ご自身でデータを作成しホスティングすることを強くおすすめします。 Geolonia では有償で管理・ホスティングするサービスがありますので、ご利用の方はお問い合わせください。

配信先は、データの形式の版ごとに分かれています。

| URL | 内容 |
| --- | --- |
| `https://japanese-addresses-v2.geoloniamaps.com/api/v1/` | この README で説明している形式です。**準備中で、まだ配信していません。** |
| `https://japanese-addresses-v2.geoloniamaps.com/api/` | v1 より前の形式です。都道府県と市区町村の `code` が数値であるなど、この README の説明と違うところがあります。 |

### 都道府県・市区町村エンドポイント

```
https://japanese-addresses-v2.geoloniamaps.com/api/v1/ja.json
```

例: [https://japanese-addresses-v2.geoloniamaps.com/api/v1/ja.json](https://japanese-addresses-v2.geoloniamaps.com/api/v1/ja.json)

```
{ "meta": { "updated": 00000, "built": "…", "source": { "last_modified": "…", "digest": "…" } }, "data": [
  {
	"code": "010006",
	"pref": "北海道",
	"point": [
	  141.347906782,
	  43.0639406375
	]
	"cities": [
	  {
		"code": "011011",
		"city": "札幌市",
		"ward": "中央区",
		"point": [
		  141.35389,
		  43.061414
		]
	  },
	  ...
	]
  },
  ...
```

`meta` の読み方:

* `updated` はビルド開始時刻(Unix 時刻・秒)です。元データの版ではありません。`built` は同じ時刻を ISO 8601(UTC)で表したものです。
* 元データ(ABR)の版は `source.last_modified`(使った zip の最も新しい更新日時)と `source.digest`(使った zip の一覧のハッシュ。sha256)で表します。
* 日時は文字列ではなく、日時として比べてください(表記の形が変わっても比べられるように)。

`ja.json` の `source` は、使った zip 全体の版です。市区町村ごとの JSON(町字エンドポイント)の `source` は、その市区町村の都道府県単位・市区町村単位の zip だけの版です。住居表示・地番の zip は、その市区町村の `-住居表示.txt` または `-地番.txt` があるときだけ、市区町村の `source` に数えます。`-住居表示.txt` は街区マスターと住居マスターから作るので、どちらの zip も数えます。`source` は `run:10` が加えます(`run:02` だけでは `updated` と `built` だけが書かれます)。

### 元データ一覧エンドポイント

```
https://japanese-addresses-v2.geoloniamaps.com/api/v1/sources.json
```

`ja.json` のビルドに使った zip の一覧です。`meta` は `ja.json` と同じです。`path` の昇順に並びます。

```
{ "meta": { "updated": 00000, "built": "…", "source": { "last_modified": "…", "digest": "…" } }, "data": [
  { "path": "mt_town/pref/mt_town_pref13.csv.zip", "title": "東京都 町字マスター", "last_modified": "2026-12-17T08:38:01.000Z" },
  ...
```

### 町字エンドポイント

```
https://japanese-addresses-v2.geoloniamaps.com/api/v1/ja/<都道府県名>/<市区町村名>.json
```

※ 都道府県名及び市区町村名は URL エンコードを行ってください。

例: [https://japanese-addresses-v2.geoloniamaps.com/api/v1/ja/%E6%9D%B1%E4%BA%AC%E9%83%BD/%E6%96%B0%E5%AE%BF%E5%8C%BA.json](https://japanese-addresses-v2.geoloniamaps.com/api/v1/ja/%E6%9D%B1%E4%BA%AC%E9%83%BD/%E6%96%B0%E5%AE%BF%E5%8C%BA.json)

```
{ "meta": { "updated": 00000, "built": "…", "source": { "last_modified": "…", "digest": "…" } }, "data": [
  ...
  // 地番情報なしの住居表示未実施大字「新宿区北町」
  {"machiaza_id":"0001000","oaza_cho":"北町","point":[139.735037,35.69995]},

  // 地番情報ありの住居表示実施「新宿区新宿３丁目」
  {"machiaza_id":"0020003","oaza_cho":"新宿","chome":"３丁目","rsdt":1,"point":[139.703563,35.691227],"csv_ranges":{"住居表示":{"start":151421,"length":19193},"地番":{"start":189779,"length":8895}}},
  ...
```

`chome` は ABR の表記のままです。算用数字(`３丁目`)と漢数字(`三丁目`)のどちらもあるので、丁目の番号で比べるときは `chome_n` を使ってください。

`rsdt` は住居表示の実施状況です。

| 値 | 意味 |
| --- | --- |
| 省略 | 住居表示を実施していない(地番のみ) |
| `1` | 住居表示を実施している |
| `2` | 町字の中に、住居表示を実施している区域と実施していない区域が混在している |

`rsdt` が `1` か `2` の町字には、原則として住居表示のデータ(`csv_ranges` の `住居表示`)があります(`run:11_fix_rsdt_flags` で補正します)。

### 注意

* 町丁目エンドポイントは、すべての地名を網羅しているわけではありません。
* アドレス・ベース・レジストリの整備状況によって、住居表示が実施されている町字でも住居表示住所のデータが無い場合や、地番住所のデータが無い場合があります。また、住居表示や地番の文字列が存在しても位置情報データがまだ存在しないケースもあります。

## 住所データ・ API のビルド

```shell
$ git clone git@github.com:geolonia/japanese-addresses-v2.git
$ cd japanese-addresses-v2
$ npm install
$ npm run run:all # APIを全て生成する

# オプション
$ npm run run:00_download_latest # ABRのzipを取得してキャッシュを最新にする(01〜04 の前に必要)
$ npm run run:01_make_prefecture_city # 都道府県・市区町村のみ作成
$ npm run run:02_make_machi_aza # 町字API作成
$ npm run run:03_make_rsdt # 住居表示住所API作成
$ npm run run:04_make_chiban # 地番住所API作成
$ npm run run:10_refresh_csv_ranges # 町字APIのCSVレンジを更新 (01〜04 を先に実行しておく必要があります)
$ npm run run:11_fix_rsdt_flags # 町字APIの rsdt を住居表示データに合わせて補正 (01〜03 を先に実行しておく必要があります)
$ npm run run:99_create_stats # 統計情報を作成
```

`run:00_download_latest` は、フィードの最終更新日が変わった zip だけを取得し直し、`cache/` に zip とマニフェスト(`manifest.json`)を置きます。`run:01` 〜 `run:04` はネットワークにつながず、`cache/` に置かれた zip とマニフェストだけを読みます。そのため、`run:01` 〜 `run:04` を実行する前に、同じ settings(`lgCodes`)で `run:00_download_latest` を実行しておく必要があります(settings が違うとエラーになります)。市区町村マスターにある市区町村の、地番か地番の位置参照拡張の zip がフィードに無いときは、警告を出して続けます(配信されていないと分かっている市区町村は除きます。一覧は `src/lib/expected_city_zips.ts` にあります)。

`run:10` と `run:11` は、町字名で `-住居表示.txt`・`-地番.txt` と突き合わせます。町字名の表記が変わる版に上げたときは、`run:02` 〜 `run:04` をすべて実行し直してから、`run:10` と `run:11` を実行してください。一部だけやり直すと、エラーにならないまま、CSV レンジや `rsdt` が欠けることがあります。

`run:01` は `ja.json` にビルド時刻と元データの版(`meta`)を書き、`run:02` はその `ja.json` からビルド時刻を読むため、`run:02_make_machi_aza` の前に `run:01` を実行しておく必要があります。`run:01`、`run:03`、`run:04` は互いに独立して実行できます。町字マスターもキャッシュから読むため、`run:03_make_rsdt` と `run:04_make_chiban` に `run:02_make_machi_aza` の出力は必要ありません。

一方 `run:10_refresh_csv_ranges` は、`run:01` が生成する `ja.json`、`run:02` が生成する `{市区町村}.json`、`run:03` と `run:04` が生成する `.txt` ファイルをすべて参照します。`.txt` ファイルが無い市区町村にも、`meta`(`updated`・`built`・`source`)は書かれます(CSV レンジだけが付きません)。スキップされるのは、`lgCodes` の対象外の市区町村と、`run:02` の JSON が無い市区町村だけです。そのため、`run:03` と `run:04` を実行していないと、CSV レンジが付かないまま処理が完了します。次の場合はエラーになります。

* `run:01` の実行後にマニフェストが変わった場合(`run:01` からやり直してください)
* `ja.json` の `code` が 6 桁の文字列でない場合。`code` を数値で書いていた前の版で作った `ja.json` が残っているときです(`run:01` からやり直してください。`run:02` も同じ理由で止まります)
* `.txt` ファイルはあるのに、その zip がマニフェストにない場合(前のビルドの `.txt` が残っているときは削除してください)

`run:01` をやり直すと、新しいビルドになります(`updated` が変わります)。そのあとは `run:02` 〜 `run:04` もやり直してから `run:10_refresh_csv_ranges` を実行してください。`run:10` が照合するのは `ja.json` とマニフェストだけで、`{市区町村}.json` と `.txt` がどのビルドで作られたかは確かめません。`run:02` 〜 `run:04` をやり直さないと、前のビルドのデータに今回の `meta` が書かれます。`run:00_download_latest` をやり直した場合も、`run:01` からやり直してください。

`run:11_fix_rsdt_flags` は、`run:02` が町字マスターから決めた `{市区町村}.json` の `rsdt` を、`run:03` が生成する `-住居表示.txt` の実データに合わせて補正します。`-住居表示.txt` に町字のデータがあるのに `rsdt` が無ければ `1` にし、データが無いのに `rsdt` が `1` か `2` であればキーを消します。データがある町字の `1` と `2` はそのまま残すため、`2`(混在)は `run:02` でしか付きません。`-住居表示.txt` のヘッダーは町字名だけで町字を表すため、同じ市区町村に同じ名前の町字が複数あるときは `1` にする補正をしません。`run:02` は `rsdt` を町字マスターの値で書き直すので、`run:02` をやり直したときは `run:11` もやり直してください。`run:03` より先に `run:11` を実行すると、`2` のキーも消えます。そのあと `run:03` と `run:11` をやり直しても `1` になり、`2` には戻らないので、`run:02` からやり直してください。`run:10` は `rsdt` を変えないため、`run:10` と `run:11` はどちらを先に実行しても同じ結果になります。

`run:03` と `run:04` は、`.txt` を一時ファイル(`.txt.tmp`)に書いてから正式な名前に変えます。途中で強制終了しても、書きかけの `.txt` は残りません。残った `.txt.tmp` は、次に同じ市区町村を書くときに消えます。

`run:03` と `run:04` は、今回出力しなかった市区町村の `.txt` を消しません。元データからある市区町村の住居表示や地番の行がなくなっても、前のビルドの `.txt` が残り、`run:10` はその CSV レンジに今回の `meta` を付けます。前のビルドの残りを確実に避けるには、`out/api` を消してから `run:01` からやり直してください。

### APIビルド設定

`settings.json` に設定を入れてください。内容は `src/lib/settings.ts` を参照してください。

例えば、出力を北海道にしぼりたい場合は下記のように設定してください。

```json
{
	"lgCodes": ["^01"]
}
```

### 並列実行(ワーカー数)

`run:02`、`run:03`、`run:10`、`run:11`、`run:99` は都道府県ごとに、`run:04` は市区町村ごとに、複数のワーカー(worker_threads)で並列に処理します。ワーカー数の既定値は「CPU のコア数 − 1」です。ただし、メモリ 1.5GB あたり 1 ワーカーまでに抑え、最小は 1 です(コンテナにメモリの上限があれば、その値で計算します)。処理する都道府県や市区町村の数より多くは起動しません。環境変数 `ABR_WORKERS` で変えられます(`ABR_WORKERS` で指定した値は、メモリでは抑えません)。1 以上の整数でない値を指定すると、警告を出して既定値を使います。

```shell
$ ABR_WORKERS=4 npm run run:all
```

10 コア・メモリ 16GB の Mac で全国を処理したとき(ワーカー数 9)、最大のメモリ使用量は `run:04` で約 7.5GB、`run:03` で約 3〜8GB でした(どのタスクが同時に走るかと GC の時機で、計測ごとに変わります)。`run:04` は zip の大きい市区町村から配るため、始めのうちは大きい市区町村が同時に走り、1 ワーカーあたりの使用量が目安の 1.5GB を超えることがあります。メモリの少ない環境では `ABR_WORKERS` を減らしてください。

ワーカー 1 つのヒープには 3GB の上限があり、超えるとエラーで止まります(超え方によっては、案内なしにプロセスごと落ちることがあります)。Node を `--max-old-space-size` 付きで起動すると、3GB の代わりにその値がワーカー 1 つずつの上限になります。シェルや CI で `NODE_OPTIONS` に常に設定している場合も同じです。

`run:04` は全国の町字マスターをメインスレッドに読み込み、ヒープを約 1.6GB 使います。Node の既定のヒープの上限はメモリの量で決まり、メモリが 16GB 未満のマシンでは 4GB を下回ります(8GB で約 2GB)。16GB 未満のマシンで全国を処理するときは余裕が少ないため、ヒープが足りなくなったら `NODE_OPTIONS=--max-old-space-size=4096` を付けてください。

### アーカイブファイル作成

`deploy/01a_create_archive.sh` は、`out/api` をまとめた `out/api-<YYYYMMDDHHmm>.tar.zst` を作ります。名前の日時は、`ja.json` の `meta.built` を日本時間にしたものです。例えば `built` が `2026-12-25T07:56:00.000Z` なら、`api-202612251656.tar.zst` になります。

配信用のアーカイブは `https://japanese-addresses-v2.geoloniamaps.com/experimental/v1/` の下に、この名前で置きます(`api/v1/` と同じく準備中です)。`run:01` からやり直すと別の名前になり、前のアーカイブは残ります。`run:01` をやり直さずに作り直したときと、同じ分のうちに `run:01` をやり直したときは、同じ名前になり、前のアーカイブを上書きします。

### 手元で作ったデータの配信(メンテナー向け)

手元で作ったデータを、AWS CLI で `api/v1/` に配信する手順です。[AWS CLI](https://aws.amazon.com/jp/cli/)、`jq`、`zstd`、`curl` と、配信先の S3 バケットに書き込める AWS の認証情報が必要です。

1. 全国のデータを作ります。`settings.json` などで `lgCodes` をしぼっていると、しぼったままの `ja.json` が配信されるので、設定を外してください。前のビルドの残りを配信しないように、`out/api` は消してから作ります。

    ```shell
    $ rm -rf ./out/api
    $ npm run run:all
    ```

2. 上げるファイルと配信先を確かめます。`--dryrun` を付けると、S3 には書き込みません。

    ```shell
    $ export AWS_PROFILE=<プロファイル名>
    $ ./deploy/01_sync_to_s3.sh --dryrun
    ```

3. データを配信します。`ja.json` は最後に上がります。途中で失敗したときは、同じコマンドをもう一度実行してください。

    ```shell
    $ ./deploy/01_sync_to_s3.sh
    ```

4. Cloudflare のキャッシュから `api/v1/` 以下をすべて消します。`--dryrun` を付けると、送る内容を表示するだけで、削除はしません。

    ```shell
    $ export CLOUDFLARE_ZONE_ID=<ゾーン ID>
    $ export CLOUDFLARE_TOKEN=<キャッシュを削除できる API トークン>
    $ ./deploy/02_clear_cloudflare_cache.sh
    ```

5. アーカイブを作り、配信します。`01b_upload_archive.sh` にも `--dryrun` を付けられます。

    ```shell
    $ ./deploy/01a_create_archive.sh
    $ ./deploy/01b_upload_archive.sh
    ```

キャッシュを消しても、利用者のブラウザのキャッシュは最大 24 時間残ります。

### API の構成

```shell
└── api
    ├── ja
    │   │── {都道府県名}
    │   │   ├── {市区町村名}-住居表示.txt
    │   │   ├── {市区町村名}-地番.txt
    │   │   └── {市区町村名}.json     # 町字一覧
    │   └── {都道府県名}.json         # 市区町村一覧
    ├── ja.json                     # 都道府県と市区町村の一覧
    └── sources.json                # ビルドに使った zip の一覧
```

各ファイルの詳細な仕様は、 `src/data.ts` の型定義を参照してください。

#### `txt` ファイル内のフォーマットについて

`-地番.txt` と `-住居表示.txt` は容量節約のため、市区町村の住所を全て一つのファイルに集約するものです。そのテキストファイルのフォーマットは下記となります。


```
<町字1>,<start byte position>,<length in bytes>
<町字2>,<start byte position>,<length in bytes>
...
=END=
<padding>地番,<町字1>
prc_num1,prc_num2,prc_num3,lng,lat
1,,,<経度>,<緯度>
...
```

論理的な構造としては

1. ファイル全体のヘッダー
	1. ファイル内の町字（丁目、小字含む）一覧
		1. それぞれのデータのバイトレンジ（開始バイト数、容量バイト数）
1. 町字データ（ループ）
	1. 町字データのヘッダー
		1. 地番・住居表示か
		1. カラム名定義
	1. 住所・位置情報データ

ヘッダーは5万バイトの倍数となります。末尾に `=END=` を挿入し、残りを `0x20` (半角スペース)で埋めます。クライアントは `=END=` を確認できるまで、5万バイトずつ読み込むことをおすすめします。

#### `-住居表示.txt` の街区行について

`-住居表示.txt` には、住居ごとの行(住居行)のほかに、街区ごとの行(街区行)が入ります。街区行は、住居番号(`rsdt_num`)と住居番号2(`rsdt_num2`)が空の行で、位置情報は街区の代表点です。町字の中では、街区ごとに街区行を 1 行書き、そのあとにその街区の住居行を続けます。ただし、街区符号(`blk_num`)の無い街区には街区行を書かず、住居行だけを書きます。

```
住居表示,白山１丁目
blk_num,rsdt_num,rsdt_num2,lng,lat
1,,,139.752249,35.715299
1,1,,139.752436911,35.715149108
1,2,,139.752307297,35.715119856
...
2,,,139.752702,35.715352
...
```

住居のデータが無く、街区のデータだけがある町字にも、街区行だけの町字データがあります。

```
住居表示,浜離宮庭園
blk_num,rsdt_num,rsdt_num2,lng,lat
1,,,139.763515,35.660129
```

街区マスターの位置参照拡張には、1 つの街区に代表点が複数あることがあります。その場合は、元データで最初に出てくる代表点を使います。

また、 `api/ja/{都道府県名}/{市区町村名}.json` の町字エンドポイントにも、町字ごとの `csv_ranges` として同じ情報が入っています。`start` はその町字の住所・位置情報データが始まるバイト位置、 `length` はそのデータのバイト長です (ヘッダー自体の範囲ではありません)。町字エンドポイントを既に読み込まれている場合は、ヘッダーを読まずにこちらをそのまま利用することをおすすめしております。

## 出典

本データは、「[アドレス・ベース・レジストリ](https://dataset.address-br.digital.go.jp)」（デジタル庁）をもとに株式会社 Geolonia が作成したものです。

上記のデータを元に、毎月 Geolonia にて更新作業を行っています。

## 貢献方法

* 本データ・ツールに不具合がある場合には、[Issue](https://github.com/geolonia/japanese-addresses-v2/issues) または[プルリクエスト](https://github.com/geolonia/japanese-addresses-v2/pulls)にてご報告ください。

## japanese-addresses-v2を使っているプロジェクト

* [normalize-japanese-addresses](https://github.com/geolonia/normalize-japanese-addresses) 日本の住所を正規化するライブラリ

## スポンサー

* [一般社団法人 不動産テック協会](https://retechjapan.org/)

## 関連情報

* [【プレスリリース】不動産テック協会、Geolonia と共同で不動産情報の共通 ID 付与の取り組みを開始](https://retechjapan.org/news/archives/pressrelease-20200731/)
* [【プレスリリース】日本全国の住所マスターデータをオープンデータとして無料公開](https://geolonia.com/pressrelease/2020/08/05/japanese-addresses.html)

## ライセンス

Geolonia 住所データのライセンスは以下のとおりです。

[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/deed.ja)

注: リポジトリに同梱されているデータ生成用のスクリプトのライセンスは MIT ライセンスとします。
