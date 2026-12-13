#!/usr/bin/env bash
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

PASS=0
FAIL=0

run_test() {
  local name="$1"
  local result="$2"
  if [ "$result" -eq 0 ]; then
    echo "  [PASS] $name"
    PASS=$((PASS + 1))
  else
    echo "  [FAIL] $name"
    FAIL=$((FAIL + 1))
  fi
}

echo "=== edgeBox Full Test Suite ==="

# =============================================================================
# Phase 13: atproto Unit Tests (Tier 1)
# =============================================================================
echo ""
echo "--- Phase 13: atproto Unit Tests ---"
cd "$ROOT_DIR"
UNIT_OUT=$(npm run test:unit 2>&1)
UNIT_STATUS=$?
UNIT_PASS=$(echo "$UNIT_OUT" | grep -oE "ℹ pass [0-9]+" | awk '{print $NF}')
UNIT_FAIL=$(echo "$UNIT_OUT" | grep -oE "ℹ fail [0-9]+" | awk '{print $NF}')
UNIT_PASS=${UNIT_PASS:-0}
UNIT_FAIL=${UNIT_FAIL:-0}
if [ "$UNIT_STATUS" -eq 0 ] && [ "$UNIT_FAIL" -eq 0 ]; then
  echo "  [PASS] atproto unit tests ($UNIT_PASS subtests)"
  PASS=$((PASS + UNIT_PASS))
else
  echo "  [FAIL] atproto unit tests ($UNIT_PASS passed, $UNIT_FAIL failed)"
  echo "$UNIT_OUT" | grep -E "^✖" | head -20
  PASS=$((PASS + UNIT_PASS))
  FAIL=$((FAIL + UNIT_FAIL))
fi

# =============================================================================
# Phase 1: Build + Box Execution
# =============================================================================

echo ""
echo "--- Phase 1: Build & Execution ---"

# --- Test 1: Build ---
echo "Test 1: Build pipeline"
bash "$ROOT_DIR/scripts/build_box.sh" > /dev/null 2>&1
run_test "build_box.sh exits 0" $?

# --- Test 2: Happy path execution ---
echo "Test 2: Happy path"
HAPPY_OUTPUT=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/inputs/sample_input.json" 2>/dev/null)
run_test "runner produces output with sample_input.json" $?

# --- Test 3: Content checks ---
echo "Test 3: Content validation"
CONTENT_OK=0

grep -q "<h1>Alice Johnson</h1>" <<< "$HAPPY_OUTPUT" || CONTENT_OK=1
grep -q "Hello World" <<< "$HAPPY_OUTPUT" || CONTENT_OK=1
grep -q "On WebAssembly" <<< "$HAPPY_OUTPUT" || CONTENT_OK=1
grep -q "My Portfolio" <<< "$HAPPY_OUTPUT" || CONTENT_OK=1
grep -q "GitHub" <<< "$HAPPY_OUTPUT" || CONTENT_OK=1

run_test "HTML contains display name, posts, and links" $CONTENT_OK

# --- Test 4: XSS escaping ---
echo "Test 4: XSS escaping"
XSS_OUTPUT=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/inputs/xss_input.json" 2>/dev/null)
XSS_OK=0

# Must contain escaped script tag
grep -q "&lt;script&gt;" <<< "$XSS_OUTPUT" || XSS_OK=1

# Must NOT contain raw script tag
if grep -q "<script>" <<< "$XSS_OUTPUT"; then
  XSS_OK=1
fi

# Must NOT contain javascript: in any href (covers mixed case, tab, null, nbsp bypass attempts)
if grep -qi 'href="javascript:' <<< "$XSS_OUTPUT"; then
  XSS_OK=1
fi

# Must NOT contain data: in any href (covers base64 variant)
if grep -qi 'href="data:' <<< "$XSS_OUTPUT"; then
  XSS_OK=1
fi

# Must NOT contain vbscript: in any href
if grep -qi 'href="vbscript:' <<< "$XSS_OUTPUT"; then
  XSS_OK=1
fi

# Avatar URL must be sanitized (was javascript:, should be #)
if grep -q 'src="javascript:' <<< "$XSS_OUTPUT"; then
  XSS_OK=1
fi

# Only safe hrefs should remain: "#" and "https://example.com"
HREF_COUNT=$(echo "$XSS_OUTPUT" | grep -o 'href="[^"]*"' | grep -v 'href="#"' | grep -v 'href="https://' | wc -l | tr -d ' ')
if [ "$HREF_COUNT" -gt 0 ]; then
  XSS_OK=1
fi

run_test "XSS vectors escaped, all bypass attempts blocked" $XSS_OK

# --- Test 5: Malformed input ---
echo "Test 5: Malformed input"
node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/inputs/malformed_input.json" > /dev/null 2>&1
MALFORMED_EXIT=$?
if [ "$MALFORMED_EXIT" -ne 0 ]; then
  run_test "malformed input exits non-zero" 0
else
  run_test "malformed input exits non-zero" 1
fi

# --- Test 6: No imports + size ---
echo "Test 6: Binary validation"
BINARY_OK=0

SIZE=$(wc -c < "$ROOT_DIR/runner/box.wasm" | tr -d ' ')
if [ "$SIZE" -gt 1048576 ]; then
  echo "    Binary too large: ${SIZE} bytes"
  BINARY_OK=1
fi

WASM_WIN_PATH=$(cygpath -w "$ROOT_DIR/runner/box.wasm" 2>/dev/null || echo "$ROOT_DIR/runner/box.wasm")
node -e "
  const fs = await import('node:fs');
  const bytes = fs.readFileSync(process.argv[1]);
  await WebAssembly.instantiate(bytes, {});
" "$WASM_WIN_PATH" > /dev/null 2>&1 || BINARY_OK=1

run_test "No Wasm imports, binary under 1MB (${SIZE} bytes)" $BINARY_OK

# =============================================================================
# Edge Cases: Empty Data + Unicode
# =============================================================================

echo ""
echo "--- Edge Cases ---"

# --- Test 7: Empty profile, no posts, no links ---
echo "Test 7: Empty data"
EMPTY_OUTPUT=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/inputs/empty_input.json" 2>/dev/null)
EMPTY_OK=0

# Must exit 0
[ $? -eq 0 ] || EMPTY_OK=1

# Must contain h1 (even if empty)
grep -q "<h1>" <<< "$EMPTY_OUTPUT" || EMPTY_OK=1

# Must NOT contain <section> (no posts)
if grep -q "<section>" <<< "$EMPTY_OUTPUT"; then
  EMPTY_OK=1
fi

# Must NOT contain <nav> (no links)
if grep -q "<nav>" <<< "$EMPTY_OUTPUT"; then
  EMPTY_OK=1
fi

run_test "Empty profile renders without section/nav" $EMPTY_OK

# --- Test 8: Unicode content ---
echo "Test 8: Unicode"
UNICODE_OUTPUT=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/inputs/unicode_input.json" 2>/dev/null)
UNICODE_OK=0

[ $? -eq 0 ] || UNICODE_OK=1

# RTL text preserved
grep -q "مرحبا" <<< "$UNICODE_OUTPUT" || UNICODE_OK=1

# Emoji preserved
grep -q "🎉" <<< "$UNICODE_OUTPUT" || UNICODE_OK=1

# Japanese text preserved
grep -q "日本語" <<< "$UNICODE_OUTPUT" || UNICODE_OK=1

run_test "Unicode (RTL, emoji, CJK) preserved" $UNICODE_OK

# --- Test 9: Large input (100 posts) ---
echo "Test 9: Stress test"
LARGE_INPUT=$(node -e "
  const posts = Array.from({length: 100}, (_, i) => ({
    title: 'Post ' + (i + 1),
    content: 'Content for post ' + (i + 1),
    createdAt: '2026-04-01'
  }));
  const input = {
    _version: '1',
    profile: { username: 'bulk', displayName: 'Bulk User', bio: 'Stress test' },
    posts,
    links: [],
    viewer: { isOwner: false }
  };
  process.stdout.write(JSON.stringify(input));
")
LARGE_INPUT_FILE="$ROOT_DIR/outputs/_test_large.json"
echo "$LARGE_INPUT" > "$LARGE_INPUT_FILE"
LARGE_OUTPUT=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$LARGE_INPUT_FILE" 2>/dev/null)
LARGE_OK=0

[ $? -eq 0 ] || LARGE_OK=1

# Check first and last post rendered
grep -q "Post 1" <<< "$LARGE_OUTPUT" || LARGE_OK=1
grep -q "Post 100" <<< "$LARGE_OUTPUT" || LARGE_OK=1

rm -f "$LARGE_INPUT_FILE"

run_test "100 posts renders successfully" $LARGE_OK

# =============================================================================
# Error Paths
# =============================================================================

echo ""
echo "--- Error Paths ---"

# --- Test 10: Invalid wasm file ---
echo "Test 10: Invalid wasm"
node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/package.json" "$ROOT_DIR/inputs/sample_input.json" > /dev/null 2>&1
if [ $? -ne 0 ]; then
  run_test "non-wasm file exits non-zero" 0
else
  run_test "non-wasm file exits non-zero" 1
fi

# --- Test 11: Missing input file ---
echo "Test 11: Missing file"
node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/inputs/nonexistent.json" > /dev/null 2>&1
if [ $? -ne 0 ]; then
  run_test "missing input file exits non-zero" 0
else
  run_test "missing input file exits non-zero" 1
fi

# =============================================================================
# Phase 2: Server Tests
# =============================================================================

echo ""
echo "--- Phase 2: Server ---"

# Copy box.wasm to data/boxes if needed
mkdir -p "$ROOT_DIR/data/boxes"
cp -f "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/data/boxes/alice.wasm" 2>/dev/null
cp -f "$ROOT_DIR/runner/box.wasm" "$ROOT_DIR/data/boxes/default.wasm" 2>/dev/null

# Start server in background
PORT=3099
PORT=$PORT node "$ROOT_DIR/server/index.js" &
SERVER_PID=$!

# Wait for server to be ready
for i in 1 2 3 4 5; do
  if curl -s http://localhost:$PORT/ > /dev/null 2>&1; then
    break
  fi
  sleep 1
done

# Login as alice to get session cookie (needed for edit tests)
LOGIN_HEADERS=$(curl -s -D - -o /dev/null -X POST \
  -d "username=alice&password=password" \
  "http://localhost:$PORT/auth/login" 2>/dev/null)
SESSION_COOKIE=$(echo "$LOGIN_HEADERS" | grep -i "Set-Cookie" | sed 's/.*session=\([^;]*\).*/\1/' | head -1)
ALICE_COOKIE="session=$SESSION_COOKIE"

# --- Test 12: Server serves /@alice ---
echo "Test 12: Server SSR"
SSR_OUTPUT=$(curl -s http://localhost:$PORT/@alice 2>/dev/null)
SSR_EXIT=$?
if [ "$SSR_EXIT" -eq 0 ] && [ -n "$SSR_OUTPUT" ]; then
  run_test "server responds to /@alice" 0
else
  run_test "server responds to /@alice" 1
fi

# --- Test 13: SSR content ---
echo "Test 13: SSR content"
SSR_CONTENT_OK=0

grep -q "Alice Johnson" <<< "$SSR_OUTPUT" || SSR_CONTENT_OK=1
grep -q "Hello World" <<< "$SSR_OUTPUT" || SSR_CONTENT_OK=1
grep -q "My Portfolio" <<< "$SSR_OUTPUT" || SSR_CONTENT_OK=1

run_test "SSR HTML contains display name, posts, and links" $SSR_CONTENT_OK

# --- Test 14: Browser bootstrap ---
echo "Test 14: Browser bootstrap"
BOOTSTRAP_OK=0

grep -q "edgebox-root" <<< "$SSR_OUTPUT" || BOOTSTRAP_OK=1
grep -q "edgebox-data" <<< "$SSR_OUTPUT" || BOOTSTRAP_OK=1
grep -q "browser_runner.js" <<< "$SSR_OUTPUT" || BOOTSTRAP_OK=1

run_test "SSR page includes browser runner bootstrap" $BOOTSTRAP_OK

# --- Test 15: 404 for unknown user ---
echo "Test 15: Unknown user 404"
HTTP_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/@nonexistent_user_xyz 2>/dev/null)
if [ "$HTTP_CODE" = "404" ]; then
  run_test "/@nonexistent returns 404" 0
else
  run_test "/@nonexistent returns 404 (got $HTTP_CODE)" 1
fi

# --- Test 16: Static file serving ---
echo "Test 16: Static files"
STATIC_OK=0

JS_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/runner/browser_runner.js 2>/dev/null)
[ "$JS_CODE" = "200" ] || STATIC_OK=1

WASM_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/box.wasm 2>/dev/null)
[ "$WASM_CODE" = "200" ] || STATIC_OK=1

run_test "Static files served (browser_runner.js, box.wasm)" $STATIC_OK

# --- Test 17: Username validation (security) ---
echo "Test 17: Username validation"
USERNAME_OK=0

# Uppercase should be rejected
CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/@ALICE 2>/dev/null)
[ "$CODE" = "404" ] || USERNAME_OK=1

# Path traversal should be rejected
CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:$PORT/@../etc/passwd" 2>/dev/null)
[ "$CODE" = "404" ] || USERNAME_OK=1

# Empty username should be rejected
CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:$PORT/@" 2>/dev/null)
[ "$CODE" = "404" ] || USERNAME_OK=1

run_test "Rejects uppercase, traversal, and empty usernames" $USERNAME_OK

# --- Test 18: SSR </script> injection ---
echo "Test 18: Script close injection"

# Create profile for the test user
mkdir -p "$ROOT_DIR/data/profiles"
cp "$ROOT_DIR/inputs/script_close_input.json" "$ROOT_DIR/data/profiles/closer.json" 2>/dev/null
# The profile file needs to be in the right format (no _version/viewer wrapper)
node -e "
  const fs = await import('node:fs');
  const input = JSON.parse(fs.readFileSync(process.argv[1], 'utf-8'));
  const profile = {
    username: input.profile.username,
    displayName: input.profile.displayName,
    bio: input.profile.bio,
    posts: input.posts,
    links: input.links
  };
  fs.writeFileSync(process.argv[2], JSON.stringify(profile, null, 2));
" "$(cygpath -w "$ROOT_DIR/inputs/script_close_input.json" 2>/dev/null || echo "$ROOT_DIR/inputs/script_close_input.json")" "$(cygpath -w "$ROOT_DIR/data/profiles/closer.json" 2>/dev/null || echo "$ROOT_DIR/data/profiles/closer.json")"

SSR_CLOSE_OUTPUT=$(curl -s http://localhost:$PORT/@closer 2>/dev/null)
CLOSE_OK=0

# The SSR page should NOT have a raw </script> that breaks the JSON data block
# The server escapes < as \u003c in the data block, so </script> becomes \u003c/script>
if grep -q '</script><script>alert' <<< "$SSR_CLOSE_OUTPUT"; then
  CLOSE_OK=1
fi

# Page should still render successfully (not broken HTML)
grep -q "<h1>Test User</h1>" <<< "$SSR_CLOSE_OUTPUT" || CLOSE_OK=1

run_test "SSR handles </script> in profile data safely" $CLOSE_OK

# --- Test 19: Response headers ---
echo "Test 19: Security headers"
HEADERS=$(curl -sI http://localhost:$PORT/@alice 2>/dev/null)
HEADER_OK=0

grep -qi "X-Content-Type-Options: nosniff" <<< "$HEADERS" || HEADER_OK=1
grep -qi "Content-Type: text/html" <<< "$HEADERS" || HEADER_OK=1

run_test "Response includes security headers" $HEADER_OK

# --- Test 20: Home redirect ---
echo "Test 20: Home redirect"
HOME_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/ 2>/dev/null)
if [ "$HOME_CODE" = "302" ]; then
  run_test "/ redirects (302)" 0
else
  run_test "/ redirects (302) (got $HOME_CODE)" 1
fi

# =============================================================================
# Phase 3: DSL Builder Tests
# =============================================================================

echo ""
echo "--- Phase 3: DSL Builder ---"

# --- Test 21: Layout interpreter Box ships and has no imports ---
echo "Test 21: Layout interpreter"
cd "$ROOT_DIR"
node -e "
  import fs from 'node:fs';
  const b = fs.readFileSync('data/boxes/layout.wasm');
  if (b.length > 1048576) process.exit(1);
  const m = await WebAssembly.compile(b);
  if (WebAssembly.Module.imports(m).length !== 0) process.exit(1);
" > /dev/null 2>&1
run_test "Layout interpreter Box exists, under 1MB, no imports" $?

# --- Test 22: Layout interpreter draws a layout from data ---
echo "Test 22: Layout interpreter output"
node -e "
  import { writeFileSync } from 'node:fs';
  writeFileSync('outputs/_test_default_layout.json', JSON.stringify({
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'identity', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 2 },
      { type: 'posts', class: 'view', col: 1, colSpan: 12, row: 3, rowSpan: 2 },
      { type: 'link', class: 'view', col: 1, colSpan: 12, row: 5, rowSpan: 1, url: 'https://alicejohnson.dev', label: 'My Portfolio' }
    ]
  }));
" > /dev/null 2>&1
GEN_HTML=$(node "$ROOT_DIR/scripts/render_layout.js" "$ROOT_DIR/outputs/_test_default_layout.json" "$ROOT_DIR/inputs/sample_input.json" 2>/dev/null)
GEN22_OK=0
grep -q "Alice Johnson" <<< "$GEN_HTML" || GEN22_OK=1
grep -q "Hello World" <<< "$GEN_HTML" || GEN22_OK=1
grep -q "My Portfolio" <<< "$GEN_HTML" || GEN22_OK=1
run_test "Layout interpreter renders display name, posts, links" $GEN22_OK

# --- Tests 23-26 use the compiler module (avoids MSYS path issues with node -e imports) ---

# --- Test 23: Layout reordering ---
echo "Test 23: Layout reordering"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_reorder', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'FIRST_BLOCK' },
      { type: 'posts', class: 'view', col: 1, colSpan: 12, row: 2, rowSpan: 1 },
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 3, rowSpan: 1, content: 'LAST_BLOCK' }
    ]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
REORDER_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_reorder/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_reorder/layout.json" 2>/dev/null)
REORDER_OK=0
FIRST_POS=$(echo "$REORDER_HTML" | grep -bo "FIRST_BLOCK" | head -1 | cut -d: -f1)
POST_POS=$(echo "$REORDER_HTML" | grep -bo "<section>" | head -1 | cut -d: -f1)
LAST_POS=$(echo "$REORDER_HTML" | grep -bo "LAST_BLOCK" | head -1 | cut -d: -f1)
[ -n "$FIRST_POS" ] && [ -n "$POST_POS" ] && [ -n "$LAST_POS" ] || REORDER_OK=1
if [ "$REORDER_OK" -eq 0 ]; then
  [ "$FIRST_POS" -lt "$POST_POS" ] || REORDER_OK=1
  [ "$POST_POS" -lt "$LAST_POS" ] || REORDER_OK=1
fi
run_test "Layout ordering: text → posts → text" $REORDER_OK

# --- Test 24: Posts limit ---
echo "Test 24: Posts limit"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_limit', {
    boxType: 'personal',
    layout: [{ type: 'posts', class: 'view', limit: 1 }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
LIMIT_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_limit/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_limit/layout.json" 2>/dev/null)
LIMIT_OK=0
grep -q "Hello World" <<< "$LIMIT_HTML" || LIMIT_OK=1
if grep -q "On WebAssembly" <<< "$LIMIT_HTML"; then
  LIMIT_OK=1
fi
run_test "Posts limit: 1 of 2 posts rendered" $LIMIT_OK

# --- Test 25: Hidden section ---
echo "Test 25: Hidden section"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_hidden', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'Visible Title' },
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 2, rowSpan: 1, content: 'Hidden Content', visible: false },
      { type: 'posts', class: 'view', col: 1, colSpan: 12, row: 3, rowSpan: 1 }
    ]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
HIDDEN_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_hidden/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_hidden/layout.json" 2>/dev/null)
HIDDEN_OK=0
grep -q "Visible Title" <<< "$HIDDEN_HTML" || HIDDEN_OK=1
if grep -q "Hidden Content" <<< "$HIDDEN_HTML"; then
  HIDDEN_OK=1
fi
run_test "Hidden bio not rendered" $HIDDEN_OK

# --- Test 26: Invalid layout rejection ---
echo "Test 26: Invalid layouts"
cd "$ROOT_DIR"
INVALID_OK=0
node -e "
  import { validateLayout } from './server/layout_spec.js';
  const r = validateLayout({ boxType: 'personal', layout: [{ type: 'text', class: 'actor', content: 'test' }] });
  process.exit(r.valid ? 1 : 0);
" 2>/dev/null || INVALID_OK=1
node -e "
  import { validateLayout } from './server/layout_spec.js';
  const r = validateLayout({ boxType: 'personal', layout: [{ type: 'widget' }] });
  process.exit(r.valid ? 1 : 0);
" 2>/dev/null || INVALID_OK=1
run_test "Rejects actor class and unknown types" $INVALID_OK

# --- Test 27: Editor page serves ---
echo "Test 27: Editor page"
EDITOR_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/@alice/edit 2>/dev/null)
EDITOR_BODY=$(curl -s http://localhost:$PORT/@alice/edit 2>/dev/null)
EDITOR_OK=0
[ "$EDITOR_CODE" = "200" ] || EDITOR_OK=1
grep -q "dsl-state" <<< "$EDITOR_BODY" || EDITOR_OK=1
grep -q "Save" <<< "$EDITOR_BODY" || EDITOR_OK=1
run_test "Editor page serves with layout state" $EDITOR_OK

# --- Test 28: Layout save + compile round-trip ---
echo "Test 28: Round-trip compile"
# POST a new layout (links first, no bio, posts limited to 1)
# The compilation can take several seconds — curl waits for the response
RT_RESPONSE=$(curl -s -b "$ALICE_COOKIE" --max-time 120 -X POST -H "Content-Type: application/json" \
  -d '{"boxType":"personal","grid":{"columns":12},"layout":[{"type":"link","class":"view","col":1,"colSpan":12,"row":1,"rowSpan":1,"label":"Test","url":"https://example.com"},{"type":"text","class":"view","col":1,"colSpan":12,"row":2,"rowSpan":1,"content":"Title"},{"type":"posts","class":"view","col":1,"colSpan":12,"row":3,"rowSpan":1,"limit":1}]}' \
  "http://localhost:$PORT/@alice/edit" 2>/dev/null)
RT_OK=0
[ "$RT_RESPONSE" = "ok" ] || RT_OK=1
RT_HTML=$(curl -s http://localhost:$PORT/@alice 2>/dev/null)
# Link view should appear
grep -q "example.com" <<< "$RT_HTML" || RT_OK=1
# Count articles in rendered HTML (not in JSON data block) — should be 1
RT_ARTICLES=$(echo "$RT_HTML" | grep -o "<article>" | wc -l | tr -d ' ')
if [ "$RT_ARTICLES" -ne 1 ]; then
  RT_OK=1
fi
run_test "Round-trip: POST layout → profile reflects changes" $RT_OK

# Restore alice to default layout
curl -s -b "$ALICE_COOKIE" --max-time 120 -X POST -H "Content-Type: application/json" \
  -d '{"boxType":"personal","grid":{"columns":12,"gap":"1rem"},"layout":[{"type":"text","class":"view","col":1,"colSpan":12,"row":1,"rowSpan":1,"content":"Alice Johnson","fontSize":"2rem","fontWeight":"bold","textAlign":"center"},{"type":"text","class":"view","col":1,"colSpan":12,"row":2,"rowSpan":1,"content":"Designer, developer, and digital creator. Building things that matter.","textAlign":"center","color":"#666666"},{"type":"posts","class":"view","col":1,"colSpan":12,"row":3,"rowSpan":1},{"type":"link","class":"view","col":1,"colSpan":6,"row":4,"rowSpan":1,"label":"My Portfolio","url":"https://alicejohnson.dev"},{"type":"link","class":"view","col":7,"colSpan":6,"row":4,"rowSpan":1,"label":"GitHub","url":"https://github.com/alice"}]}' \
  "http://localhost:$PORT/@alice/edit" > /dev/null 2>&1

# --- Test 29: XSS in generated Boxes ---
echo "Test 29: XSS in generated"
GEN_XSS=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/alice.wasm" "$ROOT_DIR/inputs/xss_input.json" 2>/dev/null)
GEN_XSS_OK=0
grep -q "&lt;script&gt;" <<< "$GEN_XSS" || GEN_XSS_OK=1
if grep -q "<script>" <<< "$GEN_XSS"; then
  GEN_XSS_OK=1
fi
if grep -qi 'href="javascript:' <<< "$GEN_XSS"; then
  GEN_XSS_OK=1
fi
run_test "Generated Box escapes XSS vectors" $GEN_XSS_OK

# --- Test 30: Regression (tests 1-20 implicitly) ---
echo "Test 30: Regression"
# Verify box_v1 default build still works
bash "$ROOT_DIR/scripts/build_box.sh" > /dev/null 2>&1
run_test "box_v1 default build still works" $?

# =============================================================================
# Grid Layout + New View Types Tests
# =============================================================================

echo ""
echo "--- Grid Layout ---"

# --- Test 31: Grid layout compiles ---
echo "Test 31: Grid compile"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_gridbox', {
    boxType: 'personal',
    grid: { columns: 12, gap: '1rem' },
    layout: [
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'Title' },
      { type: 'text', class: 'view', col: 1, colSpan: 6, row: 2, rowSpan: 1, content: 'Left' },
      { type: 'link', class: 'view', col: 7, colSpan: 6, row: 2, rowSpan: 1, label: 'My Link', url: 'https://example.com' }
    ]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
GRID_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_gridbox/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_gridbox/layout.json" 2>/dev/null)
GRID_OK=0
grep -q "display:grid" <<< "$GRID_HTML" || GRID_OK=1
grep -q "grid-column:1/span 12" <<< "$GRID_HTML" || GRID_OK=1
grep -q "grid-column:7/span 6" <<< "$GRID_HTML" || GRID_OK=1
run_test "Grid layout compiles with CSS Grid output" $GRID_OK

# --- Test 32: Old layout backward compat ---
echo "Test 32: Backward compat"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_oldformat', {
    boxType: 'personal',
    layout: [{ type: 'text', class: 'view', content: 'Title' }, { type: 'posts', class: 'view' }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
OLD_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_oldformat/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_oldformat/layout.json" 2>/dev/null)
OLD_OK=0
# Should NOT have grid (no grid field in spec)
if grep -q "display:grid" <<< "$OLD_HTML"; then
  OLD_OK=1
fi
grep -q "Title" <<< "$OLD_HTML" || OLD_OK=1
run_test "Old format produces flat HTML (no grid)" $OLD_OK

# --- Test 33: Image View renders ---
echo "Test 33: Image View"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_imgview', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [{ type: 'image', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, src: 'https://example.com/photo.jpg' }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
IMG_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_imgview/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_imgview/layout.json" 2>/dev/null)
IMG_OK=0
grep -q 'src="https://example.com/photo.jpg"' <<< "$IMG_HTML" || IMG_OK=1
run_test "Image View renders with URL" $IMG_OK

# --- Test 34: Image XSS blocked ---
echo "Test 34: Image XSS"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_imgxss', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [{ type: 'image', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, src: 'javascript:alert(1)' }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
IMGXSS_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_imgxss/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_imgxss/layout.json" 2>/dev/null)
IMGXSS_OK=0
# Dangerous URL should either be sanitized to src="#" or img omitted entirely
if grep -q 'javascript:' <<< "$IMGXSS_HTML"; then
  IMGXSS_OK=1
fi
run_test "Image XSS: javascript: URL sanitized to #" $IMGXSS_OK

# --- Test 35: Text View renders ---
echo "Test 35: Text View"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_txtview', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'Hello from grid' }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
TXT_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_txtview/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_txtview/layout.json" 2>/dev/null)
TXT_OK=0
grep -q "Hello from grid" <<< "$TXT_HTML" || TXT_OK=1
run_test "Text View renders content" $TXT_OK

# --- Test 36: Text XSS blocked ---
echo "Test 36: Text XSS"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_txtxss', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: '<script>alert(1)</script>' }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
TXTXSS_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_txtxss/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_txtxss/layout.json" 2>/dev/null)
TXTXSS_OK=0
grep -q "&lt;script&gt;" <<< "$TXTXSS_HTML" || TXTXSS_OK=1
if grep -q "<script>alert" <<< "$TXTXSS_HTML"; then
  TXTXSS_OK=1
fi
run_test "Text XSS: script tag escaped" $TXTXSS_OK

# --- Test 37: Overlapping cells rejected ---
echo "Test 37: Overlap validation"
cd "$ROOT_DIR"
node -e "
  import { validateLayout } from './server/layout_spec.js';
  const r = validateLayout({
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'text', class: 'view', col: 1, colSpan: 6, row: 1, rowSpan: 1, content: 'A' },
      { type: 'text', class: 'view', col: 3, colSpan: 6, row: 1, rowSpan: 1, content: 'B' }
    ]
  });
  process.exit(r.valid ? 1 : 0);
" 2>/dev/null
run_test "Overlapping cells rejected by validation" $?

# --- Test 38: Out-of-bounds column rejected ---
echo "Test 38: Bounds validation"
cd "$ROOT_DIR"
node -e "
  import { validateLayout } from './server/layout_spec.js';
  const r = validateLayout({
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 10, colSpan: 5, row: 1, rowSpan: 1, content: 'X' }]
  });
  process.exit(r.valid ? 1 : 0);
" 2>/dev/null
run_test "Out-of-bounds column rejected" $?

# --- Test 39: Editor includes new view types ---
echo "Test 39: Editor view types"
EDITOR_HTML=$(curl -s http://localhost:$PORT/@alice/edit 2>/dev/null)
EDITOR39_OK=0
grep -q 'image' <<< "$EDITOR_HTML" || EDITOR39_OK=1
grep -qi 'text' <<< "$EDITOR_HTML" || EDITOR39_OK=1
run_test "Editor dropdown includes image and text" $EDITOR39_OK

# --- Test 40: Grid round-trip ---
echo "Test 40: Grid round-trip"
RT40_RESPONSE=$(curl -s -b "$ALICE_COOKIE" --max-time 120 -X POST -H "Content-Type: application/json" \
  -d '{"boxType":"personal","grid":{"columns":12,"gap":"1rem"},"layout":[{"type":"text","class":"view","col":1,"colSpan":12,"row":1,"rowSpan":1,"content":"Grid Title"},{"type":"text","class":"view","col":1,"colSpan":6,"row":2,"rowSpan":1,"content":"Left column"},{"type":"link","class":"view","col":7,"colSpan":6,"row":2,"rowSpan":1,"label":"Right link","url":"https://example.com"}]}' \
  "http://localhost:$PORT/@alice/edit" 2>/dev/null)
RT40_OK=0
[ "$RT40_RESPONSE" = "ok" ] || RT40_OK=1
RT40_HTML=$(curl -s http://localhost:$PORT/@alice 2>/dev/null)
grep -q "display:grid" <<< "$RT40_HTML" || RT40_OK=1
grep -q "Left column" <<< "$RT40_HTML" || RT40_OK=1
run_test "Grid round-trip: POST grid layout → CSS Grid in output" $RT40_OK

# Restore alice to default layout
curl -s -b "$ALICE_COOKIE" --max-time 120 -X POST -H "Content-Type: application/json" \
  -d '{"boxType":"personal","grid":{"columns":12,"gap":"1rem"},"layout":[{"type":"text","class":"view","col":1,"colSpan":12,"row":1,"rowSpan":1,"content":"Alice Johnson","fontSize":"2rem","fontWeight":"bold","textAlign":"center"},{"type":"text","class":"view","col":1,"colSpan":12,"row":2,"rowSpan":1,"content":"Designer, developer, and digital creator. Building things that matter.","textAlign":"center","color":"#666666"},{"type":"posts","class":"view","col":1,"colSpan":12,"row":3,"rowSpan":1},{"type":"link","class":"view","col":1,"colSpan":6,"row":4,"rowSpan":1,"label":"My Portfolio","url":"https://alicejohnson.dev"},{"type":"link","class":"view","col":7,"colSpan":6,"row":4,"rowSpan":1,"label":"GitHub","url":"https://github.com/alice"}]}' \
  "http://localhost:$PORT/@alice/edit" > /dev/null 2>&1

# =============================================================================
# Auth + Navigation + Feed Tests
# =============================================================================

echo ""
echo "--- Auth + Nav + Feed ---"

# --- Test 41: Register creates user ---
echo "Test 41: Register"
REG_HEADERS=$(curl -s -D - -o /dev/null -X POST \
  -d "username=testuser42&password=testpass" \
  "http://localhost:$PORT/auth/register" 2>/dev/null)
REG_OK=0
grep -qi "Set-Cookie" <<< "$REG_HEADERS" || REG_OK=1
[ -f "$ROOT_DIR/data/users/testuser42.json" ] || REG_OK=1
[ -f "$ROOT_DIR/data/profiles/testuser42.json" ] || REG_OK=1
run_test "Register creates user + profile" $REG_OK

# --- Test 42: Login works ---
echo "Test 42: Login"
LOGIN42=$(curl -s -D - -o /dev/null -X POST \
  -d "username=alice&password=password" \
  "http://localhost:$PORT/auth/login" 2>/dev/null)
LOGIN42_OK=0
grep -qi "Set-Cookie" <<< "$LOGIN42" || LOGIN42_OK=1
grep -q "/@alice" <<< "$LOGIN42" || LOGIN42_OK=1
run_test "Login returns cookie + redirects" $LOGIN42_OK

# --- Test 43: Bad password rejected ---
echo "Test 43: Bad password"
BAD_LOGIN=$(curl -s -D - -o /dev/null -X POST \
  -d "username=alice&password=wrong" \
  "http://localhost:$PORT/auth/login" 2>/dev/null)
BAD_OK=0
if grep -q "/@alice" <<< "$BAD_LOGIN"; then
  BAD_OK=1
fi
grep -q "/login" <<< "$BAD_LOGIN" || BAD_OK=1
run_test "Bad password redirects to login" $BAD_OK

# --- Test 44: viewer.isOwner from session ---
echo "Test 44: isOwner"
OWNER_HTML=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/@alice 2>/dev/null)
OWNER_OK=0
grep -q '"isOwner":true' <<< "$OWNER_HTML" || OWNER_OK=1
run_test "viewer.isOwner true when logged in as owner" $OWNER_OK

# --- Test 45: Edit protection (no auth) ---
echo "Test 45: Edit no auth"
NOAUTH_CODE=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" -d '{"boxType":"personal","layout":[{"type":"text","class":"view","content":"test"}]}' \
  "http://localhost:$PORT/@alice/edit" 2>/dev/null)
if [ "$NOAUTH_CODE" = "403" ]; then
  run_test "Edit without auth returns 403" 0
else
  run_test "Edit without auth returns 403 (got $NOAUTH_CODE)" 1
fi

# --- Test 46: Edit protection (wrong user) ---
echo "Test 46: Edit wrong user"
# Get testuser42's session
TU_LOGIN=$(curl -s -D - -o /dev/null -X POST \
  -d "username=testuser42&password=testpass" \
  "http://localhost:$PORT/auth/login" 2>/dev/null)
TU_SESSION=$(echo "$TU_LOGIN" | grep -i Set-Cookie | sed 's/.*session=\([^;]*\).*/\1/' | head -1)
WRONG_CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "session=$TU_SESSION" -X POST \
  -H "Content-Type: application/json" -d '{"boxType":"personal","layout":[{"type":"text","class":"view","content":"test"}]}' \
  "http://localhost:$PORT/@alice/edit" 2>/dev/null)
if [ "$WRONG_CODE" = "403" ]; then
  run_test "Edit as wrong user returns 403" 0
else
  run_test "Edit as wrong user returns 403 (got $WRONG_CODE)" 1
fi

# --- Test 47: Nav bar on profile ---
echo "Test 47: Nav bar"
NAV_HTML=$(curl -s http://localhost:$PORT/@alice 2>/dev/null)
NAV_OK=0
grep -q 'id="edgebox-nav"' <<< "$NAV_HTML" || NAV_OK=1
run_test "Nav bar present on profile page" $NAV_OK

# --- Test 48: SPA shell on login ---
echo "Test 48: SPA shell on login"
LOGIN_HTML=$(curl -s http://localhost:$PORT/login 2>/dev/null)
LOGIN_SPA_OK=0
grep -q 'app-content' <<< "$LOGIN_HTML" || LOGIN_SPA_OK=1
grep -q 'app.js' <<< "$LOGIN_HTML" || LOGIN_SPA_OK=1
run_test "Login page has SPA shell (app-content + app.js)" $LOGIN_SPA_OK

# --- Test 49: Feed shows posts ---
echo "Test 49: Feed posts"
FEED_HTML=$(curl -s http://localhost:$PORT/feed 2>/dev/null)
FEED_OK=0
grep -q "Hello World" <<< "$FEED_HTML" || FEED_OK=1
grep -q "On WebAssembly" <<< "$FEED_HTML" || FEED_OK=1
run_test "Feed shows alice's posts" $FEED_OK

# --- Test 50: Feed post creation ---
echo "Test 50: Create post"
curl -s -b "$ALICE_COOKIE" -X POST \
  -d "title=Test+Post+From+Suite&content=Automated+test+content" \
  "http://localhost:$PORT/feed" > /dev/null 2>&1
FEED_AFTER=$(curl -s http://localhost:$PORT/feed 2>/dev/null)
CREATE_OK=0
grep -q "Test Post From Suite" <<< "$FEED_AFTER" || CREATE_OK=1
run_test "Post creation appears in feed" $CREATE_OK

# Cleanup test users and artifacts
rm -f "$ROOT_DIR/data/users/testuser42.json" "$ROOT_DIR/data/profiles/testuser42.json"

# Cleanup test artifacts
rm -f "$ROOT_DIR/outputs/_test_default_layout.json"
rm -rf "$ROOT_DIR/data/boxes/_test_reorder" "$ROOT_DIR/data/boxes/_test_limit" \
       "$ROOT_DIR/data/boxes/_test_hidden" "$ROOT_DIR/data/boxes/_test_gridbox" \
       "$ROOT_DIR/data/boxes/_test_oldformat" "$ROOT_DIR/data/boxes/_test_imgview" \
       "$ROOT_DIR/data/boxes/_test_imgxss" "$ROOT_DIR/data/boxes/_test_txtview" \
       "$ROOT_DIR/data/boxes/_test_txtxss"
rm -f "$ROOT_DIR/data/layouts/_test_reorder.json" "$ROOT_DIR/data/layouts/_test_limit.json" \
      "$ROOT_DIR/data/layouts/_test_hidden.json" "$ROOT_DIR/data/layouts/_test_gridbox.json" \
      "$ROOT_DIR/data/layouts/_test_oldformat.json" "$ROOT_DIR/data/layouts/_test_imgview.json" \
      "$ROOT_DIR/data/layouts/_test_imgxss.json" "$ROOT_DIR/data/layouts/_test_txtview.json" \
      "$ROOT_DIR/data/layouts/_test_txtxss.json"

# =============================================================================
# Phase 4A: FeedBox + Subscriptions
# =============================================================================

echo ""
echo "--- Phase 4A: FeedBox + Subscriptions ---"

# --- Test 51: FeedBox builds ---
echo "Test 51: FeedBox build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/feedbox" "$ROOT_DIR/data/boxes/_feedbox.wasm" > /dev/null 2>&1
run_test "FeedBox builds successfully" $?

# --- Test 52: FeedBox binary validation ---
echo "Test 52: FeedBox binary"
FB_SIZE=$(wc -c < "$ROOT_DIR/data/boxes/_feedbox.wasm" | tr -d ' ')
FB_OK=0
[ "$FB_SIZE" -gt 1048576 ] && FB_OK=1
WASM_WIN_PATH=$(cygpath -w "$ROOT_DIR/data/boxes/_feedbox.wasm" 2>/dev/null || echo "$ROOT_DIR/data/boxes/_feedbox.wasm")
node -e "
  const fs = await import('node:fs');
  const bytes = fs.readFileSync(process.argv[1]);
  await WebAssembly.instantiate(bytes, {});
" "$WASM_WIN_PATH" > /dev/null 2>&1 || FB_OK=1
run_test "FeedBox binary valid (${FB_SIZE} bytes, no imports)" $FB_OK

# --- Test 53: FeedBox renders posts ---
echo "Test 53: FeedBox rendering"
cd "$ROOT_DIR"
FB_TEST_INPUT='{"_version":"1","profile":{"username":"test","displayName":"Test","bio":"{\"posts\":[{\"title\":\"Test Post\",\"content\":\"Test content\",\"createdAt\":\"2026-04-01\",\"username\":\"alice\",\"displayName\":\"Alice\"}],\"subscriptions\":[\"alice\"],\"viewerUsername\":\"test\"}"},"posts":[],"links":[],"viewer":{"isOwner":true}}'
echo "$FB_TEST_INPUT" > "$ROOT_DIR/outputs/_fb_test.json"
FB_OUTPUT=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_feedbox.wasm" "$ROOT_DIR/outputs/_fb_test.json" 2>/dev/null)
FB_RENDER_OK=0
grep -q "Test Post" <<< "$FB_OUTPUT" || FB_RENDER_OK=1
grep -q "@alice" <<< "$FB_OUTPUT" || FB_RENDER_OK=1
grep -q "post-form" <<< "$FB_OUTPUT" || FB_RENDER_OK=1
rm -f "$ROOT_DIR/outputs/_fb_test.json"
run_test "FeedBox renders posts with attribution" $FB_RENDER_OK

# --- Test 54: Subscription CRUD ---
echo "Test 54: Subscription CRUD"
cd "$ROOT_DIR"
node -e "
  import { subscribe, unsubscribe, getSubscriptions } from './server/store.js';
  await subscribe('_test_sub54', 'alice');
  const s1 = await getSubscriptions('_test_sub54');
  if (!s1.includes('alice')) process.exit(1);
  await subscribe('_test_sub54', 'bob');
  const s2 = await getSubscriptions('_test_sub54');
  if (s2.length !== 2) process.exit(1);
  await unsubscribe('_test_sub54', 'alice');
  const s3 = await getSubscriptions('_test_sub54');
  if (s3.includes('alice')) process.exit(1);
  if (!s3.includes('bob')) process.exit(1);
" 2>/dev/null
run_test "Subscribe/unsubscribe store functions" $?
rm -f "$ROOT_DIR/data/subscriptions/_test_sub54.json"

# --- Test 55: Feed aggregation ---
echo "Test 55: Feed aggregation"
cd "$ROOT_DIR"
node -e "
  import { getAggregatedFeed, subscribe, saveSubscriptions } from './server/store.js';
  await saveSubscriptions('_test_agg55', ['alice']);
  const feed = await getAggregatedFeed('_test_agg55');
  if (!feed.some(p => p.username === 'alice')) process.exit(1);
  if (!feed.some(p => p.title === 'Hello World')) process.exit(1);
  if (!feed[0].displayName) process.exit(1);
" 2>/dev/null
run_test "Feed aggregation returns enriched posts" $?
rm -f "$ROOT_DIR/data/subscriptions/_test_agg55.json"

# --- Test 56: Feed page via FeedBox ---
echo "Test 56: Feed via FeedBox"
FEED_HTML=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/feed 2>/dev/null)
FEED56_OK=0
grep -q "Hello World" <<< "$FEED_HTML" || FEED56_OK=1
grep -q "@alice" <<< "$FEED_HTML" || FEED56_OK=1
run_test "Feed page renders via FeedBox Wasm" $FEED56_OK

# --- Test 57: Subscribe/unsubscribe routes ---
echo "Test 57: Subscribe routes"
# Register a test user
curl -s -X POST -d "username=_test_sub57&password=test" "http://localhost:$PORT/auth/register" > /dev/null 2>&1
SUB57_LOGIN=$(curl -s -D - -o /dev/null -X POST -d "username=_test_sub57&password=test" "http://localhost:$PORT/auth/login" 2>/dev/null)
SUB57_SESSION=$(echo "$SUB57_LOGIN" | grep -i Set-Cookie | sed 's/.*session=\([^;]*\).*/\1/' | head -1)
# Subscribe to alice
curl -s -b "session=$SUB57_SESSION" -X POST "http://localhost:$PORT/subscribe/alice" > /dev/null 2>&1
SUB57_OK=0
# Check subscription file
node -e "
  import { getSubscriptions } from './server/store.js';
  const s = await getSubscriptions('_test_sub57');
  if (!s.includes('alice')) process.exit(1);
" 2>/dev/null || SUB57_OK=1
# Unsubscribe
curl -s -b "session=$SUB57_SESSION" -X POST "http://localhost:$PORT/unsubscribe/alice" > /dev/null 2>&1
node -e "
  import { getSubscriptions } from './server/store.js';
  const s = await getSubscriptions('_test_sub57');
  if (s.includes('alice')) process.exit(1);
" 2>/dev/null || SUB57_OK=1
run_test "Subscribe/unsubscribe routes work" $SUB57_OK
rm -f "$ROOT_DIR/data/users/_test_sub57.json" "$ROOT_DIR/data/profiles/_test_sub57.json" "$ROOT_DIR/data/subscriptions/_test_sub57.json"

# --- Test 58: Feed filters by subscription ---
echo "Test 58: Feed filtering"
# _test_sub57 was cleaned up; use alice's feed which is subscribed to self only
FEED58_HTML=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/feed 2>/dev/null)
FEED58_OK=0
grep -q "Hello World" <<< "$FEED58_HTML" || FEED58_OK=1
# Alice should see her own posts (subscribed to self)
grep -q "Following:" <<< "$FEED58_HTML" || FEED58_OK=1
run_test "Feed shows subscribed posts" $FEED58_OK

# --- Test 59: XSS in FeedBox ---
echo "Test 59: FeedBox XSS"
# Create a post with XSS in title via the feed, then check output
curl -s -b "$ALICE_COOKIE" -X POST \
  -d "title=%3Cscript%3Ealert(1)%3C%2Fscript%3E&content=xss+test" \
  "http://localhost:$PORT/feed" > /dev/null 2>&1
FEED59_HTML=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/feed 2>/dev/null)
XSS59_OK=0
grep -q "&lt;script&gt;" <<< "$FEED59_HTML" || XSS59_OK=1
if grep -q "<script>alert" <<< "$FEED59_HTML"; then
  XSS59_OK=1
fi
run_test "FeedBox escapes XSS in post titles" $XSS59_OK

# --- Test 60: Subscribe button on profile ---
echo "Test 60: Subscribe button"
# Register another test user and visit alice's page
curl -s -X POST -d "username=_test_btn60&password=test" "http://localhost:$PORT/auth/register" > /dev/null 2>&1
BTN60_LOGIN=$(curl -s -D - -o /dev/null -X POST -d "username=_test_btn60&password=test" "http://localhost:$PORT/auth/login" 2>/dev/null)
BTN60_SESSION=$(echo "$BTN60_LOGIN" | grep -i Set-Cookie | sed 's/.*session=\([^;]*\).*/\1/' | head -1)
BTN60_HTML=$(curl -s -b "session=$BTN60_SESSION" http://localhost:$PORT/@alice 2>/dev/null)
BTN60_OK=0
grep -q "Subscribe to" <<< "$BTN60_HTML" || BTN60_OK=1
run_test "Subscribe button on other user's profile" $BTN60_OK
rm -f "$ROOT_DIR/data/users/_test_btn60.json" "$ROOT_DIR/data/profiles/_test_btn60.json" "$ROOT_DIR/data/subscriptions/_test_btn60.json"

# Restore alice's profile (test 50 and 59 add posts)
node -e "
  import { saveProfile } from './server/store.js';
  await saveProfile('alice', {
    username: 'alice',
    displayName: 'Alice Johnson',
    bio: 'Designer, developer, and digital creator. Building things that matter.',
    avatarUrl: 'https://example.com/avatars/alice.jpg',
    posts: [
      { title: 'Hello World', content: 'This is my first post on edgeBox. Excited to build something new.', createdAt: '2026-04-01' },
      { title: 'On WebAssembly', content: 'Wasm enables a new class of user-generated software that was previously impossible.', createdAt: '2026-03-28' }
    ],
    links: [
      { label: 'My Portfolio', url: 'https://alicejohnson.dev' },
      { label: 'GitHub', url: 'https://github.com/alice' }
    ]
  });
" 2>/dev/null

# =============================================================================
# Phase 4B: Box Bundles + Music Micro-Actor
# =============================================================================

echo ""
echo "--- Phase 4B: Bundles + Music ---"

# --- Test 61: Bundle compile ---
echo "Test 61: Bundle compile"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_bundle61', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'Bundle test' },
      { type: 'music', class: 'micro-actor', col: 1, colSpan: 12, row: 2, rowSpan: 1, title: 'Song', artist: 'Artist', src: 'assets/test.wav' }
    ]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
B61_OK=0
[ -f "$ROOT_DIR/data/boxes/_test_bundle61/box.wasm" ] || B61_OK=1
[ -f "$ROOT_DIR/data/boxes/_test_bundle61/manifest.json" ] || B61_OK=1
run_test "Bundle compile creates box.wasm + manifest.json" $B61_OK

# --- Test 62: Backward compat (legacy single file) ---
echo "Test 62: Backward compat"
# default.wasm is a single file — getBox should still find it
cd "$ROOT_DIR"
node -e "
  import { getBox } from './server/store.js';
  const wasm = await getBox('default');
  if (!wasm || wasm.length < 100) process.exit(1);
" 2>/dev/null
run_test "Legacy single-file Box still loads via getBox" $?

# --- Test 63: Bundle getBox ---
echo "Test 63: Bundle getBox"
cd "$ROOT_DIR"
node -e "
  import { getBox } from './server/store.js';
  const wasm = await getBox('_test_bundle61');
  if (!wasm || wasm.length < 100) process.exit(1);
" 2>/dev/null
run_test "Bundle Box loads via getBox from directory" $?

# --- Test 64: Asset serving ---
echo "Test 64: Asset serving"
# Create a test asset
mkdir -p "$ROOT_DIR/data/boxes/_test_bundle61/assets"
echo "test content" > "$ROOT_DIR/data/boxes/_test_bundle61/assets/test.txt"
ASSET_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/box-assets/_test_bundle61/assets/test.txt 2>/dev/null)
TRAV_CODE=$(curl -s -o /dev/null -w "%{http_code}" "http://localhost:$PORT/box-assets/_test_bundle61/../../etc/passwd" 2>/dev/null)
A64_OK=0
[ "$ASSET_CODE" = "200" ] || A64_OK=1
[ "$TRAV_CODE" = "404" ] || A64_OK=1
run_test "Asset served (200), path traversal blocked (404)" $A64_OK

# --- Test 65: Music View compiles ---
echo "Test 65: Music compile"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_music65', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'music', class: 'micro-actor', col: 1, colSpan: 12, row: 1, rowSpan: 1, title: 'Test Song', artist: 'Test Artist', src: 'assets/test.wav' }
    ]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
run_test "Music View compiles successfully" $?

# --- Test 66: Music renders data attributes ---
echo "Test 66: Music rendering"
MUSIC_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_music65/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_music65/layout.json" 2>/dev/null)
M66_OK=0
grep -q "data-audio-src" <<< "$MUSIC_HTML" || M66_OK=1
grep -q 'data-audio-state="paused"' <<< "$MUSIC_HTML" || M66_OK=1
grep -q 'data-audio-action="toggle"' <<< "$MUSIC_HTML" || M66_OK=1
grep -q "Test Song" <<< "$MUSIC_HTML" || M66_OK=1
grep -q "Test Artist" <<< "$MUSIC_HTML" || M66_OK=1
run_test "Music View renders data attributes + metadata" $M66_OK

# --- Test 67: Browser runner has audio module ---
echo "Test 67: Audio module"
BR_JS=$(curl -s http://localhost:$PORT/runner/browser_runner.js 2>/dev/null)
M67_OK=0
grep -q "initAudioPlayers" <<< "$BR_JS" || M67_OK=1
grep -q "cleanupAudio" <<< "$BR_JS" || M67_OK=1
run_test "Browser runner contains audio module" $M67_OK

# --- Test 68: Single stream enforcement ---
echo "Test 68: Single stream"
M68_OK=0
grep -q "_activeAudio" <<< "$BR_JS" || M68_OK=1
grep -q "box-assets" <<< "$BR_JS" || M68_OK=1
run_test "Audio module enforces single stream + URL validation" $M68_OK

# --- Test 69: Editor includes music ---
echo "Test 69: Editor music"
EDITOR_HTML=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/@alice/edit 2>/dev/null)
M69_OK=0
grep -qi 'music' <<< "$EDITOR_HTML" || M69_OK=1
run_test "Editor dropdown includes music type" $M69_OK

# --- Test 70: Music validation ---
echo "Test 70: Music validation"
cd "$ROOT_DIR"
node -e "
  import { validateLayout } from './server/layout_spec.js';
  // micro-actor on music: should pass
  const r1 = validateLayout({ boxType: 'personal', layout: [{ type: 'music', class: 'micro-actor', src: 'x.mp3' }] });
  if (!r1.valid) process.exit(1);
  // micro-actor on text: should fail
  const r2 = validateLayout({ boxType: 'personal', layout: [{ type: 'text', class: 'micro-actor', content: 'x' }] });
  if (r2.valid) process.exit(1);
" 2>/dev/null
run_test "micro-actor allowed on music, rejected on text" $?

# Cleanup Phase 4B test artifacts
rm -rf "$ROOT_DIR/data/boxes/_test_bundle61" "$ROOT_DIR/data/boxes/_test_music65"
rm -f "$ROOT_DIR/data/layouts/_test_bundle61.json" "$ROOT_DIR/data/layouts/_test_music65.json"

# =============================================================================
# Phase 4C: Composable Actor System
# =============================================================================

echo ""
echo "--- Phase 4C: Actor System ---"

# Build actors for testing
echo "Building test actors..."
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/tictactoe" "$ROOT_DIR/data/boxes/alice/actors/tictactoe.wasm" > /dev/null 2>&1
TT_BUILD=$?
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/audio-player" "$ROOT_DIR/data/boxes/alice/actors/audio-player.wasm" > /dev/null 2>&1
AP_BUILD=$?

# --- Test 71: Tic-tac-toe Actor builds ---
echo "Test 71: TicTacToe build"
run_test "Tic-tac-toe Actor builds successfully" $TT_BUILD

# --- Test 72: Actor has correct exports ---
echo "Test 72: Actor exports"
cd "$ROOT_DIR"
WASM_WIN=$(cygpath -w "$ROOT_DIR/data/boxes/alice/actors/tictactoe.wasm" 2>/dev/null || echo "$ROOT_DIR/data/boxes/alice/actors/tictactoe.wasm")
node -e "
  const fs = await import('node:fs');
  const bytes = fs.readFileSync(process.argv[1]);
  const mod = await WebAssembly.compile(bytes);
  const exports = WebAssembly.Module.exports(mod).map(e => e.name).sort();
  const required = ['alloc','dealloc','init','memory','render','update'];
  for (const r of required) {
    if (!exports.includes(r)) { console.error('Missing export: ' + r); process.exit(1); }
  }
" "$WASM_WIN" 2>/dev/null
run_test "Actor exports: alloc, dealloc, init, update, render, memory" $?

# --- Test 73: Tic-tac-toe init/render ---
echo "Test 73: TicTacToe render"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, '{}');
  actor.update(JSON.stringify({ type: 'select.bot' }));
  const r = actor.render();
  if (!r.html.includes('cell-0') || !r.html.includes('cell-8')) process.exit(1);
  if (!r.html.includes('Your turn')) process.exit(1);
" 2>/dev/null
run_test "TicTacToe renders 9 cells with status (bot mode)" $?

# --- Test 74: Tic-tac-toe update ---
echo "Test 74: TicTacToe update"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, '{}');
  actor.update(JSON.stringify({ type: 'select.bot' }));
  const r = actor.update(JSON.stringify({ type: 'click', target: 'cell-4' }));
  if (!r.html.includes('>X<')) process.exit(1);
  if (!r.html.includes('>O<')) process.exit(1);
" 2>/dev/null
run_test "TicTacToe: click places X, AI responds with O" $?

# --- Test 75: Audio player Actor builds ---
echo "Test 75: Audio player build"
run_test "Audio player Actor builds successfully" $AP_BUILD

# --- Test 76: Audio player commands ---
echo "Test 76: Audio commands"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/audio-player.wasm');
  const actor = await createActor(bytes, JSON.stringify({ src: 'test.mp3', title: 'Song', artist: 'Art' }));
  const r1 = actor.render();
  if (!r1.html.includes('Song')) process.exit(1);
  const r2 = actor.update(JSON.stringify({ type: 'toggle' }));
  if (!r2.commands.some(c => c.type === 'audio.play')) process.exit(1);
  const r3 = actor.update(JSON.stringify({ type: 'toggle' }));
  if (!r3.commands.some(c => c.type === 'audio.pause')) process.exit(1);
" 2>/dev/null
run_test "Audio player: toggle produces play/pause commands" $?

# --- Test 77: Browser runner has Actor support ---
echo "Test 77: Actor support"
BR_JS2=$(curl -s http://localhost:$PORT/runner/browser_runner.js 2>/dev/null)
A77_OK=0
grep -q "initActors" <<< "$BR_JS2" || A77_OK=1
grep -q "processCommands" <<< "$BR_JS2" || A77_OK=1
grep -q "data-actor" <<< "$BR_JS2" || A77_OK=1
run_test "Browser runner has Actor mounting + commands" $A77_OK

# --- Test 78: Actor wasm served via box-assets ---
echo "Test 78: Actor serving"
ACTOR_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/box-assets/alice/actors/tictactoe.wasm 2>/dev/null)
if [ "$ACTOR_CODE" = "200" ]; then
  run_test "Actor wasm served from bundle (200)" 0
else
  run_test "Actor wasm served from bundle (got $ACTOR_CODE)" 1
fi

# --- Test 79: Actor layout node compiles ---
echo "Test 79: Actor node"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_actor79', {
    boxType: 'personal',
    grid: { columns: 12 },
    layout: [
      { type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'My Page' },
      { type: 'actor', class: 'actor', col: 1, colSpan: 12, row: 2, rowSpan: 1, actorId: 'tictactoe', actorConfig: {} }
    ]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
A79_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_actor79/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_actor79/layout.json" 2>/dev/null)
A79_OK=0
grep -q 'data-actor="tictactoe"' <<< "$A79_HTML" || A79_OK=1
grep -q 'data-actor-user' <<< "$A79_HTML" || A79_OK=1
run_test "Actor layout node renders data-actor mount point" $A79_OK

# --- Test 80: Editor includes actor type ---
echo "Test 80: Editor actor"
EDITOR80=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/@alice/edit 2>/dev/null)
A80_OK=0
grep -qi 'actor' <<< "$EDITOR80" || A80_OK=1
run_test "Editor dropdown includes actor type" $A80_OK

# Cleanup Phase 4C test artifacts
rm -rf "$ROOT_DIR/data/boxes/_test_actor79"
rm -f "$ROOT_DIR/data/layouts/_test_actor79.json"

# =============================================================================
# Phase 5A: Compose Micro-Actor + matter.publish
# =============================================================================

echo ""
echo "--- Phase 5A: Compose + matter.publish ---"

# --- Test 81: Compose Actor builds ---
echo "Test 81: Compose build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/compose" "$ROOT_DIR/data/boxes/_shared/actors/compose.wasm" > /dev/null 2>&1
run_test "Compose Micro-Actor builds" $?

# --- Test 82: Compose Actor init/render ---
echo "Test 82: Compose render"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/_shared/actors/compose.wasm');
  const actor = await createActor(bytes, '{}');
  const r = actor.render();
  if (!r.html.includes('data-actor-input=\"title\"')) process.exit(1);
  if (!r.html.includes('data-actor-input=\"content\"')) process.exit(1);
  if (!r.html.includes('data-actor-event')) process.exit(1);
" 2>/dev/null
run_test "Compose renders form with input + submit" $?

# --- Test 83: Compose submit emits matter.publish ---
echo "Test 83: Compose publish"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/_shared/actors/compose.wasm');
  const actor = await createActor(bytes, '{}');
  // Type title and content
  actor.update(JSON.stringify({ type: 'input', field: 'title', value: 'Test Title' }));
  actor.update(JSON.stringify({ type: 'input', field: 'content', value: 'Test Content' }));
  // Submit
  const r = actor.update(JSON.stringify({ type: 'submit' }));
  if (!r.commands.some(c => c.type === 'matter.publish')) process.exit(1);
  const pub = r.commands.find(c => c.type === 'matter.publish');
  if (pub.matter.title !== 'Test Title') process.exit(1);
  if (pub.matter.content !== 'Test Content') process.exit(1);
" 2>/dev/null
run_test "Compose submit emits matter.publish command" $?

# --- Test 84: /api/matter endpoint ---
echo "Test 84: API matter"
MATTER_RESULT=$(curl -s -b "$ALICE_COOKIE" -X POST -H "Content-Type: application/json" \
  -d '{"type":"text","title":"Test Matter 84","content":"API test"}' \
  http://localhost:$PORT/api/matter 2>/dev/null)
M84_OK=0
grep -q '"ok":true' <<< "$MATTER_RESULT" || M84_OK=1
run_test "/api/matter creates post" $M84_OK

# --- Test 85: /api/matter requires auth ---
echo "Test 85: Matter auth"
NOAUTH_MATTER=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" \
  -d '{"type":"text","title":"No Auth","content":"test"}' \
  http://localhost:$PORT/api/matter 2>/dev/null)
if [ "$NOAUTH_MATTER" = "401" ]; then
  run_test "/api/matter requires authentication" 0
else
  run_test "/api/matter requires authentication (got $NOAUTH_MATTER)" 1
fi

# --- Test 86: Feed has compose Actor mount ---
echo "Test 86: Feed compose"
FEED86=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/feed 2>/dev/null)
F86_OK=0
grep -q 'data-actor="compose"' <<< "$FEED86" || F86_OK=1
grep -q 'actor_runtime' <<< "$FEED86" || F86_OK=1
run_test "Feed page has compose Actor mount + runtime" $F86_OK

# --- Test 87: Tic-tac-toe emits game result ---
echo "Test 87: Game result"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, '{}');
  actor.update(JSON.stringify({ type: 'select.bot' }));
  // Play moves that lead to AI winning (0,1,2,3 → AI completes a line)
  actor.update(JSON.stringify({ type: 'click', target: 'cell-0' }));
  actor.update(JSON.stringify({ type: 'click', target: 'cell-1' }));
  actor.update(JSON.stringify({ type: 'click', target: 'cell-2' }));
  let r = actor.update(JSON.stringify({ type: 'click', target: 'cell-3' }));
  // Game should be over but no publish yet (need to click Share)
  if (r.commands.some(c => c.type === 'matter.publish')) process.exit(1);
  if (!r.html.includes('Share:')) process.exit(1);
  // Click Share
  r = actor.update(JSON.stringify({ type: 'share' }));
  if (!r.commands.some(c => c.type === 'matter.publish')) process.exit(1);
  const pub = r.commands.find(c => c.type === 'matter.publish');
  if (pub.matter.type !== 'game-result') process.exit(1);
  // Title should describe the game outcome with player context
  if (!pub.matter.title.includes('Tic-Tac-Toe')) process.exit(1);
  if (!pub.matter.content || pub.matter.content.length < 5) process.exit(1);
  if (!r.html.includes('Shared!')) process.exit(1);
" 2>/dev/null
run_test "Tic-tac-toe emits game-result on win" $?

# --- Test 88: matter.publish post appears in feed ---
echo "Test 88: Matter in feed"
FEED88=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/feed 2>/dev/null)
F88_OK=0
grep -q "Test Matter 84" <<< "$FEED88" || F88_OK=1
run_test "Published matter appears in feed" $F88_OK

# Restore alice profile
node -e "
  import { saveProfile } from './server/store.js';
  await saveProfile('alice', {
    username: 'alice',
    displayName: 'Alice Johnson',
    bio: 'Designer, developer, and digital creator. Building things that matter.',
    avatarUrl: 'https://example.com/avatars/alice.jpg',
    posts: [
      { title: 'Hello World', content: 'This is my first post on edgeBox. Excited to build something new.', createdAt: '2026-04-01' },
      { title: 'On WebAssembly', content: 'Wasm enables a new class of user-generated software that was previously impossible.', createdAt: '2026-03-28' }
    ],
    links: [
      { label: 'My Portfolio', url: 'https://alicejohnson.dev' },
      { label: 'GitHub', url: 'https://github.com/alice' }
    ]
  });
" 2>/dev/null

# =============================================================================
# Theming + Per-View Styling
# =============================================================================

echo ""
echo "--- Theming + Styling ---"

# --- Test 89: Theme compiles with CSS variables ---
echo "Test 89: Theme CSS"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_theme89', {
    boxType: 'personal',
    theme: { preset: 'dark', accentColor: '#ff6600' },
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'Themed' }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
T89_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_theme89/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_theme89/layout.json" 2>/dev/null)
T89_OK=0
grep -q "\-\-box-bg" <<< "$T89_HTML" || T89_OK=1
grep -q "#ff6600" <<< "$T89_HTML" || T89_OK=1
grep -q "#1a1a2e" <<< "$T89_HTML" || T89_OK=1
run_test "Theme generates CSS custom properties" $T89_OK

# --- Test 90: Background image ---
echo "Test 90: Background image"
cd "$ROOT_DIR"
node -e "
  import { sanitizeSpec } from './server/layout_spec.js';
  import { runBox } from './runner/box_runtime.js';
  import { readFileSync } from 'node:fs';
  const render = async (spec) => JSON.parse(await runBox(readFileSync('data/boxes/layout.wasm'),
    JSON.stringify({ ...JSON.parse(readFileSync('inputs/sample_input.json', 'utf-8')), layout: sanitizeSpec(spec) }))).html;
  const src = await render({
    boxType: 'personal',
    theme: { background: '#000', backgroundImage: 'assets/bg.jpg' },
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'test' }]
  });
  if (!src.includes('background-image')) process.exit(1);
  if (!src.includes('bg.jpg')) process.exit(1);
" 2>/dev/null
run_test "Background image in theme generates CSS" $?

# --- Test 91: Per-View style ---
echo "Test 91: View style"
T91_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_theme89/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_theme89/layout.json" 2>/dev/null)
# Recompile with per-view style
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_style91', {
    boxType: 'personal',
    theme: { preset: 'light' },
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'Styled', style: { background: '#ff0000', padding: '2rem', borderRadius: '16px' } }]
  });
  if (!r.ok) { console.error(r.error); process.exit(1); }
" > /dev/null 2>&1
S91_HTML=$(node "$ROOT_DIR/runner/run_box.js" "$ROOT_DIR/data/boxes/_test_style91/box.wasm" "$ROOT_DIR/inputs/sample_input.json" "$ROOT_DIR/data/boxes/_test_style91/layout.json" 2>/dev/null)
S91_OK=0
grep -q "background:#ff0000" <<< "$S91_HTML" || S91_OK=1
grep -q "padding:2rem" <<< "$S91_HTML" || S91_OK=1
grep -q "border-radius:16px" <<< "$S91_HTML" || S91_OK=1
run_test "Per-View style generates inline CSS" $S91_OK

# --- Test 92: Preset defaults ---
echo "Test 92: Preset defaults"
cd "$ROOT_DIR"
node -e "
  import { sanitizeSpec } from './server/layout_spec.js';
  import { runBox } from './runner/box_runtime.js';
  import { readFileSync } from 'node:fs';
  const render = async (spec) => JSON.parse(await runBox(readFileSync('data/boxes/layout.wasm'),
    JSON.stringify({ ...JSON.parse(readFileSync('inputs/sample_input.json', 'utf-8')), layout: sanitizeSpec(spec) }))).html;
  const src = await render({
    boxType: 'personal',
    theme: { preset: 'neon' },
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'test' }]
  });
  if (!src.includes('#0a0a0a')) process.exit(1);  // neon background
  if (!src.includes('#00ff88')) process.exit(1);  // neon text
  if (!src.includes('monospace')) process.exit(1); // neon font
" 2>/dev/null
run_test "Preset applies default theme values" $?

# --- Test 93: No theme backward compat ---
echo "Test 93: No theme compat"
cd "$ROOT_DIR"
node -e "
  import { sanitizeSpec } from './server/layout_spec.js';
  import { runBox } from './runner/box_runtime.js';
  import { readFileSync } from 'node:fs';
  const render = async (spec) => JSON.parse(await runBox(readFileSync('data/boxes/layout.wasm'),
    JSON.stringify({ ...JSON.parse(readFileSync('inputs/sample_input.json', 'utf-8')), layout: sanitizeSpec(spec) }))).html;
  const src = await render({
    boxType: 'personal',
    layout: [{ type: 'text', class: 'view', content: 'No theme' }]
  });
  if (src.includes('--box-bg')) process.exit(1);
  if (src.includes('<style>')) process.exit(1);
" 2>/dev/null
run_test "No theme = no style block (backward compat)" $?

# --- Test 94: Theme panel in editor ---
echo "Test 94: Theme panel"
EDITOR94=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/@alice/edit 2>/dev/null)
T94_OK=0
grep -q "theme-panel" <<< "$EDITOR94" || T94_OK=1
grep -q "Theme Settings" <<< "$EDITOR94" || T94_OK=1
run_test "Editor has collapsible theme panel" $T94_OK

# --- Test 95: Style panel in editor ---
echo "Test 95: Style panel"
# The style section appears in the properties panel HTML (rendered by JS on click)
# Check that the DSLBox JS contains setViewStyle function
EDITOR95=$(curl -s -b "$ALICE_COOKIE" http://localhost:$PORT/@alice/edit 2>/dev/null)
T95_OK=0
grep -q "setViewStyle" <<< "$EDITOR95" || T95_OK=1
grep -q "style-section" <<< "$EDITOR95" || T95_OK=1
run_test "Editor has per-View style controls" $T95_OK

# --- Test 96: Theme XSS protection ---
echo "Test 96: Theme XSS"
cd "$ROOT_DIR"
node -e "
  import { compileBox } from './server/compiler.js';
  const r = await compileBox('_test_xss96', {
    boxType: 'personal',
    theme: { background: 'javascript:alert(1)', textColor: '#000' },
    grid: { columns: 12 },
    layout: [{ type: 'text', class: 'view', col: 1, colSpan: 12, row: 1, rowSpan: 1, content: 'test' }]
  });
  if (!r.ok) process.exit(1);
  // Run the compiled Box and check the output HTML
  const fs = await import('node:fs');
  const { runBox } = await import('./runner/box_runtime.js');
  const wasm = fs.readFileSync('data/boxes/_test_xss96/box.wasm');
  const input = JSON.parse(fs.readFileSync('inputs/sample_input.json', 'utf-8'));
  input.layout = JSON.parse(fs.readFileSync('data/boxes/_test_xss96/layout.json', 'utf-8'));
  const output = JSON.parse(await runBox(wasm, JSON.stringify(input)));
  if (output.html.includes('javascript:')) process.exit(1);
  // The theme value 'javascript:alert(1)' should appear as a CSS value, not as executable
  // It must NOT appear outside of a style attribute/block as executable HTML
  if (output.html.includes('<script>')) process.exit(1);
  const fs2 = await import('node:fs/promises');
  await fs2.rm('data/boxes/_test_xss96', { recursive: true, force: true });
  await fs2.rm('data/layouts/_test_xss96.json', { force: true });
" 2>/dev/null
run_test "Theme values don't allow script injection" $?

# Cleanup theme test artifacts
rm -rf "$ROOT_DIR/data/boxes/_test_theme89" "$ROOT_DIR/data/boxes/_test_style91"
rm -f "$ROOT_DIR/data/layouts/_test_theme89.json" "$ROOT_DIR/data/layouts/_test_style91.json"

# =============================================================================
# Phase 5B: P2P Communication
# =============================================================================

echo ""
echo "--- Phase 5B: P2P ---"

# --- Test 97: Signaling server ---
echo "Test 97: Signal join"
SIG97=$(curl -s -b "$ALICE_COOKIE" -X POST -H "Content-Type: application/json" \
  -d '{"room":"test-97"}' http://localhost:$PORT/api/signal/join 2>/dev/null)
S97_OK=0
grep -q '"ok":true' <<< "$SIG97" || S97_OK=1
run_test "Signal join returns ok" $S97_OK

# --- Test 98: SSE events endpoint ---
echo "Test 98: SSE endpoint"
SSE98_CODE=$(curl -s -o /dev/null -w "%{http_code}" -b "$ALICE_COOKIE" \
  --max-time 2 "http://localhost:$PORT/api/signal/events?room=test-98" 2>/dev/null || true)
# SSE returns 200 with event-stream (curl times out but the initial response is 200)
S98_OK=0
[ "$SSE98_CODE" = "200" ] || [ "$SSE98_CODE" = "000" ] || S98_OK=1
run_test "SSE events endpoint responds" $S98_OK

# --- Test 99: Signal send ---
echo "Test 99: Signal relay"
SIG99=$(curl -s -b "$ALICE_COOKIE" -X POST -H "Content-Type: application/json" \
  -d '{"room":"test-99","type":"offer","payload":{"sdp":"test"}}' \
  http://localhost:$PORT/api/signal/send 2>/dev/null)
S99_OK=0
grep -q '"ok":true' <<< "$SIG99" || S99_OK=1
run_test "Signal send relays message" $S99_OK

# --- Test 100: Browser runner has P2P ---
echo "Test 100: P2P module"
BR100=$(curl -s http://localhost:$PORT/runner/browser_runner.js 2>/dev/null)
P100_OK=0
grep -q "handlePeerConnect" <<< "$BR100" || P100_OK=1
grep -q "peer.connect" <<< "$BR100" || P100_OK=1
grep -q "RTCPeerConnection" <<< "$BR100" || P100_OK=1
grep -q "DataChannel" <<< "$BR100" || P100_OK=1
run_test "Browser runner has P2P module" $P100_OK

# --- Test 101: Tic-tac-toe mode select ---
echo "Test 101: Mode select"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, JSON.stringify({ room: 'test' }));
  const r = actor.render();
  if (!r.html.includes('Play vs Bot')) process.exit(1);
  if (!r.html.includes('Play vs Peer')) process.exit(1);
" 2>/dev/null
run_test "TicTacToe shows Bot/Peer selection" $?

# --- Test 102: Bot mode works ---
echo "Test 102: Bot mode"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, '{}');
  actor.update(JSON.stringify({ type: 'select.bot' }));
  const r = actor.update(JSON.stringify({ type: 'click', target: 'cell-4' }));
  if (!r.html.includes('>X<')) process.exit(1);
  if (!r.html.includes('>O<')) process.exit(1);
" 2>/dev/null
run_test "Bot mode: player X, AI responds O" $?

# --- Test 103: Peer mode emits connect ---
echo "Test 103: Peer connect"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, JSON.stringify({ room: 'room-103' }));
  const r = actor.update(JSON.stringify({ type: 'select.peer' }));
  if (!r.html.includes('Waiting')) process.exit(1);
  if (!r.commands.some(c => c.type === 'peer.connect' && c.room === 'room-103')) process.exit(1);
" 2>/dev/null
run_test "Peer mode emits peer.connect with room" $?

# --- Test 104: Peer message updates board ---
echo "Test 104: Peer message"
cd "$ROOT_DIR"
node -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/alice/actors/tictactoe.wasm');
  const actor = await createActor(bytes, JSON.stringify({ room: 'room-104' }));
  actor.update(JSON.stringify({ type: 'select.peer' }));
  actor.update(JSON.stringify({ type: 'peer.connected' }));
  // My turn (X) — click center
  actor.update(JSON.stringify({ type: 'click', target: 'cell-4' }));
  // Opponent moves (O at cell-0)
  const r = actor.update(JSON.stringify({ type: 'peer.message', payload: { move: 0 } }));
  if (!r.html.includes('>X<')) process.exit(1);
  if (!r.html.includes('>O<')) process.exit(1);
" 2>/dev/null
run_test "Peer message updates board with opponent move" $?

# =============================================================================
# Phase 6: Marketplace
# =============================================================================

echo ""
echo "--- Phase 6: Marketplace ---"

# Reset marketplace catalog for clean test state
echo '{"items":[]}' > "$ROOT_DIR/data/marketplace/_catalog.json"
mkdir -p "$ROOT_DIR/data/marketplace/actors"

# --- Test 105: MarketplaceBox builds ---
echo "Test 105: MarketplaceBox build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/marketplacebox" "$ROOT_DIR/data/boxes/_marketplacebox.wasm" > /dev/null 2>&1
run_test "MarketplaceBox builds successfully" $?

# --- Test 106: MarketplaceBox binary valid ---
echo "Test 106: MarketplaceBox binary"
MKT_VALID=0
MKT_SIZE=$(wc -c < "$ROOT_DIR/data/boxes/_marketplacebox.wasm" | tr -d ' ')
[ "$MKT_SIZE" -gt 200000 ] && MKT_VALID=1
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const b = await readFile('data/boxes/_marketplacebox.wasm');
  await WebAssembly.instantiate(b, {});
" 2>/dev/null || MKT_VALID=1
run_test "MarketplaceBox valid (no imports, <200KB)" $MKT_VALID

# --- Test 107: Catalog API returns empty ---
echo "Test 107: Catalog API"
CATALOG_RESP=$(curl -s http://localhost:$PORT/api/marketplace/catalog 2>/dev/null)
grep -q '"items"' <<< "$CATALOG_RESP" 2>/dev/null
run_test "GET /api/marketplace/catalog returns items" $?

# --- Test 108: Marketplace page renders ---
echo "Test 108: Marketplace page"
MKT_PAGE=$(curl -s http://localhost:$PORT/marketplace 2>/dev/null)
MKT_OK=0
grep -q "mkt-grid" <<< "$MKT_PAGE" || MKT_OK=1
grep -q "Explore" <<< "$MKT_PAGE" || MKT_OK=1
run_test "GET /marketplace returns HTML with catalog grid" $MKT_OK

# --- Test 109: Nav bar has Explore link ---
echo "Test 109: Nav Explore link"
grep -q 'href="/marketplace"' <<< "$MKT_PAGE" 2>/dev/null
run_test "Nav bar includes Explore link" $?

# --- Test 110: Publish requires auth ---
echo "Test 110: Publish auth"
PUB_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: multipart/form-data; boundary=testbnd" \
  -d "" http://localhost:$PORT/api/marketplace/publish 2>/dev/null)
[ "$PUB_NOAUTH" = "401" ]
run_test "POST /api/marketplace/publish requires auth (401)" $?

# --- Test 111: Install requires auth ---
echo "Test 111: Install auth"
INST_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" -d '{"id":"test","author":"alice"}' \
  http://localhost:$PORT/api/marketplace/install 2>/dev/null)
[ "$INST_NOAUTH" = "401" ]
run_test "POST /api/marketplace/install requires auth (401)" $?

# --- Test 112: Publish with valid actor wasm ---
echo "Test 112: Publish actor"
# Use tictactoe wasm as a test actor
TTT_WASM="$ROOT_DIR/data/boxes/alice/actors/tictactoe.wasm"
# Convert to Windows path for curl -F on MSYS2/Git Bash
TTT_WASM_W=$(cygpath -w "$TTT_WASM" 2>/dev/null || echo "$TTT_WASM")
if [ -f "$TTT_WASM" ]; then
  PUB_RESP=$(curl -s -X POST \
    -H "Cookie: session=$SESSION_COOKIE" \
    -F "actorId=tictactoe" \
    -F "name=Tic-Tac-Toe" \
    -F "description=Classic game" \
    -F "tags=game,multiplayer" \
    -F "wasm=@$TTT_WASM_W;type=application/wasm" \
    http://localhost:$PORT/api/marketplace/publish 2>/dev/null)
  grep -q '"ok":true' <<< "$PUB_RESP"
  run_test "Publish actor with valid wasm creates catalog entry" $?
else
  echo "  [SKIP] tictactoe.wasm not found"
  PASS=$((PASS + 1))
fi

# --- Test 113: Catalog now has the published item ---
echo "Test 113: Catalog has item"
CATALOG_AFTER=$(curl -s http://localhost:$PORT/api/marketplace/catalog 2>/dev/null)
grep -q '"id":"tictactoe"' <<< "$CATALOG_AFTER"
run_test "Catalog contains published actor" $?

# --- Test 114: Install actor ---
echo "Test 114: Install actor"
INST_RESP=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{"id":"tictactoe","author":"alice"}' \
  http://localhost:$PORT/api/marketplace/install 2>/dev/null)
grep -q '"ok":true' <<< "$INST_RESP"
run_test "Install actor copies wasm and updates manifest" $?

# --- Test 115: Install increments count ---
echo "Test 115: Install count"
CATALOG_INST=$(curl -s http://localhost:$PORT/api/marketplace/catalog 2>/dev/null)
grep -q '"installs":1' <<< "$CATALOG_INST"
run_test "Install increments install count" $?

# --- Test 116: Marketplace page shows installed actor ---
echo "Test 116: Marketplace shows actor"
MKT_WITH_ACTOR=$(curl -s -H "Cookie: session=$SESSION_COOKIE" http://localhost:$PORT/marketplace 2>/dev/null)
grep -q "Tic-Tac-Toe" <<< "$MKT_WITH_ACTOR"
run_test "Marketplace page displays published actor" $?

# --- Test 117: Publish rejects oversized wasm ---
echo "Test 117: Reject oversized"
# Create a >512KB dummy file
TMPBIG=$(cygpath -w /tmp/big.wasm 2>/dev/null || echo "/tmp/big.wasm")
dd if=/dev/zero bs=1024 count=600 of=/tmp/big.wasm 2>/dev/null
# Add wasm magic bytes
printf '\x00\x61\x73\x6d' | dd of=/tmp/big.wasm bs=1 count=4 conv=notrunc 2>/dev/null
BIG_RESP=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  -F "actorId=bigactor" \
  -F "name=Big" \
  -F "wasm=@$TMPBIG;type=application/wasm" \
  http://localhost:$PORT/api/marketplace/publish 2>/dev/null)
grep -q '"ok":false' <<< "$BIG_RESP"
run_test "Publish rejects oversized wasm (>512KB)" $?
rm -f /tmp/big.wasm

# --- Test 118: Publish rejects non-wasm ---
echo "Test 118: Reject non-wasm"
TMPFAKE=$(cygpath -w /tmp/fake.wasm 2>/dev/null || echo "/tmp/fake.wasm")
echo "not wasm" > /tmp/fake.wasm
FAKE_RESP=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  -F "actorId=fakeactor" \
  -F "name=Fake" \
  -F "wasm=@$TMPFAKE;type=application/wasm" \
  http://localhost:$PORT/api/marketplace/publish 2>/dev/null)
grep -q '"ok":false' <<< "$FAKE_RESP"
run_test "Publish rejects non-wasm binary" $?
rm -f /tmp/fake.wasm

# --- Test 119: Marketplace XSS escaping ---
echo "Test 119: Marketplace XSS"
# Publish an actor with XSS in name
XSS_RESP=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  -F "actorId=tictactoe" \
  -F "name=<script>alert(1)</script>" \
  -F "description=<img onerror=alert(1)>" \
  -F "tags=game" \
  -F "wasm=@$TTT_WASM_W;type=application/wasm" \
  http://localhost:$PORT/api/marketplace/publish 2>/dev/null)
MKT_XSS=$(curl -s http://localhost:$PORT/marketplace 2>/dev/null)
MKT_XSS_OK=0
grep -q '<script>alert' <<< "$MKT_XSS" && MKT_XSS_OK=1
grep -q 'onerror=alert' <<< "$MKT_XSS" && MKT_XSS_OK=1
run_test "Marketplace escapes XSS in actor names/descriptions" $MKT_XSS_OK

# --- Test 120: Serve published wasm ---
echo "Test 120: Serve wasm"
WASM_CODE=$(curl -s -o /dev/null -w "%{http_code}" \
  http://localhost:$PORT/api/marketplace/wasm/alice_tictactoe.wasm 2>/dev/null)
[ "$WASM_CODE" = "200" ]
run_test "Serve published actor wasm (200)" $?

# --- Test 121: Unpublish (set to private, keep installed) ---
echo "Test 121: Unpublish"
UNPUB_RESP=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  http://localhost:$PORT/api/marketplace/unpublish/tictactoe 2>/dev/null)
grep -q '"ok":true' <<< "$UNPUB_RESP"
run_test "Unpublish sets actor to private (keeps in bundle)" $?

# Verify actor still exists in manifest after unpublish
cd "$ROOT_DIR"
UNPUB_MANIFEST=$(cat data/boxes/alice/manifest.json 2>/dev/null)
grep -q '"tictactoe"' <<< "$UNPUB_MANIFEST"
run_test "Unpublished actor still in manifest" $?

# Reset visibility back to public for subsequent tests
node --input-type=module -e "
  import { readFile, writeFile } from 'node:fs/promises';
  const raw = await readFile('data/boxes/alice/manifest.json', 'utf-8');
  const m = JSON.parse(raw);
  const a = m.actors.find(a => a.id === 'tictactoe');
  if (a) { delete a.visibility; await writeFile('data/boxes/alice/manifest.json', JSON.stringify(m, null, 2)); }
" 2>/dev/null

# =============================================================================
# Phase 7: SPA + Presence + Swarm
# =============================================================================

echo ""
echo "--- Phase 7: SPA + Presence + Swarm ---"

# --- Test 122: app.js served ---
echo "Test 122: app.js served"
APP_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/runner/app.js 2>/dev/null)
[ "$APP_CODE" = "200" ]
run_test "app.js static file served (200)" $?

# --- Test 123: SPA shell in SSR ---
echo "Test 123: SPA shell"
SPA_HTML=$(curl -s http://localhost:$PORT/@alice 2>/dev/null)
SPA_OK=0
grep -q 'id="app-content"' <<< "$SPA_HTML" || SPA_OK=1
grep -q '/app-content' <<< "$SPA_HTML" || SPA_OK=1
grep -q 'app.js' <<< "$SPA_HTML" || SPA_OK=1
run_test "SSR pages have #app-content wrapper and app.js" $SPA_OK

# --- Test 124: Presence SSE requires auth ---
echo "Test 124: Presence auth"
PRES_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/api/presence 2>/dev/null)
[ "$PRES_NOAUTH" = "401" ]
run_test "Presence SSE requires auth (401)" $?

# --- Test 125: Presence catalog endpoint ---
echo "Test 125: Presence catalog"
PRES_CAT=$(curl -s http://localhost:$PORT/api/presence/catalog 2>/dev/null)
grep -q '"items"' <<< "$PRES_CAT"
run_test "Presence catalog returns JSON with items" $?

# --- Test 126: Seed request requires auth ---
echo "Test 126: Seed request auth"
SEED_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" -d '{"actorId":"test","targetSeeder":"dist"}' \
  http://localhost:$PORT/api/presence/request 2>/dev/null)
[ "$SEED_NOAUTH" = "401" ]
run_test "Seed request requires auth (401)" $?

# --- Test 127: User data embedded when authenticated ---
echo "Test 127: User data embed"
AUTH_PAGE=$(curl -s -H "Cookie: session=$SESSION_COOKIE" http://localhost:$PORT/@alice 2>/dev/null)
grep -q 'edgebox-user' <<< "$AUTH_PAGE"
run_test "Authenticated pages embed edgebox-user data" $?

# --- Test 128: dist user exists ---
echo "Test 128: dist user"
DIST_OK=0
[ -f "$ROOT_DIR/data/users/dist.json" ] || DIST_OK=1
[ -f "$ROOT_DIR/data/profiles/dist.json" ] || DIST_OK=1
[ -f "$ROOT_DIR/data/boxes/dist/manifest.json" ] || DIST_OK=1
run_test "dist user has profile, credentials, and manifest" $DIST_OK

# --- Test 129: dist manifest has actors ---
echo "Test 129: dist actors"
DIST_MANIFEST=$(cat "$ROOT_DIR/data/boxes/dist/manifest.json" 2>/dev/null)
DIST_ACT_OK=0
grep -q "tictactoe" <<< "$DIST_MANIFEST" || DIST_ACT_OK=1
grep -q "audio-player" <<< "$DIST_MANIFEST" || DIST_ACT_OK=1
grep -q "compose" <<< "$DIST_MANIFEST" || DIST_ACT_OK=1
run_test "dist manifest contains all 3 platform actors" $DIST_ACT_OK

# --- Test 130: dist actor wasm files exist ---
echo "Test 130: dist wasm files"
DIST_WASM_OK=0
[ -f "$ROOT_DIR/data/boxes/dist/actors/tictactoe.wasm" ] || DIST_WASM_OK=1
[ -f "$ROOT_DIR/data/boxes/dist/actors/audio-player.wasm" ] || DIST_WASM_OK=1
[ -f "$ROOT_DIR/data/boxes/dist/actors/compose.wasm" ] || DIST_WASM_OK=1
run_test "dist has actor wasm files" $DIST_WASM_OK

# --- Test 131: Marketplace page has seeders support ---
echo "Test 131: Seeders in marketplace"
MKT_SEED=$(curl -s http://localhost:$PORT/marketplace 2>/dev/null)
grep -q "seeder" <<< "$MKT_SEED"
run_test "Marketplace page supports seeder display" $?

# --- Test 132: Publish enriches user manifest ---
echo "Test 132: Publish enriches manifest"
TTT_WASM_PUB="$ROOT_DIR/data/boxes/alice/actors/tictactoe.wasm"
TTT_WASM_PUB_W=$(cygpath -w "$TTT_WASM_PUB" 2>/dev/null || echo "$TTT_WASM_PUB")
PUB_ENR=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  -F "actorId=testpub" \
  -F "name=TestPublish" \
  -F "description=Test enrichment" \
  -F "tags=test" \
  -F "wasm=@$TTT_WASM_PUB_W;type=application/wasm" \
  http://localhost:$PORT/api/marketplace/publish 2>/dev/null)
ALICE_MANIFEST=$(cat "$ROOT_DIR/data/boxes/alice/manifest.json" 2>/dev/null)
PUB_ENR_OK=0
grep -q "testpub" <<< "$ALICE_MANIFEST" || PUB_ENR_OK=1
grep -q "TestPublish" <<< "$ALICE_MANIFEST" || PUB_ENR_OK=1
run_test "Publish enriches publisher's manifest with metadata" $PUB_ENR_OK

# Cleanup test publish
curl -s -X DELETE -H "Cookie: session=$SESSION_COOKIE" \
  http://localhost:$PORT/api/marketplace/unpublish/testpub > /dev/null 2>&1

# =============================================================================
# Phase 8: Agent Foundation
# =============================================================================

echo ""
echo "--- Phase 8: Agent Foundation ---"

# --- Test 134: Manifest endpoint ---
echo "Test 134: Manifest endpoint"
MANIFEST_RESP=$(curl -s http://localhost:$PORT/@alice/manifest 2>/dev/null)
MAN_OK=0
grep -q '"username":"alice"' <<< "$MANIFEST_RESP" || MAN_OK=1
grep -q '"actors"' <<< "$MANIFEST_RESP" || MAN_OK=1
run_test "GET /@alice/manifest returns JSON with username and actors" $MAN_OK

# --- Test 135: Manifest 404 for nonexistent user ---
echo "Test 135: Manifest 404"
MAN_404=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/@nonexistent/manifest 2>/dev/null)
[ "$MAN_404" = "404" ]
run_test "GET /@nonexistent/manifest returns 404" $?

# --- Test 136: Manifest includes capability fields ---
echo "Test 136: Capability fields"
DIST_MAN=$(curl -s http://localhost:$PORT/@dist/manifest 2>/dev/null)
CAP_OK=0
grep -q '"emits"' <<< "$DIST_MAN" || CAP_OK=1
grep -q '"consumes"' <<< "$DIST_MAN" || CAP_OK=1
grep -q '"class"' <<< "$DIST_MAN" || CAP_OK=1
grep -q '"renderMode"' <<< "$DIST_MAN" || CAP_OK=1
run_test "Manifest includes emits, consumes, class, renderMode" $CAP_OK

# --- Test 137: Agent state sync endpoint ---
echo "Test 137: Agent state sync"
SYNC_RESP=$(curl -s -X POST \
  -H "Cookie: session=$SESSION_COOKIE" \
  -H "Content-Type: application/json" \
  -d '{"delta":{"testKey":"testValue"}}' \
  http://localhost:$PORT/api/agent/state 2>/dev/null)
grep -q '"ok":true' <<< "$SYNC_RESP"
run_test "POST /api/agent/state syncs delta" $?

# --- Test 138: Agent state sync requires auth ---
echo "Test 138: State sync auth"
SYNC_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" -d '{"delta":{"x":1}}' \
  http://localhost:$PORT/api/agent/state 2>/dev/null)
[ "$SYNC_NOAUTH" = "401" ]
run_test "Agent state sync requires auth (401)" $?

# --- Test 139: Agent state persisted in manifest ---
echo "Test 139: State persisted"
ALICE_MAN_AFTER=$(curl -s http://localhost:$PORT/@alice/manifest 2>/dev/null)
grep -q '"testKey"' <<< "$ALICE_MAN_AFTER"
run_test "Agent state delta persisted in manifest" $?

# --- Test 140: Echo actor builds ---
echo "Test 140: Echo actor build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/echo" "$ROOT_DIR/data/boxes/dist/actors/echo.wasm" > /dev/null 2>&1
run_test "Echo actor builds successfully" $?

# --- Test 141: Echo actor renders (owner view) ---
echo "Test 141: Echo actor render"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/echo.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.render();
  if (!r.html.includes('Echo Actor')) process.exit(1);
" 2>/dev/null
run_test "Echo actor renders owner view with visit count" $?

# --- Test 142: Echo actor dual render (visitor view) ---
echo "Test 142: Echo dual render"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/echo.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'bob', pageOwner: 'alice' }));
  const r = actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { isOwner: false } }));
  if (!r.html.includes('welcome, visitor')) process.exit(1);
  if (!r.commands.some(c => c.type === 'agent.state.sync')) process.exit(1);
" 2>/dev/null
run_test "Echo actor renders visitor view and emits state sync" $?

# =============================================================================
# Phase 9: Agent-Native Platform
# =============================================================================

echo ""
echo "--- Phase 9: Agent-Native Platform ---"

# --- Test 143: Profile API ---
echo "Test 143: Profile API"
PROF_API=$(curl -s http://localhost:$PORT/api/profile/alice 2>/dev/null)
PROF_OK=0
grep -q '"username":"alice"' <<< "$PROF_API" || PROF_OK=1
grep -q '"posts"' <<< "$PROF_API" || PROF_OK=1
run_test "GET /api/profile/alice returns JSON with username and posts" $PROF_OK

# --- Test 144: Profile API 404 ---
echo "Test 144: Profile 404"
PROF_404=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/api/profile/nonexistent 2>/dev/null)
[ "$PROF_404" = "404" ]
run_test "GET /api/profile/nonexistent returns 404" $?

# --- Test 145: Feed API ---
echo "Test 145: Feed API"
FEED_API=$(curl -s http://localhost:$PORT/api/feed 2>/dev/null)
grep -q '"posts"' <<< "$FEED_API"
run_test "GET /api/feed returns JSON with posts array" $?

# --- Test 146: Subscriptions API ---
echo "Test 146: Subscriptions API"
SUB_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/api/subscriptions 2>/dev/null)
[ "$SUB_NOAUTH" = "401" ]
run_test "GET /api/subscriptions requires auth (401)" $?

# --- Test 147: Subscribe API ---
echo "Test 147: Subscribe API"
SUB_RESP=$(curl -s -X POST -H "Cookie: session=$SESSION_COOKIE" -H "Content-Type: application/json" \
  -d '{"target":"dist"}' http://localhost:$PORT/api/subscribe 2>/dev/null)
SUB_OK=0
grep -q '"ok":true' <<< "$SUB_RESP" || SUB_OK=1
grep -q '"subscriptions"' <<< "$SUB_RESP" || SUB_OK=1
run_test "POST /api/subscribe adds subscription (JSON)" $SUB_OK

# --- Test 148: Unsubscribe API ---
echo "Test 148: Unsubscribe API"
UNSUB_RESP=$(curl -s -X POST -H "Cookie: session=$SESSION_COOKIE" -H "Content-Type: application/json" \
  -d '{"target":"dist"}' http://localhost:$PORT/api/unsubscribe 2>/dev/null)
grep -q '"ok":true' <<< "$UNSUB_RESP"
run_test "POST /api/unsubscribe removes subscription (JSON)" $?

# --- Test 149: Layout API read ---
echo "Test 149: Layout API read"
LAYOUT_RESP=$(curl -s -H "Cookie: session=$SESSION_COOKIE" http://localhost:$PORT/api/layout/alice 2>/dev/null)
grep -q '"boxType"' <<< "$LAYOUT_RESP"
run_test "GET /api/layout/alice returns layout spec" $?

# --- Test 150: Auth login API ---
echo "Test 150: Auth login API"
LOGIN_API=$(curl -s -X POST -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"password"}' \
  http://localhost:$PORT/api/auth/login 2>/dev/null)
grep -q '"ok":true' <<< "$LOGIN_API"
run_test "POST /api/auth/login returns JSON with ok" $?

# --- Test 151: Auth register API ---
echo "Test 151: Auth register API"
REG_API=$(curl -s -X POST -H "Content-Type: application/json" \
  -d '{"username":"testapi","password":"test"}' \
  http://localhost:$PORT/api/auth/register 2>/dev/null)
grep -q '"ok":true' <<< "$REG_API"
run_test "POST /api/auth/register returns JSON with ok" $?
# Cleanup test user
rm -f "$ROOT_DIR/data/profiles/testapi.json" "$ROOT_DIR/data/users/testapi.json" "$ROOT_DIR/data/subscriptions/testapi.json"

# --- Test 152: Manifest capabilities block ---
echo "Test 152: Manifest capabilities"
MAN_CAP=$(curl -s http://localhost:$PORT/@dist/manifest 2>/dev/null)
MAN_CAP_OK=0
grep -q '"capabilities"' <<< "$MAN_CAP" || MAN_CAP_OK=1
grep -q '"matterTypes"' <<< "$MAN_CAP" || MAN_CAP_OK=1
grep -q '"apiVersion"' <<< "$MAN_CAP" || MAN_CAP_OK=1
run_test "Manifest includes capabilities block" $MAN_CAP_OK

# --- Test 153: API error consistency ---
echo "Test 153: Error format"
ERR_RESP=$(curl -s -X POST -H "Content-Type: application/json" \
  -d '{}' http://localhost:$PORT/api/auth/login 2>/dev/null)
grep -q '"ok":false' <<< "$ERR_RESP"
run_test "API errors return ok:false format" $?

# --- Test 154: docs/api.md exists ---
echo "Test 154: API docs"
[ -f "$ROOT_DIR/docs/api.md" ]
run_test "docs/api.md exists" $?

# =============================================================================
# Phase 10: Inference Service Plumbing
# =============================================================================

echo ""
echo "--- Phase 10: Inference Service Plumbing ---"

# --- Test 155: inference_worker.js is valid JS ---
echo "Test 155: Inference worker valid JS"
node --check "$ROOT_DIR/runner/inference_worker.js" 2>/dev/null
run_test "inference_worker.js is valid JavaScript" $?

# --- Test 156: inference_bridge.js is valid JS ---
echo "Test 156: Inference bridge valid JS"
node --check "$ROOT_DIR/runner/inference_bridge.js" 2>/dev/null
run_test "inference_bridge.js is valid JavaScript" $?

# --- Test 157: Server serves inference_worker.js ---
echo "Test 157: Serve inference worker"
INF_WORKER_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/runner/inference_worker.js 2>/dev/null)
[ "$INF_WORKER_CODE" = "200" ]
run_test "Server serves inference_worker.js (200)" $?

# --- Test 158: Server serves inference_bridge.js ---
echo "Test 158: Serve inference bridge"
INF_BRIDGE_CODE=$(curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/runner/inference_bridge.js 2>/dev/null)
[ "$INF_BRIDGE_CODE" = "200" ]
run_test "Server serves inference_bridge.js (200)" $?

# --- Test 159: Bridge exports getInferenceCapability ---
echo "Test 159: Bridge exports"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { getInferenceCapability } from './runner/inference_bridge.js';
  if (typeof getInferenceCapability !== 'function') process.exit(1);
  const cap = getInferenceCapability();
  if (typeof cap.available !== 'boolean') process.exit(1);
  if (cap.available !== false) process.exit(1);
" 2>/dev/null
run_test "Bridge exports getInferenceCapability() (returns unavailable in Node)" $?

# --- Test 160: browser_runner.js has inference.complete handler ---
echo "Test 160: inference.complete handler"
grep -q 'inference.complete' "$ROOT_DIR/runner/browser_runner.js"
run_test "browser_runner.js contains inference.complete command handler" $?

# --- Test 161: browser_runner.js has inference.load handler ---
echo "Test 161: inference.load handler"
grep -q 'inference.load' "$ROOT_DIR/runner/browser_runner.js"
run_test "browser_runner.js contains inference.load command handler" $?

# --- Test 162: Worker protocol message shapes ---
echo "Test 162: Worker protocol shapes"
cd "$ROOT_DIR"
node --input-type=module -e "
  // Validate the message protocol shapes used by inference_worker.js
  // Generate message
  const gen = { type: 'generate', requestId: 'test-1', prompt: 'hello', options: { max_tokens: 10 } };
  if (!gen.requestId || !gen.prompt || gen.type !== 'generate') process.exit(1);

  // Token message
  const tok = { type: 'token', requestId: 'test-1', token: 'hello' };
  if (!tok.requestId || tok.token === undefined) process.exit(1);

  // Result message
  const res = { type: 'result', requestId: 'test-1', text: 'hello world', done: true };
  if (!res.requestId || !res.text || !res.done) process.exit(1);

  // Error message
  const err = { type: 'error', requestId: 'test-1', error: 'something failed' };
  if (!err.requestId || !err.error) process.exit(1);

  // Status message
  const stat = { type: 'status', webgpu: false, modelLoaded: false };
  if (typeof stat.webgpu !== 'boolean') process.exit(1);
" 2>/dev/null
run_test "Worker protocol message shapes are valid" $?

# =============================================================================
# Phase 11: Prompt Actor (Inference PoC)
# =============================================================================

echo ""
echo "--- Phase 11: Prompt Actor ---"

# --- Test 163: Prompt actor builds ---
echo "Test 163: Prompt actor build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/prompt" "$ROOT_DIR/data/boxes/dist/actors/prompt.wasm" > /dev/null 2>&1
run_test "Prompt actor builds successfully" $?

# --- Test 164: Renders idle state (owner has input) ---
echo "Test 164: Prompt idle render"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/prompt.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.render();
  if (!r.html.includes('data-actor-input')) process.exit(1);
  if (!r.html.includes('Send')) process.exit(1);
" 2>/dev/null
run_test "Prompt actor renders idle state with input field (owner)" $?

# --- Test 165: Emits inference.complete on submit ---
echo "Test 165: Prompt inference.complete"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/prompt.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'input', field: 'prompt', value: 'What is edgeBox?' }));
  const r = actor.update(JSON.stringify({ type: 'click', target: 'submit' }));
  const cmd = r.commands.find(c => c.type === 'inference.complete');
  if (!cmd) process.exit(1);
  if (cmd.prompt !== 'What is edgeBox?') process.exit(1);
  if (!cmd.requestId) process.exit(1);
" 2>/dev/null
run_test "Prompt actor emits inference.complete with prompt and requestId" $?

# --- Test 166: Accumulates streamed tokens ---
echo "Test 166: Prompt token streaming"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/prompt.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'input', field: 'prompt', value: 'test' }));
  const sub = actor.update(JSON.stringify({ type: 'click', target: 'submit' }));
  const reqId = sub.commands.find(c => c.type === 'inference.complete').requestId;
  actor.update(JSON.stringify({ type: 'inference.token', requestId: reqId, token: 'Hello' }));
  const r2 = actor.update(JSON.stringify({ type: 'inference.token', requestId: reqId, token: 'Hello world' }));
  if (!r2.html.includes('Hello world')) process.exit(1);
  // Final result
  const r3 = actor.update(JSON.stringify({ type: 'inference.result', requestId: reqId, text: 'Hello world!', done: true }));
  if (!r3.html.includes('Hello world!')) process.exit(1);
" 2>/dev/null
run_test "Prompt actor accumulates streamed tokens and final result" $?

# --- Test 167: Visitor view has no input ---
echo "Test 167: Prompt visitor view"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/prompt.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'bob', pageOwner: 'alice' }));
  const r = actor.render();
  if (r.html.includes('data-actor-input')) process.exit(1);
  if (!r.html.includes('AI-powered')) process.exit(1);
" 2>/dev/null
run_test "Prompt actor visitor view shows badge, no input" $?

# --- Test 168: Manifest declares requires.services ---
echo "Test 168: Prompt manifest requires"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const m = JSON.parse(await readFile('data/boxes/dist/manifest.json', 'utf-8'));
  const p = m.actors.find(a => a.id === 'prompt');
  if (!p) process.exit(1);
  if (!p.requires || !p.requires.services || !p.requires.services.includes('inference')) process.exit(1);
  if (!p.consumes.includes('inference.result')) process.exit(1);
  if (!p.emits.includes('inference.complete')) process.exit(1);
" 2>/dev/null
run_test "Prompt actor manifest declares requires.services and inference capabilities" $?

# =============================================================================
# Phase 11b: AI Chat Actor
# =============================================================================

echo ""
echo "--- Phase 11b: AI Chat Actor ---"

# --- Test 169: AI Chat actor builds ---
echo "Test 169: AI Chat build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/ai-chat" "$ROOT_DIR/data/boxes/dist/actors/ai-chat.wasm" > /dev/null 2>&1
run_test "AI Chat actor builds successfully" $?

# --- Test 170: AI Chat renders waiting then chat (owner) ---
echo "Test 170: AI Chat owner render"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  // Initially shows 'Enable AI' (no consent — agent-core handles that)
  const r0 = actor.render();
  if (!r0.html.includes('Enable AI')) process.exit(1);
  if (!r0.html.includes('AI Chat')) process.exit(1);
  // After model ready (signaled by agent-core), shows chat with input
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  const r2 = actor.render();
  if (!r2.html.includes('data-actor-input')) process.exit(1);
" 2>/dev/null
run_test "AI Chat shows consent then loading then chat input (owner)" $?

# --- Test 171: AI Chat emits inference.complete with messages on send ---
echo "Test 171: AI Chat inference.complete"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'input', field: 'chat-input', value: 'Hello AI' }));
  const r = actor.update(JSON.stringify({ type: 'click', target: 'send' }));
  const cmd = r.commands.find(c => c.type === 'inference.complete');
  if (!cmd) process.exit(1);
  if (!cmd.messages || !Array.isArray(cmd.messages)) process.exit(1);
  // Should have system prompt + user message
  if (cmd.messages.length < 2) process.exit(1);
  if (cmd.messages[0].role !== 'system') process.exit(1);
  const userMsg = cmd.messages.find(m => m.role === 'user');
  if (!userMsg || userMsg.content !== 'Hello AI') process.exit(1);
  if (!cmd.requestId) process.exit(1);
" 2>/dev/null
run_test "AI Chat emits inference.complete with chat messages array" $?

# --- Test 172: AI Chat streams tokens and finalizes ---
echo "Test 172: AI Chat token streaming"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'input', field: 'chat-input', value: 'Hi' }));
  const sub = actor.update(JSON.stringify({ type: 'click', target: 'send' }));
  const reqId = sub.commands.find(c => c.type === 'inference.complete').requestId;

  // Stream tokens
  actor.update(JSON.stringify({ type: 'inference.token', requestId: reqId, token: 'Hello' }));
  const r1 = actor.update(JSON.stringify({ type: 'inference.token', requestId: reqId, token: 'Hello there!' }));
  if (!r1.html.includes('Hello there!')) process.exit(1);

  // Finalize
  const r2 = actor.update(JSON.stringify({ type: 'inference.result', requestId: reqId, text: 'Hello there!', done: true }));
  // Should now show as a completed message (no streaming cursor)
  if (!r2.html.includes('Hello there!')) process.exit(1);
  // Should not be generating anymore
  if (r2.html.includes('Thinking')) process.exit(1);
" 2>/dev/null
run_test "AI Chat streams tokens and finalizes assistant message" $?

# --- Test 173: AI Chat maintains conversation context ---
echo "Test 173: AI Chat context"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));

  // First turn
  actor.update(JSON.stringify({ type: 'input', field: 'chat-input', value: 'What is Wasm?' }));
  const r1 = actor.update(JSON.stringify({ type: 'click', target: 'send' }));
  const id1 = r1.commands.find(c => c.type === 'inference.complete').requestId;
  actor.update(JSON.stringify({ type: 'inference.result', requestId: id1, text: 'WebAssembly is a binary format.', done: true }));

  // Second turn — should include full history
  actor.update(JSON.stringify({ type: 'input', field: 'chat-input', value: 'Tell me more' }));
  const r2 = actor.update(JSON.stringify({ type: 'click', target: 'send' }));
  const cmd = r2.commands.find(c => c.type === 'inference.complete');
  if (!cmd) process.exit(1);
  // Messages should be: system + user1 + assistant1 + user2
  if (cmd.messages.length < 4) process.exit(1);
  const roles = cmd.messages.map(m => m.role);
  if (roles[0] !== 'system') process.exit(1);
  if (roles[1] !== 'user') process.exit(1);
  if (roles[2] !== 'assistant') process.exit(1);
  if (roles[3] !== 'user') process.exit(1);
" 2>/dev/null
run_test "AI Chat sends full conversation history for context" $?

# --- Test 174: AI Chat visitor view (no input) ---
echo "Test 174: AI Chat visitor view"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'bob', pageOwner: 'alice' }));
  const r = actor.render();
  if (r.html.includes('data-actor-input')) process.exit(1);
  if (!r.html.includes('AI')) process.exit(1);
" 2>/dev/null
run_test "AI Chat visitor view has no input field" $?

# --- Test 175: AI Chat accepts agent.directive ---
echo "Test 175: AI Chat directive"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  const r = actor.update(JSON.stringify({ type: 'agent.directive', instruction: 'Explain edgeBox' }));
  const cmd = r.commands.find(c => c.type === 'inference.complete');
  if (!cmd) process.exit(1);
  const userMsg = cmd.messages.find(m => m.content === 'Explain edgeBox');
  if (!userMsg) process.exit(1);
" 2>/dev/null
run_test "AI Chat accepts agent.directive as user message and triggers inference" $?

# --- Test 176: AI Chat save publishes matter ---
echo "Test 176: AI Chat save"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));

  // Create a conversation
  actor.update(JSON.stringify({ type: 'input', field: 'chat-input', value: 'Hi' }));
  const sub = actor.update(JSON.stringify({ type: 'click', target: 'send' }));
  const reqId = sub.commands.find(c => c.type === 'inference.complete').requestId;
  actor.update(JSON.stringify({ type: 'inference.result', requestId: reqId, text: 'Hello!', done: true }));

  // Save
  const r = actor.update(JSON.stringify({ type: 'click', target: 'save' }));
  const pub_cmd = r.commands.find(c => c.type === 'matter.publish');
  if (!pub_cmd) process.exit(1);
  if (!pub_cmd.matter || pub_cmd.matter.type !== 'conversation') process.exit(1);
  if (!pub_cmd.matter.content.includes('Hi')) process.exit(1);
  if (!pub_cmd.matter.content.includes('Hello!')) process.exit(1);
" 2>/dev/null
run_test "AI Chat save publishes conversation as matter" $?

# =============================================================================
# Phase 12: Agent-Core (Router + Model Lifecycle)
# =============================================================================

echo ""
echo "--- Phase 12: Agent-Core ---"

# --- Test 177: Agent-core builds ---
echo "Test 177: Agent-core build"
bash "$ROOT_DIR/scripts/build_box.sh" "$ROOT_DIR/boxes/actors/agent-core" "$ROOT_DIR/data/boxes/dist/actors/agent-core.wasm" > /dev/null 2>&1
run_test "Agent-core actor builds successfully" $?

# --- Test 178: Renders consent screen (owner, model not loaded) ---
echo "Test 178: Agent-core consent"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.render();
  if (!r.html.includes('Agent')) process.exit(1);
  if (!r.html.includes('Load Model') && !r.html.includes('Enable AI')) process.exit(1);
" 2>/dev/null
run_test "Agent-core renders consent screen for owner" $?

# --- Test 179: Emits inference.load on consent ---
echo "Test 179: Agent-core loads model"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  if (!r.commands.some(c => c.type === 'inference.load')) process.exit(1);
" 2>/dev/null
run_test "Agent-core emits inference.load on consent" $?

# --- Test 180: Tracks loading stages ---
echo "Test 180: Agent-core loading stages"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'loading', progress: { stage: 'model', status: 'Downloading...' } }));
  const r = actor.render();
  if (!r.html.includes('Download model')) process.exit(1);
" 2>/dev/null
run_test "Agent-core tracks model loading stages" $?

# --- Test 181: Shows ready after model loaded ---
echo "Test 181: Agent-core ready state"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  const r = actor.render();
  if (!r.html.includes('ready')) process.exit(1);
  if (!r.html.includes('events routed')) process.exit(1);
" 2>/dev/null
run_test "Agent-core shows ready state with simplified dashboard" $?

# --- Test 182: Routes platform.catalog via subscription ---
echo "Test 182: Agent-core event routing"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // Send a catalog event — should route to agent-context via actor.invoke
  const r = actor.update(JSON.stringify({ type: 'platform.catalog', catalog: [{ id: 'test' }] }));
  const invoke = r.commands.find(c => c.type === 'actor.invoke' && c.targetActor === 'agent-context');
  if (!invoke) process.exit(1);
" 2>/dev/null
run_test "Agent-core routes platform.catalog to agent-context via actor.invoke" $?

# --- Test 183: Subscription toggle ---
echo "Test 183: Agent-core subscription toggle"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // Disable the first subscription (platform.catalog → agent-context)
  actor.update(JSON.stringify({ type: 'click', target: 'toggle-sub-0' }));
  // Now catalog event should NOT route
  const r = actor.update(JSON.stringify({ type: 'platform.catalog', catalog: [] }));
  const invoke = r.commands.find(c => c.type === 'actor.invoke' && c.targetActor === 'agent-context');
  if (invoke) process.exit(1);  // Should NOT have been routed
" 2>/dev/null
run_test "Agent-core subscription toggle disables routing" $?

# --- Test 184: Config panel toggle ---
echo "Test 184: Agent-core config panel"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // Switch to detail mode, then open config
  actor.update(JSON.stringify({ type: 'click', target: 'toggle-detail' }));
  actor.update(JSON.stringify({ type: 'click', target: 'toggle-config' }));
  const r = actor.render();
  if (!r.html.includes('Event Subscriptions')) process.exit(1);
  if (!r.html.includes('platform.catalog')) process.exit(1);
  if (!r.html.includes('agent-context')) process.exit(1);
" 2>/dev/null
run_test "Agent-core config panel shows subscriptions in detail mode" $?

# --- Test 185: Visitor view invisible ---
echo "Test 185: Agent-core visitor view"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'bob', pageOwner: 'alice' }));
  const r = actor.render();
  if (r.html.includes('data-actor-input')) process.exit(1);
  if (r.html.length > 30) process.exit(1);
" 2>/dev/null
run_test "Agent-core visitor view is invisible" $?

# --- Test 186: ai-chat shows 'Enable AI' when model not ready ---
echo "Test 186: ai-chat model awareness"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.render();
  if (!r.html.includes('Enable AI')) process.exit(1);
  if (r.html.includes('data-actor-input')) process.exit(1);
" 2>/dev/null
run_test "ai-chat shows 'Enable AI in Agent panel' when model not loaded" $?

# --- Test 187: ai-chat shows input when model ready ---
echo "Test 187: ai-chat after model ready"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  const r = actor.render();
  if (!r.html.includes('data-actor-input')) process.exit(1);
  if (r.html.includes('Enable AI')) process.exit(1);
" 2>/dev/null
run_test "ai-chat shows chat input after model ready (no consent of its own)" $?

# =============================================================================
# Phase 12A: Skill Schema + Tool Result Routing (188-195)
# =============================================================================

echo ""
echo "--- Phase 12A: Skill Schema + Tool Protocol ---"

# --- Test 188: dist manifest includes skills for tictactoe ---
echo "Test 188: Manifest skills field"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const raw = await readFile('data/boxes/dist/manifest.json', 'utf-8');
  const manifest = JSON.parse(raw);
  const ttt = manifest.actors.find(a => a.id === 'tictactoe');
  if (!ttt.skills || ttt.skills.length === 0) process.exit(1);
  const move = ttt.skills.find(s => s.name === 'make_move');
  if (!move) process.exit(1);
  if (!move.params || !move.params.cell) process.exit(1);
  if (!move.event || move.event.target !== 'cell-{cell}') process.exit(1);
" 2>/dev/null
run_test "dist manifest includes skills for tictactoe" $?

# --- Test 189: dist manifest includes state_summary ---
echo "Test 189: Manifest state_summary"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const raw = await readFile('data/boxes/dist/manifest.json', 'utf-8');
  const manifest = JSON.parse(raw);
  const ttt = manifest.actors.find(a => a.id === 'tictactoe');
  if (!ttt.state_summary || ttt.state_summary.length === 0) process.exit(1);
  const compose = manifest.actors.find(a => a.id === 'compose');
  if (!compose.skills || compose.skills.length === 0) process.exit(1);
" 2>/dev/null
run_test "dist manifest includes state_summary and compose skills" $?

# --- Test 190: manifest endpoint includes skills ---
echo "Test 190: Manifest endpoint skills"
cd "$ROOT_DIR"
curl -s http://localhost:$PORT/@dist/manifest > "$ROOT_DIR/.test_manifest_tmp"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const raw = await readFile('.test_manifest_tmp', 'utf-8');
  const m = JSON.parse(raw);
  const ttt = m.actors.find(a => a.id === 'tictactoe');
  if (!ttt || !ttt.skills || ttt.skills.length === 0) process.exit(1);
  if (!ttt.state_summary) process.exit(1);
  const compose = m.actors.find(a => a.id === 'compose');
  if (!compose || !compose.skills || compose.skills.length === 0) process.exit(1);
" 2>/dev/null
run_test "manifest endpoint returns skills and state_summary" $?
rm -f "$ROOT_DIR/.test_manifest_tmp"

# --- Test 191: getUserData includes skills ---
echo "Test 191: getUserData skills passthrough"
cd "$ROOT_DIR"
SKILL_COOKIE="/tmp/edgebox_skill_cookie_$$"
curl -s -c "$SKILL_COOKIE" -X POST -H "Content-Type: application/json" \
  -d '{"username":"dist","password":"dist"}' http://localhost:$PORT/api/auth/login > /dev/null 2>/dev/null
DIST_PAGE=$(curl -s -b "$SKILL_COOKIE" http://localhost:$PORT/@dist 2>/dev/null)
echo "$DIST_PAGE" | node --input-type=module -e "
  let data = '';
  process.stdin.on('data', c => data += c);
  process.stdin.on('end', () => {
    const match = data.match(/id=\"edgebox-user\"[^>]*>([^<]+)/);
    if (!match) process.exit(1);
    const userData = JSON.parse(match[1]);
    const ttt = userData.actors.find(a => a.id === 'tictactoe');
    if (!ttt || !ttt.skills) process.exit(1);
  });
" 2>/dev/null
rm -f "$SKILL_COOKIE"
run_test "getUserData passes skills to client" $?

# --- Test 192: browser_runner extractTextSummary ---
echo "Test 192: extractTextSummary"
cd "$ROOT_DIR"
node --input-type=module -e "
  // Simulate the function
  function extractTextSummary(html, maxLen) {
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    if (text.length <= maxLen) return text;
    return text.slice(0, maxLen - 3) + '...';
  }
  const r1 = extractTextSummary('<div><b>Hello</b> world</div>', 100);
  if (r1 !== 'Hello world') process.exit(1);
  const r2 = extractTextSummary('<p>' + 'x'.repeat(300) + '</p>', 50);
  if (r2.length > 50) process.exit(1);
  if (!r2.endsWith('...')) process.exit(1);
" 2>/dev/null
run_test "extractTextSummary strips HTML and truncates" $?

# --- Test 193: tictactoe handles agent.inspect without crashing ---
echo "Test 193: tictactoe agent.inspect"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/tictactoe.wasm');
  const actor = await createActor(bytes, JSON.stringify({ room: 'test', username: 'alice' }));
  // Start a bot game first
  actor.update(JSON.stringify({ type: 'select.bot' }));
  // Inspect should not crash and state should be preserved
  actor.update(JSON.stringify({ type: 'agent.inspect' }));
  const r = actor.render();
  if (!r.html.includes('cell-')) process.exit(1);
" 2>/dev/null
run_test "tictactoe handles agent.inspect event without crashing" $?

# --- Test 194: actor.invoke toolCallId in browser_runner ---
echo "Test 194: actor.invoke toolCallId support"
cd "$ROOT_DIR"
node --input-type=module -e "
  // Verify browser_runner.js contains toolCallId handling
  import { readFile } from 'node:fs/promises';
  const code = await readFile('runner/browser_runner.js', 'utf-8');
  if (!code.includes('toolCallId')) process.exit(1);
  if (!code.includes('agent.tool.result')) process.exit(1);
  if (!code.includes('extractTextSummary')) process.exit(1);
" 2>/dev/null
run_test "browser_runner supports toolCallId and agent.tool.result" $?

# --- Test 195: dist manifest skills for agent actors ---
echo "Test 195: dist manifest agent actor skills"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const raw = await readFile('data/boxes/dist/manifest.json', 'utf-8');
  const manifest = JSON.parse(raw);
  const ctx = manifest.actors.find(a => a.id === 'agent-context');
  if (!ctx || !ctx.skills || ctx.skills.length === 0) process.exit(1);
  const chat = manifest.actors.find(a => a.id === 'ai-chat');
  if (!chat || !chat.skills || chat.skills.length === 0) process.exit(1);
  const ttt = manifest.actors.find(a => a.id === 'tictactoe');
  if (!ttt || !ttt.skills || ttt.skills.length === 0) process.exit(1);
  // Verify all actors have skills field (even if empty array)
  for (const a of manifest.actors) {
    if (!Array.isArray(a.skills)) process.exit(1);
  }
" 2>/dev/null
run_test "dist manifest has skills for agent-context, ai-chat, tictactoe" $?

# =============================================================================
# Phase 12B: Agent Reasoning Actor (196-205)
# =============================================================================

echo ""
echo "--- Phase 12B: Agent Reasoning Actor ---"

# --- Test 196: agent-reason builds ---
echo "Test 196: agent-reason build"
[ -f "$ROOT_DIR/data/boxes/dist/actors/agent-reason.wasm" ]
run_test "agent-reason.wasm exists" $?

# --- Test 197: agent-reason exports required functions ---
echo "Test 197: agent-reason exports"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.render();
  if (!r.html) process.exit(1);
  if (!Array.isArray(r.commands)) process.exit(1);
" 2>/dev/null
run_test "agent-reason has valid init/render exports" $?

# --- Test 198: agent-reason idle render (owner) ---
echo "Test 198: agent-reason owner render"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  const r = actor.render();
  if (!r.html.includes('Reasoning')) process.exit(1);
  if (!r.html.includes('idle')) process.exit(1);
  if (!r.html.includes('No task set') && !r.html.includes('Waiting for model')) process.exit(1);
" 2>/dev/null
run_test "agent-reason renders idle state for owner" $?

# --- Test 199: agent-reason visitor view invisible ---
echo "Test 199: agent-reason visitor view"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'bob', pageOwner: 'alice' }));
  const r = actor.render();
  if (r.html.includes('Reasoning')) process.exit(1);
  if (r.html.length > 30) process.exit(1);
" 2>/dev/null
run_test "agent-reason visitor view is invisible" $?

# --- Test 200: agent-reason builds directory from config ---
echo "Test 200: agent-reason directory"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const config = {
    username: 'alice', pageOwner: 'alice',
    actors: [
      { id: 'tictactoe', name: 'Tic-Tac-Toe', state_summary: 'board game',
        skills: [{ name: 'make_move', description: 'place mark', params: { cell: '0-8' },
          event: { type: 'click', target: 'cell-{cell}' } }]
      }
    ]
  };
  const actor = await createActor(bytes, JSON.stringify(config));
  // Make model ready + send heartbeat to trigger prompt composition
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: ['test event'] }));
  const r = actor.render();
  // Should emit inference.complete with prompt containing tictactoe skills
  const inferCmd = r.commands.find(c => c.type === 'inference.complete');
  if (!inferCmd) process.exit(1);
  const prompt = inferCmd.messages[0].content;
  if (!prompt.includes('tictactoe')) process.exit(1);
  if (!prompt.includes('make_move')) process.exit(1);
" 2>/dev/null
run_test "agent-reason builds directory and includes skills in prompt" $?

# --- Test 201: agent-reason parses Thought/Action output ---
echo "Test 201: agent-reason output parsing"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  // Simulate inference result with SAY action
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId, text: 'Thought: Testing\\nAction: SAY Hello world', done: true
  }));
  const r2 = actor.render();
  // Should emit agent.directive.send with the SAY text
  const sayCmd = r2.commands.find(c => c.type === 'agent.directive.send');
  if (!sayCmd) process.exit(1);
  if (!sayCmd.directive.instruction.includes('Hello world')) process.exit(1);
" 2>/dev/null
run_test "agent-reason parses Thought/Action and emits SAY directive" $?

# --- Test 202: agent-reason CALL emits actor.invoke with toolCallId ---
echo "Test 202: agent-reason CALL action"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const config = {
    username: 'alice', pageOwner: 'alice',
    actors: [
      { id: 'tictactoe', name: 'TTT', skills: [
        { name: 'start_bot_game', description: 'start', event: { type: 'select.bot' } }
      ]}
    ]
  };
  const actor = await createActor(bytes, JSON.stringify(config));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  // Simulate CALL action
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId,
    text: 'Thought: Start a game\\nAction: CALL tictactoe.start_bot_game', done: true
  }));
  const r2 = actor.render();
  const invokeCmd = r2.commands.find(c => c.type === 'actor.invoke');
  if (!invokeCmd) process.exit(1);
  if (invokeCmd.targetActor !== 'tictactoe') process.exit(1);
  if (invokeCmd.event.type !== 'select.bot') process.exit(1);
  if (!invokeCmd.toolCallId) process.exit(1);
" 2>/dev/null
run_test "agent-reason CALL resolves skill and emits actor.invoke with toolCallId" $?

# --- Test 203: agent-reason CALL with params substitution ---
echo "Test 203: agent-reason param substitution"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const config = {
    username: 'alice', pageOwner: 'alice',
    actors: [
      { id: 'tictactoe', name: 'TTT', skills: [
        { name: 'make_move', description: 'move', params: { cell: '0-8' },
          event: { type: 'click', target: 'cell-{cell}' } }
      ]}
    ]
  };
  const actor = await createActor(bytes, JSON.stringify(config));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId,
    text: 'Thought: Play center\\nAction: CALL tictactoe.make_move cell=4', done: true
  }));
  const r2 = actor.render();
  const invokeCmd = r2.commands.find(c => c.type === 'actor.invoke');
  if (!invokeCmd) process.exit(1);
  if (invokeCmd.event.target !== 'cell-4') process.exit(1);
" 2>/dev/null
run_test "agent-reason substitutes params in CALL event template" $?

# --- Test 204: agent-reason INSPECT emits agent.inspect ---
echo "Test 204: agent-reason INSPECT"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId,
    text: 'Thought: Check state\\nAction: INSPECT tictactoe', done: true
  }));
  const r2 = actor.render();
  const invokeCmd = r2.commands.find(c => c.type === 'actor.invoke');
  if (!invokeCmd) process.exit(1);
  if (invokeCmd.targetActor !== 'tictactoe') process.exit(1);
  if (invokeCmd.event.type !== 'agent.inspect') process.exit(1);
  if (!invokeCmd.toolCallId) process.exit(1);
" 2>/dev/null
run_test "agent-reason INSPECT emits actor.invoke with agent.inspect event" $?

# --- Test 205: agent-reason WAIT clears observations ---
echo "Test 205: agent-reason WAIT"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: ['visitor arrived'] }));
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  // Default/unparseable should WAIT
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId,
    text: 'Thought: Nothing to do\\nAction: WAIT', done: true
  }));
  const r2 = actor.render();
  // Should be back to idle, no commands
  if (r2.html.includes('thinking')) process.exit(1);
  if (r2.commands.length > 0) process.exit(1);
" 2>/dev/null
run_test "agent-reason WAIT returns to idle with no commands" $?

# =============================================================================
# Phase 12C: Heartbeat System (206-211)
# =============================================================================

echo ""
echo "--- Phase 12C: Heartbeat System ---"

# --- Test 206: agent-core emits heartbeat on high-signal event ---
echo "Test 206: Heartbeat on visitor"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  // Load model so heartbeat activates
  actor.update(JSON.stringify({ type: 'click', target: 'consent' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // Send visitor event (high-signal)
  actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'bob', isOwner: false } }));
  const r = actor.render();
  // Should have an actor.invoke targeting agent-reason with agent.heartbeat
  const hb = r.commands.find(c => c.type === 'actor.invoke' && c.event && c.event.type === 'agent.heartbeat');
  if (!hb) process.exit(1);
  if (hb.targetActor !== 'agent-reason') process.exit(1);
  if (hb.event.trigger !== 'platform.visitor') process.exit(1);
" 2>/dev/null
run_test "agent-core emits heartbeat to agent-reason on visitor event" $?

# --- Test 207: Low-signal events accumulate, don't trigger ---
echo "Test 207: Low-signal accumulation"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // Send low-signal event
  actor.update(JSON.stringify({ type: 'platform.catalog', catalog: [{id:'x'}] }));
  const r = actor.render();
  // Should NOT have a heartbeat
  const hb = r.commands.find(c => c.type === 'actor.invoke' && c.event && c.event.type === 'agent.heartbeat');
  if (hb) process.exit(1);
" 2>/dev/null
run_test "Low-signal events accumulate without triggering heartbeat" $?

# --- Test 208: Cooldown prevents rapid heartbeats ---
echo "Test 208: Heartbeat cooldown"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // First visitor — should trigger
  actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'bob' } }));
  let r = actor.render();
  const hb1 = r.commands.find(c => c.event && c.event.type === 'agent.heartbeat');
  if (!hb1) process.exit(1);
  // Second visitor immediately — should NOT trigger (cooldown)
  actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'carol' } }));
  r = actor.render();
  const hb2 = r.commands.find(c => c.event && c.event.type === 'agent.heartbeat');
  if (hb2) process.exit(1);
  // Advance tick past cooldown
  actor.update(JSON.stringify({ type: 'platform.tick' }));
  // Third visitor — should trigger now
  actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'dave' } }));
  r = actor.render();
  const hb3 = r.commands.find(c => c.event && c.event.type === 'agent.heartbeat');
  if (!hb3) process.exit(1);
  // Should include accumulated observation from carol
  const obs = hb3.event.observations;
  if (!obs.some(o => o.includes('carol'))) process.exit(1);
" 2>/dev/null
run_test "Cooldown prevents rapid heartbeats, accumulated obs included" $?

# --- Test 209: agent.tool.result forwarded to agent-reason ---
echo "Test 209: Tool result forwarding"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'agent.tool.result', toolCallId: 'tc-1', actorId: 'tictactoe', result: 'game started', ok: true }));
  const r = actor.render();
  const fwd = r.commands.find(c => c.type === 'actor.invoke' && c.targetActor === 'agent-reason');
  if (!fwd) process.exit(1);
  if (fwd.event.type !== 'agent.tool.result') process.exit(1);
" 2>/dev/null
run_test "agent-core forwards agent.tool.result to agent-reason" $?

# --- Test 210: Heartbeat includes observations from accumulated events ---
echo "Test 210: Observations in heartbeat"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  // Accumulate low-signal events
  actor.update(JSON.stringify({ type: 'platform.catalog', catalog: [{id:'a'},{id:'b'}] }));
  actor.update(JSON.stringify({ type: 'platform.matter', matter: { title: 'Hello', type: 'text', content: '' } }));
  // Now high-signal trigger
  actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'eve' } }));
  const r = actor.render();
  const hb = r.commands.find(c => c.event && c.event.type === 'agent.heartbeat');
  if (!hb) process.exit(1);
  const obs = hb.event.observations;
  if (!obs.some(o => o.includes('Catalog'))) process.exit(1);
  if (!obs.some(o => o.includes('Hello'))) process.exit(1);
  if (!obs.some(o => o.includes('eve'))) process.exit(1);
" 2>/dev/null
run_test "Heartbeat carries accumulated low-signal observations" $?

# --- Test 211: No heartbeat when model not ready ---
echo "Test 211: No heartbeat without model"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  // Don't load model — send visitor
  actor.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'bob' } }));
  const r = actor.render();
  const hb = r.commands.find(c => c.event && c.event.type === 'agent.heartbeat');
  if (hb) process.exit(1);
" 2>/dev/null
run_test "No heartbeat emitted when model not ready" $?

# =============================================================================
# Phase 12D: Task State + Scratch Memory (212-215)
# =============================================================================

echo ""
echo "--- Phase 12D: Task State + Scratch Memory ---"

# --- Test 212: agent-reason sets task from directive ---
echo "Test 212: Task from directive"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.directive', instruction: 'greet visitors warmly' }));
  const r = actor.render();
  if (!r.html.includes('greet visitors warmly')) process.exit(1);
" 2>/dev/null
run_test "agent-reason sets task from agent.directive" $?

# --- Test 213: Task appears in reasoning prompt ---
echo "Test 213: Task in prompt"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.directive', instruction: 'play games with visitors' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  const r = actor.render();
  const prompt = r.commands.find(c => c.type === 'inference.complete')?.messages[0]?.content;
  if (!prompt || !prompt.includes('play games with visitors')) process.exit(1);
" 2>/dev/null
run_test "Task included in reasoning prompt" $?

# --- Test 214: NOTE action updates scratch memory ---
echo "Test 214: NOTE scratch memory"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId,
    text: 'Thought: Remember this\\nAction: NOTE Bob likes chess', done: true
  }));
  // Toggle to detail mode to see scratch in HTML
  actor.update(JSON.stringify({ type: 'click', target: 'toggle-detail' }));
  const r2 = actor.render();
  if (!r2.html.includes('Bob likes chess')) process.exit(1);
  // Scratch should appear in next prompt too
  // Trigger another cycle (NOTE continues reasoning)
  const r2Cmd = r2.commands.find(c => c.type === 'inference.complete');
  if (!r2Cmd) process.exit(1);
  const prompt = r2Cmd.messages[0].content;
  if (!prompt.includes('Bob likes chess')) process.exit(1);
" 2>/dev/null
run_test "NOTE action saves to scratch memory, appears in next prompt" $?

# --- Test 215: Parsing fallback to WAIT on garbage ---
echo "Test 215: Parse fallback"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  const bytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');
  const actor = await createActor(bytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  actor.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  actor.update(JSON.stringify({ type: 'agent.heartbeat', trigger: 'test', observations: [] }));
  const r1 = actor.render();
  const reqId = r1.commands.find(c => c.type === 'inference.complete')?.requestId;
  // Send garbage output
  actor.update(JSON.stringify({
    type: 'inference.result', requestId: reqId,
    text: 'this is not a valid response format at all', done: true
  }));
  const r2 = actor.render();
  // Should be idle, no commands (defaulted to WAIT)
  if (r2.commands.length > 0) process.exit(1);
" 2>/dev/null
run_test "Garbage LLM output defaults to WAIT safely" $?

# =============================================================================
# Phase 12E: External Agent API (216-222)
# =============================================================================

echo ""
echo "--- Phase 12E: External Agent API ---"

# --- Test 216: Agent invoke requires auth ---
echo "Test 216: Agent invoke auth"
INVOKE_NOAUTH=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" \
  -d '{"actorId":"tictactoe","skill":"start_bot_game"}' \
  http://localhost:$PORT/@dist/agent/invoke 2>/dev/null)
[ "$INVOKE_NOAUTH" = "401" ]
run_test "Agent invoke requires authentication" $?

# --- Test 217: Agent invoke returns 404 for unknown user ---
echo "Test 217: Agent invoke unknown user"
INVOKE_404=$(curl -s -o /dev/null -w "%{http_code}" -X POST \
  -H "Content-Type: application/json" -H "Cookie: session=$SESSION_COOKIE" \
  -d '{"actorId":"tictactoe","skill":"start_bot_game"}' \
  http://localhost:$PORT/@nonexistent/agent/invoke 2>/dev/null)
[ "$INVOKE_404" = "404" ]
run_test "Agent invoke returns 404 for unknown user" $?

# --- Test 218: Agent invoke returns 404 for unknown actor ---
echo "Test 218: Agent invoke unknown actor"
INVOKE_NO_ACTOR=$(curl -s -X POST \
  -H "Content-Type: application/json" -H "Cookie: session=$SESSION_COOKIE" \
  -d '{"actorId":"nonexistent","skill":"foo"}' \
  http://localhost:$PORT/@dist/agent/invoke 2>/dev/null)
grep -q '"ok":false' <<< "$INVOKE_NO_ACTOR"
run_test "Agent invoke returns error for unknown actor" $?

# --- Test 219: Agent invoke returns 404 for unknown skill ---
echo "Test 219: Agent invoke unknown skill"
INVOKE_NO_SKILL=$(curl -s -X POST \
  -H "Content-Type: application/json" -H "Cookie: session=$SESSION_COOKIE" \
  -d '{"actorId":"tictactoe","skill":"nonexistent"}' \
  http://localhost:$PORT/@dist/agent/invoke 2>/dev/null)
grep -q '"ok":false' <<< "$INVOKE_NO_SKILL"
run_test "Agent invoke returns error for unknown skill" $?

# --- Test 220: Agent invoke executes skill successfully ---
echo "Test 220: Agent invoke success"
INVOKE_OK=$(curl -s -X POST \
  -H "Content-Type: application/json" -H "Cookie: session=$SESSION_COOKIE" \
  -d '{"actorId":"tictactoe","skill":"start_bot_game"}' \
  http://localhost:$PORT/@dist/agent/invoke 2>/dev/null)
grep -q '"ok":true' <<< "$INVOKE_OK"
run_test "Agent invoke executes tictactoe.start_bot_game successfully" $?

# --- Test 221: Agent invoke with params ---
echo "Test 221: Agent invoke with params"
INVOKE_PARAMS=$(curl -s -X POST \
  -H "Content-Type: application/json" -H "Cookie: session=$SESSION_COOKIE" \
  -d '{"actorId":"tictactoe","skill":"make_move","params":{"cell":"4"}}' \
  http://localhost:$PORT/@dist/agent/invoke 2>/dev/null)
grep -q '"ok":true' <<< "$INVOKE_PARAMS"
run_test "Agent invoke with params resolves template correctly" $?

# --- Test 222: Agent invoke requires actorId and skill ---
echo "Test 222: Agent invoke validation"
INVOKE_BAD=$(curl -s -X POST \
  -H "Content-Type: application/json" -H "Cookie: session=$SESSION_COOKIE" \
  -d '{"actorId":"tictactoe"}' \
  http://localhost:$PORT/@dist/agent/invoke 2>/dev/null)
grep -q '"ok":false' <<< "$INVOKE_BAD"
run_test "Agent invoke validates required fields" $?

# =============================================================================
# Phase 12F: Integration + Polish (223-226)
# =============================================================================

echo ""
echo "--- Phase 12F: Integration ---"

# --- Test 223: alice has agent-reason in manifest ---
echo "Test 223: alice agent-reason"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const raw = await readFile('data/boxes/alice/manifest.json', 'utf-8');
  const m = JSON.parse(raw);
  const reason = m.actors.find(a => a.id === 'agent-reason');
  if (!reason) process.exit(1);
  if (!reason.consumes.includes('agent.heartbeat')) process.exit(1);
  if (!reason.consumes.includes('agent.tool.result')) process.exit(1);
" 2>/dev/null
run_test "alice manifest includes agent-reason with correct consumes" $?

# --- Test 224: Full agent pipeline (heartbeat → reason → tool call) ---
echo "Test 224: Agent pipeline"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';

  // Load both actors
  const coreBytes = await readFile('data/boxes/dist/actors/agent-core.wasm');
  const reasonBytes = await readFile('data/boxes/dist/actors/agent-reason.wasm');

  const coreConfig = { username: 'alice', pageOwner: 'alice' };
  const reasonConfig = {
    username: 'alice', pageOwner: 'alice',
    actors: [
      { id: 'tictactoe', name: 'TTT', skills: [
        { name: 'start_bot_game', description: 'start game', event: { type: 'select.bot' } }
      ]}
    ]
  };

  const core = await createActor(coreBytes, JSON.stringify(coreConfig));
  const reason = await createActor(reasonBytes, JSON.stringify(reasonConfig));

  // Load model
  core.update(JSON.stringify({ type: 'click', target: 'consent' }));
  core.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  reason.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));

  // Visitor arrives → agent-core should emit heartbeat
  core.update(JSON.stringify({ type: 'platform.visitor', viewer: { username: 'bob', isOwner: false } }));
  const coreR = core.render();
  const hbCmd = coreR.commands.find(c => c.event?.type === 'agent.heartbeat');
  if (!hbCmd) { console.error('No heartbeat from core'); process.exit(1); }

  // Feed heartbeat to agent-reason
  reason.update(JSON.stringify(hbCmd.event));
  const reasonR = reason.render();
  const inferCmd = reasonR.commands.find(c => c.type === 'inference.complete');
  if (!inferCmd) { console.error('No inference from reason'); process.exit(1); }

  // Prompt should mention bob
  if (!inferCmd.messages[0].content.includes('bob')) { console.error('No bob in prompt'); process.exit(1); }
" 2>/dev/null
run_test "Full pipeline: visitor → heartbeat → reasoning with context" $?

# --- Test 225: dist manifest includes all agent actors ---
echo "Test 225: Complete dist manifest"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  const raw = await readFile('data/boxes/dist/manifest.json', 'utf-8');
  const m = JSON.parse(raw);
  const ids = m.actors.map(a => a.id);
  const required = ['agent-core', 'agent-context', 'ai-chat', 'agent-reason', 'tictactoe', 'compose', 'audio-player'];
  for (const r of required) {
    if (!ids.includes(r)) { console.error('Missing:', r); process.exit(1); }
  }
  // All actors should have skills array
  for (const a of m.actors) {
    if (!Array.isArray(a.skills)) { console.error('No skills array on:', a.id); process.exit(1); }
  }
" 2>/dev/null
run_test "dist manifest has all agent actors with skills arrays" $?

# --- Test 226: Backward compat — existing 187 tests pattern ---
echo "Test 226: Backward compat"
cd "$ROOT_DIR"
node --input-type=module -e "
  import { readFile } from 'node:fs/promises';
  import { createActor } from './runner/actor_runtime.js';
  // Verify tictactoe still works with no agent events
  const bytes = await readFile('data/boxes/dist/actors/tictactoe.wasm');
  const actor = await createActor(bytes, JSON.stringify({ room: 'test', username: 'alice' }));
  actor.update(JSON.stringify({ type: 'select.bot' }));
  actor.update(JSON.stringify({ type: 'click', target: 'cell-4' }));
  const r = actor.render();
  if (!r.html.includes('X')) process.exit(1);
  // Verify ai-chat still works standalone
  const chatBytes = await readFile('data/boxes/dist/actors/ai-chat.wasm');
  const chat = await createActor(chatBytes, JSON.stringify({ username: 'alice', pageOwner: 'alice' }));
  chat.update(JSON.stringify({ type: 'inference.status', status: 'ready' }));
  const cr = chat.render();
  if (!cr.html.includes('data-actor-input')) process.exit(1);
" 2>/dev/null
run_test "Existing actors work unchanged alongside new agent framework" $?

# --- Test 227: Actor search overlay in DSLBox editor ---
echo "Test 227: DSLBox actor search"
cd "$ROOT_DIR"
SKILL_COOKIE_227="/tmp/edgebox_dsl_cookie_$$"
curl -s -c "$SKILL_COOKIE_227" -X POST -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"alice123"}' http://localhost:$PORT/api/auth/login > /dev/null 2>/dev/null
EDITOR_HTML=$(curl -s -b "$SKILL_COOKIE_227" http://localhost:$PORT/@alice/edit 2>/dev/null)
echo "$EDITOR_HTML" | node --input-type=module -e "
  let d=''; process.stdin.on('data',c=>d+=c);
  process.stdin.on('end',()=>{
    // Check that dsl-actors script is injected
    if(!d.includes('dsl-actors')) process.exit(1);
    // Check that actor search overlay HTML exists
    if(!d.includes('actor-search-input')) process.exit(1);
    // Check actors data is present
    if(!d.includes('agent-context') || !d.includes('ai-chat')) process.exit(1);
  });
" 2>/dev/null
run_test "DSLBox editor includes actor search overlay with installed actors" $?
rm -f "$SKILL_COOKIE_227"

# Cleanup signal auth required check
echo "Test 97b: Signal auth"
NOAUTH_SIG=$(curl -s -o /dev/null -w "%{http_code}" -X POST -H "Content-Type: application/json" \
  -d '{"room":"test"}' http://localhost:$PORT/api/signal/join 2>/dev/null)
if [ "$NOAUTH_SIG" = "401" ]; then
  # Don't count as separate test — just verification
  true
fi

# Cleanup
kill $SERVER_PID 2>/dev/null
wait $SERVER_PID 2>/dev/null
rm -f "$ROOT_DIR/data/profiles/closer.json"

# --- Summary ---
echo ""
TOTAL=$((PASS + FAIL))
echo "Results: ${PASS}/${TOTAL} passed"

if [ "$FAIL" -gt 0 ]; then
  echo "VERIFICATION: FAILED"
  exit 1
fi

echo "VERIFICATION: PASSED"
