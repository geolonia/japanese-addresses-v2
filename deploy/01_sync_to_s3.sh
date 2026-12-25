#!/bin/bash
# out/api/ を s3://japanese-addresses-v2.geoloniamaps.com/api/v1/ に上げる。
# 引数は aws にそのまま渡す。例: ./deploy/01_sync_to_s3.sh --dryrun
#
# api/ の直下(v1 より前の形式)には書き込まない。
#
# ja.json は最後に上げる。normalize-japanese-addresses は ja.json の meta.updated を
# 町字 JSON と .txt の URL の ?v= に使うので、ja.json が先に新しくなると、
# 新しい ?v= で古いファイルが取得されてキャッシュされる。
set -euo pipefail

cd "$(dirname "$0")/.."
SRC="./out/api"
DEST="s3://japanese-addresses-v2.geoloniamaps.com/api/v1"

# stats.json は最後の run:99 が書くので、run:all が途中で止まったデータを配信しない目印にする
for f in ja.json stats.json; do
  if [ ! -f "$SRC/$f" ]; then
    echo "$SRC/$f がありません。run:all を最後まで実行してください" >&2
    exit 1
  fi
done

aws s3 sync \
  --cache-control="max-age=86400, public" \
  --exclude="*" \
  --include="*.txt" \
  --content-type="text/plain; charset=utf-8" \
  "$@" \
  "$SRC/" "$DEST/"
aws s3 sync \
  --cache-control="max-age=86400, public" \
  --exclude="*" \
  --include="*.json" \
  --exclude="ja.json" \
  --content-type="application/json; charset=utf-8" \
  "$@" \
  "$SRC/" "$DEST/"
aws s3 cp \
  --cache-control="max-age=86400, public" \
  --content-type="application/json; charset=utf-8" \
  "$@" \
  "$SRC/ja.json" "$DEST/ja.json"
