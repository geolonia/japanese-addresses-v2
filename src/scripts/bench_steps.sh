#!/usr/bin/env bash
# 01, 02, 03, 04, 10, 11, 99 を順に /usr/bin/time -l で実行し、工程ごとのログと
# 実時間・user・sys・最大 RSS の一覧(<ログ置き場>/summary.tsv)を残す。00 は実行しない。
# SETTINGS_JSON や CACHE_DIR はそのまま各工程に渡る。
#
# 使い方: bash src/scripts/bench_steps.sh <ログ置き場>
set -euo pipefail

out="${1:?使い方: bash src/scripts/bench_steps.sh <ログ置き場>}"
mkdir -p "$out"
summary="$out/summary.tsv"
printf 'step\treal_s\tuser_s\tsys_s\tmax_rss_bytes\n' > "$summary"

steps=(
  01_make_prefecture_city
  02_make_machi_aza
  03_make_rsdt
  04_make_chiban
  10_refresh_csv_ranges
  11_fix_rsdt_flags
  99_create_stats
)

for step in "${steps[@]}"; do
  log="$out/$step.log"
  echo "== $step"
  /usr/bin/time -l npm run --silent "run:$step" > "$log" 2>&1 || {
    echo "$step が失敗した: $log" >&2
    tail -20 "$log" >&2
    exit 1
  }
  # /usr/bin/time -l (macOS) の出力: "  12.34 real  10.00 user  1.00 sys" と "  123456  maximum resident set size"
  read -r real user sys < <(awk '/ real .* user .* sys/ { print $1, $3, $5 }' "$log" | tail -1)
  rss=$(awk '/maximum resident set size/ { print $1 }' "$log" | tail -1)
  printf '%s\t%s\t%s\t%s\t%s\n' "$step" "$real" "$user" "$sys" "$rss" >> "$summary"
  echo "   real ${real}s user ${user}s rss ${rss}"
done

awk -F'\t' 'NR > 1 { total += $2 } END { printf "total\t%.2f\n", total }' "$summary" >> "$summary"
cat "$summary"
