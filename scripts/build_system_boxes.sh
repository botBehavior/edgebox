#!/usr/bin/env bash
# Rebuild every committed system wasm in data/boxes/ from its Rust source,
# so the binaries in the repo always match boxes/. Run after changing
# boxes/sdk or any system Box / actor crate.
#
# Set CARGO_TARGET_DIR to share one build cache across all crates (much faster).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
B="$ROOT_DIR/boxes"
D="$ROOT_DIR/data/boxes"

build() { bash "$SCRIPT_DIR/build_box.sh" "$1" "$2" > /dev/null; echo "  built $(basename "$2")  <- ${1#$ROOT_DIR/}"; }

echo "=== Rebuilding system Boxes ==="
build "$B/generated/box_v1"          "$D/default.wasm"
build "$B/generated/default-atproto" "$D/default-atproto.wasm"
build "$B/dslbox"                    "$D/_dslbox.wasm"
build "$B/feedbox"                   "$D/_feedbox.wasm"
build "$B/marketplacebox"            "$D/_marketplacebox.wasm"
build "$B/layoutbox"                 "$D/layout.wasm"

echo "=== Rebuilding actors ==="
for dir in "$B"/actors/*/; do
  name="$(basename "$dir")"
  build "$dir" "$D/dist/actors/$name.wasm"
done
cp "$D/dist/actors/compose.wasm" "$D/_shared/actors/compose.wasm"
cp "$D/dist/actors/compose.wasm" "$D/_feedbox_actors/actors/compose.wasm"
echo "  copied compose.wasm to _shared/ and _feedbox_actors/"
echo "Done."
