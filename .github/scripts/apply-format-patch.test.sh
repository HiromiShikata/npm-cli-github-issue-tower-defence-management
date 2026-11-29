#!/usr/bin/env bash
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/apply-format-patch.sh"
ROOT="$(mktemp -d)"
trap 'rm -rf "$ROOT"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
ID=(-c user.name=test -c user.email=test@example.invalid)
failures=0

new_seed() {
  local dir="$ROOT/$1"
  git init -q -b main "$dir"
  mkdir -p "$dir/src" "$dir/.github/workflows"
  printf 'const a = 1\n' > "$dir/src/a.ts"
  printf 'name: test\n' > "$dir/.github/workflows/test.yml"
  printf 'name: initialize\n' > "$dir/.github/workflows/initialize.yml"
  git -C "$dir" add -A
  git -C "$dir" "${ID[@]}" commit -q -m init
}

mutate_none() { :; }
mutate_new_src() { printf 'export const b = 2\n' > "$1/src/b.ts"; }
mutate_rename_out_of_github() { git -C "$1" mv .github/workflows/test.yml src/moved.yml; }
mutate_rename_src() { git -C "$1" mv src/a.ts src/renamed.ts; }
mutate_src() { printf 'const a = 1;\n' > "$1/src/a.ts"; }
mutate_github() { printf 'name: changed\n' > "$1/.github/workflows/test.yml"; }
mutate_new_github() { printf 'on: push\n' > "$1/.github/workflows/evil.yml"; }
mutate_rename_into_github() { git -C "$1" mv src/a.ts .github/a.ts; }
mutate_mixed() { mutate_src "$1"; mutate_github "$1"; }
mutate_delete_initialize() { rm "$1/.github/workflows/initialize.yml"; }

# Builds the work clone at the base commit and a patch of the mutation,
# then sets PATCH and WORK for the caller.
prepare() {
  local name="$1" mutate="$2"
  local seed="$ROOT/$name-seed"
  new_seed "$name-seed"
  local base
  base=$(git -C "$seed" rev-parse HEAD)
  git clone -q "$seed" "$ROOT/$name-work"
  "$mutate" "$seed"
  git -C "$seed" add -A
  git -C "$seed" "${ID[@]}" commit -q -m 'style: format' >/dev/null 2>&1 || true
  PATCH="$ROOT/$name.mbox"
  git -C "$seed" format-patch --stdout "$base..HEAD" > "$PATCH"
  WORK="$ROOT/$name-work"
}

expect() {
  local name="$1" want_rc="$2" want_change="$3"
  shift 3
  local before after rc out
  before=$(git -C "$WORK" rev-parse HEAD)
  set +e
  out=$(bash "$SCRIPT" "$PATCH" "$WORK" "$@" 2>&1)
  rc=$?
  set -e
  after=$(git -C "$WORK" rev-parse HEAD)
  local changed=false
  [ "$before" != "$after" ] && changed=true
  if [ "$rc" = "$want_rc" ] && [ "$changed" = "$want_change" ]; then
    echo "PASS $name"
  else
    echo "FAIL $name: rc=$rc (want $want_rc) changed=$changed (want $want_change)"
    echo "$out"
    failures=$((failures + 1))
  fi
}

prepare src-normal mutate_src
expect "normal apply" 0 true

prepare src-new-file mutate_new_src
expect "apply new file outside .github" 0 true

prepare src-rename mutate_rename_src
expect "apply rename outside .github" 0 true

prepare github-edit mutate_github
expect "refuse edit under .github" 1 false

prepare github-new mutate_new_github
expect "refuse new file under .github" 1 false

prepare github-rename mutate_rename_into_github
expect "refuse rename into .github" 1 false

prepare github-rename-out mutate_rename_out_of_github
expect "refuse rename out of .github" 1 false

prepare github-mixed mutate_mixed
expect "refuse mixed source and .github" 1 false

prepare empty mutate_none
expect "empty patch is a no-op" 0 false

prepare already mutate_src
bash "$SCRIPT" "$PATCH" "$WORK"
before=$(git -C "$WORK" rev-parse HEAD)
set +e
out=$(bash "$SCRIPT" "$PATCH" "$WORK" 2>&1)
rc=$?
set -e
after=$(git -C "$WORK" rev-parse HEAD)
if [ "$rc" = 0 ] && [ "$before" = "$after" ]; then
  echo "PASS already applied is a no-op"
else
  echo "FAIL already applied is a no-op: rc=$rc"
  echo "$out"
  failures=$((failures + 1))
fi

prepare initialize-delete mutate_delete_initialize
expect "allowed initialize.yml deletion applies" 0 true .github/workflows/initialize.yml

prepare initialize-other mutate_github
expect "initialize allowlist refuses other .github edit" 1 false .github/workflows/initialize.yml

if [ "$failures" -ne 0 ]; then
  echo "$failures case(s) failed"
  exit 1
fi
echo "All cases passed"
