#!/bin/bash
# staging/<run_id>/api/stats.json と、配信中の api/stats.json を並べた Markdown を標準出力に書く。
# 使い方: deploy/04_summarize_staging.sh staging/<run_id>/api
set -euo pipefail

BUCKET="${BUCKET:-japanese-addresses-v2.geoloniamaps.com}"
PUBLIC="${PUBLIC:-https://japanese-addresses-v2.geoloniamaps.com}"
STAGING="${1:?usage: $0 staging/<run_id>/api}"

new="$(aws s3 cp "s3://$BUCKET/$STAGING/stats.json" -)"
old="$(aws s3 cp "s3://$BUCKET/api/stats.json" -)"

echo "### staging に置きました"
echo
echo "- 確かめる URL: \`$PUBLIC/$STAGING/ja.json\`（normalize-japanese-addresses の \`config.japaneseAddressesApi\` には \`$PUBLIC/$STAGING/ja\` を指定する）"
echo "- 配信するときは Promote Data を \`$STAGING\` で実行する"
echo
echo "| 項目 | 配信中 | staging | 差 |"
echo "|---|---:|---:|---:|"
jq -r -n --argjson old "$old" --argjson new "$new" '
  ($old + $new) | keys_unsorted[] as $k
  | "| \($k) | \($old[$k] // "-") | \($new[$k] // "-") | \(if ($old[$k] | type) == "number" and ($new[$k] | type) == "number" then ($new[$k] - $old[$k]) else "-" end) |"'
