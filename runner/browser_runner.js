/**
 * Browser entry point for client-side Box execution.
 * Progressive enhancement: SSR HTML is already in the DOM.
 * The browser runner re-renders via Wasm for interactivity.
 *
 * Also manages Micro-Actor resources (audio playback).
 * The Box outputs HTML with data-audio-* attributes;
 * this module manages the actual Audio instances.
 */
import { runBox } from "./box_runtime.js";

// --- Audio Resource Manager (Micro-Actor bridge) ---
// One global Audio instance. The Box never touches the Audio API.

let _activeAudio = null;
let _activePlayer = null;
let _animFrame = null;
let _listeners = [];

function cleanupAudio() {
  if (_activeAudio) {
    _activeAudio.pause();
    _activeAudio.src = "";
    _activeAudio = null;
  }
  if (_animFrame) {
    cancelAnimationFrame(_animFrame);
    _animFrame = null;
  }
  if (_activePlayer) {
    _activePlayer.setAttribute("data-audio-state", "paused");
    _activePlayer = null;
  }
  for (const { el, event, fn } of _listeners) {
    el.removeEventListener(event, fn);
  }
  _listeners = [];
}

function initAudioPlayers(container) {
  const players = container.querySelectorAll("[data-audio-src]");
  for (const player of players) {
    const toggleBtn = player.querySelector("[data-audio-action='toggle']");
    if (!toggleBtn) continue;
    const handler = () => togglePlayback(player);
    toggleBtn.addEventListener("click", handler);
    _listeners.push({ el: toggleBtn, event: "click", fn: handler });
  }
}

function togglePlayback(playerEl) {
  const src = playerEl.getAttribute("data-audio-src");
  // Allow /box-assets/ (bundled) and https:// (external) URLs
  if (!src) return;
  if (!src.startsWith("/box-assets/") && !src.startsWith("https://") && !src.startsWith("http://")) return;

  // If this player is already playing, pause
  if (_activePlayer === playerEl && _activeAudio && !_activeAudio.paused) {
    _activeAudio.pause();
    playerEl.setAttribute("data-audio-state", "paused");
    updateButtonIcon(playerEl, false);
    return;
  }

  // Stop any current playback
  if (_activeAudio) {
    _activeAudio.pause();
    if (_activePlayer) {
      _activePlayer.setAttribute("data-audio-state", "paused");
      updateButtonIcon(_activePlayer, false);
    }
  }

  // Create or reuse Audio
  if (!_activeAudio) _activeAudio = new Audio();
  _activeAudio.src = src;
  _activePlayer = playerEl;

  _activeAudio.play().then(() => {
    playerEl.setAttribute("data-audio-state", "playing");
    updateButtonIcon(playerEl, true);
    startProgressUpdates(playerEl);
  }).catch(() => {
    playerEl.setAttribute("data-audio-state", "paused");
  });

  _activeAudio.onended = () => {
    playerEl.setAttribute("data-audio-state", "paused");
    updateButtonIcon(playerEl, false);
  };
}

function updateButtonIcon(playerEl, isPlaying) {
  const btn = playerEl.querySelector("[data-audio-action='toggle']");
  if (btn) btn.innerHTML = isPlaying ? "\u23F8" : "\u25B6";
}

function startProgressUpdates(playerEl) {
  if (_animFrame) cancelAnimationFrame(_animFrame);
  function update() {
    if (!_activeAudio || _activePlayer !== playerEl) return;
    const bar = playerEl.querySelector("[data-audio-position]");
    if (bar) {
      bar.setAttribute("data-audio-position", String(Math.floor(_activeAudio.currentTime)));
      bar.setAttribute("data-audio-duration", String(Math.floor(_activeAudio.duration || 0)));
      const pct = _activeAudio.duration ? (_activeAudio.currentTime / _activeAudio.duration) * 100 : 0;
      const fill = bar.querySelector(".progress-fill");
      if (fill) fill.style.width = pct + "%";
    }
    _animFrame = requestAnimationFrame(update);
  }
  update();
}

// --- Box Mounting ---

/**
 * Fetch a Box, execute it with the given input, and mount the output HTML.
 * Also initializes Micro-Actor audio players in the rendered content.
 */
export async function mountBox({ wasmUrl, inputJson, containerId }) {
  const container = document.getElementById(containerId);
  if (!container) {
    throw new Error(`Container #${containerId} not found`);
  }

  if (typeof WebAssembly === "undefined") {
    // SSR HTML stays in place; still init audio on SSR content
    initAudioPlayers(container);
    return;
  }

  const resp = await fetch(wasmUrl);
  if (!resp.ok) {
    throw new Error(`Failed to fetch Box: ${resp.status}`);
  }
  const wasmBytes = await resp.arrayBuffer();

  const outputStr = await runBox(wasmBytes, inputJson);
  const output = JSON.parse(outputStr);

  if (output.error) {
    throw new Error(`Box error: ${output.error}`);
  }

  if (typeof output.html !== "string") {
    throw new Error("Box returned invalid output schema");
  }

  // Cleanup previous state before re-rendering
  cleanupAudio();
  cleanupActors();

  // Replace container content with client-rendered HTML
  container.innerHTML = output.html;

  // Initialize legacy Micro-Actor audio players (data-attribute protocol)
  initAudioPlayers(container);

  // Initialize formal Actors (init/update/render Wasm modules)
  await initActors(container);

  // Pre-fetch social feed and dispatch to subscribing actors (e.g. feed-context)
  // AND forward to the runtime agent so its compose_prompt sees state.feed_loaded
  // and state.feed_posts populated. Without this, asking the agent "tell me
  // about my feed" surfaces "I do not have access to your social feed" because
  // the prompt still reports `Social feed: 0 recent posts`.
  fetch("/api/feed")
    .then((r) => r.json())
    .then((data) => {
      if (!data.posts) return;
      const evt = { type: "platform.feed", posts: data.posts };
      dispatchPlatformEvent(evt);
      import("/runner/agent_client.js").then((agent) => agent.sendEvent(evt)).catch(() => {});
    })
    .catch(() => {});
}

// --- Formal Actor System ---

let _actorInstances = []; // { element, instance, actorId, consumes, autonomy, cleanup }

// Is the viewer the owner of the currently-viewed page? Used by the autonomy
// resolver's two-axis table to decide whether to trust page-mounted actors'
// declared autonomy (owner) or hard-cap at "confirm" (visitor). Refreshed per
// nav in initActors from pageData.viewer.isOwner.
let _currentIsOwner = false;

// --- Inference Service ---

let _inferenceBridge = null; // lazy-loaded inference_bridge.js module
let _inferenceRequests = new Map(); // requestId → { actorInstance, actorEl, autonomy }

function cleanupActors() {
  for (const entry of _actorInstances) {
    if (entry.instance) entry.instance.destroy();
    if (entry.cleanup) entry.cleanup();
  }
  _actorInstances = [];
  // Clear orphaned inference requests (actors are gone, can't route results)
  _inferenceRequests.clear();
}

async function initActors(container) {
  // Install the runtime-agent tool-request handler once per session.
  // Safe to call repeatedly — internally idempotent.
  ensureAgentToolHandler();

  // Refresh ownership flag for the autonomy resolver. `true` only when the
  // viewer is the authenticated owner of the page being viewed — which is
  // the one case where page-mounted actors' declared autonomy is honored
  // directly instead of being capped at "confirm".
  _currentIsOwner = false;
  try {
    const dataEl = document.getElementById("edgebox-data");
    if (dataEl) {
      const pageData = JSON.parse(dataEl.textContent);
      _currentIsOwner = !!(pageData && pageData.viewer && pageData.viewer.isOwner);
    }
  } catch {}

  const mounts = container.querySelectorAll("[data-actor]");
  const deferredCommands = []; // Commands deferred until all actors loaded

  if (mounts.length === 0) {
    console.info("[linkbox] initActors: no actor mounts found on this page. " +
      "If you expected an actor, add it to your layout via /@handle/edit.");
  } else {
    console.info(`[linkbox] initActors: ${mounts.length} mount(s) found:`,
      Array.from(mounts).map((el) => ({
        actorId: el.getAttribute("data-actor"),
        user: el.getAttribute("data-actor-user"),
      })));
  }

  for (const el of mounts) {
    const actorId = el.getAttribute("data-actor");
    const rawConfig = el.getAttribute("data-actor-config") || "{}";
    const user = el.getAttribute("data-actor-user") || "";

    if (!actorId || !user) {
      console.warn(`[linkbox] skipping actor mount — missing id or user`, { actorId, user });
      continue;
    }

    // The runtime agent lives in the shared worker (see agent_client.js).
    // If an old layout still references any of the legacy agent-family
    // actors (`agent`, `agent-core`, `agent-reason`, `agent-context`,
    // `feed-context`), render empty and skip — the worker agent has
    // subsumed all of their responsibilities. Per-user bundles installed
    // from pre-refactor dist manifests still contain the wasms; this path
    // keeps them silent without a server-side sweep.
    if (actorId === "agent" || actorId === "agent-core" || actorId === "agent-reason" || actorId === "agent-context" || actorId === "feed-context") {
      el.innerHTML = "";
      console.info(`[edgebox] skipping data-actor="${actorId}" mount — runtime agent is worker-resident now`);
      continue;
    }

    try {
      // Enrich config with viewer's username (from edgebox-data or nav)
      let config;
      try { config = JSON.parse(rawConfig); } catch { config = {}; }
      // Try to get viewer username from the page's data block
      const dataEl = document.getElementById("edgebox-data");
      if (dataEl) {
        try {
          const pageData = JSON.parse(dataEl.textContent);
          if (pageData.profile?.username) config.pageOwner = pageData.profile.username;
          if (pageData.viewer?.isOwner && pageData.profile?.username) config.username = pageData.profile.username;
        } catch {}
      }
      // Also try nav bar for logged-in username
      const navUser = document.querySelector("#edgebox-nav span[style*='color:#aaa']");
      if (navUser && navUser.textContent.startsWith("@")) {
        config.username = navUser.textContent.slice(1);
      }

      // Include skills metadata from manifest for agent-reason directory
      const userEl = document.getElementById("edgebox-user");
      let actorConsumes = [];
      let actorAutonomy = {};
      if (userEl) {
        try {
          const userData = JSON.parse(userEl.textContent);
          const actorMeta = (userData.actors || []).find((a) => a.id === actorId);
          if (actorMeta) {
            actorConsumes = actorMeta.consumes || [];
            actorAutonomy = actorMeta.autonomy || {};
          }
          // Legacy agent-reason still reads its directory here. The new
          // runtime agent (worker-resident) gets its config via agent_client
          // from app.js — browser_runner doesn't inject anything for it.
          if (actorId === "agent-reason") {
            config.actors = userData.actors || [];
          }
        } catch {}
      }
      const configJson = JSON.stringify(config);

      const { createActor } = await import("/runner/actor_runtime.js");

      // Show skeleton placeholder while loading
      el.innerHTML = '<div class="lb-skeleton" style="height:60px;margin:4px"></div>';

      // Fetch Actor wasm from bundle. No cache-buster — the server sets
      // ETag headers so browsers can conditionally re-fetch only when the
      // file actually changes. SPA nav between pages hits the browser
      // cache instead of pulling 50-200 KB × N-actors every time.
      const wasmUrl = `/box-assets/${user}/actors/${actorId}.wasm`;
      const resp = await fetch(wasmUrl);
      if (!resp.ok) {
        console.warn(`[linkbox] actor wasm fetch failed`, { actorId, user, wasmUrl, status: resp.status });
        el.innerHTML = `<div style="color:#dc2626;font-size:0.85rem;padding:0.5rem">Actor "${actorId}" failed to load (HTTP ${resp.status} from ${wasmUrl})</div>`;
        continue;
      }
      const wasmBytes = await resp.arrayBuffer();

      // Create Actor instance
      const instance = await createActor(wasmBytes, configJson);
      const result = instance.render();
      el.innerHTML = result.html;
      // Diagnose "invisible" renders — agent-core returns <div></div> when
      // is_owner is false; call it out so the owner knows it's loading but
      // suppressed.
      const trimmed = (result.html || "").replace(/<div><\/div>/g, "").trim();
      if (trimmed.length === 0) {
        console.info(`[linkbox] actor "${actorId}" rendered empty content. ` +
          `For agent-core this usually means is_owner is false — config.username=${JSON.stringify(config.username)}, config.pageOwner=${JSON.stringify(config.pageOwner)}.`);
      }

      // Defer actor.invoke commands until all actors are loaded (avoids mount-order race)
      const immediateCommands = [];
      for (const cmd of result.commands) {
        if (cmd.type === "actor.invoke") {
          deferredCommands.push({ cmd, instance, el, autonomy: actorAutonomy });
        } else {
          immediateCommands.push(cmd);
        }
      }
      processCommands(immediateCommands, instance, el, actorAutonomy);

      // Wire events: clicks on elements with data-actor-event
      const clickHandler = (e) => {
        const target = e.target.closest("[data-actor-event]");
        if (!target) return;
        const eventJson = target.getAttribute("data-actor-event");
        if (!eventJson) return;
        const result = instance.update(eventJson);
        el.innerHTML = result.html;
        processCommands(result.commands, instance, el, actorAutonomy);
      };
      el.addEventListener("click", clickHandler);

      // Wire input events for form fields with data-actor-input
      el.addEventListener("input", (e) => {
        const target = e.target.closest("[data-actor-input]");
        if (!target) return;
        const field = target.getAttribute("data-actor-input");
        const result = instance.update(JSON.stringify({ type: "input", field, value: target.value }));
        processCommands(result.commands, instance, el, actorAutonomy);
      });

      // Wire change events for selects
      el.addEventListener("change", (e) => {
        const target = e.target.closest("[data-actor-change]");
        if (!target) return;
        const field = target.getAttribute("data-actor-change");
        const result = instance.update(JSON.stringify({ type: "change", field, value: target.value }));
        el.innerHTML = result.html;
        processCommands(result.commands, instance, el, actorAutonomy);
      });

      _actorInstances.push({
        element: el,
        instance,
        actorId,
        consumes: actorConsumes,
        autonomy: actorAutonomy,
        cleanup: () => el.removeEventListener("click", clickHandler),
      });
    } catch (e) {
      el.innerHTML = `<div style="color:#dc2626;font-size:0.85rem">Actor error: ${e.message}</div>`;
    }
  }

  // Process deferred actor.invoke commands now that all actors are loaded
  for (const { cmd, instance, el, autonomy } of deferredCommands) {
    processCommands([cmd], instance, el, autonomy);
  }

  // Replay the runtime agent's current status to the freshly-mounted
  // actors. The shell-level subscription in ensureAgentToolHandler fires
  // ONCE per SPA session with cached status, but that happens before
  // initActors populates _actorInstances — so actors that consume
  // agent.status would otherwise miss the initial reading. Pull now.
  try {
    const agent = await import("/runner/agent_client.js");
    const s = agent.getStatus();
    if (s && s.modelStatus) {
      dispatchPlatformEvent({
        type: "agent.status",
        phase: s.phase,
        modelStatus: s.modelStatus,
        generating: s.generating,
      });
    }
  } catch {}
}

/**
 * Resolve autonomy grant for a command type.
 *
 * Two axes:
 *   - `source` — "equipped" (viewer's own toolkit) or "page" (mounted
 *     on the currently-viewed page). Defaults to "page" when omitted,
 *     preserving pre-refactor behavior for legacy call sites.
 *   - `isOwner` — whether the viewer is the owner of the current page.
 *
 * Rules:
 *   - Equipped commands honor the viewer's own manifest autonomy (their
 *     own tools, their own choice). Default: "auto".
 *   - Page commands as owner honor the actor-declared autonomy (your
 *     own page, your rules).
 *   - Page commands as visitor are HARD-CAPPED at "confirm" regardless
 *     of what the page's actor declares. This closes a trust boundary:
 *     a foreign page cannot silently grant itself auto permissions on
 *     the visitor's agent. "never" still overrides to block entirely.
 *
 * Called from two places:
 *   - processCommands (per-actor autonomy, per-command dispatch)
 *   - equipped tool invocation bridge (handleEquippedToolCall)
 *
 * Legacy callers (resolveAutonomy(cmdType, autonomy)) continue to work
 * by defaulting source="page" and isOwner=true, which yields the
 * pre-refactor honor-manifest behavior.
 */
function resolveAutonomy(cmdType, autonomy, { source = "page", isOwner = true } = {}) {
  const declared = matchAutonomy(cmdType, autonomy);
  if (source === "equipped") {
    return declared || "auto";
  }
  // source === "page"
  if (isOwner) {
    return declared || "auto";
  }
  // Visitor on a page: "never" is respected (the actor opting itself out
  // entirely is fine), "confirm" stays "confirm", anything else — including
  // "auto" or absent — gets capped at "confirm".
  if (declared === "never") return "never";
  return "confirm";
}

function matchAutonomy(cmdType, autonomy) {
  if (!autonomy || typeof autonomy !== "object") return null;
  if (autonomy[cmdType]) return autonomy[cmdType];
  for (const [key, value] of Object.entries(autonomy)) {
    if (key.endsWith(".*") && cmdType.startsWith(key.slice(0, -1))) return value;
  }
  return null;
}

// source: "page" (default — actor mounted on current page) or "equipped"
// (viewer's own toolkit, invoked via my.* namespace). Affects whether the
// two-axis autonomy table trusts the actor's declared autonomy.
function processCommands(commands, actorInstance, actorEl, autonomy, source = "page") {
  if (!commands || !Array.isArray(commands)) return;
  for (const cmd of commands) {
    const grant = resolveAutonomy(cmd.type, autonomy, { source, isOwner: _currentIsOwner });
    if (grant === "never") continue;
    if (grant === "confirm") {
      // Show inline confirmation prompt. If the actor has no DOM element
      // (e.g. equipped actor running headless in the workspace-less path),
      // fall back to a body-appended prompt; if the command is aborted,
      // the actor still hears command.denied so its state transitions.
      const confirmEl = document.createElement("div");
      if (!actorEl) {
        confirmEl.style.cssText = "position:fixed;bottom:1rem;right:1rem;padding:0.5rem;background:#fef3c7;border:1px solid #f59e0b;border-radius:4px;font-size:0.85rem;font-family:system-ui,sans-serif;display:flex;align-items:center;gap:0.5rem;z-index:9800;box-shadow:0 4px 12px rgba(0,0,0,0.08)";
      } else {
        confirmEl.style.cssText = "padding:0.5rem;margin:0.25rem 0;background:#fef3c7;border:1px solid #f59e0b;border-radius:4px;font-size:0.85rem;font-family:system-ui,sans-serif;display:flex;align-items:center;gap:0.5rem";
      }
      confirmEl.innerHTML = `<span style="flex:1">${cmd.type} requested</span><button style="padding:0.2rem 0.6rem;background:#059669;color:#fff;border:none;border-radius:3px;cursor:pointer;font-size:0.8rem">Allow</button><button style="padding:0.2rem 0.6rem;background:#dc2626;color:#fff;border:none;border-radius:3px;cursor:pointer;font-size:0.8rem">Deny</button>`;
      const [allowBtn, denyBtn] = confirmEl.querySelectorAll("button");
      allowBtn.onclick = () => { confirmEl.remove(); executeCommand(cmd, actorInstance, actorEl); };
      denyBtn.onclick = () => {
        confirmEl.remove();
        try {
          const result = actorInstance.update(JSON.stringify({ type: "command.denied", command: cmd.type }));
          if (actorEl) actorEl.innerHTML = result.html;
        } catch {}
      };
      if (actorEl) {
        actorEl.insertAdjacentElement("afterend", confirmEl);
      } else {
        document.body.appendChild(confirmEl);
      }
      continue;
    }
    executeCommand(cmd, actorInstance, actorEl);
  }
}

function executeCommand(cmd, actorInstance, actorEl) {
    switch (cmd.type) {
      case "audio.play":
        if (cmd.src && (cmd.src.startsWith("/box-assets/") || cmd.src.startsWith("https://") || cmd.src.startsWith("http://"))) {
          if (!_activeAudio) _activeAudio = new Audio();
          if (_activeAudio.src !== cmd.src && !_activeAudio.src.endsWith(cmd.src)) {
            _activeAudio.src = cmd.src;
          }
          _activeAudio.play().catch(() => {});
        }
        break;
      case "audio.pause":
        if (_activeAudio) _activeAudio.pause();
        break;
      case "matter.publish":
        // actorEl is null for equipped actors invoked without a workspace
        // surface (headless path) — the POST still runs, publish.success
        // still updates the instance's state, we just skip DOM repaint.
        if (cmd.matter && actorInstance) {
          fetch("/api/matter", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(cmd.matter),
          })
            .then((r) => r.json())
            .then((data) => {
              if (data.ok) {
                const result = actorInstance.update(JSON.stringify({ type: "publish.success" }));
                if (actorEl) actorEl.innerHTML = result.html;
                // Dispatch platform.matter event to all consuming actors
                const matterEvent = { type: "platform.matter", matter: cmd.matter };
                dispatchPlatformEvent(matterEvent);
                // Forward to the runtime agent so it sees matter across the app.
                import("/runner/agent_client.js").then((agent) => agent.sendEvent(matterEvent)).catch(() => {});
              } else {
                const result = actorInstance.update(JSON.stringify({ type: "publish.error", error: data.error || "Failed" }));
                if (actorEl) actorEl.innerHTML = result.html;
              }
            })
            .catch((e) => {
              const result = actorInstance.update(JSON.stringify({ type: "publish.error", error: e.message }));
              if (actorEl) actorEl.innerHTML = result.html;
            });
        }
        break;
      case "peer.connect":
        if (cmd.room) handlePeerConnect(cmd.room, actorInstance, actorEl);
        break;
      case "peer.send":
        if (cmd.payload) handlePeerSend(cmd.payload);
        break;
      case "peer.disconnect":
        handlePeerDisconnect();
        break;
      case "agent.state.sync":
        if (cmd.delta) {
          fetch("/api/agent/state", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ delta: cmd.delta }),
          }).catch(() => {});
        }
        break;
      case "inference.complete":
        handleInferenceComplete(cmd, actorInstance, actorEl);
        break;
      case "inference.load":
        ensureInferenceBridge().then((bridge) => {
          if (bridge) bridge.loadModel(cmd.model || undefined);
        });
        break;
      case "inference.interrupt":
        ensureInferenceBridge().then((bridge) => {
          if (bridge) bridge.interruptInference();
        });
        break;
      case "agent.ask":
        // Surface (ai-chat, etc.) forwards user instruction to the worker
        // agent via agent_client. No more platform-event dispatch.
        if (cmd.instruction) {
          import("/runner/agent_client.js").then((agent) => agent.ask(cmd.instruction)).catch(() => {});
        }
        break;
      case "agent.consent":
        // Surface's consent button → worker agent loads the model.
        import("/runner/agent_client.js").then((agent) => agent.consent()).catch(() => {});
        break;
      case "actor.invoke":
        if (cmd.targetActor && cmd.event) {
          const target = _actorInstances.find((e) => e.actorId === cmd.targetActor);
          if (target) {
            try {
              const r = target.instance.update(JSON.stringify(cmd.event));
              target.element.innerHTML = r.html;
              processCommands(r.commands, target.instance, target.element, target.autonomy);
              if (cmd.toolCallId) {
                const summary = extractTextSummary(r.html, 200);
                dispatchPlatformEvent({
                  type: "agent.tool.result",
                  toolCallId: cmd.toolCallId,
                  actorId: cmd.targetActor,
                  result: summary,
                  ok: true,
                });
              }
            } catch (e) {
              if (cmd.toolCallId) {
                dispatchPlatformEvent({
                  type: "agent.tool.result",
                  toolCallId: cmd.toolCallId,
                  actorId: cmd.targetActor,
                  result: e.message || "Actor error",
                  ok: false,
                });
              }
            }
          } else {
            console.warn(`[edgebox] actor.invoke target "${cmd.targetActor}" not found`);
            if (cmd.toolCallId) {
              dispatchPlatformEvent({
                type: "agent.tool.result",
                toolCallId: cmd.toolCallId,
                actorId: cmd.targetActor,
                result: "Actor not found",
                ok: false,
              });
            }
          }
        }
        break;
      case "manifest.fetch":
        if (cmd.username) {
          fetch(`/@${cmd.username}/manifest`)
            .then((r) => r.json())
            .then((data) => dispatchPlatformEvent({
              type: "manifest.result", requestId: cmd.requestId, username: cmd.username, manifest: data
            }))
            .catch((e) => dispatchPlatformEvent({
              type: "manifest.error", requestId: cmd.requestId, error: e.message
            }));
        }
        break;
    }
}

/**
 * Lazy-load the inference bridge module.
 */
async function ensureInferenceBridge() {
  if (_inferenceBridge) return _inferenceBridge;
  try {
    _inferenceBridge = await import("/runner/inference_bridge.js");
    _inferenceBridge.setEventCallback(handleInferenceEvent);
    return _inferenceBridge;
  } catch {
    return null;
  }
}

/**
 * Handle inference.complete command: track the request and forward to bridge.
 */
async function handleInferenceComplete(cmd, actorInstance, actorEl) {
  const bridge = await ensureInferenceBridge();
  if (!bridge) return;

  const requestId = cmd.requestId || `inf-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // Track which actor made this request so we can route results back
  _inferenceRequests.set(requestId, { actorInstance, actorEl });

  bridge.requestInference({
    requestId,
    prompt: cmd.prompt,
    messages: cmd.messages,
    options: cmd.options,
  });
}

/**
 * Handle messages from the inference Worker, routing them back to the requesting actor.
 */
function handleInferenceEvent(msg) {
  if (!msg || !msg.type) return;

  // Status events go to all actors that consume inference.*
  if (msg.type === "status" || msg.type === "load.progress" || msg.type === "load.ready" || msg.type === "load.error") {
    const status = msg.type === "load.ready" ? "ready" : msg.type === "load.error" ? "error" : "loading";
    const event = { type: "inference.status", status };
    if (msg.progress) event.progress = msg.progress;
    if (msg.error) event.error = msg.error;
    if (msg.mock !== undefined) event.mock = msg.mock;
    dispatchPlatformEvent(event);
    return;
  }

  // Token, result, error events go to the specific requesting actor
  const requestId = msg.requestId;
  if (!requestId) return;

  const entry = _inferenceRequests.get(requestId);
  if (!entry || !entry.actorInstance) return;

  const eventType = msg.type === "token" ? "inference.token"
    : msg.type === "result" ? "inference.result"
    : msg.type === "error" ? "inference.error"
    : null;

  if (!eventType) return;

  try {
    const event = { type: eventType, requestId };
    if (msg.token !== undefined) event.token = msg.token;
    if (msg.text !== undefined) event.text = msg.text;
    if (msg.done !== undefined) event.done = msg.done;
    if (msg.error !== undefined) event.error = msg.error;

    const result = entry.actorInstance.update(JSON.stringify(event));
    entry.actorEl.innerHTML = result.html;
    processCommands(result.commands, entry.actorInstance, entry.actorEl,
      _actorInstances.find((a) => a.instance === entry.actorInstance)?.autonomy || {});

    // Clean up completed/errored requests
    if (msg.done || msg.type === "error") {
      _inferenceRequests.delete(requestId);
    }
  } catch {}
}

// --- P2P Module (WebRTC DataChannel + SSE Signaling) ---

let _peerRoom = null;
let _peerConnection = null;
let _dataChannel = null;
let _eventSource = null;
let _peerActorInstance = null;
let _peerActorEl = null;
let _peerActorAutonomy = {};
let _isInitiator = false;
let _peerOpponentName = "";

const RTC_CONFIG = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }] };

function cleanupPeer() {
  if (_dataChannel) { try { _dataChannel.close(); } catch {} _dataChannel = null; }
  if (_peerConnection) { try { _peerConnection.close(); } catch {} _peerConnection = null; }
  if (_eventSource) { _eventSource.close(); _eventSource = null; }
  if (_peerRoom) {
    fetch("/api/signal/leave", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room: _peerRoom }),
    }).catch(() => {});
  }
  _peerRoom = null;
  _peerActorInstance = null;
  _peerActorEl = null;
}

async function handlePeerConnect(room, actorInstance, actorEl) {
  // Clean up any existing connection
  cleanupPeer();
  _peerRoom = room;
  _peerActorInstance = actorInstance;
  _peerActorEl = actorEl;
  // Look up autonomy for this actor from instances
  const peerEntry = _actorInstances.find((e) => e.instance === actorInstance);
  _peerActorAutonomy = peerEntry ? peerEntry.autonomy : {};

  // Check if anyone else is already in the room
  const joinResp = await fetch("/api/signal/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room }),
  });
  const joinData = await joinResp.json();

  // Initiator = nobody else in the room yet. Joiner = peers already present.
  _isInitiator = !joinData.peers || joinData.peers.length === 0;

  // Open SSE — this calls joinRoom() on the server, which broadcasts peer.joined
  _eventSource = new EventSource(`/api/signal/events?room=${encodeURIComponent(room)}`);
  _eventSource.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    handleSignalMessage(msg);
  };

  // The initiator waits for peer.joined (handled in handleSignalMessage).
  // The joiner waits for the initiator's offer (also handled in handleSignalMessage).
}

function createPeerConnection(createOffer) {
  _peerConnection = new RTCPeerConnection(RTC_CONFIG);

  // ICE candidates → send to peer via signaling
  _peerConnection.onicecandidate = (e) => {
    if (e.candidate) {
      fetch("/api/signal/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: _peerRoom, type: "ice-candidate", payload: e.candidate }),
      }).catch(() => {});
    }
  };

  if (createOffer) {
    // Create DataChannel (offerer creates it)
    _dataChannel = _peerConnection.createDataChannel("actors");
    setupDataChannel(_dataChannel);

    _peerConnection.createOffer().then((offer) => {
      _peerConnection.setLocalDescription(offer);
      fetch("/api/signal/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: _peerRoom, type: "offer", payload: offer }),
      }).catch(() => {});
    });
  } else {
    // Answerer receives DataChannel
    _peerConnection.ondatachannel = (e) => {
      _dataChannel = e.channel;
      setupDataChannel(_dataChannel);
    };
  }
}

function setupDataChannel(dc) {
  dc.onopen = () => {
    if (_peerActorInstance && _peerActorEl) {
      const mySymbol = _isInitiator ? 1 : 2;
      const r = _peerActorInstance.update(JSON.stringify({
        type: "peer.connected",
        mySymbol,
        opponent: _peerOpponentName || "Opponent",
      }));
      _peerActorEl.innerHTML = r.html;
      processCommands(r.commands, _peerActorInstance, _peerActorEl, _peerActorAutonomy);
    }
  };

  dc.onmessage = (e) => {
    if (_peerActorInstance && _peerActorEl) {
      let payload;
      try { payload = JSON.parse(e.data); } catch { payload = e.data; }
      const r = _peerActorInstance.update(JSON.stringify({ type: "peer.message", payload }));
      _peerActorEl.innerHTML = r.html;
      processCommands(r.commands, _peerActorInstance, _peerActorEl, _peerActorAutonomy);
    }
  };

  dc.onclose = () => {
    if (_peerActorInstance && _peerActorEl) {
      const r = _peerActorInstance.update(JSON.stringify({ type: "peer.disconnected" }));
      _peerActorEl.innerHTML = r.html;
    }
  };
}

async function handleSignalMessage(msg) {
  if (msg.type === "peer.joined") {
    _peerOpponentName = msg.from || "Opponent";
    if (_isInitiator && !_peerConnection) {
      // New peer joined our room — create connection (initiator sends offer)
      createPeerConnection(true);
    }
  }

  if (msg.type === "offer" && msg.payload) {
    if (msg.from) _peerOpponentName = msg.from;
    if (!_peerConnection) createPeerConnection(false);
    await _peerConnection.setRemoteDescription(new RTCSessionDescription(msg.payload));
    const answer = await _peerConnection.createAnswer();
    await _peerConnection.setLocalDescription(answer);
    fetch("/api/signal/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room: _peerRoom, type: "answer", payload: answer }),
    }).catch(() => {});
  }

  if (msg.type === "answer" && msg.payload && _peerConnection) {
    await _peerConnection.setRemoteDescription(new RTCSessionDescription(msg.payload));
  }

  if (msg.type === "ice-candidate" && msg.payload && _peerConnection) {
    await _peerConnection.addIceCandidate(new RTCIceCandidate(msg.payload)).catch(() => {});
  }

  if (msg.type === "peer.left") {
    if (_peerActorInstance && _peerActorEl) {
      const r = _peerActorInstance.update(JSON.stringify({ type: "peer.disconnected" }));
      _peerActorEl.innerHTML = r.html;
    }
  }
}

function handlePeerSend(payload) {
  if (_dataChannel && _dataChannel.readyState === "open") {
    _dataChannel.send(JSON.stringify(payload));
  }
}

function handlePeerDisconnect() {
  cleanupPeer();
}

/**
 * Dispatch a platform event to all actors whose consumes declarations match.
 * Supports wildcards: "platform.*" matches "platform.visitor".
 */
/**
 * Strip HTML tags and collapse whitespace to produce a plain-text summary.
 */
function extractTextSummary(html, maxLen) {
  const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen - 3) + "...";
}

function dispatchPlatformEvent(event) {
  if (!event || !event.type) return;
  let delivered = 0;
  for (const entry of _actorInstances) {
    if (!entry.consumes || entry.consumes.length === 0) continue;
    const matches = entry.consumes.some((c) =>
      c === event.type || (c.endsWith(".*") && event.type.startsWith(c.slice(0, -1)))
    );
    if (!matches) continue;
    delivered++;
    try {
      const result = entry.instance.update(JSON.stringify(event));
      entry.element.innerHTML = result.html;
      processCommands(result.commands, entry.instance, entry.element, entry.autonomy);
    } catch (e) {
      console.warn(`[edgebox] Actor ${entry.actorId} failed on ${event.type}:`, e.message);
    }
  }
  if (delivered === 0 && event.type.startsWith("agent.")) {
    console.warn(`[edgebox] Event ${event.type} had no consumers`);
  }
}

// --- Equipped-actor tool invocation ----------------------------------------
//
// When the agent emits `CALL my.<actor>.<skill>`, the request comes through
// the worker → main-thread bridge and lands here. We resolve the actor
// against the viewer's equipped registry (viewer_actors.js), run update(),
// and — depending on the actor's declared `placement` — either surface
// the rendered HTML in the workspace tool slot (for interactive actors
// like tictactoe) or run headless and send only the text summary back
// (for action tools like compose.publish).
async function handleEquippedToolCall(agent, toolCallId, actorId, event) {
  let va;
  try {
    va = await import("/runner/viewer_actors.js");
  } catch {
    agent.sendToolResult({ toolCallId, actorId, result: "Equipped registry unavailable", ok: false });
    return;
  }
  if (!va.has(actorId)) {
    agent.sendToolResult({ toolCallId, actorId, result: `You don't have ${actorId} equipped`, ok: false });
    return;
  }
  const instance = await va.resolve(actorId);
  if (!instance) {
    agent.sendToolResult({ toolCallId, actorId, result: `Failed to load equipped actor ${actorId}`, ok: false });
    return;
  }
  try {
    const r = instance.update(JSON.stringify(event || {}));
    const placement = va.placementOf(actorId);
    if (placement === "workspace" || placement === "both") {
      // Render into the workspace tool slot. If slot is already showing
      // this actor, just repaint; otherwise mount fresh with event wiring
      // back to the same instance.
      try {
        const ws = await import("/runner/workspace.js");
        const meta = va.getMetadata(actorId);
        const title = (meta && meta.name) || actorId;
        if (ws.getActiveToolId() === actorId) {
          ws.repaintTool(actorId, r.html);
        } else {
          ws.mountTool({
            actorId,
            title,
            html: r.html,
            onEvent: (evt) => {
              // User-generated events within the tool slot (clicks, inputs)
              // run against the same equipped ActorInstance. Return the new
              // HTML so workspace can repaint inline.
              try {
                const rr = instance.update(JSON.stringify(evt));
                // Equipped source — viewer's own actor, honor declared
                // autonomy with "auto" default.
                const meta2 = va.getMetadata(actorId);
                processCommands(rr.commands, instance, null, meta2 ? meta2.autonomy : null, "equipped");
                return { html: rr.html };
              } catch (err) {
                console.warn("[equipped tool] event dispatch failed:", err);
                return { html: null };
              }
            },
          });
        }
      } catch (err) {
        console.warn("[equipped tool] workspace mount failed, degrading to headless:", err);
      }
    }
    // Command side-effects (matter.publish etc) still fire for headless
    // actors — we just don't surface their UI. Pass null element since
    // there's nothing on the page for them. source="equipped" so the
    // autonomy resolver trusts the viewer's own manifest declarations.
    const meta = va.getMetadata(actorId);
    processCommands(r.commands, instance, null, meta ? meta.autonomy : null, "equipped");
    const summary = extractTextSummary(r.html, 200);
    agent.sendToolResult({ toolCallId, actorId, result: summary, ok: true });
  } catch (e) {
    agent.sendToolResult({ toolCallId, actorId, result: e.message || "Actor error", ok: false });
  }
}

// --- Runtime agent main-thread bridges --------------------------------------
//
// Three pieces of plumbing between main thread and the worker-resident agent:
//
// 1. tool_request handler — the agent asks us to invoke an actor on the
//    current page; we resolve targetActor, run update, extract a text
//    summary, send agent.tool_result back.
// 2. onTell → platform event — the agent's assistant replies become
//    platform events so any actor consuming "agent.tell" sees them.
// 3. onStatus → platform event — modelStatus/phase/generating updates are
//    broadcast as "agent.status" platform events + "load.progress"/
//    "load.error" for surfaces that render progress detail.
let _agentBridgeInstalled = false;
async function ensureAgentToolHandler() {
  if (_agentBridgeInstalled) return;
  _agentBridgeInstalled = true;
  try {
    const agent = await import("/runner/agent_client.js");
    agent.onToolRequest(async (req) => {
      const { toolCallId, targetActor, event } = req || {};
      if (!toolCallId) return;

      // targetActor is namespace-prefixed: `my.<id>` → viewer's equipped
      // registry (follows them across nav); `page.<id>` → current page's
      // mounted actors. Unknown prefix falls through to the legacy path
      // (bare id against _actorInstances) for backward compat with older
      // agent wasms that haven't been rebuilt yet.
      let namespace = null;
      let actorId = targetActor || "";
      if (actorId.startsWith("my.")) { namespace = "my"; actorId = actorId.slice(3); }
      else if (actorId.startsWith("page.")) { namespace = "page"; actorId = actorId.slice(5); }

      if (namespace === "my") {
        await handleEquippedToolCall(agent, toolCallId, actorId, event);
        return;
      }

      // page.* (or legacy unprefixed) — resolve against currently-mounted
      // actors on the visible page.
      const target = _actorInstances.find((e) => e.actorId === actorId);
      if (!target) {
        const msg = namespace === "page"
          ? `Actor not mounted on this page: ${actorId}`
          : `Actor not found: ${actorId}`;
        agent.sendToolResult({ toolCallId, actorId, result: msg, ok: false });
        return;
      }
      try {
        const r = target.instance.update(JSON.stringify(event || {}));
        target.element.innerHTML = r.html;
        processCommands(r.commands, target.instance, target.element, target.autonomy);
        const summary = extractTextSummary(r.html, 200);
        agent.sendToolResult({ toolCallId, actorId, result: summary, ok: true });
      } catch (e) {
        agent.sendToolResult({ toolCallId, actorId, result: e.message || "Actor error", ok: false });
      }
    });
    // Tell from the agent → dispatch as platform event so ai-chat (and any
    // other consumer of agent.tell) sees it.
    agent.onTell((text, role) => {
      dispatchPlatformEvent({ type: "agent.tell", text, role });
    });
    // Status updates from the agent → fan out as two events:
    //   agent.status  — phase/modelStatus/generating for surfaces showing
    //                   model + reasoning state
    //   load.progress / load.error — bridged from underlying inference
    //                   lifecycle (relayed through agent_client) so ai-chat
    //                   can render consent + progress inline
    agent.onStatus((status, raw) => {
      dispatchPlatformEvent({
        type: "agent.status",
        phase: status.phase,
        modelStatus: status.modelStatus,
        generating: status.generating,
      });
      if (raw && (raw.type === "load.progress" || raw.type === "load.error")) {
        dispatchPlatformEvent(raw);
      }
    });
  } catch (err) {
    console.warn("[edgebox] agent bridge setup failed:", err);
  }
}
// Export cleanup functions for SPA lifecycle (app.js calls these on navigation)
export { cleanupAudio, cleanupActors, cleanupPeer, dispatchPlatformEvent };
