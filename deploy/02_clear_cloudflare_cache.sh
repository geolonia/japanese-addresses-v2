#!/bin/bash
# Cloudflare から api/ja.json だけを消す。
# normalize-japanese-addresses は ja.json の meta.updated を町字 JSON と .txt の URL の ?v= に使うので、
# ja.json が新しくなれば、ほかのファイルは新しい URL で取り直される。
set -euo pipefail

: "${CLOUDFLARE_ZONE_ID:?}" "${CLOUDFLARE_TOKEN:?}"

res="$(curl -sS --request POST \
      --url "https://api.cloudflare.com/client/v4/zones/$CLOUDFLARE_ZONE_ID/purge_cache" \
      --header 'Content-Type: application/json' \
      --header "Authorization: Bearer ${CLOUDFLARE_TOKEN}" \
      --data '{
        "files": [
          "https://japanese-addresses-v2.geoloniamaps.com/api/ja.json",
          "https://japanese-addresses-v2.geoloniamaps.com/api/sources.json"
        ]
      }')"
if [ "$(echo "$res" | jq -r .success)" != "true" ]; then
  echo "Cloudflare のキャッシュを消せませんでした: $res" >&2
  exit 1
fi
echo "Cloudflare から api/ja.json を消しました"
