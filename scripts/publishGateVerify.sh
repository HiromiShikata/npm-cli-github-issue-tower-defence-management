#!/usr/bin/env bash
set -euo pipefail

outcome_for_workflow() {
  local workflow_file="$1"
  local api_result

  if ! api_result=$(gh api "repos/${GITHUB_REPOSITORY}/actions/workflows/${workflow_file}/runs?head_sha=${VERIFIED_COMMIT_SHA}&per_page=100" --jq 'if (.workflow_runs | length) == 0 then "absent" else (.workflow_runs | sort_by(.run_started_at, .id) | last) as $latest | if $latest.status != "completed" then "pending" else $latest.conclusion end end'); then
    return 1
  fi
  if [[ "$api_result" == \{* ]]; then
    jq -r 'if (.workflow_runs | length) == 0 then "absent" else (.workflow_runs | sort_by(.run_started_at, .id) | last) as $latest | if $latest.status != "completed" then "pending" else $latest.conclusion end end' <<<"$api_result"
  else
    printf '%s\n' "$api_result"
  fi
}

test_outcome=$(outcome_for_workflow test.yml)
offline_outcome=$(outcome_for_workflow console-ui-offline.yml)

if [[ "$test_outcome" == "success" && "$offline_outcome" == "success" ]]; then
  echo "releasable=true" >>"${GITHUB_OUTPUT}"
  exit 0
fi

echo "releasable=false" >>"${GITHUB_OUTPUT}"
printf '::notice::test.yml outcome %s for commit %s, so no release is cut for this commit\n' "$test_outcome" "$VERIFIED_COMMIT_SHA"
printf '::notice::console-ui-offline.yml outcome %s for commit %s, so no release is cut for this commit\n' "$offline_outcome" "$VERIFIED_COMMIT_SHA"
