#!/bin/bash
# s3://$BUCKET/<source>/ を本番の s3://$BUCKET/api/ に複製する。作り直さず、確かめたものをそのまま配信する。
# 使い方: deploy/03_promote.sh staging/<run_id>/api   # 作ったデータを配信する
#         deploy/03_promote.sh backup/<name>           # 配信前の状態に戻す
#
# 1. 今の api/ を backup/api-<UTC 時刻>/ に複製する（戻すための控え）
# 2. ja.json 以外を api/ に複製する
# 3. ja.json を最後に複製する（理由は 01_sync_to_s3.sh を参照）
# Cloudflare の ja.json の削除は 02_clear_cloudflare_cache.sh で行う。
#
# aws s3 sync は使わない。sync は大きさと更新時刻で比べるので、戻すときに
# 大きさが同じで控えの方が古いファイルを飛ばしてしまう。
# 元に無いファイルは api/ から消さない（古い URL は引き続き取得できる）。
set -euo pipefail

BUCKET="${BUCKET:-japanese-addresses-v2.geoloniamaps.com}"
SOURCE="${1:?usage: $0 <staging/<run_id>/api | backup/<name>>}"
if [[ ! "$SOURCE" =~ ^(staging/[0-9]+/api|backup/api-[0-9A-Za-z-]+)$ ]]; then
  echo "source must be staging/<run_id>/api or backup/api-<name>: $SOURCE" >&2
  exit 1
fi
aws s3api head-object --bucket "$BUCKET" --key "$SOURCE/ja.json" >/dev/null

BACKUP="backup/api-$(date -u +%Y%m%dT%H%M%SZ)"
echo "backing up api/ to $BACKUP/"
aws s3 cp --recursive --only-show-errors "s3://$BUCKET/api/" "s3://$BUCKET/$BACKUP/"

echo "copying $SOURCE/ to api/ (ja.json last)"
aws s3 cp --recursive --only-show-errors --exclude="ja.json" "s3://$BUCKET/$SOURCE/" "s3://$BUCKET/api/"
aws s3 cp --only-show-errors "s3://$BUCKET/$SOURCE/ja.json" "s3://$BUCKET/api/ja.json"

# 作ったデータのアーカイブがあれば、experimental/ の配布物も差し替える（戻すときは差し替えない）
if [[ "$SOURCE" == staging/* ]]; then
  ARCHIVE="${SOURCE%/api}/api.tar.zst"
  if aws s3api head-object --bucket "$BUCKET" --key "$ARCHIVE" >/dev/null 2>&1; then
    aws s3 cp --only-show-errors "s3://$BUCKET/$ARCHIVE" "s3://$BUCKET/experimental/api.tar.zst"
  fi
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### 配信しました"
    echo "- 配信元: \`$SOURCE\`"
    echo "- 配信前の控え: \`$BACKUP\`（戻すときは Promote Data をこの値で実行する）"
  } >> "$GITHUB_STEP_SUMMARY"
fi
