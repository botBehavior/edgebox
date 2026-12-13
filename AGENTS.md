# AGENTS.md — edgeBox

Instructions for agents working on this codebase. Read this before touching anything.

---

## What This Is

edgeBox is a **user-generated execution platform**. Each user owns a "Box" — a WebAssembly binary that IS their page. When a visitor hits `/@username`, the visitor's browser downloads the Box, runs it locally with profile data as input, and gets HTML back. The server stores and distributes; the visitor's device renders.

This is not a profile page tool. It is a platform for user-authored software inside a social graph.

Read `docs/foundation.md` for the full mental model before designing anything.

---

## The Agent Loop

This is the core development cycle. Follow it precisely:

```bash
# 1. Edit the Box logic
# boxes/generated/box_v1/src/lib.rs

# 2. Build
bash scripts/build_box.sh
# Compiles Rust → wasm32-unknown-unknown → wasm-opt → runner/box.wasm

# 3. Run
node runner/run_box.js runner/box.wasm inputs/sample_input.json

# 4. Inspect output
cat outputs/result.json

# 5. Iterate
```

Build must pass. Validation must pass. Do not proceed to the next logical change until the current one is verified.

---

## Directory Structure

```
/edgeBox
  AGENTS.md                     ← you are here
  docs/
    foundation.md               ← mental model, vocabulary, architecture decisions
  boxes/
    sdk/
      box_sdk.rs                ← Box ABI: alloc/dealloc/render (DO NOT MODIFY without full understanding)
      escape.rs                 ← HTML escape + URL sanitization (ALWAYS use on user strings)
    actor-sdk/
      actor_sdk.rs              ← Actor ABI: alloc/dealloc/init/update/render
    dslbox/                     ← DSLBox: visual grid editor with theme panel (platform tooling)
    feedbox/                    ← FeedBox: social feed renderer (Class B, platform tooling)
    actors/
      tictactoe/                ← Tic-tac-toe game Actor (proof of concept)
      audio-player/             ← Audio player Micro-Actor (command-based)
      compose/                  ← Compose Micro-Actor (content creation primitive)
      chat/                     ← P2P live text chat Actor (WebRTC)
      echo/                     ← Echo Actor: agent foundation PoC (event bus, capabilities, dual render)
      prompt/                   ← Prompt Actor: minimal inference PoC (single prompt → streamed response)
      ai-chat/                  ← AI Chat Actor: conversational inference (multi-turn, consent, streaming)
    generated/
      box_v1/                   ← reference Box implementation
      _staging/                 ← crate for building the reference generator's output (dev only)
    layoutbox/                  ← layout interpreter Box: draws any layout spec from input.layout
  runner/
    app.js                      ← SPA shell: client-side router, presence SSE, P2P distribution pool
    box_runtime.js              ← core Wasm execution (~40 lines, zero deps)
    actor_runtime.js            ← Actor lifecycle host (init/update/render + state)
    run_box.js                  ← Node.js CLI runner with validation
    browser_runner.js           ← browser: mountBox() + initActors() + processCommands() + inference routing
    inference_worker.js         ← Web Worker: Gemma 4 E2B model loading + generation via WebGPU
    inference_bridge.js         ← main thread singleton: lazy-spawns worker, routes messages
  server/
    index.js                    ← HTTP server: routes, SSR, auth, feed, assets, marketplace API
    store.js                    ← filesystem: profiles, boxes, layouts, subscriptions, users, marketplace
    compiler.js                 ← saving layouts: validate → sanitize → store layout.json (no cargo)
    layout_spec.js              ← layout spec validation + sanitizing (allowlists)
    auth.js                     ← session auth (cookie-based, SHA-256, in-memory)
    nav.js                      ← platform navigation bar (server-rendered chrome)
    signal.js                   ← WebRTC signaling server (SSE + POST, room-based)
    presence.js                 ← presence tracking: SSE-based, live ephemeral actor catalog
  boxes/
    marketplacebox/             ← MarketplaceBox: actor catalog with search, P2P install, seeder counts
  data/
    profiles/                   ← user profile JSON (posts, links, bio)
    layouts/                    ← user layout specs (grid, theme, views, actors)
    users/                      ← user credentials (username, passwordHash)
    subscriptions/              ← per-user subscription lists
    boxes/                      ← Box Bundles: {user}/box.wasm + actors/ + assets/ + manifest.json
    marketplace/                ← static catalog fallback: _catalog.json + actors/
  host-api/
    schema.json                 ← canonical Host API contract — versioned, additive-only
  inputs/
    sample_input.json           ← mock data for testing (camelCase, matches schema)
  outputs/                      ← written by runner at runtime
  scripts/
    build_box.sh                ← full build pipeline (accepts optional box_dir + output_path)
    generate_box.js             ← reference generator: layout JSON → Rust (dev/CI only)
    diff_layoutbox.mjs          ← proves layout.wasm draws what the reference generator drew
    render_layout.js            ← CLI: draw a layout spec with layout.wasm
    build_system_boxes.sh       ← rebuild every committed system wasm from source
    check_prereqs.sh            ← verify toolchain
    run_tests.sh                ← automated test suite (176 tests, Phases 1-11)
  package.json                  ← ESM, no runtime deps
```

---

## Critical Rules (Never Break These)

### 1. HTML-escape all user strings
Every string that came from the Host API input MUST pass through `escape_html()` before being interpolated into HTML output. No exceptions. User bio, display name, post content, link labels — all of it.

```rust
// CORRECT
html.push_str(&format!("<h1>{}</h1>", escape_html(&i.profile.display_name)));

// WRONG — XSS vulnerability
html.push_str(&format!("<h1>{}</h1>", i.profile.display_name));
```

### 2. camelCase in JSON, snake_case in Rust
The Host API schema uses camelCase (`displayName`, `createdAt`, `isOwner`). Rust structs use snake_case. Bridged by `#[serde(rename_all = "camelCase")]` on every struct. If you add a new struct, add the attribute.

```rust
// CORRECT
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Profile {
    display_name: String,
    avatar_url: Option<String>,
}
```

### 3. Host API is additive-only
Never remove a field from a versioned Host API schema. Only add. Boxes compiled against v1 must continue to work when the server ships v2. If you need a breaking change, increment `_version`.

### 4. Feed Box never executes foreign Box logic
A Feed Box renders Matter (data) using its own local Views. It does not load, instantiate, or delegate to another user's Box. This is a hard architectural rule, not a suggestion.

### 5. No imports in the Wasm binary
The Box must compile to `wasm32-unknown-unknown` with zero Wasm imports. Check after every build:
```bash
wasm-objdump -x runner/box.wasm | grep "Import section"
# Should show no imports, or only memory
```

### 6. wasm-opt on every build
Never serve a Box that hasn't been through `wasm-opt -Os`. The build script does this automatically. Do not skip it.

---

## The Box Memory Interface

Every Box exports exactly three functions:

| Export | Signature | Purpose |
|--------|-----------|---------|
| `alloc` | `(len: u32) -> *mut u8` | Host allocates input buffer |
| `render` | `(ptr: *mut u8, len: u32) -> u64` | Call render; returns packed `(out_ptr << 32 \| out_len)` |
| `dealloc` | `(ptr: *mut u8, len: u32)` | Host frees input buffer |

This interface is stable. Do not change it. The JS runner and browser runner both depend on it.

---

## The Actor ABI

Actors are self-contained Wasm modules with a stateful lifecycle. Same sandbox as Boxes (zero imports). Actor authors implement `actor_init`, `actor_update`, `actor_render`. The SDK (`boxes/actor-sdk/actor_sdk.rs`) handles the ABI exports.

| Export | Signature | Purpose |
|--------|-----------|---------|
| `alloc` | `(len: u32) -> *mut u8` | Memory allocation (same as Box) |
| `dealloc` | `(ptr: *mut u8, len: u32)` | Memory deallocation (same as Box) |
| `init` | `(config_ptr, config_len) -> state_handle` | Initialize Actor with config JSON |
| `update` | `(state_handle, event_ptr, event_len) -> state_handle` | Handle event, return new state |
| `render` | `(state_handle) -> packed_ptr_len` | Render state to `{ html, commands }` |

- `state_handle`: pointer to length-prefixed JSON in Wasm linear memory. Actor owns its state.
- Events: JSON `{ "type": "click", "target": "cell-4" }`
- Output: JSON `{ "html": "...", "commands": [{ "type": "audio.play", "src": "..." }] }`

### Command Vocabulary

| Command | Purpose | Handler |
|---------|---------|---------|
| `audio.play` | Play audio from src URL | Browser runner Audio singleton |
| `audio.pause` | Pause current audio | Browser runner |
| `matter.publish` | Publish Matter to user's feed | Browser runner → POST /api/matter |
| `peer.connect` | Join P2P room for multiplayer | Browser runner → signaling server |
| `peer.send` | Send data to connected peer | Browser runner → WebRTC DataChannel |
| `peer.disconnect` | Leave P2P room | Browser runner → cleanup |
| `agent.state.sync` | Persist agent state | Browser runner → POST /api/agent/state |
| `inference.load` | Pre-load the inference model | Browser runner → inference bridge → worker |
| `inference.complete` | Request LLM generation | Browser runner → inference bridge → worker |
| `inference.interrupt` | Cancel in-flight generation | Browser runner → inference bridge → worker |
| `agent.directive.send` | Send instruction to agent actors | Browser runner → dispatchPlatformEvent |
| `actor.invoke` | Target a specific actor by ID | Browser runner → actor.update() on target |
| `manifest.fetch` | Fetch another user's manifest | Browser runner → fetch /@user/manifest |

Actors express intent through commands. The browser runner (Actor host) decides what's allowed. **Actors don't have imports, they have commands.**

### Actor vs Micro-Actor

Same ABI, different enforcement:

| | Micro-Actor | Actor |
|---|---|---|
| Where | Class A + B (Feed + UserBox) | Class A only (UserBox) |
| CPU | Bounded (50ms/update) | Generous |
| Memory | ~10MB | ~100MB |
| Examples | audio-player, compose | tictactoe, games, AI |

---

## What the Box Author (or Agent) Writes

Only `render_page()`. The SDK handles everything else.

```rust
fn render_page(input: Input) -> Output {
    // Pure logic. No I/O. No side effects.
    // Return Output { html: String }
}
```

The `alloc`, `dealloc`, and `render` exports are in `boxes/sdk/box_sdk.rs`. They call `render_page()` internally. You never touch them unless the SDK itself needs updating (rare; discuss first).

---

## Adding New Host API Fields

1. Add to `host-api/schema.json` under the current `_version` (additive only)
2. Add the field to the relevant Rust struct in `src/lib.rs` with `Option<T>` if it might not always be present
3. Update `inputs/sample_input.json` with an example value
4. Use the new field in `render_page()`

---

## Adding New Box Output Capabilities

Boxes output `{ "html": "string" }` for now. Future versions may output additional fields (`css`, `metadata`, `interactions`). When adding:
1. Add to `host-api/schema.json` output section with a new `_version`
2. Update the `Output` struct in `src/lib.rs`
3. Update validation in `runner/run_box.js`

---

## Phase Awareness

Know where we are before adding features:

| Phase | What exists |
|-------|------------|
| 1 (done) | Local execution pipeline, Views only, mock data |
| 2 (done) | SSR server, auth, navigation, browser runner |
| 3 (done) | DSLBox grid editor, compilation pipeline, View types |
| 4A (done) | FeedBox (Wasm), subscriptions, social graph primitive |
| 4B (done) | Box Bundles, music View, Micro-Actor audio player |
| 4C (done) | Composable Actor system (init/update/render ABI), tic-tac-toe, audio-player Actors |
| 5A (done) | Compose Micro-Actor, matter.publish pipeline, theming + per-View styling |
| 5B (done) | P2P communication (WebRTC DataChannels, multiplayer Actors) |
| 6 (done) | MarketplaceBox, actor catalog, publish/install, P2P wasm transfer |
| 7 (done) | SPA shell, presence-based discovery, swarm P2P distribution, actor visibility |
| 8 (done) | Agent foundation: manifest API, capability protocol, event bus, agent state sync |
| 9 (done) | Agent-native platform: JSON APIs for profile/feed/subscriptions/layout/auth |
| 10 (done) | Inference service plumbing: Web Worker, bridge, inference.* command handlers, mock mode |
| 11 (done) | Inference actors: prompt PoC + ai-chat (full conversational inference with consent, streaming, multi-turn context) |

**Current state (176/176 tests):** 4 Box runtimes (UserBox, FeedBox, DSLBox, MarketplaceBox). 6 View types (text, image, posts, link, music, actor). 8 Actors (compose, tictactoe, audio-player, chat, echo, prompt, ai-chat + DSLBox editor). SPA app shell with persistent presence SSE. Swarm P2P actor distribution. Capability protocol (emits/consumes/autonomy). Bidirectional event bus. Agent state sync. Public manifest API. **Edge inference via Gemma 4 E2B on WebGPU.** dist user seeds platform actors.

---

## Vocabulary Quick Reference

| Term | Meaning |
|------|---------|
| **Box** | A compiled .wasm binary — the user's executable page |
| **Matter** | Inert content data: a post, a track, an image. Has a `type`. |
| **View** | A rendering component. Deterministic, fast, stateless. |
| **Actor** | A computational entity with state (AI agent, game). Class A only. |
| **Micro-Actor** | Lightweight bounded behavior: audio controller, carousel. |
| **Class A** | Personal Box — full runtime, generous limits |
| **Class B** | Feed Box — Views + Micro-Actors only, strict limits |
| **Host API** | The JSON contract passed into every Box — the platform's product surface |

Full vocabulary and reasoning: `docs/foundation.md`
