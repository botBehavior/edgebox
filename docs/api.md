# edgeBox API Reference

All JSON APIs return `{ ok: true, ... }` on success and `{ ok: false, error: "message" }` on failure.

Authentication is cookie-based. Use `/api/auth/login` to get a `session` cookie, then pass it with all authenticated requests.

---

## Authentication

### `POST /api/auth/login`

```bash
curl -c cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"username":"alice","password":"password"}' \
  http://localhost:3000/api/auth/login
```

**Request:** `{ "username": string, "password": string }`
**Response:** `{ "ok": true, "username": "alice" }` + `Set-Cookie: session=...`
**Errors:** 401 (invalid credentials), 400 (missing fields)

### `POST /api/auth/register`

```bash
curl -c cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"username":"newuser","password":"pass"}' \
  http://localhost:3000/api/auth/register
```

**Request:** `{ "username": string, "password": string }`
**Response:** `{ "ok": true, "username": "newuser" }` + `Set-Cookie: session=...`
**Errors:** 400 (invalid username), 409 (username taken)
**Username rules:** `^[a-z0-9_]{1,32}$`

### `POST /auth/logout`

Form POST. Destroys session. Redirects to `/login`.

---

## Profiles

### `GET /api/profile/{username}`

```bash
curl http://localhost:3000/api/profile/alice
```

**Response:**
```json
{
  "username": "alice",
  "displayName": "Alice Johnson",
  "bio": "...",
  "avatarUrl": "...",
  "posts": [{ "title": "...", "content": "...", "createdAt": "..." }],
  "links": [{ "label": "...", "url": "..." }]
}
```
**Errors:** 404 (user not found)

### `GET /@{username}/manifest`

Public discovery endpoint. Returns actor capabilities.

```bash
curl http://localhost:3000/@alice/manifest
```

**Response:**
```json
{
  "username": "alice",
  "agent": { "enabled": false, "state": {} },
  "capabilities": {
    "matterTypes": ["text", "game-result"],
    "emits": ["peer.connect", "matter.publish"],
    "consumes": ["peer.message"],
    "p2pProtocols": ["peer.message"],
    "apiVersion": "1"
  },
  "actors": [
    {
      "id": "tictactoe",
      "name": "Tic-Tac-Toe",
      "description": "...",
      "class": "actor",
      "tags": ["game"],
      "size": 95632,
      "author": "dist",
      "visibility": "public",
      "emits": ["peer.connect", "peer.send", "matter.publish"],
      "consumes": ["peer.message", "peer.connected"],
      "renderMode": "standard",
      "requires": {}
    }
  ]
}
```
**Note:** Private actors are filtered out.

---

## Social

### `GET /api/feed`

```bash
curl -b cookies.txt http://localhost:3000/api/feed
```

**Response:** `{ "posts": [{ "title", "content", "createdAt", "username", "displayName" }] }`
**Auth:** Optional. Authenticated users get personalized feed; unauthenticated get public feed.

### `POST /api/matter`

Publish content to the feed. Used by actors via the `matter.publish` command.

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"title":"Hello","content":"World","type":"text"}' \
  http://localhost:3000/api/matter
```

**Request:** `{ "title": string, "content": string, "type"?: string, "metadata"?: object }`
**Response:** `{ "ok": true }`
**Limits:** title max 200 chars, content max 5000 chars
**Auth:** Required

### `GET /api/subscriptions`

```bash
curl -b cookies.txt http://localhost:3000/api/subscriptions
```

**Response:** `{ "subscriptions": ["alice", "bob"] }`
**Auth:** Required

### `POST /api/subscribe`

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"target":"bob"}' http://localhost:3000/api/subscribe
```

**Request:** `{ "target": string }`
**Response:** `{ "ok": true, "subscriptions": ["alice", "bob"] }`
**Auth:** Required

### `POST /api/unsubscribe`

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"target":"bob"}' http://localhost:3000/api/unsubscribe
```

**Request:** `{ "target": string }`
**Response:** `{ "ok": true, "subscriptions": ["alice"] }`
**Auth:** Required

---

## Box Management

### `GET /api/layout/{username}`

```bash
curl -b cookies.txt http://localhost:3000/api/layout/alice
```

**Response:**
```json
{
  "boxType": "personal",
  "grid": { "columns": 12, "gap": "1rem" },
  "theme": { "preset": "dark" },
  "layout": [
    { "type": "text", "col": 1, "colSpan": 12, "row": 1, "rowSpan": 1, "content": "Welcome" }
  ]
}
```
**Auth:** Required (owner only)
**Errors:** 403 (not owner), 404 (user not found)

### `POST /api/layout/{username}`

Validate and save a layout spec. The page is then drawn by the layout interpreter Box; nothing is compiled.

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"boxType":"personal","grid":{"columns":12},"layout":[...]}' \
  http://localhost:3000/api/layout/alice
```

**Request:** Layout spec JSON (boxType, grid, theme, layout array)
**Response:** `{ "ok": true }`
**Auth:** Required (owner only)
**Errors:** 400 (invalid layout), 403 (not owner)

---

## Marketplace

### `GET /api/marketplace/catalog`

Static marketplace catalog.

```bash
curl http://localhost:3000/api/marketplace/catalog
```

**Response:** `{ "items": [{ "id", "name", "description", "author", "size", "tags", "installs" }] }`

### `GET /api/presence/catalog`

Live catalog from online users (presence-based).

```bash
curl http://localhost:3000/api/presence/catalog
```

**Response:** `{ "items": [{ "id", "name", "description", "author", "size", "tags", "seeders", "seederList" }] }`

### `POST /api/marketplace/publish`

Publish an actor to the marketplace.

```bash
curl -b cookies.txt -X POST \
  -F "actorId=myactor" -F "name=My Actor" -F "description=..." \
  -F "tags=game,fun" -F "class=actor" \
  -F 'emits=["peer.connect"]' -F 'consumes=["peer.message"]' \
  -F "wasm=@myactor.wasm;type=application/wasm" \
  http://localhost:3000/api/marketplace/publish
```

**Request:** Multipart form data with fields: `actorId` (required), `name` (required), `description`, `tags`, `class`, `emits` (JSON array), `consumes` (JSON array), `autonomy` (JSON object), `requires` (JSON object), `renderMode`, plus `.wasm` file.
**Response:** `{ "ok": true, "id": "myactor" }`
**Validation:** Wasm max 512KB, zero imports, required exports (init, update, render, alloc, dealloc)
**Auth:** Required

### `POST /api/marketplace/install`

Install an actor from the marketplace into your bundle.

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"id":"tictactoe","author":"dist"}' \
  http://localhost:3000/api/marketplace/install
```

**Request:** `{ "id": string, "author": string }`
**Response:** `{ "ok": true }`
**Auth:** Required

### `POST /api/marketplace/unpublish/{id}`

Set actor visibility to private (keep in bundle, stop seeding).

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/marketplace/unpublish/myactor
```

**Response:** `{ "ok": true }`
**Auth:** Required (owner only)

### `POST /api/marketplace/uninstall/{id}`

Remove actor from bundle entirely.

```bash
curl -b cookies.txt -X POST http://localhost:3000/api/marketplace/uninstall/myactor
```

**Response:** `{ "ok": true }`
**Auth:** Required

### `POST /api/marketplace/receive`

Save a P2P-received actor binary.

```bash
curl -b cookies.txt -X POST \
  -H "Content-Type: application/octet-stream" \
  -H "X-Actor-Id: myactor" -H "X-Actor-Author: alice" \
  --data-binary @myactor.wasm \
  http://localhost:3000/api/marketplace/receive
```

**Auth:** Required. Validates wasm before saving.

---

## Presence

### `GET /api/presence`

SSE endpoint. Announces your installed actors and receives live catalog updates.

```bash
curl -b cookies.txt -N http://localhost:3000/api/presence?actors=%5B%5D
```

**Query:** `actors` — URL-encoded JSON array of actor metadata
**Events:**
- `{ "type": "connected" }` — initial connection
- `{ "type": "catalog.update", "catalog": [...] }` — catalog changed
- `{ "type": "seed.request", "from": "bob", "actorId": "...", "room": "..." }` — someone wants your actor
- `{ "type": "keepalive" }` — every 30s
**Auth:** Required

### `POST /api/presence/request`

Request a P2P seed from an online user.

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"actorId":"tictactoe","targetSeeder":"dist"}' \
  http://localhost:3000/api/presence/request
```

**Request:** `{ "actorId": string, "targetSeeder": string }`
**Response:** `{ "ok": true, "room": "dist-tictactoe-1712345678" }`
**Auth:** Required

---

## Signaling (P2P WebRTC Setup)

### `POST /api/signal/join`

Join a signaling room.

**Request:** `{ "room": string }`
**Response:** `{ "ok": true, "peers": ["alice"] }`
**Auth:** Required

### `GET /api/signal/events?room={id}`

SSE stream for peer signaling in a room.

**Events:** WebRTC signal messages (offer, answer, ice-candidate, peer.joined, peer.left)
**Auth:** Required

### `POST /api/signal/send`

Send a signal to peers in a room.

**Request:** `{ "room": string, "to"?: string, "type": string, "payload": any }`
**Response:** `{ "ok": true }`
**Auth:** Required

### `POST /api/signal/leave`

Leave a signaling room.

**Request:** `{ "room": string }`
**Response:** `{ "ok": true }`
**Auth:** Required

---

## Agent

### `POST /api/agent/state`

Merge a delta into the agent's state in the manifest.

```bash
curl -b cookies.txt -X POST -H "Content-Type: application/json" \
  -d '{"delta":{"visits":42}}' \
  http://localhost:3000/api/agent/state
```

**Request:** `{ "delta": { ... } }`
**Response:** `{ "ok": true }`
**Auth:** Required

### Autonomy Model

Actor manifest entries declare autonomy per command:
- `"auto"` — execute immediately, no confirmation
- `"confirm"` — show confirmation prompt to owner
- `"never"` — silently blocked

Wildcard keys supported: `"peer.*": "auto"` applies to all peer commands.

### Command Namespaces

| Namespace | Direction | Commands |
|---|---|---|
| `audio.*` | actor → platform | `audio.play`, `audio.pause` |
| `matter.*` | actor → platform | `matter.publish` |
| `peer.*` | bidirectional | `peer.connect`, `peer.send`, `peer.disconnect` / `peer.message`, `peer.connected` |
| `inference.*` | bidirectional | `inference.load`, `inference.complete`, `inference.interrupt` / `inference.token`, `inference.result`, `inference.status`, `inference.error` |
| `agent.*` | bidirectional | `agent.state.sync`, `agent.directive.send` / `agent.directive` |
| `actor.*` | actor → platform | `actor.invoke` (target specific actor by ID) |
| `manifest.*` | bidirectional | `manifest.fetch` / `manifest.result`, `manifest.error` |
| `platform.*` | platform → actor | `platform.visitor`, `platform.matter`, `platform.catalog`, `platform.tick` |
| `layout.*` | actor → platform | `layout.edit` (future) |

### Event Bus

Actors declare `consumes` in their manifest. The platform routes matching events to them via `update()`. Wildcards supported: `"platform.*"` matches all platform events.

---

## Inference (Client-Side)

Inference runs entirely in the browser — there are no server-side inference endpoints. The inference service is a Web Worker that loads Gemma 4 E2B via WebGPU.

### How It Works

1. Actor emits `{ type: "inference.load" }` command → browser_runner lazy-imports `inference_bridge.js`
2. Bridge spawns `inference_worker.js` Web Worker → Worker imports `@huggingface/transformers` from CDN
3. Worker loads tokenizer + ONNX model files from HuggingFace (~3 GB, cached in OPFS)
4. Worker compiles WebGPU shaders (warmup)
5. Actor emits `{ type: "inference.complete", requestId, messages, options }` → Worker generates tokens
6. Worker streams `inference.token` events → bridge dispatches as platform events → matching actors receive via `update()`

### Inference Commands (Actor → Platform)

| Command | Fields | Purpose |
|---------|--------|---------|
| `inference.load` | `model?` | Pre-load model (triggers consent + download) |
| `inference.complete` | `requestId`, `prompt?`, `messages?`, `options?` | Request generation |
| `inference.interrupt` | — | Cancel in-flight generation |

`messages` format (chat completion style):
```json
[
  { "role": "system", "content": "You are helpful." },
  { "role": "user", "content": "Hello" },
  { "role": "assistant", "content": "Hi there!" },
  { "role": "user", "content": "Tell me more" }
]
```

`options`: `{ "max_tokens": 256, "temperature": 0.7 }`

### Inference Events (Platform → Actor)

| Event | Fields | Purpose |
|-------|--------|---------|
| `inference.token` | `requestId`, `token` | Streamed text (accumulated, not incremental) |
| `inference.result` | `requestId`, `text`, `done: true` | Generation complete |
| `inference.error` | `requestId`, `error` | Generation failed |
| `inference.status` | `status`, `progress?` | Model loading progress |

`status` values: `"loading"`, `"ready"`, `"error"`
`progress` object: `{ stage, status, file?, loaded?, total? }` where stage is `"importing"`, `"tokenizer"`, `"model"`, or `"warmup"`

### Mock Mode

When WebGPU is unavailable, the worker echoes back the prompt word-by-word (50ms per word). Same protocol, same event types — actors don't need to distinguish mock from real.

### Requirements

- Browser with WebGPU (Chrome 113+, Edge, Firefox with flag)
- GPU with 4+ GB VRAM
- CSP headers: `script-src blob: 'wasm-unsafe-eval' https://cdn.jsdelivr.net`, `connect-src https://cdn.jsdelivr.net https://huggingface.co`

---

## Assets

### `POST /upload/{username}`

Upload an asset (image/audio) to the user's bundle.

**Request:** Multipart form data with file field
**Response:** `{ "ok": true, "path": "assets/filename.jpg" }`
**Limits:** Images max 5MB, audio max 20MB
**Allowed types:** .mp3, .ogg, .wav, .flac, .jpg, .jpeg, .png, .gif, .webp
**Auth:** Required (owner only)

### `GET /box-assets/{username}/{path}`

Serve a bundled asset.

**Response:** Binary data with appropriate MIME type
**Auth:** None (public)

### `GET /box.wasm?user={username}`

Serve a user's compiled Box wasm.

**Response:** `application/wasm`
**Auth:** None
