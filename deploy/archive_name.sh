#!/bin/bash
# アーカイブのファイル名 api-<YYYYMMDDHHmm>.tar.zst を標準出力に書く(01a と 01b が使う)。
# 日時は out/api/ja.json の meta.built を日本時間にしたもの。built と同じ時刻の
# meta.updated(epoch 秒)から求めるので、実行環境のタイムゾーンによらず同じ名前になる。
set -euo pipefail

JA_JSON="$(dirname "$0")/../out/api/ja.json"
if [ ! -f "$JA_JSON" ]; then
  echo "$JA_JSON がありません。run:all を先に実行してください" >&2
  exit 1
fi
jq -er '.meta.updated | numbers | . + 9 * 3600 | strftime("api-%Y%m%d%H%M.tar.zst")' "$JA_JSON"
