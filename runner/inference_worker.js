/**
 * Inference Worker — runs LLM inference off the main thread.
 *
 * Protocol (postMessage JSON):
 *   Main→Worker: { type: "check" }
 *                 { type: "load", model?, dtype? }
 *                 { type: "generate", requestId, messages?, prompt?, options? }
 *                 { type: "interrupt" }
 *   Worker→Main: { type: "status", webgpu, modelLoaded }
 *                 { type: "load.progress", progress }
 *                 { type: "load.ready" }
 *                 { type: "load.error", error }
 *                 { type: "token", requestId, token }
 *                 { type: "result", requestId, text, done: true }
 *                 { type: "error", requestId, error }
 *
 * Mock mode: when WebGPU is unavailable, echoes the prompt back word-by-word
 * with delays. This enables full pipeline testing without a GPU.
 *
 * NOTE: We format prompts manually instead of using apply_chat_template()
 * because the bundled @huggingface/jinja has a bug with Gemma 4's template
 * ("Unknown ArrayValue filter: trim"). Manual formatting is safe since we
 * control the input and only do text (no vision/audio).
 */

import { createActor } from "./actor_runtime.js";

const DEFAULT_MODEL = "onnx-community/gemma-4-E2B-it-ONNX";
const CDN_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.0.1";
const AGENT_WASM_URL = "/runner/agent.wasm";

let _model = null;
let _tokenizer = null;
let _transformers = null; // cached module reference
let _stoppingCriteria = null; // InterruptableStoppingCriteria instance
let _mockMode = false;
let _loading = false; // true while model is loading
let _pendingGenerations = []; // queued generate requests while loading

// Detect WebGPU support inside the Worker
const _hasWebGPU = typeof navigator !== "undefined" && !!navigator.gpu;

// --- Agent runtime ----------------------------------------------------------
//
// The agent brain runs here, in the same worker as the model, so its
// inference.complete commands become local function calls rather than
// postMessage round-trips. State persists across navigation via IndexedDB
// (keyed by handle); per-page context (actors, pageData) is refreshed by
// re-instantiating the wasm actor with config.restoredState on each nav.

const DB_NAME = "linkbox-agent";
const DB_STORE = "state";

let _agentInstance = null;
let _agentHandle = null;
let _agentLastConfig = null; // { pageData, actors, url, owner }
let _agentPersistTimer = null;
let _agentDrivenRequests = new Set(); // requestIds whose results route back into the agent
let _agentWasmBytes = null; // cached per worker lifetime

// Cold-start queue: events/asks that arrive before the agent wasm finishes
// loading. Drained synchronously after instantiateAgent resolves. Without
// this, the first platform.visitor after SPA bootstrap silently disappears
// because handleAgentUpdate early-returns on !_agentInstance.
const AGENT_PREBOOT_MAX = 50;
let _agentPrebootQueue = [];
function enqueuePreboot(entry) {
  _agentPrebootQueue.push(entry);
  if (_agentPrebootQueue.length > AGENT_PREBOOT_MAX) {
    const dropped = _agentPrebootQueue.shift();
    console.warn("[agent] preboot queue overflow — dropped", dropped && dropped.type);
  }
}
function drainPreboot() {
  if (_agentPrebootQueue.length === 0) return;
  const q = _agentPrebootQueue;
  _agentPrebootQueue = [];
  for (const entry of q) {
    try { handleAgentUpdate(entry); } catch (err) {
      console.error("[agent] preboot drain failed:", entry && entry.type, err);
    }
  }
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (!msg || !msg.type) return;

  switch (msg.type) {
    case "check":
      self.postMessage({
        type: "status",
        webgpu: _hasWebGPU,
        modelLoaded: !!_model,
        mock: !_hasWebGPU,
      });
      break;

    case "load":
      await handleLoad(msg.model || DEFAULT_MODEL, msg.dtype || "q4");
      break;

    case "generate":
      if (_loading) {
        _pendingGenerations.push(msg);
      } else {
        await handleGenerate(msg);
      }
      break;

    case "interrupt":
      if (_stoppingCriteria) {
        _stoppingCriteria.interrupt();
      }
      break;

    case "agent.init":
      await handleAgentInit(msg);
      break;
    case "agent.config":
      await handleAgentConfig(msg);
      break;
    case "agent.event":
      if (_agentInstance) handleAgentUpdate(msg.event);
      else if (msg.event) enqueuePreboot(msg.event);
      break;
    case "agent.ask": {
      const evt = { type: "agent.ask", instruction: msg.instruction || "" };
      if (_agentInstance) handleAgentUpdate(evt);
      else enqueuePreboot(evt);
      break;
    }
    case "agent.tool_result": {
      const evt = {
        type: "agent.tool.result",
        toolCallId: msg.toolCallId,
        actorId: msg.actorId,
        result: msg.result,
        ok: msg.ok,
      };
      if (_agentInstance) handleAgentUpdate(evt);
      else enqueuePreboot(evt);
      break;
    }
    case "agent.consent":
      if (_agentInstance) {
        handleAgentUpdate({ type: "click", target: "consent" });
      } else {
        enqueuePreboot({ type: "click", target: "consent" });
      }
      break;
    case "agent.reset":
      await handleAgentReset(msg.scope || "memory");
      break;
    case "agent.snapshot":
      emitAgentSnapshot(msg.correlationId);
      break;
  }
};

// Fans a load.* lifecycle event to the main thread AND to the agent wasm
// as an `inference.status` event so the agent's internal state.model_status
// + state.model_ready stay in sync with what `_model` actually is. Without
// this, the agent's ReAct prompt (which checks model_ready) would think the
// model is off even while it's happily running inference for the agent.
function postLoadEvent(msg) {
  self.postMessage(msg);
  if (!_agentInstance) return;
  if (msg.type === "load.progress") {
    handleAgentUpdate({ type: "inference.status", progress: msg.progress });
  } else if (msg.type === "load.ready") {
    handleAgentUpdate({ type: "inference.status", status: "ready" });
  } else if (msg.type === "load.error") {
    handleAgentUpdate({ type: "inference.status", status: "error", error: msg.error });
  }
}

async function handleLoad(modelId, dtype) {
  if (!_hasWebGPU) {
    _mockMode = true;
    postLoadEvent({ type: "load.ready", mock: true });
    drainPendingGenerations();
    return;
  }

  _loading = true;

  try {
    // Stage 1: Import transformers.js from CDN
    console.log("[inference] Stage 1: Importing transformers.js from", CDN_URL);
    postLoadEvent({ type: "load.progress", progress: { stage: "importing", status: "Importing transformers.js library..." } });

    let importStart = Date.now();
    _transformers = await import(CDN_URL);
    console.log("[inference] Import complete in", Date.now() - importStart, "ms");
    console.log("[inference] Available exports:", Object.keys(_transformers).slice(0, 20).join(", "), "...");

    const {
      AutoTokenizer,
      Gemma4ForConditionalGeneration,
      InterruptableStoppingCriteria,
    } = _transformers;

    console.log("[inference] AutoTokenizer:", typeof AutoTokenizer);
    console.log("[inference] Gemma4ForConditionalGeneration:", typeof Gemma4ForConditionalGeneration);
    console.log("[inference] InterruptableStoppingCriteria:", typeof InterruptableStoppingCriteria);

    _stoppingCriteria = new InterruptableStoppingCriteria();

    // Stage 2: Load tokenizer
    console.log("[inference] Stage 2: Loading tokenizer for", modelId);
    postLoadEvent({ type: "load.progress", progress: { stage: "tokenizer", status: "Loading tokenizer..." } });
    _tokenizer = await AutoTokenizer.from_pretrained(modelId);
    console.log("[inference] Tokenizer loaded");

    // Stage 3: Load model (this is the big download ~3GB)
    console.log("[inference] Stage 3: Loading model", modelId, "dtype:", dtype);
    postLoadEvent({ type: "load.progress", progress: { stage: "model", status: "Downloading model weights (~3 GB)..." } });
    _model = await Gemma4ForConditionalGeneration.from_pretrained(modelId, {
      dtype,
      device: "webgpu",
      progress_callback: (progress) => {
        if (progress.status === "progress") {
          // Only log occasionally to avoid flooding
          const pct = progress.total ? Math.round((progress.loaded / progress.total) * 100) : 0;
          if (pct % 10 === 0) console.log("[inference] Download:", progress.file, pct + "%");
        } else {
          console.log("[inference] Progress:", progress.status, progress.file || "");
        }
        postLoadEvent({ type: "load.progress", progress: { ...progress, stage: "model" } });
      },
    });
    console.log("[inference] Model loaded");

    // Stage 4: Warmup — compile WebGPU shaders
    console.log("[inference] Stage 4: Warmup (shader compilation)");
    postLoadEvent({ type: "load.progress", progress: { stage: "warmup", status: "Compiling WebGPU shaders..." } });
    const warmupInputs = buildInputs(null, "hi");
    console.log("[inference] Warmup input keys:", Object.keys(warmupInputs));
    await _model.generate({
      ...warmupInputs,
      max_new_tokens: 1,
    });

    console.log("[inference] Warmup complete — model ready");
    _loading = false;
    postLoadEvent({ type: "load.ready", mock: false });
    drainPendingGenerations();
  } catch (err) {
    console.error("[inference] Load failed:", err);
    console.error("[inference] Stack:", err.stack || "no stack");
    _loading = false;
    _mockMode = true;
    postLoadEvent({ type: "load.error", error: err.message || String(err) });
    drainPendingGenerations();
  }
}

async function drainPendingGenerations() {
  const pending = _pendingGenerations.splice(0);
  for (const msg of pending) {
    await handleGenerate(msg);
  }
}

/**
 * Build tokenized inputs from messages using apply_chat_template.
 *
 * The jinja "Unknown ArrayValue filter: trim" bug triggers when content is
 * an array [{type: "text", text: "..."}]. Workaround: always pass content
 * as plain strings, which the template handles correctly.
 */
function buildInputs(messages, prompt) {
  // Normalize messages: ensure content is always a plain string
  let chatMessages;
  if (messages && messages.length > 0) {
    chatMessages = messages.map((m) => ({
      role: m.role || "user",
      content: typeof m.content === "string" ? m.content
        : Array.isArray(m.content) ? m.content.map((c) => c.text || "").join(" ")
        : String(m.content || ""),
    }));
  } else {
    chatMessages = [{ role: "user", content: prompt || "" }];
  }

  console.log("[inference] Chat messages:", JSON.stringify(chatMessages.map((m) => ({ role: m.role, len: m.content.length }))));

  const templatePrompt = _tokenizer.apply_chat_template(chatMessages, {
    tokenize: false,
    add_generation_prompt: true,
  });

  console.log("[inference] Template prompt (first 200 chars):", templatePrompt.slice(0, 200));

  const inputs = _tokenizer(templatePrompt, { return_tensor: true });
  return inputs;
}

async function handleGenerate(msg) {
  const { requestId, prompt, messages, options } = msg;
  if (!requestId) return;

  if (_stoppingCriteria) _stoppingCriteria.reset();

  if (_mockMode || !_model) {
    let echoText = prompt || "";
    if (!echoText && messages && messages.length > 0) {
      const last = messages[messages.length - 1];
      echoText = typeof last.content === "string" ? last.content : (last.content || "");
    }
    await mockGenerate(requestId, echoText);
    return;
  }

  try {
    const inputs = buildInputs(messages, prompt);

    const maxTokens = (options && options.max_tokens) || 256;

    // TextStreamer callback receives INCREMENTAL text pieces.
    // We accumulate and send running total so the actor always has full text.
    let fullText = "";
    const { TextStreamer } = _transformers;

    const isAgentDriven = _agentDrivenRequests.has(requestId);
    const streamer = new TextStreamer(_tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (piece) => {
        fullText += piece;
        if (isAgentDriven) {
          // Route tokens back into the agent wasm — no main-thread hop.
          handleAgentUpdate({ type: "inference.token", requestId, token: fullText });
        } else {
          self.postMessage({ type: "token", requestId, token: fullText });
        }
      },
    });

    console.log("[inference] Generating with", inputs.input_ids?.dims || "unknown", "tokens, max:", maxTokens);
    await _model.generate({
      ...inputs,
      max_new_tokens: maxTokens,
      do_sample: !!(options && options.temperature),
      temperature: (options && options.temperature) || undefined,
      streamer,
      stopping_criteria: _stoppingCriteria,
    });

    if (isAgentDriven) {
      _agentDrivenRequests.delete(requestId);
      handleAgentUpdate({ type: "inference.result", requestId, text: fullText, done: true });
    } else {
      self.postMessage({ type: "result", requestId, text: fullText, done: true });
    }
  } catch (err) {
    if (_agentDrivenRequests.has(requestId)) {
      _agentDrivenRequests.delete(requestId);
      handleAgentUpdate({ type: "inference.error", requestId, error: err.message || String(err) });
    } else {
      self.postMessage({ type: "error", requestId, error: err.message || String(err) });
    }
  }
}

/**
 * Mock generation: echo the prompt back word-by-word with delays.
 */
async function mockGenerate(requestId, text) {
  const words = (text || "Echo: no prompt provided").split(/\s+/);
  const isAgentDriven = _agentDrivenRequests.has(requestId);
  let accumulated = "";

  for (const word of words) {
    if (_stoppingCriteria && _stoppingCriteria.interrupted) return;
    accumulated += (accumulated ? " " : "") + word;
    if (isAgentDriven) {
      handleAgentUpdate({ type: "inference.token", requestId, token: accumulated });
    } else {
      self.postMessage({ type: "token", requestId, token: accumulated });
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  if (isAgentDriven) {
    _agentDrivenRequests.delete(requestId);
    handleAgentUpdate({ type: "inference.result", requestId, text: accumulated, done: true });
  } else {
    self.postMessage({ type: "result", requestId, text: accumulated, done: true });
  }
}

// --- Agent handlers ---------------------------------------------------------

async function handleAgentInit(msg) {
  _agentHandle = msg.handle || null;
  try {
    if (!_agentWasmBytes) {
      const resp = await fetch(AGENT_WASM_URL);
      _agentWasmBytes = await resp.arrayBuffer();
    }
    const restored = _agentHandle ? await loadPersistedState(_agentHandle) : null;
    await instantiateAgent({ restoredState: restored });
    emitAgentStatus();
  } catch (err) {
    console.error("[agent] init failed:", err);
  }
}

async function handleAgentConfig(msg) {
  _agentLastConfig = {
    pageData: msg.pageData || null,
    actors: msg.actors || [],
    equippedActors: msg.equippedActors || [],
    url: msg.url || null,
    owner: msg.owner || null,
  };
  if (!_agentInstance) {
    // Worker is still booting. The stored config will be picked up by
    // the first instantiate via buildAgentConfig once agent.init's fetch
    // completes.
    return;
  }
  // Mutate in place via an event the agent consumes. The wasm instance
  // lives for the entire SPA session — no serialize/re-instantiate churn,
  // no race windows. Everything except owner_* + page_directory is
  // preserved intact. equipped_directory refreshes too (cheap; handles
  // the case where the viewer installed a new actor mid-session).
  handleAgentUpdate({
    type: "platform.page_context",
    username: _agentHandle || "",
    pageOwner: msg.owner || "",
    actors: msg.actors || [],
    equippedActors: msg.equippedActors || [],
    pageData: msg.pageData || {},
  });
}

function handleAgentUpdate(event) {
  if (!_agentInstance) return;
  try {
    const result = _agentInstance.update(JSON.stringify(event));
    processAgentCommands(result.commands || []);
    schedulePersist();
    // For status-impacting events, emit a status ping so surfaces see phase
    // transitions. (Cheap — just reads a few fields from state JSON.)
    emitAgentStatus();
  } catch (err) {
    console.error("[agent] update failed:", event && event.type, err);
  }
}

function processAgentCommands(commands) {
  for (const cmd of commands) {
    if (!cmd || !cmd.type) continue;
    switch (cmd.type) {
      case "inference.complete":
        if (cmd.requestId) {
          _agentDrivenRequests.add(cmd.requestId);
          if (_loading) {
            _pendingGenerations.push({
              type: "generate",
              requestId: cmd.requestId,
              prompt: cmd.prompt,
              messages: cmd.messages,
              options: cmd.options,
            });
          } else {
            handleGenerate({
              requestId: cmd.requestId,
              prompt: cmd.prompt,
              messages: cmd.messages,
              options: cmd.options,
            });
          }
        }
        break;
      case "inference.load":
        if (!_model && !_loading) {
          handleLoad(DEFAULT_MODEL, "q4");
        }
        break;
      case "inference.interrupt":
        if (_stoppingCriteria) _stoppingCriteria.interrupt();
        break;
      case "agent.tell":
        self.postMessage({
          type: "agent.tell",
          text: cmd.text || "",
          role: cmd.role || "assistant",
        });
        break;
      case "actor.invoke":
        // Tool request to a non-agent actor. The main thread resolves it
        // against currently-mounted actors and sends back agent.tool_result.
        self.postMessage({
          type: "agent.tool_request",
          toolCallId: cmd.toolCallId || "",
          targetActor: cmd.targetActor || "",
          event: cmd.event || {},
        });
        break;
      case "matter.publish":
        // Bubble up so main thread can POST /api/matter as it does for
        // any actor's matter.publish.
        self.postMessage({ type: "agent.command", command: cmd });
        break;
      default:
        self.postMessage({ type: "agent.command", command: cmd });
    }
  }
}

async function handleAgentReset(scope) {
  if (!_agentHandle) return;
  if (scope === "all") {
    await deletePersistedState(_agentHandle);
    await instantiateAgent({ restoredState: null });
  } else {
    // "memory" — clear scratch, history, entries, observations.
    // Easiest way: synthesize a new state that preserves identity but blanks memory.
    const cur = readAgentStateJson();
    if (cur) {
      try {
        const obj = JSON.parse(cur);
        obj.scratch = "";
        obj.action_history = [];
        obj.entries = [];
        obj.observations = [];
        obj.tool_results = [];
        obj.user_context = "";
        await instantiateAgent({ restoredState: obj });
      } catch (err) {
        console.error("[agent] reset memory parse failed:", err);
      }
    }
  }
  emitAgentStatus();
}

function emitAgentSnapshot(correlationId) {
  if (!_agentInstance) {
    self.postMessage({ type: "agent.state_snapshot", correlationId, state: null });
    return;
  }
  const json = readAgentStateJson();
  let parsed = null;
  try { parsed = json ? JSON.parse(json) : null; } catch {}
  self.postMessage({ type: "agent.state_snapshot", correlationId, state: parsed });
}

function emitAgentStatus() {
  if (!_agentInstance) return;
  const json = readAgentStateJson();
  let state = null;
  try { state = json ? JSON.parse(json) : null; } catch {}
  if (!state) return;
  // _model and _loading are the ground truth for what's happening in THIS
  // worker session. state.model_{ready,status} may be stale after rehydrate
  // from IndexedDB (e.g. prior session had the model loaded but this worker
  // hasn't loaded it yet). When they diverge, trust the worker globals.
  let modelStatus;
  if (_model) {
    modelStatus = "ready";
  } else if (_loading) {
    // Report the agent's current load stage if it has one, else generic loading.
    const stage = state.model_status;
    modelStatus = stage && stage !== "off" && stage !== "idle" && stage !== "ready"
      ? stage
      : "loading";
  } else if (state.model_status === "error") {
    modelStatus = "error";
  } else {
    modelStatus = "off";
  }
  self.postMessage({
    type: "agent.status",
    phase: state.phase || "idle",
    modelStatus,
    generating: !!state.generating,
  });
}

async function instantiateAgent({ restoredState }) {
  if (!_agentWasmBytes) return;
  // Create the new instance BEFORE tearing down the old one so there's
  // never a window where _agentInstance is null and snapshot/ask calls
  // would otherwise fail. This matters during per-nav re-instantiation.
  const cfg = buildAgentConfig(restoredState);
  const next = await createActor(_agentWasmBytes, JSON.stringify(cfg));
  const old = _agentInstance;
  _agentInstance = next;
  if (old) {
    try { old.destroy(); } catch {}
  }
  // Flush any events that arrived before the wasm finished loading.
  // Safe to call unconditionally — no-op when the queue is empty.
  drainPreboot();
}

function buildAgentConfig(restoredState) {
  const last = _agentLastConfig || {};
  const owner = last.owner || _agentHandle || "";
  const cfg = {
    username: _agentHandle || "",
    pageOwner: owner,
    actors: last.actors || [],
    equippedActors: last.equippedActors || [],
    pageData: last.pageData || {},
  };
  if (restoredState) cfg.restoredState = restoredState;
  return cfg;
}

// Read the agent's current state as JSON from wasm linear memory.
// actor_sdk stores state as [len_u32_LE][json_bytes] at the state-handle ptr.
function readAgentStateJson() {
  if (!_agentInstance || !_agentInstance._stateHandle) return null;
  try {
    const memory = _agentInstance._exports.memory;
    const ptr = _agentInstance._stateHandle;
    const dv = new DataView(memory.buffer, ptr, 4);
    const len = dv.getUint32(0, true);
    if (len === 0 || len > 10_000_000) return null; // sanity guard
    const bytes = new Uint8Array(memory.buffer, ptr + 4, len);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function schedulePersist() {
  if (!_agentHandle) return;
  if (_agentPersistTimer) clearTimeout(_agentPersistTimer);
  _agentPersistTimer = setTimeout(async () => {
    _agentPersistTimer = null;
    const json = readAgentStateJson();
    if (!json) return;
    try {
      const obj = JSON.parse(json);
      await savePersistedState(_agentHandle, obj);
    } catch (err) {
      // Parse failure means state structure diverged; skip this cycle.
      console.warn("[agent] persist parse failed:", err);
    }
  }, 500);
}

// --- IndexedDB wrapper (worker-local) --------------------------------------

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("no indexedDB"));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadPersistedState(handle) {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(DB_STORE, "readonly");
      const req = tx.objectStore(DB_STORE).get(handle);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch { return null; }
}

async function savePersistedState(handle, value) {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).put(value, handle);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch { /* persist failure is non-fatal */ }
}

async function deletePersistedState(handle) {
  try {
    const db = await openDb();
    await new Promise((resolve) => {
      const tx = db.transaction(DB_STORE, "readwrite");
      tx.objectStore(DB_STORE).delete(handle);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch {}
}
