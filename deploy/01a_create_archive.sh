#!/bin/bash
# out/api/ から out/api-<YYYYMMDDHHmm>.tar.zst を作る。名前の決め方は archive_name.sh を参照。
set -euo pipefail

cd "$(dirname "$0")/.."
NAME="$(./deploy/archive_name.sh)"
cd out
# 03・04 が強制終了されたときに残る書きかけの .txt.tmp は入れない。
# COPYFILE_DISABLE と --no-xattrs は、macOS の拡張属性(._ で始まるファイルなど)を入れないため
COPYFILE_DISABLE=1 tar --no-xattrs --exclude='*.tmp' -cf "${NAME%.zst}" ./api
zstd -T0 -19 --rm -f -z "${NAME%.zst}" -o "$NAME"
echo "out/$NAME を作りました"
