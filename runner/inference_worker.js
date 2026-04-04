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

const DEFAULT_MODEL = "onnx-community/gemma-4-E2B-it-ONNX";
const CDN_URL = "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.0.1";

let _model = null;
let _tokenizer = null;
let _transformers = null; // cached module reference
let _stoppingCriteria = null; // InterruptableStoppingCriteria instance
let _mockMode = false;
let _loading = false; // true while model is loading
let _pendingGenerations = []; // queued generate requests while loading

// Detect WebGPU support inside the Worker
const _hasWebGPU = typeof navigator !== "undefined" && !!navigator.gpu;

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
  }
};

async function handleLoad(modelId, dtype) {
  if (!_hasWebGPU) {
    _mockMode = true;
    self.postMessage({ type: "load.ready", mock: true });
    drainPendingGenerations();
    return;
  }

  _loading = true;

  try {
    // Stage 1: Import transformers.js from CDN
    console.log("[inference] Stage 1: Importing transformers.js from", CDN_URL);
    self.postMessage({ type: "load.progress", progress: { stage: "importing", status: "Importing transformers.js library..." } });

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
    self.postMessage({ type: "load.progress", progress: { stage: "tokenizer", status: "Loading tokenizer..." } });
    _tokenizer = await AutoTokenizer.from_pretrained(modelId);
    console.log("[inference] Tokenizer loaded");

    // Stage 3: Load model (this is the big download ~3GB)
    console.log("[inference] Stage 3: Loading model", modelId, "dtype:", dtype);
    self.postMessage({ type: "load.progress", progress: { stage: "model", status: "Downloading model weights (~3 GB)..." } });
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
        self.postMessage({ type: "load.progress", progress: { ...progress, stage: "model" } });
      },
    });
    console.log("[inference] Model loaded");

    // Stage 4: Warmup — compile WebGPU shaders
    console.log("[inference] Stage 4: Warmup (shader compilation)");
    self.postMessage({ type: "load.progress", progress: { stage: "warmup", status: "Compiling WebGPU shaders..." } });
    const warmupInputs = buildInputs(null, "hi");
    console.log("[inference] Warmup input keys:", Object.keys(warmupInputs));
    await _model.generate({
      ...warmupInputs,
      max_new_tokens: 1,
    });

    console.log("[inference] Warmup complete — model ready");
    _loading = false;
    self.postMessage({ type: "load.ready", mock: false });
    drainPendingGenerations();
  } catch (err) {
    console.error("[inference] Load failed:", err);
    console.error("[inference] Stack:", err.stack || "no stack");
    _loading = false;
    _mockMode = true;
    self.postMessage({ type: "load.error", error: err.message || String(err) });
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

    const streamer = new TextStreamer(_tokenizer, {
      skip_prompt: true,
      skip_special_tokens: true,
      callback_function: (piece) => {
        fullText += piece;
        self.postMessage({ type: "token", requestId, token: fullText });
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

    self.postMessage({ type: "result", requestId, text: fullText, done: true });
  } catch (err) {
    self.postMessage({ type: "error", requestId, error: err.message || String(err) });
  }
}

/**
 * Mock generation: echo the prompt back word-by-word with delays.
 */
async function mockGenerate(requestId, text) {
  const words = (text || "Echo: no prompt provided").split(/\s+/);
  let accumulated = "";

  for (const word of words) {
    if (_stoppingCriteria && _stoppingCriteria.interrupted) return;
    accumulated += (accumulated ? " " : "") + word;
    self.postMessage({ type: "token", requestId, token: accumulated });
    await new Promise((r) => setTimeout(r, 50));
  }

  self.postMessage({ type: "result", requestId, text: accumulated, done: true });
}
