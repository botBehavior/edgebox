/**
 * Viewer Actors — the viewer's equipped actor toolkit.
 *
 * Session-scoped registry, mounted once on SPA bootstrap, held alive across
 * all navigation. These are the actor instances that follow the viewer —
 * their private tools, their equipped skills. Distinct from page-mounted
 * actors (tracked separately by browser_runner._actorInstances) which are
 * additive extras that only exist while the viewer is on the page.
 *
 * Lazy instantiation: we don't create wasm instances on bootstrap (wasteful
 * for actors the viewer never invokes). Wasms are fetched + instantiated on
 * first resolve() call; failures are cached so a broken actor doesn't retry
 * on every agent reasoning cycle.
 *
 * Namespace for agent prompts: these are the `my.*` tools. The agent's prompt
 * lists them under "## Your Tools (equipped)" and calls them via
 * `CALL my.<actor>.<skill>`. Tool resolution at the tool-request bridge
 * (browser_runner.ensureAgentToolHandler) routes `my.*` here.
 */

import { createActor } from "/runner/actor_runtime.js";

let _viewerHandle = null;
let _metadata = new Map(); // actorId -> manifest entry
const _instances = new Map(); // actorId -> ActorInstance
const _failures = new Map(); // actorId -> error string (cached)
const _inflight = new Map(); // actorId -> Promise<ActorInstance>

/**
 * Initialize from #edgebox-user. Called once at app.js startup alongside
 * startAgent / startWorkspace. Safe to call repeatedly — second call with
 * the same handle is a no-op; handle change rebuilds the metadata table
 * but keeps existing instances (they're still the viewer's, manifest entries
 * may have shifted but wasm bytes didn't).
 */
export function bootstrap() {
  if (typeof document === "undefined") return;
  const userEl = document.getElementById("edgebox-user");
  if (!userEl) return;
  let user;
  try { user = JSON.parse(userEl.textContent); } catch { return; }
  if (!user || !user.username) return;

  _viewerHandle = user.username;
  const next = new Map();
  for (const entry of user.actors || []) {
    if (!entry || !entry.id) continue;
    // Skip legacy agent surfaces — the runtime agent replaces them; listing
    // them here would let the agent try to invoke itself as a tool.
    if (entry.id === "agent" || /^agent-/.test(entry.id)) continue;
    next.set(entry.id, entry);
  }
  _metadata = next;
}

/**
 * List the metadata for all actors available to the viewer as equipped
 * tools. Used by the agent actor to build its `equipped_directory` section
 * of the ReAct prompt.
 */
export function list() {
  return Array.from(_metadata.values());
}

/**
 * Return metadata for a single equipped actor by id, or null.
 */
export function getMetadata(actorId) {
  return _metadata.get(actorId) || null;
}

/**
 * Does the viewer have this actor equipped?
 */
export function has(actorId) {
  return _metadata.has(actorId);
}

/**
 * Return the placement hint for this equipped actor. Defaults to "page"
 * for backward compat (matches the Phase 1d plan — actors declare
 * workspace/both explicitly; unknown default behaves like page-only
 * display, which for equipped means headless/summary-only).
 */
export function placementOf(actorId) {
  const meta = _metadata.get(actorId);
  if (!meta) return "page";
  return meta.placement || "page";
}

/**
 * Resolve an equipped actor to an ActorInstance. Lazy-fetches wasm bytes
 * on first call per actor, instantiates, caches. Subsequent calls return
 * the cached instance. Failures are also cached so we don't hammer a
 * broken actor on every agent cycle.
 *
 * Returns null if: actor not equipped, wasm fetch failed, or instantiate
 * threw. Caller is responsible for graceful failure (e.g. agent tool
 * resolver sending an error tool-result back).
 */
export async function resolve(actorId) {
  if (!actorId) return null;
  if (_instances.has(actorId)) return _instances.get(actorId);
  if (_failures.has(actorId)) return null;
  if (!_metadata.has(actorId)) return null;
  if (!_viewerHandle) return null;

  // De-dupe concurrent resolves for the same actor.
  if (_inflight.has(actorId)) return _inflight.get(actorId);

  const promise = (async () => {
    try {
      const url = `/box-assets/${encodeURIComponent(_viewerHandle)}/actors/${encodeURIComponent(actorId)}.wasm`;
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`fetch ${url} -> ${resp.status}`);
      const bytes = await resp.arrayBuffer();

      // Pass viewer identity through init config so the actor knows whose
      // equipped instance it is. Mirrors how browser_runner enriches config
      // for page mounts at browser_runner.js:236-243 (username/pageOwner).
      // For equipped actors: pageOwner = username (the actor is "on" the
      // viewer's own toolkit, not on a foreign page).
      const config = {
        username: _viewerHandle,
        pageOwner: _viewerHandle,
        equipped: true,
      };

      const instance = await createActor(bytes, JSON.stringify(config));
      _instances.set(actorId, instance);
      return instance;
    } catch (err) {
      console.warn(`[viewer_actors] failed to load ${actorId}:`, err);
      _failures.set(actorId, err.message || String(err));
      return null;
    } finally {
      _inflight.delete(actorId);
    }
  })();

  _inflight.set(actorId, promise);
  return promise;
}

/**
 * Peek at a cached instance without triggering instantiate. Useful when
 * the caller just wants to know whether the actor has been warmed up.
 */
export function peek(actorId) {
  return _instances.get(actorId) || null;
}

/**
 * Current viewer handle, or null if bootstrap hasn't run or there's no
 * authenticated viewer.
 */
export function viewerHandle() {
  return _viewerHandle;
}

/**
 * Debug hook. Exposed on window for DevTools + /agent page introspection.
 */
export function snapshot() {
  return {
    viewer: _viewerHandle,
    metadata: Array.from(_metadata.keys()),
    instances: Array.from(_instances.keys()),
    failures: Array.from(_failures.entries()),
  };
}

if (typeof window !== "undefined") {
  window.__edgeboxViewerActors = { bootstrap, list, resolve, peek, snapshot, has, placementOf };
}
