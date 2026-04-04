#!/usr/bin/env bash
set -euo pipefail

FAIL=0

echo "Checking prerequisites..."

# Rust compiler
if command -v rustc &>/dev/null; then
  echo "  [OK] rustc $(rustc --version | awk '{print $2}')"
else
  echo "  [MISSING] rustc — install via https://rustup.rs"
  FAIL=1
fi

# wasm32-unknown-unknown target
if rustup target list --installed 2>/dev/null | grep -q wasm32-unknown-unknown; then
  echo "  [OK] wasm32-unknown-unknown target"
else
  echo "  [MISSING] wasm32-unknown-unknown target — run: rustup target add wasm32-unknown-unknown"
  FAIL=1
fi

# wasm-opt
if command -v wasm-opt &>/dev/null; then
  echo "  [OK] wasm-opt $(wasm-opt --version 2>&1 | head -1)"
else
  echo "  [MISSING] wasm-opt — install binaryen: https://github.com/WebAssembly/binaryen/releases"
  FAIL=1
fi

# Node.js >= 18
if command -v node &>/dev/null; then
  NODE_MAJOR=$(node --version | sed 's/v\([0-9]*\).*/\1/')
  if [ "$NODE_MAJOR" -ge 18 ]; then
    echo "  [OK] node $(node --version)"
  else
    echo "  [FAIL] node $(node --version) — need >= 18 for BigInt Wasm support"
    FAIL=1
  fi
else
  echo "  [MISSING] node — install Node.js >= 18"
  FAIL=1
fi

if [ "$FAIL" -eq 1 ]; then
  echo ""
  echo "Prerequisites check FAILED. Install missing tools and retry."
  exit 1
fi

echo ""
echo "All prerequisites met."
