/**
 * Inference Bridge — main-thread singleton that manages the inference Worker.
 *
 * Lazy-spawns the Worker on first use. Routes Worker messages to a registered
 * callback (typically browser_runner.js dispatching events to actors).
 *
 * Works in both browser (with Worker) and Node.js (capability returns false).
 */

let _worker = null;
let _eventCallback = null;
let _webgpuAvailable = null;
let _modelLoaded = false;
let _loading = false;

// Detect environment: Node.js has no Worker constructor
const _isBrowser = typeof window !== "undefined" && typeof Worker !== "undefined";

function ensureWorker() {
  if (_worker) return _worker;
  if (!_isBrowser) return null;

  _worker = new Worker("/runner/inference_worker.js", { type: "module" });
  _worker.onmessage = (e) => {
    const msg = e.data;
    if (!msg || !msg.type) return;

    // Track internal state
    if (msg.type === "status") {
      _webgpuAvailable = msg.webgpu;
    } else if (msg.type === "load.ready") {
      _modelLoaded = true;
      _loading = false;
    } else if (msg.type === "load.error") {
      _loading = false;
    }

    // Forward to registered callback
    if (_eventCallback) _eventCallback(msg);
  };

  _worker.onerror = (err) => {
    if (_eventCallback) {
      _eventCallback({ type: "error", requestId: null, error: err.message || "Worker error" });
    }
  };

  // Initial capability check
  _worker.postMessage({ type: "check" });

  return _worker;
}

/**
 * Get current inference capability status.
 * Safe to call in Node.js (returns { available: false }).
 */
export function getInferenceCapability() {
  if (!_isBrowser) {
    return { available: false, webgpu: false, modelLoaded: false, loading: false };
  }
  return {
    available: _webgpuAvailable !== false, // true or null (unknown until check completes)
    webgpu: _webgpuAvailable === true,
    modelLoaded: _modelLoaded,
    loading: _loading,
  };
}

/**
 * Register a callback for all Worker messages.
 * The callback receives the raw message object from the Worker.
 */
export function setEventCallback(fn) {
  _eventCallback = fn;
}

/**
 * Explicitly pre-load the model. The Worker will report progress via
 * load.progress messages and load.ready when done.
 */
export function loadModel(modelId) {
  const w = ensureWorker();
  if (!w) return;
  _loading = true;
  w.postMessage({ type: "load", model: modelId || undefined });
}

/**
 * Request inference generation. Results arrive asynchronously via the
 * event callback as token/result/error messages.
 *
 * @param {Object} params
 * @param {string} params.requestId - Unique ID to correlate results
 * @param {string} [params.prompt] - Simple text prompt
 * @param {Array} [params.messages] - Chat messages array [{role, content}]
 * @param {Object} [params.options] - { max_tokens, temperature }
 */
export function requestInference({ requestId, prompt, messages, options }) {
  const w = ensureWorker();
  if (!w) {
    // No Worker available (Node.js) — report error immediately
    if (_eventCallback) {
      _eventCallback({ type: "error", requestId, error: "Inference not available in this environment" });
    }
    return;
  }

  // Auto-load model on first inference request
  if (!_modelLoaded && !_loading) {
    _loading = true;
    w.postMessage({ type: "load" });
  }

  w.postMessage({ type: "generate", requestId, prompt, messages, options });
}

/**
 * Interrupt any in-flight generation.
 */
export function interruptInference() {
  if (_worker) {
    _worker.postMessage({ type: "interrupt" });
  }
}
