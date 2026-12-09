#!/bin/bash
# out/api/ を s3://$BUCKET/<prefix>/ に上げる。
# 使い方: deploy/01_sync_to_s3.sh staging/<run_id>/api
#
# 本番の api/ には直接上げない。作ったデータは staging/ に置き、確かめてから
# deploy/03_promote.sh で api/ に複製する。
#
# ja.json は最後に上げる。normalize-japanese-addresses は ja.json の meta.updated を
# 町字 JSON と .txt の URL の ?v= に使うので、ja.json が先に新しくなると、
# 新しい ?v= で古いファイルが取得されてキャッシュされる。
set -euo pipefail

BUCKET="${BUCKET:-japanese-addresses-v2.geoloniamaps.com}"
DEST="${1:?usage: $0 <prefix, e.g. staging/<run_id>/api>}"
if [[ ! "$DEST" =~ ^staging/[0-9]+/api$ ]]; then
  echo "prefix must be staging/<run_id>/api: $DEST" >&2
  exit 1
fi
SRC="$(dirname "$0")/../out/api"
test -f "$SRC/ja.json"

aws s3 sync --only-show-errors \
  --cache-control="max-age=86400, public" \
  --exclude="*" \
  --include="*.txt" \
  --content-type="text/plain; charset=utf-8" \
  "$SRC/" "s3://$BUCKET/$DEST/"
aws s3 sync --only-show-errors \
  --cache-control="max-age=86400, public" \
  --exclude="*" \
  --include="*.json" \
  --exclude="ja.json" \
  --content-type="application/json; charset=utf-8" \
  "$SRC/" "s3://$BUCKET/$DEST/"
aws s3 cp --only-show-errors \
  --cache-control="max-age=86400, public" \
  --content-type="application/json; charset=utf-8" \
  "$SRC/ja.json" "s3://$BUCKET/$DEST/ja.json"
