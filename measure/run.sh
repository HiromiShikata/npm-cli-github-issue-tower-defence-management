#!/usr/bin/env bash
set -uo pipefail
trees=$1 out=$2 shard=$3 partners=$4
export reporter="$PWD/measure/reporter.cjs"
export e2e=src/adapter/entry-points/console/ui/e2e
export MEASURE_SHARD=$shard
if [ $((shard % 2)) = 0 ]; then
  order="before after after before"
else
  order="after before before after"
fi
nproc > "$out/nproc-$shard.txt"
block=0
for side in $order; do
  export MEASURE_BLOCK=$block
  groups=()
  for p in $(seq "$partners"); do
    MEASURE_ROLE=partner MEASURE_SIDE=$side MEASURE_OUT="$out/partner-s$shard-b$block.jsonl" \
      setsid bash -c '
        cd "$1" || exit 1
        files=$(find "$e2e" -maxdepth 1 -name "*Offline*.spec.ts" | sort |
          grep -v -E "ProductionScaleImageStore|ProductionScaleTaskDetail|ServerRestartRefetch|MermaidDiagram")
        while :; do
          npx playwright test --config "$e2e/playwright.config.ts" --workers=1 \
            --reporter="list,$reporter" $files
        done
      ' partner "$trees/partner$p" > "$out/partner-s$shard-b$block-p$p.log" 2>&1 &
    groups+=($!)
  done
  started=$(date -u +%T)
  (cd "$trees/$side" && MEASURE_ROLE=mermaid MEASURE_SIDE=$side \
    MEASURE_OUT="$out/mermaid-s$shard-b$block.jsonl" \
    npx playwright test --config "$e2e/playwright.config.ts" --workers=1 \
    --reporter="list,$reporter" "$e2e/consoleOfflineMermaidDiagram.spec.ts")
  status=$?
  alive=0
  for g in "${groups[@]}"; do
    kill -0 "$g" 2> /dev/null && alive=$((alive + 1))
    kill -TERM -- "-$g" 2> /dev/null
  done
  sleep 2
  for g in "${groups[@]}"; do
    kill -KILL -- "-$g" 2> /dev/null
    wait "$g" 2> /dev/null
  done
  echo "shard=$shard block=$block side=$side start=$started end=$(date -u +%T) exit=$status partners_alive=$alive/$partners" |
    tee -a "$out/blocks-$shard.txt"
  block=$((block + 1))
done
