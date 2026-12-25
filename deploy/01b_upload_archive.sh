#!/bin/bash
# 01a が作ったアーカイブを experimental/v1/ に上げる。
# 引数は aws にそのまま渡す。例: ./deploy/01b_upload_archive.sh --dryrun
#
# 名前がビルドごとに違うので、前のアーカイブは残る。
set -euo pipefail

cd "$(dirname "$0")/.."
NAME="$(./deploy/archive_name.sh)"
if [ ! -f "out/$NAME" ]; then
  echo "out/$NAME がありません。deploy/01a_create_archive.sh を先に実行してください" >&2
  exit 1
fi

aws s3 cp \
  --content-type="application/zstd" \
  "$@" \
  "out/$NAME" "s3://japanese-addresses-v2.geoloniamaps.com/experimental/v1/$NAME"
