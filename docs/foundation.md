# Foundation — linkBox Platform

The mental model, architectural decisions, and design philosophy behind linkBox. Read this before designing features or making architectural choices. The decisions here were made deliberately; understand the reasoning before changing anything.

---

## What This Is

### The Surface

linkBox starts as "programmable profile pages" — think Linktree or Carrd, but with real logic instead of rigid templates. Users get a public URL, a page that reflects their content, and the ability to customize how that content is presented.

### The Reality

linkBox is a **user-generated software execution platform** embedded inside a social graph. Users ship *logic*, not content. The platform executes that logic safely on the visitor's device. The output happens to be HTML today. In the future it can be anything a browser can render.

The closest analogies:
- **Cloudflare Workers** — serverless functions, but user-facing
- **Roblox** — user-created environments inside a controlled platform
- **Early Shopify themes** — full templating logic, not just CSS skins

None of those have the sandboxing model that makes this architecturally sound at scale. That's the differentiator.

---

## The Enabling Technology

### Why This Is Possible Now (April 2026)

Old MySpace failed on three axes:
1. **Security** — raw JS injection; users could steal cookies, destroy other pages
2. **Performance** — 47 scripts per page; one user breaks the whole site
3. **Reliability** — one broken `<script>` tag, blank page for every visitor

Every customizable profile platform since has "solved" these by removing customization — themes instead of logic, rigid drag-and-drop instead of code.

**WebAssembly closes the gap.** Wasm's linear memory isolation means a user's Box:
- Cannot read another user's memory
- Cannot touch the DOM outside its container
- Cannot hit the network
- Cannot steal cookies
- Cannot break other users' pages

This isn't policy enforcement — it's the hardware-level memory model. The sandbox is structural, not bolted-on.

Additionally, `wasm32-unknown-unknown` now produces truly import-free binaries that run natively in every browser (97%+ global support) without polyfills, and `wasm-opt` brings binaries into cache-friendly size ranges (<1MB typical). The ecosystem is mature enough to build on.

---

## Canonical Vocabulary

Lock these terms in. Use them consistently in code, comments, and documentation.

### Matter
Raw content with a type and payload. Inert — it carries data, it doesn't execute.
```json
{ "type": "music", "title": "Track Name", "url": "...", "duration": 213 }
{ "type": "post", "title": "Hello", "content": "...", "createdAt": "2026-04-01" }
{ "type": "link", "label": "My Site", "url": "https://..." }
```
Matter travels over the network. It never executes on the receiver's device unless the receiver's own Views render it.

### View
A deterministic rendering component. Receives Matter or structured data, produces HTML. Fast, stateless, no side effects. Every Box in Phase 1 consists entirely of Views.

### Actor
A computational entity with state and behavior. Examples: AI inference agent, game loop, music recommendation engine, long-running background processor. Actors are only allowed in Class A (Personal) Boxes.

### Micro-Actor
A lightweight, strictly bounded behavior. Examples: audio playback controller, image carousel state, expand/collapse toggle. UI behavior, not computation. Allowed in Class B (Feed) Boxes with strict resource limits.

### Box
A compiled `.wasm` binary. The user's executable page. A Box can contain Views, Micro-Actors, and (in Class A) Actors. The Box is the unit of storage, distribution, versioning, and execution.

### Host API
The JSON contract passed into every Box at render time. This is the platform's capability surface — the only data and abilities a Box has access to. The Host API IS the product. Designing it well = a powerful, safe platform. Designing it poorly = either useless or dangerous.

---

## Box Types and Execution Classes

Not all Boxes are equal. Two types have emerged:

### Personal Box (Class A — Full Runtime)
```
Personal Box
 ├── Actors (AI Agent, Game, Music Engine)
 └── Views (Layout, Feed, UI)
```
- User-owned and user-controlled
- Can include heavy Actors
- Long-lived, interactive, stateful
- Generous resource limits (within platform safety caps)
- Lives at `/@username` — the user's own space

### Feed Box (Class B — Constrained Runtime)
```
Feed Box
 ├── Views (Feed, PostRenderer, MusicRenderer, MediaRenderer)
 └── Micro-Actors (AudioController, UI helpers — optional, strictly bounded)
```
- Platform-controlled rendering surface
- Renders many users' Matter using **local** Views
- Must be fast, safe, predictable, deterministic
- Strict CPU + memory limits, no long-running processes
- Lives at `/feed`, `/explore`, shared timelines

### The Critical Rule
**Feed Box never executes foreign Box logic.**

The feed does NOT load and run 100 user Boxes. It:
1. Fetches 100 pieces of **Matter** (data payloads)
2. Renders them using **local Feed Views** (platform-provided)

```
Matter:    { "type": "music", "title": "...", "url": "..." }
              ↓
Feed View: platform's MusicRenderer → produces HTML
              ↓ (optional)
Micro-Actor: AudioController manages playback state
```

This is what enables "your music player plays their track" — the Matter (data) travels, the logic stays local. The alternative — running each user's Personal Box inside the feed — would be a performance disaster. One user's heavy AI Actor would lock up every visitor's browser.

### Execution Class Enforcement
| Class | Type | CPU | Memory | Long-running | Actors |
|-------|------|-----|--------|-------------|--------|
| A | Personal Box | Generous | ~100MB | Yes | Yes |
| B | Feed/Constrained | Strict (50ms max) | ~10MB | No | No |

In Phase 1, all Boxes behave as Class B (Views only). Class A unlocks in Phase 4.

---

## Technical Architecture

### Why Native WebAssembly (No Extism, No WASI)

**Evaluated and rejected:**
- **Extism** (`@extism/extism`) — pre-1.0, breaking changes between RC versions. Abstracts memory management well, but adds a dependency on an unstable external project for the platform's most critical layer.
- **wasm32-wasi / stdin-stdout** — WASI requires a WASI runtime. Browsers don't have one natively; you'd need a polyfill. Also blocks `WebAssembly.instantiate()` with raw bytes (Cloudflare Workers blocks this entirely).

**Chosen approach:** Native WebAssembly API (`WebAssembly.instantiate` / `WebAssembly.instantiateStreaming`) with a raw memory interface.

**Why this is correct for this platform specifically:**
1. The platform generates the Rust code (DSL → Rust → Wasm). Since you control both sides of the interface, you don't need a third-party PDK to make authoring ergonomic.
2. The `alloc/render/dealloc` boilerplate is ~60 lines of Rust, written once, tested once, templated into every Box. The pointer handling risk is isolated to the SDK — not every Box.
3. The `WebAssembly` global is a W3C standard, stable for years. It will not have breaking changes.
4. Zero runtime payload to the visitor's browser. No SDK to download and parse.
5. The same JS runner (`box_runtime.js`) works identically in browser, Node.js, Deno, and any other JS environment. One implementation, everywhere.

### The Box Memory Interface

Every Box exports:
```
alloc(len: u32) -> *mut u8        // host allocates input buffer
render(ptr: *mut u8, len: u32) -> u64  // run box; returns packed (out_ptr << 32 | out_len)
dealloc(ptr: *mut u8, len: u32)   // host frees input buffer
```

The `render` return value packs two 32-bit values into one 64-bit integer:
- High 32 bits: pointer to output JSON in Wasm linear memory
- Low 32 bits: length of output JSON

The JS runner unpacks this:
```javascript
const outPtr = Number(BigInt(result) >> 32n);
const outLen = Number(BigInt(result) & 0xFFFFFFFFn);
```

This interface is permanent. It is the ABI that all Boxes compile against. Do not change it without a major version increment and migration plan.

### Wasm Target: wasm32-unknown-unknown

- No WASI, no OS imports, no syscall surface
- The binary has zero Wasm imports (verify with `wasm-objdump -x box.wasm | grep Import`)
- Runs natively in every browser, Node.js, Deno, any JS environment
- Compatible with Wasmtime for server-side SSR
- **Not** compatible with Boxer (which outputs wasm32-wasi) — this is intentional for Phase 1

### HTML Safety: Mandatory Escaping

User-provided strings are untrusted data. Every string from the Host API input that gets interpolated into HTML must pass through `escape_html()`. This is enforced at the SDK level. It escapes `&`, `<`, `>`, `"`, `'`.

Link URLs are a special case: they go into `href` attributes, not text content. They should be validated for protocol (`javascript:` must be rejected), but not HTML-escaped in the same way.

### serde camelCase Bridge

The Host API schema uses camelCase (JavaScript convention). Rust uses snake_case. Every Rust struct that maps to Host API data must have:
```rust
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MyStruct { ... }
```
Without this, deserialization silently fails — fields come in as `None` or default values. This is the single most common source of "my Box renders empty content" bugs.

---

## Host API Design Philosophy

The Host API is the platform's capability surface. Every field in the input JSON is a power granted to the user's Box. Grant conservatively; expand deliberately.

**v1 input:**
```json
{
  "_version": "1",
  "profile": { "username", "displayName", "bio", "avatarUrl" },
  "posts": [{ "title", "content", "createdAt" }],
  "links": [{ "label", "url" }],
  "viewer": { "isOwner" }
}
```

**Versioning rules (permanent, non-negotiable):**
1. Never remove a field from a version
2. Never change the type of a field in a version
3. Adding fields to an existing version is allowed if they're optional
4. Breaking changes require a new version number and migration path
5. The `_version` field is how the server knows which data shape to send; the Box declares which version it was compiled against

**Future API surface (documented, not built):**
- `v2`: `getFollowers()`, `renderMarkdown(text)`, asset URLs
- `v3`: `getFriendPosts(username)` (social graph gated), viewer auth context
- `v4`: `getRecommendations()`, marketplace module data, rich media assets

---

## The DSL (Phase 3 Foundation)

The visual builder (Layer 1) outputs a JSON layout spec. The platform's agent/compiler transforms it into `lib.rs`. Every node in the layout has a `class` field:

```json
{
  "boxType": "personal",
  "layout": [
    { "type": "header", "class": "view" },
    { "type": "bio", "class": "view" },
    { "type": "posts", "limit": 5, "class": "view" },
    { "type": "audioPlayer", "class": "micro-actor" }
  ]
}
```

- `class` defaults to `"view"` if omitted
- Valid values: `"view"` | `"micro-actor"` | `"actor"`
- `"actor"` is parseable but not buildable until Phase 4 (Class A unlock)
- `boxType`: `"personal"` | `"feed"` — determines execution class at runtime
- Feed Boxes reject nodes with `class: "actor"` at compile time

The DSL is the bridge between Layer 1 users (no code) and the Wasm execution model. The agent generates correct, safe Rust from it. Users never see Rust.

---

## Phase Roadmap

| Phase | Name | Key Deliverable |
|-------|------|----------------|
| 1 | MVP | Local pipeline: Box compiles, runs, returns HTML |
| 2 | Hosted Pages | Public URLs, user accounts, dynamic data, SSR |
| 3 | DSL Builder | Visual builder → compiled Box; Layer 1 adoption |
| 4 | Social Graph | Friend access, viewer context, execution class enforcement |
| 5 | Marketplace | Drop-in Wasm modules, Component Model, multi-language authoring |

### Phase 1 Success Criteria
- `bash scripts/build_box.sh` exits 0
- `node runner/run_box.js runner/box.wasm inputs/sample_input.json` produces valid HTML
- HTML contains `<h1>` with display name, all posts rendered, all links rendered
- Malformed input produces exit code 1 with clear error message
- XSS test: `<script>` in bio becomes `&lt;script&gt;` in output
- Binary has no Wasm imports

---

## What This Becomes

If the platform is built correctly through Phase 5, each user profile becomes a programmable entity inside a social graph. A Box can:
- Re-rank its own content feed dynamically
- Change layout based on who is viewing
- Compose marketplace modules (music players, guestbooks, games)
- Run AI inference on-device to generate personalized responses

"Profiles that behave, not just display."

The platform at that point is not a social network. It is a platform for user-authored software *inside* a social graph. The technical foundation being built in Phase 1 — the memory interface, the Host API versioning discipline, the Matter/View/Actor mental model, the execution class separation — is precisely the foundation that doesn't break when you get there.
