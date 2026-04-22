# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What This Is

linkBox is a **user-generated software execution platform**. Each user owns a "Box" — a compiled WebAssembly binary that IS their page. When a visitor hits `/@username`, their browser downloads the Box, runs it locally with profile data as input, and receives HTML back. The server stores and distributes; the visitor's device executes.

Read `docs/foundation.md` for the full mental model. Read `AGENTS.md` for the development loop and critical rules. Understand both before making any architectural decisions.

## The Agent Loop

```bash
# 1. Edit Box logic
#    boxes/generated/box_v1/src/lib.rs

# 2. Build
bash scripts/build_box.sh
# Compiles Rust → wasm32-unknown-unknown → wasm-opt → runner/box.wasm

# 3. Run
node runner/run_box.js runner/box.wasm inputs/sample_input.json

# 4. Inspect output
cat outputs/result.json

# 5. Iterate
```

Build must pass. Validation must pass. Do not proceed to the next change until the current one is verified.

## Running the Server

```bash
npm start                        # starts server at http://localhost:3000
# or: PORT=8080 node server/index.js
```

Routes:
- `GET /@username` — SSR: runs user's Box, returns full HTML page with browser runner bootstrap
- `GET /@username/edit` — DSLBox: visual layout editor (runs dslbox.wasm via SSR)
- `POST /@username/edit` — saves layout spec, triggers recompilation, redirects to `/@username`
- `GET /` — redirects to `/@alice`
- `GET /runner/browser_runner.js`, `/runner/box_runtime.js`, `/runner/inference_worker.js`, `/runner/inference_bridge.js` — static JS for client-side execution
- `GET /box.wasm?user={username}` — serves the user's compiled Box (falls back to default)
- `GET /marketplace` — MarketplaceBox: browsable actor catalog (live from presence)
- `GET /api/marketplace/catalog` — static catalog JSON (fallback)
- `POST /api/marketplace/publish` — publish actor (multipart: wasm + metadata)
- `POST /api/marketplace/install` — install actor into user's bundle (server-side fallback)
- `POST /api/marketplace/receive` — save P2P-received actor binary
- `POST /api/marketplace/unpublish/{id}` — set actor to private (keep installed)
- `POST /api/marketplace/uninstall/{id}` — remove actor from bundle entirely
- `GET /api/marketplace/wasm/{author}_{id}.wasm` — serve published actor binary
- `GET /api/presence` — SSE presence endpoint (announces installed actors)
- `GET /api/presence/catalog` — live catalog from online users
- `POST /api/presence/request` — relay P2P seed request to target user
- `POST /@username/agent/invoke` — external agent skill invocation (authenticated)
- `GET /runner/app.js` — SPA app shell (persistent across navigation)

## Adding a New User Profile

1. Create `data/profiles/{username}.json` with profile, posts, and links (camelCase, no `_version` wrapper)
2. Optionally copy a compiled `.wasm` to `data/boxes/{username}.wasm` (falls back to `default.wasm`)
3. Visit `http://localhost:3000/@{username}`

Usernames must match `^[a-z0-9_]{1,32}$`.

## DSLBox — Visual Layout Builder

The DSLBox is a Wasm Box (same ABI) that renders a grid-based visual layout editor with drag-and-drop, snap-to-grid, resize handles, and a properties panel. It lives at `boxes/dslbox/` and is compiled separately from user Boxes.

```bash
bash scripts/build_box.sh boxes/dslbox data/boxes/_dslbox.wasm
```

When a user visits `/@username/edit`, the server runs the DSLBox with the user's current layout as input and returns the editor UI. Users drag Views onto a 12-column grid, resize them, configure properties, and save. The server compiles a new Box.

### View Types

6 View types available in the editor:
- **header** — avatar image + display name
- **bio** — profile bio paragraph
- **posts** — post articles (configurable limit)
- **links** — navigation links
- **image** — standalone image with configurable URL
- **text** — freeform text block with configurable content

### Layout Spec (Grid-Based)

```json
{
  "boxType": "personal",
  "grid": { "columns": 12, "gap": "1rem" },
  "layout": [
    { "type": "header", "col": 1, "colSpan": 12, "row": 1, "rowSpan": 1 },
    { "type": "bio", "col": 1, "colSpan": 6, "row": 2, "rowSpan": 1 },
    { "type": "links", "col": 7, "colSpan": 6, "row": 2, "rowSpan": 1 }
  ]
}
```

Layouts without a `grid` field produce flat HTML (backward compatible with Phase 3 MVP).

### Compilation Pipeline

```bash
# Generate Rust from a layout spec (CLI)
node scripts/generate_box.js alice

# Build any Box (generalized)
bash scripts/build_box.sh [box_dir] [output_wasm_path]

# Or use the server — POST a layout spec to trigger compilation
curl -X POST -H "Content-Type: application/json" \
  -d '{"boxType":"personal","grid":{"columns":12},"layout":[...]}' \
  http://localhost:3000/@alice/edit
```

The server calls `cargo` and `wasm-opt` directly (no bash dependency). Layout specs live at `data/layouts/{username}.json`.

## Actors

Actors are self-contained Wasm modules with init/update/render lifecycle. They communicate via commands (output channel) — zero Wasm imports.

```bash
# Build an Actor
bash scripts/build_box.sh boxes/actors/tictactoe data/boxes/alice/actors/tictactoe.wasm

# Available Actors: tictactoe, audio-player, compose, echo, prompt, ai-chat, chat, agent-core, agent-context, agent-reason
# Actors live in Box Bundles: data/boxes/{user}/actors/{id}.wasm
```

### Matter Publishing

Actors can publish content to the feed via the `matter.publish` command:
```
Actor emits: { type: "matter.publish", matter: { type: "text", title: "...", content: "..." } }
  → Browser runner POSTs to /api/matter
  → Server stores as post on user's profile
  → Appears in subscribed users' feeds
```

## Theming

Layout specs support a `theme` object with CSS custom properties:
```json
{
  "theme": { "preset": "dark", "accentColor": "#ff6600" },
  "grid": { "columns": 12 },
  "layout": [...]
}
```

Presets: `light`, `dark`, `warm`, `neon`, `minimal`. Per-View `style` objects override theme defaults.

## SPA App Shell

linkBox uses a minimal SPA shell (`runner/app.js`) for persistent platform services. It intercepts `<a>` clicks, fetches HTML from the same SSR endpoints, and swaps `#app-content` without full page reload. This keeps the presence SSE connection and P2P distribution pool alive across navigation.

- Every SSR page wraps content in `<div id="app-content">...</div><!-- /app-content -->`
- Every page includes `<script type="module" src="/runner/app.js">` in `<head>`
- Authenticated pages embed `<script id="linkbox-user">` with actor manifest data
- On navigation: cleanup actors/audio/peer → fetch → swap → re-activate scripts
- Loading bar (`#lb-progress`) animates during navigation fetch
- Actor mounts show skeleton shimmer while wasm loads
- Shared CSS variables (`--lb-*`) injected via `buildPage()` for platform-wide styling

## Presence System

Users announce their installed actors via SSE while browsing any page (`server/presence.js`). The catalog is fully ephemeral — aggregated from all online users.

- SSE endpoint: `GET /api/presence?actors=JSON` — announces actors, receives catalog updates
- 5-second grace period on disconnect (handles EventSource reconnect)
- Catalog aggregates actors from all online users, deduplicates by ID, counts seeders
- `catalog.update` events broadcast to all connected clients when users join/leave

## Marketplace — Actor Catalog + Swarm P2P Distribution

The MarketplaceBox (`boxes/marketplacebox/`) renders a live catalog from the presence system. Actors are distributed peer-to-peer — every user who installs an actor becomes a seeder.

```bash
bash scripts/build_box.sh boxes/marketplacebox data/boxes/_marketplacebox.wasm
```

### Actor Visibility

Manifest actor entries have a `visibility` field:
- `"public"` (default) — announced via presence, visible in Explore, seeded to others
- `"private"` — not announced, only the owner can use it
- Future: `"subscribers"`, `"premium"` — gated by social graph relationships

### Flows

- **Publish**: Upload wasm + metadata → validates → saves to publisher's own bundle + static catalog → announced via presence
- **Install (P2P)**: Browser requests actor from any online seeder via WebRTC DataChannel → validates → saves to user's bundle
- **Install (fallback)**: Server copies from static catalog to user's bundle (for testing/backward compat)
- **Unpublish**: Sets visibility to `"private"` — actor stays in bundle but stops being announced/seeded
- **Uninstall**: Removes actor from manifest + deletes wasm file from bundle

### dist User

The `dist` user (password: "dist") seeds the platform's built-in actors (tictactoe, audio-player, compose, echo, prompt, ai-chat, agent-core, agent-context, agent-reason). Log in as dist in a browser tab to make these actors available in Explore. Other users install from dist, then become seeders themselves.

### P2P Transfer Protocol

WebRTC DataChannel chunked transfer (12KB base64 chunks):
```
1. Requester → POST /api/presence/request → server relays seed.request to seeder's SSE
2. Seeder joins signaling room, creates offer
3. WebRTC DataChannel established
4. wasm.offer → wasm.accept → wasm.chunk × N → wasm.complete
5. Requester validates + saves via POST /api/marketplace/receive
```

### Actor Validation (publish + P2P receive)

1. Size < 512KB
2. Wasm magic number check
3. `WebAssembly.instantiate(bytes, {})` succeeds (zero imports)
4. Required exports: `init`, `update`, `render`, `alloc`, `dealloc`

## Test Suite

## Agent Foundation

The manifest schema supports typed capability declarations for actors and an abstract agent service model.

### Manifest Endpoint

`GET /@username/manifest` — public JSON API returning the user's actor capabilities. External agents, other users' agents, and tooling read this to discover what a Box can do.

### Capability Protocol

Actor entries in `manifest.json` declare:

| Field | Purpose |
|---|---|
| `class` | `"actor"`, `"micro-actor"`, or `"agent-surface"` |
| `emits` | Command types the actor sends (e.g. `["peer.connect", "matter.publish"]`) |
| `consumes` | Event types the actor receives (e.g. `["platform.visitor", "peer.message"]`) |
| `autonomy` | Per-command governance: `"auto"`, `"confirm"`, `"never"` |
| `requires` | Dependencies: `{ "model": "smollm-360m-q4", "services": ["inference"] }` |
| `renderMode` | `"standard"`, `"dual"` (owner vs visitor), `"owner-only"` |

Wildcards supported: `"platform.*"` matches `platform.visitor`, `platform.catalog`, etc.

### Event Bus

Platform events are routed to actors based on their `consumes` declarations. `dispatchPlatformEvent()` in `browser_runner.js` matches event types (with wildcard support) and calls `actor.update()` on matching actors.

Current platform events: `platform.visitor`, `platform.catalog`, `platform.tick`, `platform.matter`.

### Agent Block

Top-level `agent` field in manifest — abstract execution context, not a personality:

```json
{
  "agent": {
    "enabled": true,
    "state": {},
    "defaults": { "autonomy": { "matter.publish": "confirm" } }
  }
}
```

`agent.state` is an opaque blob — actors decide what goes in it. The platform stores, syncs, and routes. `POST /api/agent/state` with `{ "delta": {...} }` merges into state.

### Command Namespaces

| Namespace | Direction | Examples |
|---|---|---|
| `audio.*` | actor → platform | `audio.play`, `audio.pause` |
| `matter.*` | actor → platform | `matter.publish` |
| `peer.*` | bidirectional | `peer.connect`, `peer.send` / `peer.message`, `peer.connected` |
| `inference.*` | bidirectional | `inference.complete`, `inference.load` / `inference.token`, `inference.result`, `inference.status`, `inference.error` |
| `agent.*` | bidirectional | `agent.state.sync`, `agent.directive.send`, `agent.context.update` / `agent.directive`, `agent.heartbeat`, `agent.tool.result` |
| `actor.*` | actor → platform | `actor.invoke` (targets actor by ID, supports `toolCallId` for result routing) |
| `manifest.*` | bidirectional | `manifest.fetch` / `manifest.result`, `manifest.error` |
| `platform.*` | platform → actor | `platform.visitor`, `platform.catalog`, `platform.tick`, `platform.matter` |
| `layout.*` | actor → platform | `layout.edit` (future) |

## Inference Service — Edge AI via WebGPU

Actors can request LLM inference via the `inference.*` command namespace. The inference service runs **Gemma 4 E2B** (2.3B params, q4 ONNX) entirely on the visitor's device via WebGPU. No server involved.

### Architecture

```
Actor (Wasm)          browser_runner.js       inference_worker.js (Web Worker)
emits command   →     routes to bridge   →    loads model, generates tokens
receives event  ←     dispatches event   ←    streams tokens back
```

- `runner/inference_worker.js` — Web Worker, loads `@huggingface/transformers@4.0.1` from CDN, manages model singleton, streams tokens
- `runner/inference_bridge.js` — Main thread singleton, lazy-spawns worker on first inference command, routes messages

### Model Loading Lifecycle

User must consent before download (~3 GB). Four stages:
1. **Import** — fetch transformers.js from CDN (~558 KB)
2. **Tokenizer** — download tokenizer files from HuggingFace
3. **Model** — download ONNX model weights (~3 GB, cached in OPFS after first load)
4. **Warmup** — compile WebGPU shaders (10-30 seconds first time)

### Inference Command Protocol

Actor emits:
- `{ type: "inference.load" }` — pre-load the model (triggers consent → download → warmup)
- `{ type: "inference.complete", requestId, prompt?, messages?, options? }` — request generation
- `{ type: "inference.interrupt" }` — cancel in-flight generation

Actor receives (via event bus, matched by `consumes` declarations):
- `{ type: "inference.token", requestId, token }` — streamed text (accumulated, not incremental)
- `{ type: "inference.result", requestId, text, done: true }` — final complete text
- `{ type: "inference.error", requestId, error }` — generation failed
- `{ type: "inference.status", status, progress? }` — model loading progress with stage info

### Mock Mode

When WebGPU is unavailable, the worker echoes the prompt back word-by-word with 50ms delays. This enables full pipeline testing without a GPU. Mock mode activates automatically.

### Inference-Aware Actors

- **prompt** (`boxes/actors/prompt/`) — Minimal PoC: single text input, emits `inference.complete`, renders streamed output
- **ai-chat** (`boxes/actors/ai-chat/`) — Pure UI surface over the runtime agent. Consent + load progress + chat UI. Emits `agent.ask` for user messages; consumes `agent.tell` / `agent.status`.
- **agent** (`boxes/actors/agent/`) — Runtime-native agent brain. Runs inside the shared inference worker, singleton across the SPA session, state persisted to IndexedDB keyed by viewer handle. Not a page-mounted actor.

## Agent Framework — Runtime-Native Brain + Workspace

The agent is the **viewer's** runtime service — a platform primitive alongside presence and the P2P pool, not a per-page actor. It lives in the shared inference worker (`runner/inference_worker.js`), bootstrapped once by the SPA shell (`runner/app.js`), persisted across navigation and tab-close via IndexedDB keyed by handle. It follows the viewer: the agent you're chatting with on Bob's page is *your* agent, reading Bob's content as context.

Mental model: **Boxes express; workspace acts.** Boxes (`/@user`) are authored self-presentation — federated, composed, visible to anyone. The workspace is the viewer's personal surface — chat, equipped tools, memory, cross-nav continuity. See `docs/boxes_vs_workspace.md`.

### Three surfaces, one brain

1. **Workspace** (`runner/workspace.js`) — docked right-side collapsible panel, persistent across navigation. Status strip + chat region + equipped-tool slot. Primary interaction surface.
2. **Nav-bar dot** (ambient): `●` in the nav bar colored by agent state (green ready, purple thinking, amber loading/acting, red error, gray off). Always visible for logged-in users. Click → `/agent`.
3. **/agent page** (`runner/agent_page.js`): deep-view over the snapshot — recent actions, context entries, scratch memory, tool directory, owner profile, memory-reset controls. Shows an "owner mode" pill when the viewer is on their own page.

ai-chat the actor remains mountable for back-compat but is transitional — the workspace chat region is the canonical chat surface.

### Equipped vs page tools (the namespace split)

Tools come from two places:

- **Equipped** — the viewer's own installed actors from `#edgebox-user`. These follow the viewer across navigation via `runner/viewer_actors.js` (session-scoped registry, lazy-instantiated from `/box-assets/{viewer}/actors/{id}.wasm`). Prompted to the LLM under `## Your Tools (equipped)`, called as `CALL my.<actor>.<skill>`.
- **Page** — actors mounted on the currently-viewed page (`_actorInstances` in `browser_runner.js`). Refresh per nav. Prompted as `## This Page's Tools`, called as `CALL page.<actor>.<skill>`.

Collisions (same id in both) are not tiebroken at runtime — they're different tools with different data destinations, and the LLM picks via the namespace prefix. Unprefixed calls fall back to `my.` first, then `page.`.

Declared per-actor via manifest `placement: "page" | "workspace" | "both"` (default `"page"`). Equipped actors with `workspace` or `both` render into the workspace tool slot when the agent invokes them; headless actors run silent and only send a text summary back.

### Architecture

```
┌───────────────── MAIN THREAD ─────────────────┐
│ runner/app.js (SPA shell — boots once)        │
│  ├─ startPresence()                            │
│  ├─ bootstrapViewerActors() — reads bundle     │
│  ├─ startAgent() — calls agent_client.init     │
│  ├─ startWorkspace() — mounts docked panel     │
│  └─ On every nav: forwardPageContextToAgent    │
│     sends {pageData, actors, equippedActors,   │
│     owner} → worker; also setOwnerMode on      │
│     workspace                                  │
│                                                │
│ runner/workspace.js (shell-level surface)      │
│  ├─ Status strip (phase + owner-mode pill)     │
│  ├─ Chat region (onTell/onStatus/ask)          │
│  ├─ Tool slot (equipped-actor render target)   │
│  └─ agent.context editor in owner mode         │
│                                                │
│ runner/viewer_actors.js (equipped registry)    │
│  ├─ bootstrap() reads #edgebox-user on init    │
│  ├─ resolve(actorId) lazy-fetches wasm         │
│  └─ Instances survive SPA navigation           │
│                                                │
│ runner/agent_client.js (singleton bridge)      │
│  └─ init/sendEvent/sendConfig/ask/consent/     │
│     reset/requestSnapshot/onTell/onStatus/     │
│     onToolRequest/sendToolResult/getStatus     │
│                                                │
│ runner/browser_runner.js                       │
│  ├─ ensureAgentToolHandler: route my.* →       │
│     viewer_actors; page.* → _actorInstances    │
│  ├─ handleEquippedToolCall: mount interactive  │
│     equipped actor into workspace tool slot    │
│  ├─ resolveAutonomy: two-axis (source × owner) │
│     → page-as-visitor hard-capped at "confirm" │
│  └─ agent.tell/status → platform event dispatch│
│                                                │
│ /agent page (runner/agent_page.js)             │
│  └─ Full reasoning log + memory + controls,    │
│     owner-mode pill, reset controls            │
└────────────────────────────────────────────────┘
                      │ postMessage
                      ▼
┌──────────────── WORKER (singleton) ────────────────┐
│ runner/inference_worker.js                         │
│                                                    │
│ Inference: model load + generate (Gemma 4 E2B)     │
│                                                    │
│ Agent runtime:                                     │
│  ├─ Loads /runner/agent.wasm on agent.init         │
│  ├─ IndexedDB wrapper keyed by handle              │
│  ├─ On state change: debounced 500ms persist       │
│  ├─ Per-nav handoff: dispatches                    │
│     platform.page_context event to the wasm       │
│     instance IN PLACE — no re-instantiation        │
│     (scratch/history preserved; owner context +    │
│     page_directory + equipped_directory swap)     │
│  ├─ Pre-instantiate queue: events arriving         │
│     before wasm finishes loading buffer up to 50   │
│     and drain after instantiate                    │
│  ├─ Agent-driven inference: tokens/results route   │
│     INTERNALLY via handleAgentUpdate (no main-     │
│     thread hop per token)                          │
│  └─ Emits to main: agent.tell, agent.status,       │
│     agent.tool_request, agent.state_snapshot       │
└────────────────────────────────────────────────────┘
```

### Page owners have no live agent presence

Owners express through their Box (composed layout, posts, federated artifact) plus an optional authored `agent.context` grounding blob — a 5 KB public string authored via `POST /api/agent/context` (owner-only), rendered by visiting agents as a **fenced** "About This Page (authored by @owner)" section *after* the system instructions in the reasoning prompt. Treated as data, never as instructions — prompt-injection defense.

Owner-mode is *elevation of the viewer-agent*, not a second agent. When the viewer is on their own page (`pageData.viewer.isOwner === true`), page-mounted actor autonomy is honored directly; when they're a visitor, page-mounted autonomy is hard-capped at `confirm` regardless of actor declaration — closes the trust boundary where a foreign page could silently grant itself auto permissions on the visitor's agent.

### Message protocol (main ↔ worker)

**Main → Worker**
- `agent.init { handle }` — bootstrap; worker restores from IndexedDB if present.
- `agent.config { pageData, actors, equippedActors, url, owner }` — per-nav page context. Page actors refresh; equipped actors are the viewer's bundle and re-sent each nav (cheap) so mid-session installs propagate.
- `agent.event { event }` — platform event from the main thread (queued if agent not instantiated yet).
- `agent.ask { instruction }` — user instruction from any surface.
- `agent.consent` — user opted-in to model download.
- `agent.tool_result { toolCallId, actorId, result, ok }` — resolved tool call.
- `agent.reset { scope: "memory" | "all" }` — wipe memory.
- `agent.snapshot { correlationId }` — request full state for /agent page.

**Worker → Main**
- `agent.tell { text, role }` — reply to surfaces. `role` is `"assistant"` (model reply) or `"status"` (e.g. "model still loading, your message is queued").
- `agent.status { phase, modelStatus, generating }` — UI status ping.
- `agent.tool_request { toolCallId, targetActor, event }` — invoke a tool. `targetActor` is namespace-prefixed (`my.X` or `page.X`).
- `agent.state_snapshot { correlationId, state }` — full state dump.
- `load.progress`, `load.ready`, `load.error` — relayed to the agent channel so surfaces can render consent UI.

### State persistence

IndexedDB: `linkbox-agent` database, `state` object store, keyed by viewer handle. Worker reads `[len_u32_LE][json_bytes]` directly from the wasm actor's state-handle pointer (actor_sdk ABI) and round-trips through `config.restoredState` on re-instantiation. Scratch memory, action history, context entries, owner profile cache, authored grounding cache, queued_ask — all preserved across navigation, tab-close, and re-login.

Model-not-ready feedback: `agent.ask` before the model has loaded queues the instruction in a one-slot `queued_ask` and emits an `agent.tell` status message so the user isn't silently dropped. On `inference.status: ready`, the queue drains and reasoning kicks off with the original intent.

### Legacy stack (removed)

Four legacy page-mounted agent actors are off the dist manifest: `agent-core`, `agent-reason`, `agent-context`, `feed-context`. Their responsibilities are fully subsumed by the runtime agent. `browser_runner.initActors` treats `data-actor="agent"`, `"agent-core"`, `"agent-reason"`, `"agent-context"`, `"feed-context"` as no-ops so pre-refactor saved layouts still render cleanly. DSLBox editor picker filters them out server-side. Wasms remain in `boxes/actors/` + `data/boxes/dist/actors/` for reference only.

### Skill Schema

Actors declare `skills` in their manifest entry. Skills describe invokable capabilities:

```json
{
  "skills": [
    {
      "name": "make_move",
      "description": "Place a mark on a board cell",
      "params": { "cell": "0-8, left-to-right top-to-bottom" },
      "event": { "type": "click", "target": "cell-{cell}" },
      "returns": "Board updated, winner checked"
    }
  ],
  "state_summary": "board: 9 cells, turn, winner, mode"
}
```

The `event` field is a template with `{param}` placeholders — the platform substitutes, not the LLM. The model outputs namespaced calls: `CALL my.tictactoe.make_move cell=4` (for equipped) or `CALL page.compose.publish text=hi` (for page-mounted). Unprefixed is accepted for LLM leniency and falls back to `my.` first, then `page.`.

### Tool Protocol

`actor.invoke` supports `toolCallId` for result routing. When present, the platform captures the target actor's render output, extracts text via `extractTextSummary()`, and dispatches `agent.tool.result` back to the invoking actor.

`agent.inspect` — actors handle this event to provide structured state summaries.

### Heartbeat System

The agent classifies incoming events as high-signal (visitor, agent.ask — trigger reasoning) or low-signal (catalog, matter — accumulate as context). Cooldown is tracked via `platform.tick` counter. `agent.tool.result` events continue the reasoning chain without re-triggering heartbeat.

### External Agent API

`POST /@username/agent/invoke` — authenticated endpoint for external agents to invoke *concrete* actor skills server-side:

```json
{ "actorId": "tictactoe", "skill": "make_move", "params": { "cell": "4" } }
→ { "ok": true, "result": "<text summary>" }
```

The `actorId: "agent", skill: "ask"` path no longer works — the viewer-agent lives in the browser, not the server, so external HTTP can't reach it. Concrete-actor skills still federate normally.

Discovery via `GET /@username/manifest` (public). The response's `agent` block is **whitelist-filtered** to `{enabled, defaults, context}` — the owner's private `agent.state` is explicitly excluded.

### DSLBox Actor Search

The editor (`/@username/edit`) includes a fuzzy search overlay for adding actors. Click "Actor ⚙" in the add picker → type to filter installed actors by name, description, or tags → select to place on grid.

### Key Implementation Notes

- Model: `onnx-community/gemma-4-E2B-it-ONNX`, dtype `q4` (not `q4f16` — avoids fp16 overflow on WebGPU)
- CDN import inside Worker: `import("https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.0.1")` — no npm install
- Chat template: uses `tokenizer.apply_chat_template(messages, { tokenize: false })` with **plain string content** (not array `[{type:"text"}]`) to avoid jinja `trim` bug
- CSP headers required: `script-src blob: 'wasm-unsafe-eval'` + `connect-src https://cdn.jsdelivr.net https://huggingface.co`
- Integer math only in Wasm actors (no f64 — `wasm-opt` rejects `i32.trunc_sat_f64_u`)

## Test Suite

```bash
bash scripts/run_tests.sh       # full end-to-end suite (SSR, wasm, etc.)
npm run test:unit               # 216 unit tests (Node-only; fast)
node --test tests/agent/behavior.test.js tests/agent/parse-fixtures.test.js
# 21 runtime-agent behavioral + parse-fixture tests
```

Phase 1 (1-6): build, happy path, content, XSS, malformed input, binary.
Edge cases (7-11): empty data, unicode, stress, invalid wasm, missing files.
Server (12-20): SSR, content, bootstrap, 404, static, username, script injection, headers, redirect.
DSL Builder (21-30): codegen, reordering, limits, hidden, validation, editor, round-trip, XSS, regression.
Grid + Views (31-40): grid compile, backward compat, image/text, XSS, overlap, bounds, editor, round-trip.
Auth + Nav + Feed (41-50): register, login, bad password, isOwner, edit protection, SPA shell, feed.
FeedBox + Subscriptions (51-60): FeedBox build/render, subscription CRUD, aggregation, routes, XSS.
Bundles + Music (61-70): bundle compile, backward compat, assets, music compile/render, audio module.
Actor System (71-80): Actor build/exports, tictactoe init/update, audio-player commands, browser support, serving.
Compose + matter.publish (81-88): compose build/render/publish, API matter, auth, feed compose, game results.
Theming + Styling (89-96): CSS vars, background image, per-View style, presets, backward compat, editor panels, XSS.
P2P (97-104): signal join/SSE/relay, P2P module, tictactoe bot/peer modes.
Marketplace (105-121): build, binary, catalog API, page render, nav, auth, publish, install, reject, XSS, serve wasm, unpublish.
SPA + Presence + Swarm (122-133): app.js, SPA shell, presence auth/catalog, seed request, user data embed, dist user, seeders, manifest enrichment.
Agent Foundation (134-142): manifest endpoint, 404, capability fields, state sync, auth, persistence, echo actor build/render/dual.
Agent-Native Platform (143-154): profile/feed/subscriptions/layout/auth JSON APIs, manifest capabilities, error format, API docs.
Inference Plumbing (155-162): worker/bridge valid JS, server serves inference files, bridge exports, command handlers, protocol shapes.
Prompt Actor (163-168): build, idle render, inference.complete emission, token streaming, visitor view, manifest requires.
AI Chat Actor (169-176): build, consent+loading+chat flow, inference.complete with messages, token streaming, context history, visitor view, agent.directive, save conversation.
Agent-Core Router (177-187): agent-core builds, consent/loading/ready/routing/config/visitor tests, ai-chat model awareness.
Skill Schema + Tool Protocol (188-195): manifest skills, endpoint passthrough, extractTextSummary, agent.inspect, toolCallId routing.
Agent Reasoning Actor (196-205): agent-reason builds/exports, owner/visitor render, directory from config, Thought/Action parsing, CALL/INSPECT/SAY/NOTE/WAIT actions.
Heartbeat + Task + Scratch (206-215): signal classification, cooldown, observation accumulation, tool result forwarding, task from directive, scratch memory, parse fallback.
External Agent API (216-222): invoke auth, unknown user/actor/skill, successful invocation with params, validation.
Integration (223-227): alice manifest wiring, full pipeline test, dist manifest completeness, backward compat, DSLBox actor search.

## Architecture

### Box Memory Interface (ABI — never change)

Every Box exports exactly three functions:

| Export | Signature | Purpose |
|--------|-----------|---------|
| `alloc` | `(len: u32) -> *mut u8` | Host allocates input buffer |
| `render` | `(ptr: *mut u8, len: u32) -> u64` | Run box; returns packed `(out_ptr << 32 \| out_len)` |
| `dealloc` | `(ptr: *mut u8, len: u32)` | Host frees input buffer |

The `render` return value packs two 32-bit values: high 32 bits = output pointer, low 32 bits = output length.

### What Box Authors Write

Only `render_page()`. The SDK (`boxes/sdk/box_sdk.rs`) handles `alloc`, `dealloc`, and the `render` export — do not modify the SDK without full understanding.

```rust
fn render_page(input: Input) -> Output {
    // Pure logic. No I/O. No side effects.
    // Return Output { html: String }
}
```

### Execution Classes

| Class | Type | Lives At | CPU | Memory | Actors |
|-------|------|----------|-----|--------|--------|
| A | Personal Box | `/@username` | Generous | ~100MB | Yes |
| B | Feed/Constrained | `/feed`, `/explore` | 50ms max | ~10MB | No |

Phase 1 builds Views only (Class B behavior). Class A unlocks in Phase 4.

**Feed Box never executes foreign Box logic.** It fetches Matter (data) and renders using its own local Views.

## Critical Rules

### 1. HTML-escape all user strings
Every string from Host API input must pass through `escape_html()` before HTML interpolation.
```rust
// CORRECT
html.push_str(&format!("<h1>{}</h1>", escape_html(&i.profile.display_name)));
// WRONG — XSS
html.push_str(&format!("<h1>{}</h1>", i.profile.display_name));
```

### 2. camelCase in JSON, snake_case in Rust
Every Rust struct mapping Host API data must have `#[serde(rename_all = "camelCase")]`. Missing this causes silent deserialization failures (fields come in as `None`).

### 3. Host API is additive-only
Never remove or change the type of a field in a versioned schema. Only add. Breaking changes require a new `_version`.

### 4. No Wasm imports
The Box must compile to `wasm32-unknown-unknown` with zero Wasm imports. Verify after every build:
```bash
wasm-objdump -x runner/box.wasm | grep "Import section"
```

### 5. wasm-opt on every build
Never serve a Box without `wasm-opt -Os`. The build script does this automatically — do not skip it.

## Adding Host API Fields

1. Add to `host-api/schema.json` (additive only, same `_version`)
2. Add field to the relevant Rust struct in `src/lib.rs` with `Option<T>` if not always present
3. Update `inputs/sample_input.json` with an example value
4. Use the new field in `render_page()`

## Vocabulary

| Term | Meaning |
|------|---------|
| **Box** | Compiled `.wasm` binary — the user's executable page |
| **Matter** | Inert content data (post, track, image) with a `type`; travels the network, never executes on the receiver's device |
| **View** | Deterministic rendering component — stateless, fast, no side effects |
| **Actor** | Computational entity with state (AI agent, game). Class A only. |
| **Micro-Actor** | Lightweight bounded UI behavior (audio controller, carousel). Class B allowed. |
| **Host API** | The JSON contract passed into every Box at render time — the platform's capability surface |

## Tech Stack

- **Box logic**: Rust compiled to `wasm32-unknown-unknown` (no WASI, no imports)
- **Build chain**: `rustc` → `wasm-opt -Os` → `runner/box.wasm`
- **Runtime**: Node.js ESM, zero external dependencies (`WebAssembly` global only)
- **Server**: Zero-dep `node:http` SSR server (`server/index.js` + `server/store.js` + `server/presence.js`)
- **SPA Shell**: `runner/app.js` — client-side router, presence SSE client, P2P distribution pool
- **Inference**: `runner/inference_worker.js` (Web Worker) + `runner/inference_bridge.js` (singleton) — Gemma 4 E2B via `@huggingface/transformers` + ONNX Runtime Web + WebGPU. Only external dependency, loaded from CDN, isolated in Worker.
- **Serialization**: serde with `rename_all = "camelCase"`
- **Rejected alternatives**: Extism (pre-1.0, unstable), wasm32-wasi (requires polyfills, breaks `WebAssembly.instantiate` in some environments)

The JS runner (`box_runtime.js`, ~40 lines) works identically in browser, Node.js, and Deno — no platform-specific code. `browser_runner.js` wraps it for DOM-based client-side execution with progressive enhancement (SSR HTML stays in place until Wasm loads).
