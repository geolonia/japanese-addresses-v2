#!/bin/bash
# 配信後に、api/ja.json と公開 URL の ja.json が配信元と同じ meta.updated になったかを確かめる。
# 使い方: deploy/05_verify_promote.sh <配信元>
set -euo pipefail

BUCKET="${BUCKET:-japanese-addresses-v2.geoloniamaps.com}"
PUBLIC="${PUBLIC:-https://japanese-addresses-v2.geoloniamaps.com}"
SOURCE="${1:?usage: $0 <source>}"

want="$(aws s3 cp "s3://$BUCKET/$SOURCE/ja.json" - | jq -r .meta.updated)"
origin="$(aws s3 cp "s3://$BUCKET/api/ja.json" - | jq -r .meta.updated)"
if [ "$origin" != "$want" ]; then
  echo "api/ja.json の meta.updated が $origin で、配信元の $want と違います" >&2
  exit 1
fi

# Cloudflare の削除が全拠点に届くまで少し待つことがある
for i in $(seq 1 10); do
  # 一時的な通信の失敗では止めず、次の周回で取り直す
  public="$(curl -fsS "$PUBLIC/api/ja.json?verify=$(date +%s)" | jq -r .meta.updated || true)"
  edge="$(curl -fsS "$PUBLIC/api/ja.json" | jq -r .meta.updated || true)"
  if [ "$public" = "$want" ] && [ "$edge" = "$want" ]; then
    echo "公開 URL の ja.json は meta.updated=$want です"
    exit 0
  fi
  sleep 15
done
echo "公開 URL の ja.json が meta.updated=$want になりません（origin: $public, cache: $edge）" >&2
exit 1
