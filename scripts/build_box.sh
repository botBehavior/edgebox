#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

MAX_SIZE=1048576  # 1MB

# Accept optional arguments: box_dir and output_wasm_path
BOX_DIR="${1:-$ROOT_DIR/boxes/generated/box_v1}"
OUTPUT_WASM="${2:-$ROOT_DIR/runner/box.wasm}"

# Derive the package name from Cargo.toml to find the output wasm filename
PKG_NAME=$(grep '^name' "$BOX_DIR/Cargo.toml" | head -1 | sed 's/name = "\(.*\)"/\1/' | tr '-' '_')

echo "=== edgeBox build pipeline ==="

# Check prerequisites
bash "$SCRIPT_DIR/check_prereqs.sh"

echo ""
echo "Building ${PKG_NAME}..."
cargo build \
  --release \
  --target wasm32-unknown-unknown \
  --manifest-path "$BOX_DIR/Cargo.toml"

# Locate the compiled wasm
TARGET_DIR="${CARGO_TARGET_DIR:-$BOX_DIR/target}"
RAW_WASM="$TARGET_DIR/wasm32-unknown-unknown/release/${PKG_NAME}.wasm"
if [ ! -f "$RAW_WASM" ]; then
  echo "ERROR: compiled wasm not found at $RAW_WASM"
  exit 1
fi

# Optimize
OUTPUT_DIR="$(dirname "$OUTPUT_WASM")"
mkdir -p "$OUTPUT_DIR"
echo "Optimizing with wasm-opt..."
wasm-opt -Os --enable-bulk-memory -o "$OUTPUT_WASM" "$RAW_WASM"

# Size gate
SIZE=$(wc -c < "$OUTPUT_WASM" | tr -d ' ')
echo "Binary size: ${SIZE} bytes"
if [ "$SIZE" -gt "$MAX_SIZE" ]; then
  echo "ERROR: binary exceeds ${MAX_SIZE} byte limit (${SIZE} bytes)"
  exit 1
fi

# Import check — instantiate with empty imports; fails if the module expects any
echo "Checking for Wasm imports..."
WASM_WIN_PATH=$(cygpath -w "$OUTPUT_WASM" 2>/dev/null || echo "$OUTPUT_WASM")
node -e "
  const fs = await import('node:fs');
  const bytes = fs.readFileSync(process.argv[1]);
  try {
    await WebAssembly.instantiate(bytes, {});
    console.log('  [OK] No imports');
  } catch (e) {
    console.error('  [FAIL] Module has unexpected imports:', e.message);
    process.exit(1);
  }
" "$WASM_WIN_PATH"

mkdir -p "$ROOT_DIR/outputs"

echo ""
echo "Build complete: ${OUTPUT_WASM} (${SIZE} bytes)"
