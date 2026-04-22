/**
 * Workspace — the viewer's persistent shell surface.
 *
 * Docked right-side collapsible panel. Lives outside #app-content so it
 * survives SPA navigation alongside presence + the runtime agent.
 *
 * Three regions:
 *   - status strip — agent phase + model status, subscribes agent.onStatus
 *   - chat region  — messages in/out, subscribes agent.onTell, emits agent.ask
 *   - tool slot    — single-actor render target for equipped interactive actors
 *                    (see viewer_actors.js). Swap on invoke.
 *
 * Not mounted for unauthenticated viewers (agent is viewer-specific).
 *
 * Mental model: Boxes express, workspace acts. The workspace is the viewer's
 * pocket — agent, equipped tools, private chat. Pages are houses you visit.
 */

import * as agent from "/runner/agent_client.js";

const STORAGE_KEY = "lb.workspace.open";

let _mounted = false;
let _root = null;
let _statusEl = null;
let _chatLogEl = null;
let _chatInputEl = null;
let _toolSlotEl = null;
let _toolTitleEl = null;
let _toolWrapEl = null;
let _openBtn = null;
let _closeBtn = null;
let _open = false;
let _currentToolActorId = null;
let _currentToolCleanup = null;
let _contextWrapEl = null;
let _contextTextareaEl = null;
let _contextCountEl = null;
let _contextSaveBtn = null;
let _contextCurrentValue = "";
let _contextIsOwner = false;

const STYLES = `
#lb-workspace{position:fixed;top:0;right:0;bottom:0;width:380px;max-width:100vw;background:#fff;border-left:1px solid var(--lb-border,#e5e7eb);box-shadow:-4px 0 16px rgba(0,0,0,0.04);display:flex;flex-direction:column;transform:translateX(100%);transition:transform 0.22s ease;z-index:9500;font-family:system-ui,sans-serif;font-size:0.9rem;color:var(--lb-text,#1f2937)}
#lb-workspace.lb-ws-open{transform:translateX(0)}
#lb-workspace-handle{position:fixed;top:50%;right:0;transform:translateY(-50%);background:#1a1a1a;color:#fff;border:none;border-radius:8px 0 0 8px;padding:0.75rem 0.4rem;cursor:pointer;font-size:0.8rem;z-index:9400;writing-mode:vertical-rl;transform:translateY(-50%) rotate(180deg);display:flex;align-items:center;gap:0.35rem;box-shadow:-2px 0 8px rgba(0,0,0,0.08);transition:background 0.12s}
#lb-workspace-handle:hover{background:#333}
#lb-workspace-handle.lb-ws-hidden{display:none}
.lb-ws-header{display:flex;align-items:center;gap:0.5rem;padding:0.6rem 0.9rem;border-bottom:1px solid var(--lb-border,#e5e7eb);background:var(--lb-bg-muted,#fafafa);flex-shrink:0}
.lb-ws-title{font-weight:600;font-size:0.9rem;flex:1}
.lb-ws-close{background:none;border:none;cursor:pointer;color:var(--lb-text-secondary,#6b7280);font-size:1.1rem;line-height:1;padding:0.15rem 0.4rem;border-radius:4px}
.lb-ws-close:hover{background:#f3f4f6;color:var(--lb-text,#1f2937)}
.lb-ws-status{padding:0.45rem 0.9rem;border-bottom:1px solid var(--lb-border,#e5e7eb);display:flex;align-items:center;gap:0.5rem;font-size:0.75rem;color:var(--lb-text-secondary,#6b7280);background:var(--lb-bg,#fff);flex-shrink:0}
.lb-ws-status-dot{font-size:0.7rem}
.lb-ws-owner-pill{display:none;padding:0.1rem 0.4rem;border-radius:999px;background:rgba(22,163,74,0.1);color:var(--lb-success,#16a34a);font-size:0.65rem;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;margin-left:auto}
.lb-ws-owner-pill.lb-ws-owner-active{display:inline-block}
.lb-ws-context{display:none;border-bottom:1px solid var(--lb-border,#e5e7eb);padding:0.5rem 0.9rem;background:#fff;flex-shrink:0}
.lb-ws-context.lb-ws-context-visible{display:block}
.lb-ws-context-label{font-size:0.7rem;color:var(--lb-text-secondary,#6b7280);font-weight:600;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:0.35rem;display:flex;align-items:center;gap:0.35rem}
.lb-ws-context-help{color:var(--lb-text-tertiary,#9ca3af);font-weight:400;text-transform:none;letter-spacing:0;font-size:0.7rem}
.lb-ws-context-textarea{width:100%;min-height:4rem;max-height:10rem;border:1px solid var(--lb-border,#e5e7eb);border-radius:6px;padding:0.4rem 0.55rem;font-size:0.82rem;font-family:inherit;line-height:1.4;resize:vertical;background:#fff;box-sizing:border-box}
.lb-ws-context-textarea:focus{outline:none;border-color:var(--lb-primary,#2563eb)}
.lb-ws-context-footer{display:flex;align-items:center;gap:0.5rem;margin-top:0.35rem}
.lb-ws-context-count{font-size:0.7rem;color:var(--lb-text-tertiary,#9ca3af);flex:1}
.lb-ws-context-save{background:var(--lb-primary,#2563eb);color:#fff;border:none;border-radius:4px;padding:0.25rem 0.7rem;font-size:0.75rem;cursor:pointer;font-family:inherit;font-weight:500}
.lb-ws-context-save:disabled{opacity:0.5;cursor:not-allowed}
.lb-ws-context-save.lb-ws-saved{background:var(--lb-success,#16a34a)}
.lb-ws-tool{border-bottom:1px solid var(--lb-border,#e5e7eb);background:var(--lb-bg,#fff);flex-shrink:0;max-height:45vh;display:none;flex-direction:column}
.lb-ws-tool.lb-ws-tool-active{display:flex}
.lb-ws-tool-header{display:flex;align-items:center;gap:0.5rem;padding:0.35rem 0.9rem;background:var(--lb-bg-muted,#fafafa);border-bottom:1px solid var(--lb-border,#e5e7eb);font-size:0.75rem;color:var(--lb-text-secondary,#6b7280);flex-shrink:0}
.lb-ws-tool-title{flex:1;font-weight:500}
.lb-ws-tool-clear{background:none;border:none;cursor:pointer;color:var(--lb-text-tertiary,#9ca3af);font-size:0.9rem;padding:0;line-height:1}
.lb-ws-tool-clear:hover{color:var(--lb-text,#1f2937)}
.lb-ws-tool-slot{padding:0.6rem 0.9rem;overflow:auto;flex:1 1 auto;min-height:0}
.lb-ws-chat{flex:1 1 auto;display:flex;flex-direction:column;min-height:0;background:var(--lb-bg,#fff)}
.lb-ws-chat-log{flex:1 1 auto;overflow-y:auto;padding:0.75rem 0.9rem;display:flex;flex-direction:column;gap:0.55rem;min-height:0}
.lb-ws-chat-empty{color:var(--lb-text-tertiary,#9ca3af);font-size:0.8rem;text-align:center;padding:1.5rem 0.5rem}
.lb-ws-msg{line-height:1.45;font-size:0.88rem;word-wrap:break-word;overflow-wrap:anywhere}
.lb-ws-msg-user{align-self:flex-end;background:var(--lb-primary,#2563eb);color:#fff;padding:0.45rem 0.7rem;border-radius:12px 12px 2px 12px;max-width:85%}
.lb-ws-msg-assistant{align-self:flex-start;color:var(--lb-text,#1f2937);max-width:95%}
.lb-ws-msg-status{align-self:center;color:var(--lb-text-tertiary,#9ca3af);font-size:0.75rem;font-style:italic}
.lb-ws-chat-form{display:flex;gap:0.4rem;padding:0.55rem 0.75rem;border-top:1px solid var(--lb-border,#e5e7eb);background:var(--lb-bg-muted,#fafafa);flex-shrink:0}
.lb-ws-chat-input{flex:1;border:1px solid var(--lb-border,#e5e7eb);border-radius:6px;padding:0.4rem 0.6rem;font-size:0.88rem;font-family:inherit;background:#fff;resize:none;min-height:1.8rem;max-height:8rem;line-height:1.3}
.lb-ws-chat-input:focus{outline:none;border-color:var(--lb-primary,#2563eb)}
.lb-ws-chat-send{background:var(--lb-primary,#2563eb);color:#fff;border:none;border-radius:6px;padding:0 0.85rem;font-size:0.85rem;cursor:pointer;font-family:inherit;font-weight:500}
.lb-ws-chat-send:hover{background:var(--lb-primary-hover,#1d4ed8)}
.lb-ws-chat-send:disabled{opacity:0.5;cursor:not-allowed}
@media (max-width:640px){#lb-workspace{width:100vw}}
`;

function injectStyles() {
  if (document.getElementById("lb-workspace-styles")) return;
  const style = document.createElement("style");
  style.id = "lb-workspace-styles";
  style.textContent = STYLES;
  document.head.appendChild(style);
}

function buildDom() {
  const root = document.createElement("div");
  root.id = "lb-workspace";
  root.innerHTML = `
    <div class="lb-ws-header">
      <span class="lb-ws-title">Workspace</span>
      <button class="lb-ws-close" aria-label="Close workspace" title="Close">&times;</button>
    </div>
    <div class="lb-ws-status">
      <span class="lb-ws-status-dot">&#x25CF;</span>
      <span class="lb-ws-status-label">idle</span>
      <span class="lb-ws-owner-pill" title="You're on your own page — your agent has elevated permissions here">owner mode</span>
    </div>
    <div class="lb-ws-context" role="region" aria-label="Agent context">
      <div class="lb-ws-context-label">
        Agent context
        <span class="lb-ws-context-help">— what visiting agents see about you</span>
      </div>
      <textarea class="lb-ws-context-textarea" placeholder="Write a short note for visitors' agents (public, capped at 5 KB). Visible in your manifest." maxlength="5120"></textarea>
      <div class="lb-ws-context-footer">
        <span class="lb-ws-context-count">0 / 5120</span>
        <button type="button" class="lb-ws-context-save" disabled>Save</button>
      </div>
    </div>
    <div class="lb-ws-tool" role="region" aria-label="Active tool">
      <div class="lb-ws-tool-header">
        <span class="lb-ws-tool-title"></span>
        <button class="lb-ws-tool-clear" aria-label="Clear tool" title="Clear">&times;</button>
      </div>
      <div class="lb-ws-tool-slot"></div>
    </div>
    <div class="lb-ws-chat">
      <div class="lb-ws-chat-log" role="log" aria-live="polite">
        <div class="lb-ws-chat-empty">Chat with your agent. It follows you across pages.</div>
      </div>
      <form class="lb-ws-chat-form">
        <textarea class="lb-ws-chat-input" rows="1" placeholder="Ask your agent..." aria-label="Message"></textarea>
        <button type="submit" class="lb-ws-chat-send">Send</button>
      </form>
    </div>
  `;

  const handle = document.createElement("button");
  handle.id = "lb-workspace-handle";
  handle.setAttribute("aria-label", "Open workspace");
  handle.textContent = "Workspace";

  return { root, handle };
}

function setOpen(open, { persist = true } = {}) {
  _open = !!open;
  if (!_root) return;
  _root.classList.toggle("lb-ws-open", _open);
  if (_openBtn) _openBtn.classList.toggle("lb-ws-hidden", _open);
  if (persist) {
    try { localStorage.setItem(STORAGE_KEY, _open ? "1" : "0"); } catch {}
  }
}

function readStoredOpen() {
  try { return localStorage.getItem(STORAGE_KEY) === "1"; } catch { return false; }
}

function appendMessage(text, role) {
  if (!_chatLogEl || !text) return;
  const empty = _chatLogEl.querySelector(".lb-ws-chat-empty");
  if (empty) empty.remove();
  const msg = document.createElement("div");
  msg.classList.add("lb-ws-msg");
  if (role === "user") msg.classList.add("lb-ws-msg-user");
  else if (role === "status") msg.classList.add("lb-ws-msg-status");
  else msg.classList.add("lb-ws-msg-assistant");
  msg.textContent = text;
  _chatLogEl.appendChild(msg);
  _chatLogEl.scrollTop = _chatLogEl.scrollHeight;
}

function paintStatus(s) {
  if (!_statusEl || !s) return;
  const dot = _statusEl.querySelector(".lb-ws-status-dot");
  const label = _statusEl.querySelector(".lb-ws-status-label");
  let color = "#9ca3af";
  let text = "off";
  if (s.modelStatus === "ready") {
    if (s.generating || s.phase === "thinking") { color = "#8b5cf6"; text = "thinking"; }
    else if (s.phase === "acting") { color = "#f59e0b"; text = "acting"; }
    else { color = "#16a34a"; text = "ready"; }
  } else if (s.modelStatus === "error") {
    color = "#dc2626"; text = "error";
  } else if (["importing", "tokenizer", "model", "warmup", "loading"].includes(s.modelStatus)) {
    color = "#f59e0b"; text = `loading (${s.modelStatus})`;
  }
  if (dot) dot.style.color = color;
  if (label) label.textContent = text;
}

function handleSend(e) {
  if (e) e.preventDefault();
  if (!_chatInputEl) return;
  const text = _chatInputEl.value.trim();
  if (!text) return;
  appendMessage(text, "user");
  _chatInputEl.value = "";
  autosizeInput();
  agent.ask(text);
}

function autosizeInput() {
  if (!_chatInputEl) return;
  _chatInputEl.style.height = "auto";
  _chatInputEl.style.height = Math.min(_chatInputEl.scrollHeight, 128) + "px";
}

/**
 * Mount an equipped actor's rendered HTML into the tool slot.
 * Registers a cleanup callback that clears event handlers + slot contents
 * when the tool is dismissed or swapped.
 *
 * @param {Object} params
 * @param {string} params.actorId
 * @param {string} params.title      human label shown in the tool header
 * @param {string} params.html       initial rendered HTML from the actor
 * @param {Function} params.onEvent  (eventObj) => { html: string | null }
 *                                   called when the user triggers an in-tool
 *                                   event (click / input / change); must
 *                                   return the new HTML to repaint, or null
 *                                   to skip repaint
 */
export function mountTool({ actorId, title, html, onEvent }) {
  if (!_toolWrapEl || !_toolSlotEl || !_toolTitleEl) return;

  // Clear previous tool if any
  if (_currentToolCleanup) {
    try { _currentToolCleanup(); } catch {}
    _currentToolCleanup = null;
  }

  _currentToolActorId = actorId || null;
  _toolTitleEl.textContent = title || actorId || "Tool";
  _toolSlotEl.innerHTML = html || "";
  _toolWrapEl.classList.add("lb-ws-tool-active");

  // Auto-open workspace on first tool mount
  if (!_open) setOpen(true);

  // Wire DOM events the same way browser_runner does for page mounts:
  // data-actor-event attributes carry serialized event objects; parse and
  // dispatch to the onEvent callback. Click, input, change covered.
  const dispatch = (e, defaultType) => {
    const target = e.target.closest("[data-actor-event]");
    if (!target || !_toolSlotEl.contains(target)) return;
    let eventObj;
    try {
      eventObj = JSON.parse(target.getAttribute("data-actor-event"));
    } catch {
      return;
    }
    if (defaultType === "input" || defaultType === "change") {
      eventObj.value = target.value;
    }
    try {
      const result = onEvent(eventObj);
      if (result && typeof result.html === "string") {
        _toolSlotEl.innerHTML = result.html;
      }
    } catch (err) {
      console.error("[workspace] tool event failed:", err);
    }
  };

  const onClick = (e) => dispatch(e, "click");
  const onInput = (e) => dispatch(e, "input");
  const onChange = (e) => dispatch(e, "change");
  _toolSlotEl.addEventListener("click", onClick);
  _toolSlotEl.addEventListener("input", onInput);
  _toolSlotEl.addEventListener("change", onChange);

  _currentToolCleanup = () => {
    _toolSlotEl.removeEventListener("click", onClick);
    _toolSlotEl.removeEventListener("input", onInput);
    _toolSlotEl.removeEventListener("change", onChange);
    _toolSlotEl.innerHTML = "";
    _toolTitleEl.textContent = "";
    _toolWrapEl.classList.remove("lb-ws-tool-active");
    _currentToolActorId = null;
  };
}

/**
 * Repaint the active tool's HTML without resetting event handlers.
 * Called when the agent's invocation produces a new render for the
 * currently-active equipped actor.
 */
export function repaintTool(actorId, html) {
  if (!_toolSlotEl) return;
  if (_currentToolActorId && actorId && _currentToolActorId !== actorId) return;
  _toolSlotEl.innerHTML = html || "";
}

/**
 * Dismiss the current tool.
 */
export function clearTool() {
  if (_currentToolCleanup) {
    try { _currentToolCleanup(); } catch {}
    _currentToolCleanup = null;
  }
}

export function getActiveToolId() {
  return _currentToolActorId;
}

/**
 * Append a message to the chat log from outside (e.g. agent_client onTell
 * relays arrive through mount's own subscription; exposed here for surfaces
 * that want to inject status lines).
 */
export function appendStatus(text) {
  appendMessage(text, "status");
}

/**
 * Update owner-mode state. Called by app.js from forwardPageContextToAgent
 * per nav. Toggles the "owner mode" pill + shows the agent.context editor;
 * the autonomy layer in browser_runner reads its own signal
 * (_currentIsOwner) directly — this is purely UI.
 */
export function setOwnerMode(isOwner) {
  if (!_root) return;
  _contextIsOwner = !!isOwner;
  const pill = _root.querySelector(".lb-ws-owner-pill");
  if (pill) pill.classList.toggle("lb-ws-owner-active", _contextIsOwner);
  if (_contextWrapEl) _contextWrapEl.classList.toggle("lb-ws-context-visible", _contextIsOwner);
}

/**
 * Seed the agent.context editor with the currently-authored value from
 * the page's edgebox-data. Called per nav. The editor textarea reflects
 * what visiting agents currently read; save POSTs a replacement.
 */
export function setAuthoredContext(text) {
  _contextCurrentValue = typeof text === "string" ? text : "";
  if (!_contextTextareaEl) return;
  if (document.activeElement !== _contextTextareaEl) {
    _contextTextareaEl.value = _contextCurrentValue;
    updateContextCount();
  }
  if (_contextSaveBtn) {
    _contextSaveBtn.disabled = true;
    _contextSaveBtn.classList.remove("lb-ws-saved");
    _contextSaveBtn.textContent = "Save";
  }
}

function updateContextCount() {
  if (!_contextCountEl || !_contextTextareaEl) return;
  // UTF-8 byte length for accurate 5 KB accounting — the server enforces
  // bytes, not chars. 5120 = 5 KB.
  const bytes = new TextEncoder().encode(_contextTextareaEl.value || "").length;
  _contextCountEl.textContent = `${bytes} / 5120 bytes`;
  if (_contextSaveBtn) {
    const dirty = _contextTextareaEl.value !== _contextCurrentValue;
    const overLimit = bytes > 5120;
    _contextSaveBtn.disabled = !dirty || overLimit;
    if (overLimit) {
      _contextCountEl.style.color = "var(--lb-error,#dc2626)";
    } else {
      _contextCountEl.style.color = "";
    }
  }
}

async function saveContext() {
  if (!_contextTextareaEl || !_contextSaveBtn) return;
  const text = _contextTextareaEl.value;
  _contextSaveBtn.disabled = true;
  _contextSaveBtn.textContent = "Saving...";
  try {
    const resp = await fetch("/api/agent/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: text }),
    });
    const data = await resp.json().catch(() => ({}));
    if (resp.ok && data.ok) {
      _contextCurrentValue = text;
      _contextSaveBtn.classList.add("lb-ws-saved");
      _contextSaveBtn.textContent = "Saved";
      setTimeout(() => {
        if (_contextSaveBtn) {
          _contextSaveBtn.classList.remove("lb-ws-saved");
          _contextSaveBtn.textContent = "Save";
        }
      }, 1500);
    } else {
      _contextSaveBtn.textContent = "Save failed";
      _contextSaveBtn.disabled = false;
      console.warn("[workspace] save context failed:", data);
    }
  } catch (err) {
    _contextSaveBtn.textContent = "Save failed";
    _contextSaveBtn.disabled = false;
    console.warn("[workspace] save context error:", err);
  }
}

/**
 * Open or close the workspace programmatically.
 */
export function open() { setOpen(true); }
export function close() { setOpen(false); }
export function isOpen() { return _open; }

/**
 * Mount the workspace into the DOM. Safe to call multiple times; second
 * call is a no-op. Should run after agent_client.init so subscriptions
 * get current status on first paint.
 */
export function mount() {
  if (_mounted) return;
  if (typeof document === "undefined" || typeof window === "undefined") return;

  // Gate on authenticated viewer — the agent is viewer-specific.
  if (!document.getElementById("edgebox-user")) return;

  injectStyles();

  const { root, handle } = buildDom();
  document.body.appendChild(root);
  document.body.appendChild(handle);

  _root = root;
  _openBtn = handle;
  _statusEl = root.querySelector(".lb-ws-status");
  _chatLogEl = root.querySelector(".lb-ws-chat-log");
  _chatInputEl = root.querySelector(".lb-ws-chat-input");
  _toolSlotEl = root.querySelector(".lb-ws-tool-slot");
  _toolTitleEl = root.querySelector(".lb-ws-tool-title");
  _toolWrapEl = root.querySelector(".lb-ws-tool");
  _closeBtn = root.querySelector(".lb-ws-close");
  _contextWrapEl = root.querySelector(".lb-ws-context");
  _contextTextareaEl = root.querySelector(".lb-ws-context-textarea");
  _contextCountEl = root.querySelector(".lb-ws-context-count");
  _contextSaveBtn = root.querySelector(".lb-ws-context-save");

  _closeBtn.addEventListener("click", () => setOpen(false));
  _openBtn.addEventListener("click", () => setOpen(true));
  _contextTextareaEl.addEventListener("input", updateContextCount);
  _contextSaveBtn.addEventListener("click", saveContext);

  const form = root.querySelector(".lb-ws-chat-form");
  form.addEventListener("submit", handleSend);
  _chatInputEl.addEventListener("input", autosizeInput);
  _chatInputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });

  const toolClear = root.querySelector(".lb-ws-tool-clear");
  toolClear.addEventListener("click", clearTool);

  // Subscribe to agent surface. getStatus is called synchronously inside
  // onStatus on subscribe so our first paint reflects current state.
  agent.onStatus((s) => paintStatus(s));
  agent.onTell((text, role) => appendMessage(text, role || "assistant"));

  setOpen(readStoredOpen(), { persist: false });

  _mounted = true;
}
