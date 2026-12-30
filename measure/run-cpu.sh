#!/usr/bin/env bash
# usage: run-cpu.sh <trees dir> <out dir> <shard> <cycles> <repeat>
set -uo pipefail
trees=$1 out=$2 shard=$3 cycles=$4 repeat=$5
e2e=src/adapter/entry-points/console/ui/e2e
if [ $((shard % 2)) = 0 ]; then order="before after after before"; else order="after before before after"; fi
nproc > "$out/nproc-cpu-$shard.txt"
block=0
for _ in $(seq "$cycles"); do
  for side in $order; do
    echo "block=$block side=$side $(date -u +%T)" | tee -a "$out/order-cpu-$shard.txt"
    (cd "$trees/$side" && MEASURE_SIDE=$side MEASURE_SHARD=$shard MEASURE_BLOCK=$block \
      MEASURE_OUT="$out/cpu-s$shard-b$block-$side.jsonl" \
      PLAYWRIGHT_JSON_OUTPUT_NAME="$out/pw-cpu-s$shard-b$block-$side.json" \
      npx playwright test --config $e2e/playwright.config.ts --workers=2 \
      --repeat-each="$repeat" --reporter=json $e2e/zzMeasureCpu.spec.ts)
    echo "exit=$? records=$(wc -l < "$out/cpu-s$shard-b$block-$side.jsonl")"
    block=$((block + 1))
  done
done
