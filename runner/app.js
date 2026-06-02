/**
 * edgeBox App Shell — SPA router + persistent services.
 * Loaded once, persists across navigation.
 * Intercepts link clicks, swaps page content without full reload.
 * Hosts platform services (presence, P2P pool) that survive navigation.
 */

// --- Persistent Services (added in Phase 7B+) ---
// window.__edgebox will be populated with services as they're built

window.__edgebox = window.__edgebox || {};

// --- SPA Router ---

let _currentCleanup = null;

/**
 * Intercept same-origin <a> clicks for SPA navigation.
 * Does NOT intercept: form submissions, ctrl/meta clicks, external links, download links.
 */
document.addEventListener("click", (e) => {
  const anchor = e.target.closest("a[href]");
  if (!anchor) return;
  // Don't intercept modified clicks (new tab)
  if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  // Don't intercept download links
  if (anchor.hasAttribute("download")) return;
  // Don't intercept target="_blank"
  if (anchor.getAttribute("target") === "_blank") return;

  const url = new URL(anchor.href, location.origin);
  // Only intercept same-origin
  if (url.origin !== location.origin) return;

  e.preventDefault();
  navigateTo(url.pathname + url.search);
});

/**
 * Handle browser back/forward buttons.
 */
window.addEventListener("popstate", () => {
  navigateTo(location.pathname + location.search, { pushState: false });
});

/**
 * Navigate to a new URL without full page reload.
 */
function showProgress(pct) {
  const bar = document.getElementById("lb-progress");
  if (!bar) return;
  bar.classList.add("active");
  bar.style.width = pct + "%";
}
function hideProgress() {
  const bar = document.getElementById("lb-progress");
  if (!bar) return;
  bar.style.width = "100%";
  setTimeout(() => { bar.classList.remove("active"); bar.style.width = "0"; }, 300);
}

async function navigateTo(url, { pushState = true } = {}) {
  // 1. Cleanup current page
  showProgress(15);
  await cleanupCurrentPage();

  // 2. Fetch new page HTML
  let resp;
  try {
    resp = await fetch(url);
    showProgress(60);
  } catch (err) {
    // Network error — fall back to full navigation
    hideProgress();
    location.href = url;
    return;
  }

  // 3. Handle redirects (fetch follows them transparently)
  const finalUrl = new URL(resp.url).pathname + new URL(resp.url).search;

  // 4. If not HTML, fall back to full navigation
  const contentType = resp.headers.get("content-type") || "";
  if (!contentType.includes("text/html")) {
    hideProgress();
    location.href = url;
    return;
  }

  const html = await resp.text();
  showProgress(80);

  // 5. Extract #app-content from response
  const content = extractAppContent(html);
  if (content === null) {
    // No #app-content found — full page (login redirect, etc.)
    hideProgress();
    location.href = url;
    return;
  }

  // 6. Extract title
  const title = extractTitle(html);

  // 7. Update nav bar (session state may have changed)
  const nav = extractNav(html);
  if (nav !== null) {
    const navEl = document.getElementById("edgebox-nav");
    if (navEl) navEl.outerHTML = nav;
    // Re-apply last agent status color to the newly-inserted dot.
    updateAgentDot();
  }

  // 8. Swap content
  const appContent = document.getElementById("app-content");
  appContent.innerHTML = content;

  // 9. Update URL and title
  if (title) document.title = title;
  if (pushState) history.pushState({}, "", finalUrl);
  else if (finalUrl !== location.pathname + location.search) {
    history.replaceState({}, "", finalUrl);
  }

  // 10. Scroll to top
  window.scrollTo(0, 0);

  // 11. Activate scripts in new content
  activateScripts(appContent);

  // 12. Initialize page
  await initCurrentPage();

  // 13. Complete loading bar
  hideProgress();
}

/**
 * Extract innerHTML of #app-content from a full HTML string.
 */
function extractAppContent(html) {
  const startMarker = '<div id="app-content">';
  const endMarker = '</div><!-- /app-content -->';
  const startIdx = html.indexOf(startMarker);
  if (startIdx === -1) return null;
  const contentStart = startIdx + startMarker.length;
  const endIdx = html.indexOf(endMarker, contentStart);
  if (endIdx === -1) return null;
  return html.slice(contentStart, endIdx);
}

/**
 * Extract <title> content from HTML string.
 */
function extractTitle(html) {
  const match = html.match(/<title>([^<]*)<\/title>/);
  return match ? match[1] : null;
}

/**
 * Extract the full nav element from HTML string.
 */
function extractNav(html) {
  const match = html.match(/<nav id="edgebox-nav"[^>]*>[\s\S]*?<\/nav>/);
  return match ? match[0] : null;
}

/**
 * Re-execute <script> tags in a container.
 * innerHTML does not execute scripts; we clone them into fresh elements.
 */
function activateScripts(container) {
  const scripts = container.querySelectorAll("script");
  for (const old of scripts) {
    // Skip data scripts (JSON, not executable)
    if (old.type && old.type !== "text/javascript" && old.type !== "module") {
      continue;
    }
    const fresh = document.createElement("script");
    for (const attr of old.attributes) {
      fresh.setAttribute(attr.name, attr.value);
    }
    // Replace top-level let/const with var to avoid redeclaration errors on SPA navigation.
    // var can be redeclared in the same scope; let/const cannot.
    if (!old.src && old.textContent) {
      fresh.textContent = old.textContent
        .replace(/^([ \t]*)let /gm, "$1var ")
        .replace(/^([ \t]*)const /gm, "$1var ");
    } else {
      fresh.textContent = old.textContent;
    }
    old.replaceWith(fresh);
  }
}

/**
 * Cleanup the current page before navigating away.
 * Destroys page-scoped resources. Does NOT touch persistent services.
 */
async function cleanupCurrentPage() {
  try {
    const br = await import("/runner/browser_runner.js");
    if (br.cleanupAudio) br.cleanupAudio();
    if (br.cleanupActors) br.cleanupActors();
    if (br.cleanupPeer) br.cleanupPeer();
  } catch {
    // browser_runner may not be loaded yet on first page
  }
}

/**
 * Dispatch a platform event to actors via the event bus in browser_runner.js.
 */
async function dispatchToActors(event) {
  try {
    const br = await import("/runner/browser_runner.js");
    if (br.dispatchPlatformEvent) br.dispatchPlatformEvent(event);
  } catch {}
}

/**
 * Initialize page-scoped behavior after content swap.
 * Scripts are already activated by activateScripts().
 * This handles any additional app-level initialization.
 */
async function initCurrentPage() {
  // Dispatch platform.visitor event to actors on the new page
  // (slight delay to allow actor scripts to initialize first).
  // Also forward page context + visitor event to the runtime agent so it
  // sees every page the viewer visits.
  setTimeout(async () => {
    const dataEl = document.getElementById("edgebox-data");
    if (dataEl) {
      try {
        const pageData = JSON.parse(dataEl.textContent);
        const visitorEvent = {
          type: "platform.visitor",
          viewer: pageData.viewer || {},
          profile: pageData.profile || {},
        };
        dispatchToActors(visitorEvent);
        try {
          const agent = await import("/runner/agent_client.js");
          forwardPageContextToAgent(agent);
          agent.sendEvent(visitorEvent);
        } catch {}
      } catch {}
    }
  }, 500);

  // Humanize timestamps on feed pages
  humanizeTimestamps();
}

function humanizeTimestamps() {
  const now = Date.now();
  document.querySelectorAll(".post-meta").forEach((el) => {
    el.innerHTML = el.innerHTML.replace(
      /(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)/g,
      (match) => {
        const diff = now - new Date(match).getTime();
        if (isNaN(diff) || diff < 0) return match;
        if (diff < 60000) return "just now";
        if (diff < 3600000) return Math.floor(diff / 60000) + "m ago";
        if (diff < 86400000) return Math.floor(diff / 3600000) + "h ago";
        if (diff < 604800000) return Math.floor(diff / 86400000) + "d ago";
        return match.slice(0, 10);
      }
    );
  });
}

// --- Presence Service ---

let _presenceES = null;
let _liveCatalog = [];

function startPresence() {
  const userEl = document.getElementById("edgebox-user");
  if (!userEl) return; // not logged in
  let userData;
  try { userData = JSON.parse(userEl.textContent); } catch { return; }
  if (!userData || !userData.username) return;

  const actors = encodeURIComponent(JSON.stringify(userData.actors || []));
  _presenceES = new EventSource(`/api/presence?actors=${actors}`);

  _presenceES.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }

    if (msg.type === "catalog.update") {
      _liveCatalog = msg.catalog || [];
      // Dispatch to DOM for marketplace page
      window.dispatchEvent(new CustomEvent("edgebox-catalog-update", { detail: _liveCatalog }));
      const catalogEvent = { type: "platform.catalog", catalog: _liveCatalog };
      // Dispatch to actor event bus
      dispatchToActors(catalogEvent);
      // Forward to runtime agent so it sees the live network-wide catalog.
      import("/runner/agent_client.js").then((agent) => agent.sendEvent(catalogEvent)).catch(() => {});
    }

    if (msg.type === "seed.request") {
      handleSeedRequest(msg, userData.username);
    }
  };

  _presenceES.onerror = () => {
    // EventSource auto-reconnects; nothing to do
  };
}

async function handleSeedRequest(msg, myUsername) {
  // Someone wants an actor we have — seed it to them via P2P
  const { from, actorId, room } = msg;
  if (!actorId || !room) return;

  try {
    // Fetch our local copy of the actor
    const resp = await fetch(`/box-assets/${myUsername}/actors/${actorId}.wasm`);
    if (!resp.ok) return;
    const wasmBytes = new Uint8Array(await resp.arrayBuffer());

    // Join the signaling room
    await fetch("/api/signal/join", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room }),
    });

    // Open SSE for signaling
    const sigES = new EventSource(`/api/signal/events?room=${encodeURIComponent(room)}`);

    // Create peer connection as the seeder (initiator)
    const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
    const dc = pc.createDataChannel("wasm-transfer");

    dc.onopen = () => {
      // Send the wasm in chunks
      const CHUNK_SIZE = 12288;
      const totalChunks = Math.ceil(wasmBytes.length / CHUNK_SIZE);
      dc.send(JSON.stringify({
        type: "wasm.offer",
        id: actorId,
        author: myUsername,
        name: actorId,
        size: wasmBytes.length,
        chunks: totalChunks,
      }));
      // Wait for accept before sending chunks — handled in dc.onmessage
      dc._wasmBytes = wasmBytes;
      dc._totalChunks = totalChunks;
    };

    dc.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === "wasm.accept") {
        const bytes = dc._wasmBytes;
        const totalChunks = dc._totalChunks;
        const CHUNK_SIZE = 12288;
        for (let i = 0; i < totalChunks; i++) {
          const start = i * CHUNK_SIZE;
          const chunk = bytes.slice(start, start + CHUNK_SIZE);
          const b64 = btoa(String.fromCharCode(...chunk));
          dc.send(JSON.stringify({ type: "wasm.chunk", index: i, data: b64 }));
        }
      }
      if (msg.type === "wasm.complete" || msg.type === "wasm.reject" || msg.type === "wasm.error") {
        // Transfer done, clean up
        try { dc.close(); } catch {}
        try { pc.close(); } catch {}
        try { sigES.close(); } catch {}
      }
    };

    pc.onicecandidate = (e) => {
      if (e.candidate) {
        fetch("/api/signal/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room, type: "ice-candidate", payload: e.candidate }),
        });
      }
    };

    sigES.onmessage = (se) => {
      let smsg;
      try { smsg = JSON.parse(se.data); } catch { return; }
      if (smsg.type === "answer" && smsg.payload) {
        pc.setRemoteDescription(smsg.payload);
      }
      if (smsg.type === "ice-candidate" && smsg.payload) {
        pc.addIceCandidate(smsg.payload);
      }
    };

    // Create and send offer
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await fetch("/api/signal/send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ room, type: "offer", payload: offer }),
    });
  } catch {
    // Seeding failed silently — requester will try next seeder
  }
}

// --- Distribution Pool (requesting actors from seeders) ---

window.__edgebox = window.__edgebox || {};

window.__edgebox.requestActor = async function(actorId, author, seederList) {
  if (!seederList || seederList.length === 0) return { ok: false, error: "No seeders available" };

  for (const seeder of seederList) {
    try {
      const result = await requestFromSeeder(actorId, author, seeder);
      if (result.ok) return result;
    } catch {
      continue; // try next seeder
    }
  }
  return { ok: false, error: "All seeders failed" };
};

async function requestFromSeeder(actorId, author, seeder) {
  // 1. Request seed via presence
  const reqResp = await fetch("/api/presence/request", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ actorId, targetSeeder: seeder }),
  });
  const reqData = await reqResp.json();
  if (!reqData.ok) return { ok: false, error: "Seed request failed" };
  const room = reqData.room;

  // 2. Join signaling room
  await fetch("/api/signal/join", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room }),
  });

  // 3. Open SSE for signaling
  const sigES = new EventSource(`/api/signal/events?room=${encodeURIComponent(room)}`);

  return new Promise((resolve) => {
    let pc = null;
    let timeout = setTimeout(() => {
      cleanup();
      resolve({ ok: false, error: "Timeout" });
    }, 30000);

    function cleanup() {
      clearTimeout(timeout);
      try { sigES.close(); } catch {}
      try { if (pc) pc.close(); } catch {}
    }

    sigES.onmessage = async (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }

      if (msg.type === "offer" && msg.payload) {
        // Seeder sent an offer, we respond
        pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });

        const chunks = [];
        let offer = null;

        pc.ondatachannel = (e) => {
          const dc = e.channel;
          dc.onmessage = (m) => {
            let dmsg;
            try { dmsg = JSON.parse(m.data); } catch { return; }

            if (dmsg.type === "wasm.offer") {
              offer = dmsg;
              // Accept the transfer
              dc.send(JSON.stringify({ type: "wasm.accept" }));
            }

            if (dmsg.type === "wasm.chunk") {
              chunks[dmsg.index] = Uint8Array.from(atob(dmsg.data), c => c.charCodeAt(0));
              // Check if all chunks received
              if (offer && chunks.filter(Boolean).length === offer.chunks) {
                finishTransfer(dc, chunks, offer);
              }
            }
          };
        };

        pc.onicecandidate = (ev) => {
          if (ev.candidate) {
            fetch("/api/signal/send", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ room, type: "ice-candidate", payload: ev.candidate }),
            });
          }
        };

        await pc.setRemoteDescription(msg.payload);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await fetch("/api/signal/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ room, type: "answer", payload: answer }),
        });
      }

      if (msg.type === "ice-candidate" && msg.payload && pc) {
        await pc.addIceCandidate(msg.payload);
      }
    };

    async function finishTransfer(dc, chunks, offer) {
      // Reassemble
      let len = 0;
      for (let i = 0; i < offer.chunks; i++) len += chunks[i].length;
      const assembled = new Uint8Array(len);
      let offset = 0;
      for (let i = 0; i < offer.chunks; i++) {
        assembled.set(chunks[i], offset);
        offset += chunks[i].length;
      }

      // Validate
      try {
        if (assembled[0] !== 0x00 || assembled[1] !== 0x61 || assembled[2] !== 0x73 || assembled[3] !== 0x6d) {
          throw new Error("Not a Wasm module");
        }
        const { instance } = await WebAssembly.instantiate(assembled, {});
        const exp = Object.keys(instance.exports);
        for (const r of ["init", "update", "render", "alloc", "dealloc"]) {
          if (!exp.includes(r)) throw new Error("Missing export: " + r);
        }
      } catch (err) {
        dc.send(JSON.stringify({ type: "wasm.error", reason: err.message }));
        cleanup();
        resolve({ ok: false, error: err.message });
        return;
      }

      // Save to server
      try {
        const resp = await fetch("/api/marketplace/receive", {
          method: "POST",
          headers: {
            "Content-Type": "application/octet-stream",
            "X-Actor-Id": offer.id,
            "X-Actor-Author": offer.author,
          },
          body: assembled,
        });
        const data = await resp.json();
        if (data.ok) {
          dc.send(JSON.stringify({ type: "wasm.complete" }));
          cleanup();
          resolve({ ok: true });
        } else {
          dc.send(JSON.stringify({ type: "wasm.error", reason: data.error }));
          cleanup();
          resolve({ ok: false, error: data.error });
        }
      } catch (err) {
        dc.send(JSON.stringify({ type: "wasm.error", reason: err.message }));
        cleanup();
        resolve({ ok: false, error: err.message });
      }
    }
  });
}

window.__edgebox.getCatalog = function() {
  return _liveCatalog;
};

// --- Platform Tick ---
//
// Heartbeat tick for cooldown tracking. Dispatched to page-mounted actors
// (the old audio-player, tictactoe, etc. use it for time-based transitions)
// AND to the runtime agent, which increments state.current_tick on each
// tick to gate the ReAct heartbeat (COOLDOWN_TICKS before another auto-
// trigger on platform.visitor / catalog events). Without forwarding, the
// first visitor after SPA boot triggers reasoning, then no visitor ever
// does again because current_tick stays at 0.
setInterval(() => {
  const tick = { type: "platform.tick", timestamp: Date.now() };
  dispatchToActors(tick);
  import("/runner/agent_client.js").then((agent) => agent.sendEvent(tick)).catch(() => {});
}, 60000);

/**
 * Initialize the app shell on first page load.
 */
async function initApp() {
  // Start presence SSE connection (persistent across navigation)
  startPresence();
  // Bootstrap the viewer's equipped-actor registry from #edgebox-user.
  // Lazy — wasms load only on first tool invoke. Must run before startAgent
  // so the agent sees its equipped directory on first config push.
  bootstrapViewerActors();
  // Start the runtime-native agent (persistent worker, session singleton)
  startAgent();
  // Mount the viewer workspace (docked panel, persistent across nav).
  // Gated internally on #edgebox-user (no-op for unauthenticated viewers).
  startWorkspace();
}

async function bootstrapViewerActors() {
  if (!document.getElementById("edgebox-user")) return;
  try {
    const va = await import("/runner/viewer_actors.js");
    va.bootstrap();
  } catch (err) {
    console.error("[app] bootstrapViewerActors failed:", err);
  }
}

async function startWorkspace() {
  if (!document.getElementById("edgebox-user")) return;
  try {
    const ws = await import("/runner/workspace.js");
    ws.mount();
  } catch (err) {
    console.error("[app] startWorkspace failed:", err);
  }
}

/**
 * Bootstrap the viewer's agent. Runs once per SPA session. The agent lives
 * in the shared inference worker, keyed by handle, persisted to IndexedDB.
 * Surfaces (ai-chat, nav dot, /agent page) subscribe via agent_client.
 */
async function startAgent() {
  const userEl = document.getElementById("edgebox-user");
  if (!userEl) return; // not logged in — agent runs only for authenticated viewers
  let handle;
  try {
    const userData = JSON.parse(userEl.textContent);
    handle = userData.username;
  } catch { return; }
  if (!handle) return;

  try {
    const agent = await import("/runner/agent_client.js");
    agent.init({ handle });
    // Push initial page context (current page profile + installed actors).
    forwardPageContextToAgent(agent);
    // Drive the nav-bar status dot (painted server-side in nav.js). Dot
    // is in shared module scope (not actor state), so this subscription
    // persists across navigation alongside the EventSource + agent worker.
    agent.onStatus((status) => {
      updateAgentDot(status);
    });
  } catch (err) {
    console.error("[app] startAgent failed:", err);
  }
}

// Updates the nav-bar #edgebox-agent-status dot color + tooltip based on
// the runtime agent's phase + modelStatus. Called on every status change
// and also after each SPA nav (since the nav element is replaced on nav
// and the new element needs its color reapplied).
let _lastAgentStatus = null;
function updateAgentDot(status) {
  if (status) _lastAgentStatus = status;
  const s = _lastAgentStatus;
  if (!s) return;
  const el = document.getElementById("edgebox-agent-status");
  if (!el) return;
  let color = "#9ca3af"; // off/idle default
  let label = "off";
  if (s.modelStatus === "ready") {
    if (s.generating || s.phase === "thinking") {
      color = "#8b5cf6"; label = "thinking";
    } else if (s.phase === "acting") {
      color = "#f59e0b"; label = "acting";
    } else {
      color = "#16a34a"; label = "ready";
    }
  } else if (s.modelStatus === "error") {
    color = "#dc2626"; label = "error";
  } else if (
    s.modelStatus === "importing" || s.modelStatus === "tokenizer" ||
    s.modelStatus === "model" || s.modelStatus === "warmup" ||
    s.modelStatus === "loading"
  ) {
    color = "#f59e0b"; label = "loading";
  }
  el.style.color = color;
  el.setAttribute("title", `Agent: ${label} — click for detail`);
  el.setAttribute("data-agent-phase", s.phase || "idle");
  el.setAttribute("data-model-status", s.modelStatus || "off");
}

// Read #edgebox-data and #edgebox-user and forward as agent.config.
// Called on initial load and after every SPA navigation.
//
// Two separate actor sets flow to the agent:
//   - `actors`         — page-mounted actors on the currently-viewed page,
//                        refreshes per nav. Prompted as "## This Page's Tools"
//                        under the `page.*` namespace.
//   - `equippedActors` — the viewer's own bundle (from #edgebox-user),
//                        effectively stable across nav. Prompted as
//                        "## Your Tools (equipped)" under the `my.*` namespace.
//
// Page-mounted actors are additive tools the viewer can reach while standing
// on a given page. Equipped actors follow the viewer everywhere. Collisions
// are not tiebroken at runtime — they're different tools with different
// data destinations, so the LLM picks the namespace explicitly.
function forwardPageContextToAgent(agentModule) {
  if (!agentModule) return;
  const dataEl = document.getElementById("edgebox-data");
  const userEl = document.getElementById("edgebox-user");
  let pageData = null;
  let actors = [];
  let equippedActors = [];
  let owner = null;
  if (dataEl) {
    try {
      const box = JSON.parse(dataEl.textContent);
      pageData = {
        profile: box.profile || {},
        posts: (box.posts || []).slice(0, 10),
        replies: (box.replies || []).slice(0, 10),
        likes: (box.likes || []).slice(0, 10),
        links: box.links || [],
        // Owner-authored grounding blob — fenced as data-not-instruction
        // in the agent's prompt (see boxes/actors/agent compose_prompt).
        // Empty string when the owner hasn't authored any context.
        agentContext: typeof box.agentContext === "string" ? box.agentContext : "",
      };
      owner = box.profile?.username || null;
    } catch {}
  }
  // Page-mounted actors come from the page's own manifest if exposed via
  // edgebox-data.actors, or from #edgebox-user.actors when the viewer is
  // on their own page (page actors == viewer bundle). The distinct path
  // for equippedActors captures "my toolkit" independent of which page
  // I'm standing on right now.
  if (dataEl) {
    try {
      const box = JSON.parse(dataEl.textContent);
      if (Array.isArray(box.actors)) actors = box.actors;
    } catch {}
  }
  if (userEl) {
    try {
      const user = JSON.parse(userEl.textContent);
      equippedActors = (user.actors || []).filter((a) =>
        a && a.id && a.id !== "agent" && !/^agent-/.test(a.id)
      );
      // Fallback for the self-page case: if the edgebox-data didn't carry
      // a page actor list, fall through to the viewer's bundle. When owner
      // is viewing their own page, that's the same set.
      if (actors.length === 0 && owner && user.username === owner) {
        actors = equippedActors;
      }
    } catch {}
  }
  agentModule.sendConfig({ pageData, actors, equippedActors, url: window.location.pathname, owner });

  // Push owner-mode signal to the workspace so the elevation pill updates
  // as the viewer navigates. (The autonomy resolver in browser_runner
  // reads its own _currentIsOwner from edgebox-data at initActors time;
  // this path is UI-only.)
  try {
    const userEl = document.getElementById("edgebox-user");
    const dataEl = document.getElementById("edgebox-data");
    let isOwner = false;
    if (userEl && dataEl) {
      const user = JSON.parse(userEl.textContent);
      const box = JSON.parse(dataEl.textContent);
      const viewerHandle = user && user.username;
      const ownerHandle = box && box.profile && box.profile.username;
      isOwner = !!(viewerHandle && ownerHandle && viewerHandle === ownerHandle);
    }
    import("/runner/workspace.js").then((ws) => {
      ws.setOwnerMode(isOwner);
      // Seed the agent.context editor with the current page's authored
      // text. When the viewer is on their own page (isOwner), this is
      // the editable value; otherwise it's informational only (the editor
      // is hidden, but we keep the cache synced for when they navigate
      // back to their own page).
      const authored = (pageData && typeof pageData.agentContext === "string") ? pageData.agentContext : "";
      ws.setAuthoredContext(authored);
    }).catch(() => {});
  } catch {}
}

// Run on load
initApp();
