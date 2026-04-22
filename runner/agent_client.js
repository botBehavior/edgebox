/**
 * Agent Client — main-thread bridge to the worker-resident agent.
 *
 * The agent's brain lives in the inference worker (see inference_worker.js),
 * singleton across the SPA session, persisted to IndexedDB. This module is
 * the only main-thread consumer that talks to it: surfaces (ai-chat, nav
 * dot, /agent page) subscribe here; platform events are forwarded here.
 *
 * Usage (from app.js bootstrap):
 *   import { init as initAgent, sendEvent, sendConfig, ask, onTell, onStatus } from "./agent_client.js";
 *   initAgent({ handle: "alice.bsky.social" });
 *   sendEvent({ type: "platform.visitor", viewer: {...} });
 *   sendConfig({ pageData, actors, url, owner });
 *   ask("summarize my feed");
 *   onTell((text, role) => { ... });
 *   onStatus((s) => { ... });
 */

import {
  ensureWorker,
  postAgentMessage,
  setAgentEventCallback,
} from "./inference_bridge.js";

let _handle = null;
let _ready = false;
let _lastStatus = { phase: "idle", modelStatus: "off", generating: false };

const _tellSubs = new Set();
const _statusSubs = new Set();
const _toolRequestHandlers = new Set();
const _snapshotWaiters = new Map(); // correlationId → resolve

let _corrCounter = 0;

function routeAgentMessage(msg) {
  if (!msg || !msg.type) return;

  switch (msg.type) {
    case "agent.tell":
      for (const cb of _tellSubs) {
        try { cb(msg.text || "", msg.role || "assistant"); } catch (e) { console.error("[agent_client] onTell threw", e); }
      }
      break;

    case "agent.status":
      _lastStatus = {
        phase: msg.phase || _lastStatus.phase,
        modelStatus: msg.modelStatus || _lastStatus.modelStatus,
        generating: !!msg.generating,
      };
      for (const cb of _statusSubs) {
        try { cb(_lastStatus); } catch (e) { console.error("[agent_client] onStatus threw", e); }
      }
      break;

    case "agent.tool_request":
      for (const cb of _toolRequestHandlers) {
        try { cb(msg); } catch (e) { console.error("[agent_client] tool request handler threw", e); }
      }
      break;

    case "agent.state_snapshot":
      if (msg.correlationId && _snapshotWaiters.has(msg.correlationId)) {
        _snapshotWaiters.get(msg.correlationId)(msg.state || null);
        _snapshotWaiters.delete(msg.correlationId);
      }
      break;

    case "load.progress":
    case "load.ready":
    case "load.error":
      // Relay as status updates so surfaces can render consent/loading UI
      // without subscribing to the raw inference channel.
      {
        let modelStatus = _lastStatus.modelStatus;
        if (msg.type === "load.ready") modelStatus = "ready";
        else if (msg.type === "load.error") modelStatus = "error";
        else if (msg.type === "load.progress") modelStatus = msg.progress?.stage || "loading";
        _lastStatus = { ..._lastStatus, modelStatus };
        for (const cb of _statusSubs) {
          try { cb(_lastStatus, msg); } catch (e) { console.error("[agent_client] onStatus threw", e); }
        }
      }
      break;
  }
}

/**
 * Bootstrap the worker agent. Called once by app.js on first SPA load.
 */
export function init({ handle } = {}) {
  if (_ready) {
    // Re-init with a different handle is a no-op for v1 — handle changes
    // mid-session are rare and we don't want to clobber state.
    return;
  }
  _handle = handle || null;
  setAgentEventCallback(routeAgentMessage);
  ensureWorker();
  postAgentMessage({ type: "agent.init", handle: _handle });
  _ready = true;
}

/**
 * Forward a platform.* event to the worker agent.
 */
export function sendEvent(event) {
  if (!_ready || !event || !event.type) return;
  postAgentMessage({ type: "agent.event", event });
}

/**
 * Update per-page context (fires on every SPA navigation).
 * Payload:
 *   pageData       — profile/posts/replies/likes of the page owner
 *   actors         — page-mounted actors on the currently-viewed page
 *                    (the "page.*" namespace in agent tool calls)
 *   equippedActors — viewer's own bundle (the "my.*" namespace, follows
 *                    the viewer across nav; effectively stable)
 *   url            — current path
 *   owner          — handle of the page owner
 */
export function sendConfig({ pageData, actors, equippedActors, url, owner } = {}) {
  if (!_ready) return;
  postAgentMessage({
    type: "agent.config",
    pageData: pageData || null,
    actors: actors || [],
    equippedActors: equippedActors || [],
    url: url || null,
    owner: owner || null,
  });
}

/**
 * Ask the agent. Instruction arrives from any surface (ai-chat, voice, etc.).
 */
export function ask(instruction) {
  if (!_ready || !instruction) return;
  postAgentMessage({ type: "agent.ask", instruction });
}

/**
 * Report a tool invocation result back to the agent. Called by whoever
 * handles agent.tool_request (typically browser_runner.js).
 */
export function sendToolResult({ toolCallId, actorId, result, ok }) {
  if (!_ready) return;
  postAgentMessage({
    type: "agent.tool_result",
    toolCallId,
    actorId: actorId || "",
    result: result || "",
    ok: !!ok,
  });
}

/**
 * Trigger model consent + load. Called by whichever surface shows the
 * Enable-AI button (typically ai-chat).
 */
export function consent() {
  if (!_ready) return;
  postAgentMessage({ type: "agent.consent" });
}

/**
 * Wipe agent memory. Scope "memory" clears scratch/history/entries; "all"
 * also clears owner context (effectively a fresh start).
 */
export function reset(scope = "memory") {
  if (!_ready) return;
  postAgentMessage({ type: "agent.reset", scope });
}

/**
 * Request a one-shot state snapshot (for /agent page or detail panels).
 * Returns a promise that resolves to the agent's serialized state.
 */
export function requestSnapshot() {
  if (!_ready) return Promise.resolve(null);
  const correlationId = `snap-${++_corrCounter}`;
  return new Promise((resolve) => {
    _snapshotWaiters.set(correlationId, resolve);
    postAgentMessage({ type: "agent.snapshot", correlationId });
    // Timeout fallback so stuck requests don't leak
    setTimeout(() => {
      if (_snapshotWaiters.has(correlationId)) {
        _snapshotWaiters.get(correlationId)(null);
        _snapshotWaiters.delete(correlationId);
      }
    }, 3000);
  });
}

/**
 * Subscribe to agent.tell messages (assistant replies, status lines).
 * Returns an unsubscribe fn.
 */
export function onTell(cb) {
  _tellSubs.add(cb);
  return () => _tellSubs.delete(cb);
}

/**
 * Subscribe to agent.status updates (phase/model/generating changes).
 * Returns an unsubscribe fn. Current status is delivered synchronously.
 */
export function onStatus(cb) {
  _statusSubs.add(cb);
  try { cb(_lastStatus); } catch {}
  return () => _statusSubs.delete(cb);
}

/**
 * Register a handler for tool requests from the agent. Typically the
 * browser_runner, which resolves targetActor against mounted actors and
 * sends the result back via sendToolResult.
 */
export function onToolRequest(cb) {
  _toolRequestHandlers.add(cb);
  return () => _toolRequestHandlers.delete(cb);
}

/**
 * Current cached status — useful for late subscribers that need the state
 * immediately without waiting for the next change.
 */
export function getStatus() {
  return { ..._lastStatus };
}

// Expose for debugging + /agent page
if (typeof window !== "undefined") {
  window.__edgeboxAgent = {
    ask, sendEvent, sendConfig, requestSnapshot, reset, consent, getStatus,
  };
}
