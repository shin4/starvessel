#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_PATH="${1:-$ROOT_DIR/apps/ui/src/core/bindings.ts}"

mkdir -p "$(dirname "$OUT_PATH")"

NATIVE_OUT_PATH="$OUT_PATH"
MANIFEST_PATH="$ROOT_DIR/Cargo.toml"
if command -v cygpath >/dev/null 2>&1; then
  NATIVE_OUT_PATH="$(cygpath -w "$OUT_PATH")"
  MANIFEST_PATH="$(cygpath -w "$MANIFEST_PATH")"
fi

export TS_RS_LARGE_INT="number"
export SV_BINDINGS_OUT="$NATIVE_OUT_PATH"

cargo test \
  --manifest-path "$MANIFEST_PATH" \
  -p sv-types \
  --features ts-export \
  export_bindings \
  -- --nocapture

if [[ ! -s "$OUT_PATH" ]]; then
  echo "ERROR: ts-rs export did not produce a non-empty file at: $OUT_PATH" >&2
  exit 1
fi

echo "Exported sv-types TypeScript bindings to $OUT_PATH"
