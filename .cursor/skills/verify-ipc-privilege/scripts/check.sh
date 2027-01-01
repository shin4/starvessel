#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../../../.." && pwd)"
cd "$ROOT"
python3 .cursor/skills/verify-ipc-privilege/scripts/check_ipc_privilege.py
run_named_test() {
  local package="$1"
  local extra="$2"
  local name="$3"
  local output
  output="$(cargo test -p "$package" $extra "$name" -- --exact --nocapture)"
  printf '%s\n' "$output"
  printf '%s\n' "$output" | grep -q "test .*${name} .* ok" || {
    echo "FAIL: ${name} did not run and pass" >&2
    exit 1
  }
}
run_named_test sv-types "--lib" "tests::external_ipc_allows_only_the_nine_public_commands"
run_named_test sv-types "--lib" "tests::mutations_and_keychain_access_require_private_stdio"
run_named_test sv-daemon "--test m0_5_security" "m0_5_1_external_ipc_rejects_privileged_commands"
