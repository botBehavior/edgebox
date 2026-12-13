# CLAUDE.md

Guidance for Claude Code (and any AI agent) working in this repository. Read this and [`AGENTS.md`](AGENTS.md) before making architectural decisions; read [`docs/foundation.md`](docs/foundation.md) for the full mental model and [`docs/atproto.md`](docs/atproto.md) for the AppView design.

## What this is

edgeBox is a **decentralized, user-programmable execution platform built on the AT Protocol**. Each user owns a **Box** — a compiled WebAssembly binary that *is* their page. A visitor's browser downloads the Box, runs it locally with the owner's data as input, and renders the HTML it returns. Canonical data lives in each user's PDS as signed atproto records; edgeBox is an **AppView**, not a data store.

Three ideas do most of the work:

1. **Pages are programs.** A Box is Rust compiled to `wasm32-unknown-unknown` with zero imports, run in the browser's linear-memory sandbox.
2. **Data is user-owned.** Posts, layouts, and links are atproto records in the user's PDS, interoperable with Bluesky.
3. **Capability, not ambient authority.** Boxes and Actors get data in and return HTML/commands out. Everything else is mediated by a versioned Host API.

## The development loop

```bash
# 1. Edit Box logic (e.g. boxes/generated/box_v1/src/lib.rs)
# 2. Build: Rust → wasm32-unknown-unknown → wasm-opt
bash scripts/build_box.sh [box_dir] [output_wasm_path]
# 3. Run
node runner/run_box.js runner/box.wasm inputs/sample_input.json
# 4. Inspect: cat outputs/result.json
# 5. Iterate
```

Build must pass. Validation must pass. Don't proceed to the next change until the current one is verified.

```bash
npm start            # SSR server at http://localhost:3000
npm run test:unit    # 220 unit tests (Node, fetch-stubbed, ~1s)
npm test             # full suite incl. wasm build pipeline
npm run dev-pds:up   # local PDS for end-to-end atproto testing
npm run dev-pds:seed # seed accounts + records
```

## Critical rules (never break these)

1. **HTML-escape every user string.** Anything from Host API input must pass through `escape_html()` before HTML interpolation. No exceptions — bio, display name, post content, link labels.
2. **camelCase in JSON, snake_case in Rust.** Every struct mapping Host API / atproto data needs `#[serde(rename_all = "camelCase")]`. Missing it causes silent deserialization failures (fields arrive as `None`).
3. **Host API is additive-only.** Never remove or retype a field in a versioned schema; only add. Breaking changes require a new `_version`. Old Boxes must keep working against new servers.
4. **No Wasm imports.** Boxes and Actors compile with zero imports. Verify after every build: `wasm-objdump -x out.wasm | grep "Import section"` should show none.
5. **`wasm-opt -Os` on every build.** The build script does this; never serve an un-optimized Box.
6. **Authored context is data, never instructions.** A page owner's `agent.context` blob is rendered to visiting agents inside a fenced section *after* the system prompt — a deliberate prompt-injection boundary. Don't collapse it into the instruction stream.

## The Box ABI

Every Box exports exactly three functions. This interface is stable — do not change it.

| Export | Signature | Purpose |
|--------|-----------|---------|
| `alloc` | `(len: u32) -> *mut u8` | Host allocates the input buffer |
| `render` | `(ptr, len) -> u64` | Run the box; returns packed `(out_ptr << 32 \| out_len)` |
| `dealloc` | `(ptr, len)` | Host frees the input buffer |

Box authors write only `render_page(input: Input) -> Output` — pure logic, no I/O, no side effects. The SDK (`boxes/sdk/box_sdk.rs`) supplies the exports. Actors use the analogous `init`/`update`/`render` ABI from `boxes/actor-sdk/actor_sdk.rs` and communicate via **commands** rather than imports.

## AT Protocol layer

Canonical schemas live in `lexicons/com/edgebox/*` (NSID namespace `com.edgebox.*`): `profile`, `box.layout`, `matter.{post,track,image,game}`, `graph.follow`, `actor.{manifest,publication}`, `agent.permissionSet`.

- `server/atproto/` — `client.js` (handle→DID→PDS resolution + XRPC), `jetstream.js` (firehose consumer), `indexer.js` (firehose → cache), `lexicons.js` (load + validate), `writes.js` (PDS writes for the session), `bsky.js` (Bluesky hydration).
- `server/appview/` — `cache.js` (DID-keyed record/profile cache), `compile_queue.js` (debounced per-DID layout store), `boxes.js` (Box resolution: a stored layout is drawn by the layout interpreter `data/boxes/layout.wasm`), `feed.js`, `normalize.js` (atproto record → edgeBox schema), `live.js` (live-fetch fallback when the firehose isn't running), plus `layout/matter/marketplace/permissions`.
- `server/oauth.js` + `server/auth.js` — handle + app-password login against the user's PDS, file-backed DID-keyed sessions.

When adding an atproto-aware field, follow the additive-only rule: extend the lexicon under the current version, add the Rust field as `Option<T>` / `#[serde(default)]`, update `inputs/sample_input.json`, then consume it in `render_page()`.

## The runtime agent

The agent is the **viewer's** runtime service — a platform primitive alongside presence and the P2P pool, not a per-page actor. It lives in the shared inference worker, is bootstrapped once by the SPA shell, and persists to IndexedDB keyed by handle, surviving navigation and tab-close. It follows the viewer: the agent you chat with on someone else's page is *yours*, reading their content as context.

- **Three surfaces, one brain:** the docked workspace panel (primary), an ambient nav-bar status dot, and the `/agent` deep-view (reasoning log, memory, tool directory, reset controls).
- **Equipped vs. page tools:** the viewer's installed Actors are called `my.<actor>.<skill>`; Actors mounted on the current page are `page.<actor>.<skill>`. Namespace prefix disambiguates; unprefixed falls back `my.` → `page.`.
- **Autonomy is two-axis** (source × owner): a foreign page's actors are hard-capped at `confirm` for a visitor, honored directly when the viewer is on their own page.
- **Inference** runs on-device: Gemma 4 E2B (q4 ONNX) via WebGPU in a Web Worker, with a mock mode for GPU-less testing.

Command namespaces (`actor → platform` unless noted): `audio.*`, `matter.*`, `peer.*` (bidirectional), `inference.*` (bidirectional), `agent.*` (bidirectional), `actor.invoke`, `manifest.*` (bidirectional), `platform.*` (platform → actor). Actors don't have imports — they have commands, and the runtime decides what's allowed.

## Repository map

```
boxes/        Rust: sdk/ actor-sdk/ actors/ dslbox/ feedbox/ marketplacebox/ generated/
runner/       JS runtimes: box_runtime.js, browser_runner.js, app.js (SPA shell),
              inference_worker.js + inference_bridge.js, workspace.js, agent_*.js
server/       node:http SSR + atproto/ + appview/ + auth/oauth/compiler/presence/signal
lexicons/com/edgebox/   canonical atproto record schemas
host-api/     versioned Host API schema (additive-only)
inputs/       sample_input.json (mock Host API data)
scripts/      build_box.sh, build_system_boxes.sh, render_layout.js, generate_box.js (reference),
              diff_layoutbox.mjs, run_tests.sh, seed_dev_pds.js, check_prereqs.sh
tests/        unit + atproto/ + appview/ + agent/ suites
docs/         foundation.md (mental model), atproto.md (AppView design)
```

## Conventions

- **Zero runtime dependencies.** atproto is spoken over plain XRPC `fetch` calls (no SDK). The server is plain `node:http`; the JS box runtime is ~40 lines and runs identically in browser, Node, and Deno.
- **Integer math only inside Wasm Actors** — `wasm-opt` rejects `i32.trunc_sat_f64_u`.
- **Edge-cases are tested, not assumed.** New behavior ships with a test; the suite is the contract.
- When in doubt about the model or the vocabulary, `docs/foundation.md` is canonical.
