#!/bin/bash -e

cd "$(dirname "$0")"/../out
# 03・04 が強制終了されたときに残る書きかけの .txt.tmp は入れない
tar --exclude='*.tmp' -cf "api.tar" ./api
zstd -T0 -19 --rm -z "api.tar"
