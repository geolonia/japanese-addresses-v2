#!/bin/bash
# api/v1/ のうち、?v= を付けずに読まれる JSON を Cloudflare のキャッシュから消す。
# --dryrun を付けると、送る内容を表示するだけで、削除はしない。
#
# 町字 JSON と .txt は、normalize-japanese-addresses が ?v=<ja.json の meta.updated> を付けて読み、
# 更新のたびに別の URL になるので含めない。
# purge_everything は、同じゾーンを使う他のサービスのキャッシュも消えるので使わない。
set -euo pipefail

BASE_URL="https://japanese-addresses-v2.geoloniamaps.com/api/v1"
PREFS="北海道 青森県 岩手県 宮城県 秋田県 山形県 福島県 茨城県 栃木県 群馬県 埼玉県 千葉県
東京都 神奈川県 新潟県 富山県 石川県 福井県 山梨県 長野県 岐阜県 静岡県 愛知県 三重県
滋賀県 京都府 大阪府 兵庫県 奈良県 和歌山県 鳥取県 島根県 岡山県 広島県 山口県 徳島県
香川県 愛媛県 高知県 福岡県 佐賀県 長崎県 熊本県 大分県 宮崎県 鹿児島県 沖縄県"

# 50 件。1 リクエストの上限は、Free プランで 100 件
# https://developers.cloudflare.com/cache/how-to/purge-cache/
BODY="$(jq -n --arg base "$BASE_URL" --arg prefs "$PREFS" '{
  files: (
    ["ja.json", "sources.json", "stats.json"]
    + ($prefs | [splits("\\s+")] | map("ja/\(@uri).json"))
    | map("\($base)/\(.)")
  )
}')"

if [ "${1:-}" = "--dryrun" ]; then
  echo "$BODY"
  exit 0
fi

RES="$(curl -sS --request POST \
  --url "https://api.cloudflare.com/client/v4/zones/${CLOUDFLARE_ZONE_ID}/purge_cache" \
  --header 'Content-Type: application/json' \
  --header "Authorization: Bearer ${CLOUDFLARE_TOKEN}" \
  --data "$BODY")"
echo "$RES"
if ! jq -e '.success == true' <<<"$RES" >/dev/null; then
  echo "Cloudflare のキャッシュを消せませんでした" >&2
  exit 1
fi
