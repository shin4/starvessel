#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CARGO_MANIFEST="$ROOT_DIR/Cargo.toml"
if command -v cygpath >/dev/null 2>&1; then
  CARGO_MANIFEST="$(cygpath -w "$CARGO_MANIFEST")"
fi
FAILURES=0

pass() { echo "[PASS] $1"; }
warn() { echo "[WARN] $1"; }
fail() { echo "[FAIL] $1" >&2; FAILURES=$((FAILURES + 1)); }

echo "=== StarVessel v2 Hard Invariant Checks ==="

# ---------------------------------------------------------------------------
# 1. sv-core pure-sync Sans-I/O dependency boundary
#    `cargo tree -p sv-core` MUST NEVER include tokio/reqwest/libc/windows-sys/keyring/tauri.
# ---------------------------------------------------------------------------
SV_CORE_TREE="$(cargo tree --manifest-path "$CARGO_MANIFEST" -p sv-core --prefix none)"
FORBIDDEN_DEPS="$(printf '%s\n' "$SV_CORE_TREE" | awk '{print $1}' | sort -u | grep -E '^(tokio|reqwest|libc|windows-sys|keyring|tauri)($|-)' || true)"

if [[ -n "$FORBIDDEN_DEPS" ]]; then
  fail "sv-core dependency tree contains forbidden async/network/OS/UI crate(s):"
  printf '%s\n' "$FORBIDDEN_DEPS" >&2
  echo "--- Full sv-core tree ---" >&2
  printf '%s\n' "$SV_CORE_TREE" >&2
else
  pass "sv-core dependency tree is pure-sync Sans-I/O (zero tokio/reqwest/libc/windows-sys/keyring/tauri)"
fi

# Also guard workspace & desktop shell manifests against permanently forbidden crates
FORBIDDEN_WORKSPACE_CRATES=""
for manifest in "$ROOT_DIR/Cargo.toml" "$ROOT_DIR"/crates/*/Cargo.toml "$ROOT_DIR/apps/desktop-tauri/src-tauri/Cargo.toml"; do
  [[ -f "$manifest" ]] || continue
  rel="${manifest#"$ROOT_DIR"/}"
  hits="$(sed 's/#.*//' "$manifest" | grep -nE '(^|[^a-zA-Z0-9_-])(interprocess|tauri-specta)([^a-zA-Z0-9_-]|$)' || true)"
  if [[ -n "$hits" ]]; then
    while IFS= read -r hit; do
      FORBIDDEN_WORKSPACE_CRATES+="${rel}:${hit}"$'\n'
    done <<< "$hits"
  fi
done
if [[ -n "$FORBIDDEN_WORKSPACE_CRATES" ]]; then
  fail "Cargo manifests reference forbidden crate(s) (interprocess / tauri-specta):"
  printf '%s' "$FORBIDDEN_WORKSPACE_CRATES" >&2
else
  pass "Cargo manifests contain zero interprocess / tauri-specta references"
fi

# ---------------------------------------------------------------------------
# 2. Frontend @tauri-apps/* isolation boundary
#    No file in apps/ui/src/ except apps/ui/src/core/tauri-bridge.ts may import @tauri-apps/*.
# ---------------------------------------------------------------------------
UI_SRC_DIR="$ROOT_DIR/apps/ui/src"
if [[ -d "$UI_SRC_DIR" ]]; then
  TAURI_LEAKS=""
  while IFS= read -r file; do
    rel="${file#"$ROOT_DIR"/}"
    if [[ "$rel" == "apps/ui/src/core/tauri-bridge.ts" ]]; then
      continue
    fi
    # Strip block (/* ... */) and line (// ...) comments outside string literals,
    # preserving 1-based line numbers, then detect any @tauri-apps/* code reference.
    hits="$(awk '
      BEGIN { in_block = 0 }
      {
        line = $0
        out = ""
        i = 1
        n = length(line)
        in_sq = 0
        in_dq = 0
        in_bt = 0
        while (i <= n) {
          c = substr(line, i, 1)
          c2 = (i < n) ? substr(line, i, 2) : ""
          if (in_block) {
            if (c2 == "*/") { in_block = 0; i += 2 } else { i += 1 }
          } else if (in_sq) {
            out = out c
            if (c == "\\" && i < n) { out = out substr(line, i + 1, 1); i += 2 }
            else { if (c == "\047") in_sq = 0; i += 1 }
          } else if (in_dq) {
            out = out c
            if (c == "\\" && i < n) { out = out substr(line, i + 1, 1); i += 2 }
            else { if (c == "\"") in_dq = 0; i += 1 }
          } else if (in_bt) {
            out = out c
            if (c == "\\" && i < n) { out = out substr(line, i + 1, 1); i += 2 }
            else { if (c == "`") in_bt = 0; i += 1 }
          } else {
            if (c2 == "/*") { in_block = 1; i += 2 }
            else if (c2 == "//") { break }
            else {
              if (c == "\047") in_sq = 1
              else if (c == "\"") in_dq = 1
              else if (c == "`") in_bt = 1
              out = out c
              i += 1
            }
          }
        }
        if (out ~ /["\047`]@tauri-apps\//) {
          printf "%d:%s\n", NR, $0
        }
      }
    ' "$file" || true)"
    if [[ -n "$hits" ]]; then
      while IFS= read -r hit; do
        TAURI_LEAKS+="${rel}:${hit}"$'\n'
      done <<< "$hits"
    fi
  done < <(find "$UI_SRC_DIR" -type f \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' -o -name '*.mts' -o -name '*.cts' \) | sort)

  if [[ -n "$TAURI_LEAKS" ]]; then
    fail "Forbidden @tauri-apps/* import/reference outside apps/ui/src/core/tauri-bridge.ts:"
    printf '%s' "$TAURI_LEAKS" >&2
  else
    pass "apps/ui/src/ isolates @tauri-apps/* strictly to apps/ui/src/core/tauri-bridge.ts"
  fi
else
  warn "apps/ui/src/ does not exist yet; skipping @tauri-apps/* isolation scan"
fi

# ---------------------------------------------------------------------------
# 3. ts-rs bindings drift check
#    apps/ui/src/core/bindings.ts must match fresh ts-rs export with zero drift.
# ---------------------------------------------------------------------------
BINDINGS_FILE="$ROOT_DIR/apps/ui/src/core/bindings.ts"
TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT
TMP_BINDINGS="$TMP_DIR/bindings.ts"

if ! bash "$ROOT_DIR/scripts/export-bindings.sh" "$TMP_BINDINGS" >/dev/null; then
  fail "scripts/export-bindings.sh failed to generate TypeScript bindings from sv-types"
elif [[ ! -f "$BINDINGS_FILE" ]]; then
  fail "Missing $BINDINGS_FILE (run 'bash scripts/export-bindings.sh' to generate it)"
else
  if ! diff -u --strip-trailing-cr "$BINDINGS_FILE" "$TMP_BINDINGS" >"$TMP_DIR/bindings.diff"; then
    fail "apps/ui/src/core/bindings.ts has drifted from crates/sv-types (run 'bash scripts/export-bindings.sh'):"
    cat "$TMP_DIR/bindings.diff" >&2
  else
    pass "apps/ui/src/core/bindings.ts matches sv-types ts-rs export with zero drift"
    if [[ "${CI:-}" == "true" ]] && command -v git >/dev/null 2>&1; then
      if ! git -C "$ROOT_DIR" diff --exit-code -- apps/ui/src/core/bindings.ts >/dev/null 2>&1; then
        fail "apps/ui/src/core/bindings.ts has uncommitted git drift in CI"
      fi
    fi
  fi
fi

# ---------------------------------------------------------------------------
# 4. sv-core LOC budget report (target ~2,200 LOC; warn/report only)
# ---------------------------------------------------------------------------
SV_CORE_BUDGET=2200
SV_CORE_LOC="$(find "$ROOT_DIR/crates/sv-core/src" -type f -name '*.rs' -print0 | xargs -0 cat 2>/dev/null | wc -l | tr -d ' ')"
TOTAL_RUST_LOC="$(find "$ROOT_DIR/crates" -path '*/src/*' -type f -name '*.rs' -print0 | xargs -0 cat 2>/dev/null | wc -l | tr -d ' ')"

if (( SV_CORE_LOC > SV_CORE_BUDGET )); then
  warn "sv-core src LOC is ${SV_CORE_LOC} (exceeds ~${SV_CORE_BUDGET} target budget; total workspace crates src LOC: ${TOTAL_RUST_LOC})"
else
  pass "sv-core src LOC is ${SV_CORE_LOC} / ${SV_CORE_BUDGET} budget (total workspace crates src LOC: ${TOTAL_RUST_LOC})"
fi

echo "=== Invariant Check Summary ==="
if (( FAILURES > 0 )); then
  echo "FAILED: ${FAILURES} invariant check(s) failed." >&2
  exit 1
fi

echo "ALL HARD INVARIANTS PASSED."
