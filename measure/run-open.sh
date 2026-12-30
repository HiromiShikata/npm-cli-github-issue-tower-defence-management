#!/usr/bin/env bash
# usage: run-open.sh <trees dir> <out dir> <shard> <pairs>
set -uo pipefail
trees=$1 out=$2 shard=$3 pairs=$4
e2e=src/adapter/entry-points/console/ui/e2e
for pair in $(seq 0 $((pairs - 1))); do
  if [ $(((shard + pair) % 2)) = 0 ]; then order="before after"; else order="after before"; fi
  for side in $order; do
    shot=""
    if [ "$shard" = 0 ] && [ "$pair" = 0 ]; then shot="$out/phone-$side.png"; fi
    echo "pair=$pair side=$side $(date -u +%T)" | tee -a "$out/order-open-$shard.txt"
    (cd "$trees/$side" && MEASURE_SIDE=$side MEASURE_SHARD=$shard MEASURE_BLOCK=$pair MEASURE_ORDER="$order" \
      MEASURE_OUT="$out/open-s$shard.jsonl" MEASURE_SHOT="$shot" \
      npx playwright test --config $e2e/playwright.config.ts --reporter=line $e2e/zzMeasureOpen.spec.ts)
    echo "exit=$?"
  done
done
cat "$out/open-s$shard.jsonl"
