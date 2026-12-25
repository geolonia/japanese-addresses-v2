#!/bin/bash
# Cloudflare のキャッシュから api/v1/ 以下をすべて消す。
# --dryrun を付けると、送る内容を表示するだけで、削除はしない。
#
# URL を指定する方法(files)は使わない。Cloudflare は Origin ヘッダーの値ごとに別のキャッシュを
# 持つので、URL だけを指定すると、ブラウザから CORS で取得されたキャッシュが残る。
# purge_everything は、同じゾーンを使う他のサービスのキャッシュも消えるので使わない。
# https://developers.cloudflare.com/cache/how-to/purge-cache/purge_by_prefix/
set -euo pipefail

BODY='{"prefixes":["japanese-addresses-v2.geoloniamaps.com/api/v1"]}'

case "$#:${1:-}" in
  0:) ;;
  1:--dryrun) echo "$BODY"; exit 0 ;;
  *) echo "不明な引数です: $*(使えるのは --dryrun だけです)" >&2; exit 2 ;;
esac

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
