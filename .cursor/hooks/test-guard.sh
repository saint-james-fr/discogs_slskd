#!/usr/bin/env bash
# Expected decision for each command; run with `bash .cursor/hooks/test-guard.sh`.
cd "$(dirname "$0")"
fail=0
check() {
  local expected="$1" cmd="$2" got
  got="$(jq -n --arg c "$cmd" '{command: $c}' | bash guard.sh | jq -r .permission)"
  if [[ "$got" == "$expected" ]]; then echo "ok    $expected  $cmd"; else echo "FAIL  want $expected got $got  $cmd"; fail=1; fi
}
check deny  'sqlite3 data/app.db "select 1"'
check deny  'rm -rf ~/Library/Application\ Support/darksoulseek'
check deny  'curl -s 127.0.0.1:3847/api/health'
check deny  'git commit -m x --no-verify'
check deny  'git push -f origin x'
check allow 'git push'
check allow 'rg "data/app.db" docs'
check allow 'cp data/scratch/app.db /tmp/x'
check allow 'cargo test'
check allow 'git commit -m "chore: guard against --no-verify and git push -f"'
exit "$fail"
