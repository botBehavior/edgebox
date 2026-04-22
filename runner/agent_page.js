/**
 * Agent page renderer — owner-side deep view of the runtime agent.
 *
 * Renders model status, phase, current task, recent actions, context
 * entries, scratch memory, tool directory, and feed snapshot. Refreshes
 * via agent_client.requestSnapshot every few seconds while visible.
 * Exposes reset controls (memory / all).
 */

import {
  requestSnapshot,
  onStatus,
  reset as agentReset,
  consent as agentConsent,
} from "/runner/agent_client.js";

const REFRESH_MS = 3000;

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtJoinedAt(iso) {
  if (!iso || iso.length < 7) return "";
  const m = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  const idx = parseInt(iso.slice(5, 7), 10) - 1;
  if (idx < 0 || idx > 11) return iso.slice(0, 10);
  return `${m[idx]} ${iso.slice(0, 4)}`;
}

function statusBadge(status) {
  if (!status) return { color: "#9ca3af", label: "off" };
  if (status.generating || status.phase === "thinking") return { color: "#8b5cf6", label: "thinking" };
  if (status.phase === "acting") return { color: "#f59e0b", label: "acting" };
  if (status.modelStatus === "ready") return { color: "#16a34a", label: "ready" };
  if (status.modelStatus === "error") return { color: "#dc2626", label: "error" };
  if (["importing","tokenizer","model","warmup","loading"].includes(status.modelStatus))
    return { color: "#f59e0b", label: "loading" };
  return { color: "#9ca3af", label: "off" };
}

function section(title, body) {
  return `<section style="margin-top:1.25rem">
    <h2 style="font-size:0.9rem;font-weight:600;color:#6b7280;text-transform:uppercase;letter-spacing:0.05em;margin:0 0 0.5rem 0">${esc(title)}</h2>
    <div style="background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:0.75rem 1rem">${body}</div>
  </section>`;
}

function renderState(state, status) {
  if (!state) {
    return `<div style="padding:2rem;text-align:center;color:#9ca3af">Agent not available. Are you logged in?</div>`;
  }

  const sb = statusBadge(status || { modelStatus: state.model_status, phase: state.phase, generating: state.generating });

  // --- Header ---
  // Owner-mode pill shows when the viewer is the owner of the page the
  // agent's state last reflected. Communicates the elevated-autonomy
  // posture (page-mounted actors trust their declared autonomy instead
  // of being capped at confirm — see browser_runner.resolveAutonomy).
  const ownerPill = state.is_owner
    ? `<span style="padding:0.15rem 0.5rem;border-radius:999px;background:rgba(22,163,74,0.1);color:#16a34a;font-size:0.7rem;font-weight:600;text-transform:uppercase;letter-spacing:0.04em;margin-right:0.5rem">owner mode</span>`
    : "";
  let html = `<header style="display:flex;align-items:center;gap:0.75rem;padding:1rem 1.25rem;background:#fff;border:1px solid #e5e7eb;border-radius:8px">
    <span style="font-size:1.5rem;color:${sb.color}">&#x25CF;</span>
    <div style="flex:1">
      <div style="font-size:1.1rem;font-weight:600;color:#1f2937">Agent · ${esc(sb.label)}</div>
      <div style="font-size:0.8rem;color:#6b7280">@${esc(state.page_owner || state.username || "")} · model ${esc(state.model_status || "off")}</div>
    </div>
    ${ownerPill}`;

  if (state.model_status === "off") {
    html += `<button id="agent-consent-btn" style="padding:0.4rem 1rem;border:none;border-radius:6px;background:#2563eb;color:#fff;font-size:0.85rem;cursor:pointer">Enable AI</button>`;
  }
  html += `</header>`;

  // --- Current task / thought ---
  const task = state.task ? state.task.intent : "";
  const thought = state.last_thought || "";
  html += section("Current task", `
    <div style="font-size:0.9rem;color:#1f2937">${task ? esc(task) : '<span style="color:#9ca3af">No active task</span>'}</div>
    ${thought ? `<div style="font-size:0.85rem;color:#6b7280;margin-top:0.5rem">&#x1F4AD; ${esc(thought)}</div>` : ""}
  `);

  // --- Recent actions ---
  const actions = Array.isArray(state.action_history) ? state.action_history.slice(-10).reverse() : [];
  let actionsHtml;
  if (actions.length === 0) {
    actionsHtml = `<div style="color:#9ca3af;font-size:0.85rem">No actions yet</div>`;
  } else {
    actionsHtml = actions.map((a) => `
      <div style="display:flex;gap:0.5rem;padding:0.25rem 0;font-size:0.85rem;border-bottom:1px solid #f3f4f6">
        <div style="color:#1f2937;flex:1">&#x25B8; ${esc(a.action || "")}</div>
        ${a.result_summary ? `<div style="color:#9ca3af">&#x2192; ${esc(a.result_summary)}</div>` : ""}
      </div>
    `).join("");
  }
  html += section("Recent actions", actionsHtml);

  // --- Context entries ---
  const entries = Array.isArray(state.entries) ? state.entries.slice(-15).reverse() : [];
  let entriesHtml;
  if (entries.length === 0) {
    entriesHtml = `<div style="color:#9ca3af;font-size:0.85rem">No captured events yet</div>`;
  } else {
    entriesHtml = entries.map((e) => `
      <div style="font-size:0.85rem;color:#6b7280;padding:2px 0">
        <span style="color:#9ca3af;font-size:0.75rem">[${esc(e.source || "event")}]</span> ${esc(e.text || "")}
      </div>
    `).join("");
  }
  html += section(`Context (${entries.length})`, entriesHtml);

  // --- Scratch memory ---
  const scratch = state.scratch || "";
  html += section("Scratch memory", `
    <div style="font-size:0.85rem;color:#1f2937;line-height:1.5;white-space:pre-wrap;word-wrap:break-word">${scratch ? esc(scratch) : '<span style="color:#9ca3af">Empty</span>'}</div>
  `);

  // --- Tools ---
  const directory = Array.isArray(state.actor_directory) ? state.actor_directory : [];
  let toolsHtml;
  if (directory.length === 0) {
    toolsHtml = `<div style="color:#9ca3af;font-size:0.85rem">No tool actors on this page</div>`;
  } else {
    toolsHtml = directory.map((a) => {
      const skills = (a.skills || []).map((s) => esc(s.skill_name || s.name || "")).filter(Boolean).join(", ");
      return `<div style="padding:0.25rem 0;font-size:0.85rem">
        <span style="color:#1f2937;font-weight:500">${esc(a.id || "")}</span>
        <span style="color:#6b7280"> · ${esc(a.name || "")}</span>
        ${skills ? `<div style="color:#9ca3af;font-size:0.8rem;padding-left:0.5rem">${skills}</div>` : ""}
      </div>`;
    }).join("");
  }
  html += section(`Tools (${directory.length})`, toolsHtml);

  // --- Feed ---
  const feed = Array.isArray(state.feed_posts) ? state.feed_posts.slice(0, 10) : [];
  let feedHtml;
  if (feed.length === 0) {
    feedHtml = `<div style="color:#9ca3af;font-size:0.85rem">Feed not loaded yet</div>`;
  } else {
    feedHtml = feed.map((p) => `
      <div style="font-size:0.85rem;color:#6b7280;padding:2px 0">
        <span style="color:#1f2937">@${esc(p.username || "")}</span>: ${esc((p.title || p.content || "").slice(0, 100))}
      </div>
    `).join("");
  }
  html += section(`Feed snapshot (${feed.length})`, feedHtml);

  // --- Profile context ---
  if (state.owner_profile && (state.owner_profile.display_name || state.owner_profile.bio)) {
    const p = state.owner_profile;
    html += section("Page owner context", `
      ${p.display_name ? `<div style="font-size:0.9rem;color:#1f2937">${esc(p.display_name)}</div>` : ""}
      ${p.bio ? `<div style="font-size:0.85rem;color:#6b7280;margin-top:0.25rem;white-space:pre-wrap">${esc(p.bio)}</div>` : ""}
      <div style="font-size:0.8rem;color:#9ca3af;margin-top:0.5rem">
        ${p.followers_count || 0} followers · ${p.follows_count || 0} following · ${p.posts_count || 0} posts
        ${p.joined_at ? ` · joined ${esc(fmtJoinedAt(p.joined_at))}` : ""}
      </div>
    `);
  }

  // --- Reset controls ---
  html += `<section style="margin-top:1.5rem;padding:1rem;background:#fafafa;border:1px solid #e5e7eb;border-radius:8px">
    <h2 style="font-size:0.9rem;font-weight:600;color:#6b7280;text-transform:uppercase;letter-spacing:0.05em;margin:0 0 0.5rem 0">Memory</h2>
    <div style="display:flex;gap:0.5rem;align-items:center">
      <button id="agent-reset-memory" style="padding:0.35rem 0.9rem;border:1px solid #d1d5db;border-radius:6px;background:#fff;color:#374151;font-size:0.8rem;cursor:pointer">Clear scratch + history</button>
      <button id="agent-reset-all" style="padding:0.35rem 0.9rem;border:1px solid #dc2626;border-radius:6px;background:#fff;color:#dc2626;font-size:0.8rem;cursor:pointer">Reset everything</button>
      <span style="flex:1"></span>
      <span style="font-size:0.75rem;color:#9ca3af">State persists in IndexedDB keyed by @${esc(state.username || state.page_owner || "")}</span>
    </div>
  </section>`;

  return html;
}

export async function renderAgentPage(root) {
  if (!root) return;

  let lastStatus = null;
  let timer = null;
  let bootRetries = 0;

  const paint = async () => {
    let state = await requestSnapshot();
    // Cold-start race: app.js's startAgent is async; if we navigate to
    // /agent very early, the worker may not have instantiated the agent
    // wasm yet. Retry a couple times before giving up.
    if (!state && bootRetries < 5) {
      bootRetries++;
      setTimeout(paint, 400);
      root.innerHTML = `<div style="padding:2rem;text-align:center;color:#9ca3af">Starting agent...</div>`;
      return;
    }
    root.innerHTML = renderState(state, lastStatus);
    // Wire buttons (re-bound after each paint since innerHTML wipes them).
    const consentBtn = root.querySelector("#agent-consent-btn");
    if (consentBtn) consentBtn.addEventListener("click", () => {
      agentConsent();
      setTimeout(paint, 400);
    });
    const resetMem = root.querySelector("#agent-reset-memory");
    if (resetMem) resetMem.addEventListener("click", () => {
      if (confirm("Clear scratch memory + action history? (Model stays loaded.)")) {
        agentReset("memory");
        setTimeout(paint, 400);
      }
    });
    const resetAll = root.querySelector("#agent-reset-all");
    if (resetAll) resetAll.addEventListener("click", () => {
      if (confirm("Reset entire agent state including persisted memory? This cannot be undone.")) {
        agentReset("all");
        setTimeout(paint, 400);
      }
    });
  };

  // Keep in sync with status changes for immediate feedback.
  onStatus((s) => {
    lastStatus = s;
    // Re-paint quickly on status change so phase transitions are visible.
    paint();
  });

  // Initial paint + periodic refresh while page is visible.
  paint();
  const tick = () => {
    if (document.visibilityState === "visible") paint();
    timer = setTimeout(tick, REFRESH_MS);
  };
  timer = setTimeout(tick, REFRESH_MS);

  // Cleanup on SPA nav (best-effort — module-scope timer persists otherwise).
  root.addEventListener("edgebox:unmount", () => {
    if (timer) clearTimeout(timer);
  });
}
