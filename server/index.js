import { createServer } from "node:http";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getProfile, getBox, getPageBox, getLayout, saveProfile, listProfiles, addPost, getSubscriptions, subscribe, unsubscribe, getAggregatedFeed, saveSubscriptions, getAssetPath, getCatalog, saveCatalog, addCatalogItem, removeCatalogItem, getMarketplaceWasm, saveMarketplaceWasm, getUserActorIds, getCatalogItem, getUserManifest } from "./store.js";
import { compileBox, compileForDid, createCompileTarget } from "./compiler.js";
import { putRecordForSession, deleteRecordForSession } from "./atproto/writes.js";
import { putRecord as cachePutRecord, listRecordsForDid, getDidForHandle } from "./appview/cache.js";
import { getLayoutForDid } from "./appview/layout.js";
import { createCompileQueue } from "./appview/compile_queue.js";
import { buildAtprotoFeed } from "./appview/feed.js";
import { liveFeedForViewer } from "./appview/live.js";
import { normalizeBlueskyPost } from "./appview/normalize.js";
import { buildMarketplaceCatalog } from "./appview/marketplace.js";
import { checkAgentCanInvoke } from "./appview/permissions.js";
import { resolveHandle } from "./atproto/client.js";
import { runBox } from "../runner/box_runtime.js";
import { getSession, createSession, destroyRequestSession, setSessionCookie, clearSessionCookie } from "./auth.js";
import { loginWithHandle, clientMetadata } from "./oauth.js";
import { createIndexer } from "./atproto/indexer.js";
import { renderNav, escapeHtml } from "./nav.js";
import { joinRoom, leaveRoom, broadcast, sendTo, getRoomPeers } from "./signal.js";
import { announcePresence, startGracePeriod, getOnlineCatalog, sendToUser } from "./presence.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const PORT = parseInt(process.env.PORT || "3000", 10);

// atproto handles: lowercase, dot-separated, at least one dot (a domain).
// e.g. alice.test, alice.bsky.social. Also tolerates the legacy short-name
// fixtures (alice, dist, ...) for back-compat during the atproto migration.
const HANDLE_RE = /^(?:[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+|[a-z0-9_]{1,32})$/;
// Legacy alias still used across the codebase — same regex, rename pending in 13H.
const USERNAME_RE = HANDLE_RE;

const STATIC_FILES = {
  "/runner/app.js": { path: join(ROOT_DIR, "runner", "app.js"), type: "text/javascript" },
  "/runner/browser_runner.js": { path: join(ROOT_DIR, "runner", "browser_runner.js"), type: "text/javascript" },
  "/runner/box_runtime.js": { path: join(ROOT_DIR, "runner", "box_runtime.js"), type: "text/javascript" },
  "/runner/actor_runtime.js": { path: join(ROOT_DIR, "runner", "actor_runtime.js"), type: "text/javascript" },
  "/runner/inference_worker.js": { path: join(ROOT_DIR, "runner", "inference_worker.js"), type: "text/javascript" },
  "/runner/inference_bridge.js": { path: join(ROOT_DIR, "runner", "inference_bridge.js"), type: "text/javascript" },
  "/runner/agent_client.js": { path: join(ROOT_DIR, "runner", "agent_client.js"), type: "text/javascript" },
  "/runner/agent_page.js": { path: join(ROOT_DIR, "runner", "agent_page.js"), type: "text/javascript" },
  "/runner/workspace.js": { path: join(ROOT_DIR, "runner", "workspace.js"), type: "text/javascript" },
  "/runner/viewer_actors.js": { path: join(ROOT_DIR, "runner", "viewer_actors.js"), type: "text/javascript" },
  // Runtime agent wasm — served directly (not via marketplace) so the worker
  // can fetch it regardless of marketplace registration.
  "/runner/agent.wasm": { path: join(ROOT_DIR, "data", "boxes", "dist", "actors", "agent.wasm"), type: "application/wasm" },
};

const DEFAULT_LAYOUT = [
  { type: "text", class: "view", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "Welcome", fontSize: "2rem", fontWeight: "bold", textAlign: "center" },
  { type: "posts", class: "view", col: 1, colSpan: 12, row: 2, rowSpan: 1 },
];

function setHeaders(res, status, contentType) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net; worker-src 'self' blob:; connect-src 'self' https://cdn.jsdelivr.net https://huggingface.co https://*.hf.co https://*.cloudfront.net; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; media-src 'self' https: blob:; font-src 'self'",
  });
}

function buildPage(title, nav, content, userData) {
  const userScript = userData
    ? `\n<script id="edgebox-user" type="application/json">${JSON.stringify(userData).replace(/</g, "\\u003c")}</script>`
    : "";
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
:root{--lb-primary:#2563eb;--lb-primary-hover:#1d4ed8;--lb-success:#16a34a;--lb-warning:#f59e0b;--lb-error:#dc2626;--lb-thinking:#8b5cf6;--lb-bg:#fff;--lb-bg-muted:#fafafa;--lb-border:#e5e7eb;--lb-text:#1f2937;--lb-text-secondary:#6b7280;--lb-text-tertiary:#9ca3af;--lb-radius:8px}
button,[role="button"]{cursor:pointer}
button:focus-visible,a:focus-visible,input:focus-visible,textarea:focus-visible{outline:2px solid var(--lb-primary);outline-offset:2px}
#lb-progress{position:fixed;top:0;left:0;height:3px;z-index:9999;background:var(--lb-primary);width:0;opacity:0;transition:width 0.3s ease,opacity 0.15s ease;pointer-events:none}
#lb-progress.active{opacity:1}
#edgebox-nav{display:flex;align-items:center;gap:1rem;padding:0.6rem 1.5rem;background:#1a1a1a;color:#fff;font-family:system-ui,sans-serif;font-size:0.9rem}
#edgebox-nav a{color:#93c5fd;text-decoration:none;padding:0.2rem 0;border-bottom:2px solid transparent;transition:color 0.15s,border-color 0.15s}
#edgebox-nav a:hover{color:#bfdbfe}
#edgebox-nav a.active{border-bottom-color:#93c5fd}
#edgebox-nav a.lb-brand{color:#fff;font-weight:600;border-bottom:none}
#edgebox-nav a.lb-brand:hover{color:#e0e0e0}
#edgebox-nav button{color:#93c5fd;background:none;border:none;cursor:pointer;font-size:0.9rem;padding:0;font-family:inherit;transition:color 0.15s}
#edgebox-nav button:hover{color:#bfdbfe}
.lb-skeleton{background:linear-gradient(90deg,#f3f4f6 25%,#e5e7eb 50%,#f3f4f6 75%);background-size:200% 100%;animation:lb-shimmer 1.5s infinite;border-radius:var(--lb-radius)}
@keyframes lb-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes lb-blink{0%,100%{opacity:1}50%{opacity:0}}

/* Rich post rendering — emitted by the posts View codegen, FeedBox, and box_v1. */
.lb-posts{display:flex;flex-direction:column;gap:0.75rem;max-width:100%;min-width:0;overflow-y:auto}
.lb-posts[data-scroll]{overflow-y:auto}
.lb-post{background:var(--lb-bg,#fff);border:1px solid var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);padding:1rem;max-width:100%;min-width:0;overflow:hidden;word-wrap:break-word;overflow-wrap:anywhere;font-family:system-ui,sans-serif;flex-shrink:0}
.lb-post-author{display:flex;align-items:center;gap:0.5rem;font-size:0.9rem;margin-bottom:0.5rem;min-width:0}
.lb-avatar{width:36px;height:36px;border-radius:50%;object-fit:cover;flex-shrink:0;background:var(--lb-bg-muted,#fafafa)}
.lb-post-author .lb-name{font-weight:600;color:var(--lb-text,#1f2937);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lb-post-author .lb-handle{color:var(--lb-text-secondary,#6b7280);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.lb-post-title{font-size:1.05rem;font-weight:600;margin:0 0 0.5rem 0;line-height:1.3;color:var(--lb-text,#1f2937)}
.lb-post-content{line-height:1.55;color:var(--lb-text,#1f2937);margin:0;white-space:pre-wrap;word-wrap:break-word;overflow-wrap:anywhere}
.lb-post-time{display:block;font-size:0.8rem;color:var(--lb-text-tertiary,#9ca3af);margin-top:0.5rem}

/* Facet spans */
.lb-facet-link,.lb-facet-tag,.lb-facet-mention{color:var(--lb-primary,#2563eb);text-decoration:none}
.lb-facet-link:hover,.lb-facet-tag:hover,.lb-facet-mention:hover{text-decoration:underline}

/* Embeds */
.lb-embed{display:block;margin-top:0.6rem;max-width:100%}
.lb-embed-image{margin:0.6rem 0 0 0}
.lb-embed-image img{display:block;width:100%;max-width:100%;max-height:400px;height:auto;object-fit:cover;border-radius:var(--lb-radius,8px);background:var(--lb-bg-muted,#fafafa)}
.lb-embed-external{display:block;padding:0.75rem 0.9rem;border:1px solid var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);text-decoration:none;color:inherit;transition:background 0.12s}
.lb-embed-external:hover{background:var(--lb-bg-muted,#fafafa)}
.lb-embed-title{display:block;font-weight:600;margin-bottom:0.2rem;color:var(--lb-text,#1f2937);font-size:0.95rem}
.lb-embed-desc{display:block;color:var(--lb-text-secondary,#6b7280);font-size:0.88rem;line-height:1.4;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.lb-embed-quote{margin:0.6rem 0 0 0;padding:0.5rem 0.75rem;border-left:3px solid var(--lb-border,#e5e7eb);color:var(--lb-text-secondary,#6b7280);font-style:italic;font-size:0.9rem;background:var(--lb-bg-muted,#fafafa);border-radius:0 var(--lb-radius,8px) var(--lb-radius,8px) 0}
.lb-embed-quote a{color:var(--lb-primary,#2563eb);text-decoration:none;word-break:break-all}

/* When the posts View sets a maxHeight, give it a scroll container treatment. */
.lb-posts-scroll{max-height:var(--lb-posts-max,480px);overflow-y:auto;padding-right:0.25rem}
.lb-posts-scroll::-webkit-scrollbar{width:6px}
.lb-posts-scroll::-webkit-scrollbar-thumb{background:var(--lb-border,#e5e7eb);border-radius:3px}

/* Identity composite — banner+avatar+name+bio+counts+pinned post. */
.lb-identity{display:flex;flex-direction:column;min-height:0;border:1px solid var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);background:var(--lb-bg,#fff);overflow:hidden}
.lb-identity-banner{aspect-ratio:3/1;min-height:90px;max-height:40%;background:linear-gradient(135deg,#667eea,#764ba2);flex-shrink:0;overflow:hidden}
.lb-identity-banner img{width:100%;height:100%;object-fit:cover;display:block}
.lb-identity-avatar{width:72px;height:72px;border-radius:50%;border:3px solid var(--lb-bg,#fff);margin:-36px 0 0 1rem;object-fit:cover;background:var(--lb-bg-muted,#fafafa);flex-shrink:0;position:relative;z-index:2;display:block}
.lb-identity-body{padding:0.5rem 1rem 1rem 1rem;display:flex;flex-direction:column;gap:0.375rem;flex:1 1 auto;min-height:0;overflow-y:auto}
.lb-identity-name{font-size:1.25rem;font-weight:600;margin:0;color:var(--lb-text,#1f2937);line-height:1.2}
.lb-identity-handle{font-size:0.9rem;color:var(--lb-text-secondary,#6b7280)}
.lb-identity-bio{margin:0;line-height:1.5;color:var(--lb-text,#1f2937);white-space:pre-wrap;word-wrap:break-word;overflow-wrap:anywhere}
.lb-identity-stats{display:flex;flex-wrap:wrap;gap:0.75rem;font-size:0.875rem;color:var(--lb-text-secondary,#6b7280);margin:0.25rem 0 0 0;align-items:center}
.lb-identity-stats strong{color:var(--lb-text,#1f2937);font-weight:600}
.lb-identity-joined{margin-left:auto}
.lb-identity-pinned{margin-top:0.75rem;padding-top:0.5rem;border-top:1px solid var(--lb-border,#e5e7eb)}
.lb-identity-pinned::before{content:"Pinned";display:block;font-size:0.7rem;color:var(--lb-text-secondary,#6b7280);text-transform:uppercase;letter-spacing:0.06em;margin-bottom:0.5rem;font-weight:600}

/* Feed composite — tabbed Posts/Replies/Media/Likes via pure-CSS radio tabs.
   Per-instance :checked rules are emitted inline per feed view so multiple
   feed views in the same Box keep independent tab state. */
.lb-feed{display:flex;flex-direction:column;min-height:0}
.lb-feed > input[type=radio]{position:absolute;opacity:0;pointer-events:none}
.lb-feed-tabs{display:flex;gap:0.25rem;border-bottom:1px solid var(--lb-border,#e5e7eb);flex-shrink:0}
.lb-feed-tabs label{cursor:pointer;padding:0.5rem 0.875rem;color:var(--lb-text-secondary,#6b7280);border-bottom:2px solid transparent;margin-bottom:-1px;font-size:0.9rem;user-select:none;transition:color 0.12s}
.lb-feed-tabs label:hover{color:var(--lb-text,#1f2937)}
.lb-feed-panels{flex:1 1 auto;min-height:0;position:relative;overflow:hidden}
.lb-feed-panel{display:none;flex-direction:column;gap:0.75rem;padding:0.75rem 0;position:absolute;inset:0;overflow-y:auto}
.lb-feed-panel:empty::after{content:"Nothing here yet";display:block;padding:2rem;text-align:center;color:var(--lb-text-tertiary,#9ca3af);font-size:0.9rem}

/* Fit-to-cell contract: views and actors occupy their cell exactly.
   Flex chain: cell → view-fragment or [data-actor] mount → inner root.
   Each level stretches its first child to fill. min-height:0 lets the
   child shrink below its intrinsic min-content so tall content scrolls
   inside instead of pushing the cell. */
.lb-layout > [data-lb-cell]{display:flex;flex-direction:column}
.lb-layout > [data-lb-cell] > *{flex:1 1 auto;min-height:0;min-width:0}
[data-actor]{display:flex;flex-direction:column}
[data-actor] > *{flex:1 1 auto;min-height:0;min-width:0}

/* Inline thread expansion */
.lb-thread-panel{margin:0.5rem 0 0 0;padding:0.5rem 0.75rem;border-left:3px solid var(--lb-border,#e5e7eb);display:flex;flex-direction:column;gap:0.5rem}
.lb-thread-panel .lb-post{box-shadow:none;background:var(--lb-bg-muted,#fafafa)}
.lb-thread-loading,.lb-thread-empty,.lb-thread-error{font-size:0.85rem;color:var(--lb-text-secondary,#6b7280);padding:0.5rem 0}
.lb-thread-error{color:var(--lb-error,#dc2626)}
.lb-action-count[role="button"]{cursor:pointer}
.lb-action-count[role="button"]:hover{text-decoration:underline}

/* Inline reply compose */
.lb-reply-compose{margin:0.5rem 0 0 0;padding:0.75rem;border:1px solid var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);background:var(--lb-bg-muted,#fafafa)}
.lb-reply-compose textarea{width:100%;min-height:70px;padding:0.5rem;border:1px solid var(--lb-border,#e5e7eb);border-radius:6px;resize:vertical;font-family:inherit;font-size:0.9rem;box-sizing:border-box;background:var(--lb-bg,#fff);color:var(--lb-text,#1f2937)}
.lb-reply-compose textarea:focus{outline:2px solid var(--lb-primary,#2563eb);outline-offset:-1px}
.lb-reply-actions{display:flex;justify-content:space-between;align-items:center;margin-top:0.5rem;gap:0.5rem}
.lb-char-count{font-size:0.78rem;color:var(--lb-text-tertiary,#9ca3af);font-variant-numeric:tabular-nums}
.lb-char-count.is-over{color:var(--lb-error,#dc2626)}
.lb-btn{padding:0.4rem 0.9rem;border-radius:6px;border:none;cursor:pointer;font-size:0.85rem;font-family:inherit;transition:background 0.12s}
.lb-btn-primary{background:var(--lb-primary,#2563eb);color:#fff}
.lb-btn-primary:hover:not(:disabled){background:var(--lb-primary-hover,#1d4ed8)}
.lb-btn-primary:disabled{opacity:0.5;cursor:not-allowed}
.lb-btn-secondary{background:none;color:var(--lb-text-secondary,#6b7280)}
.lb-btn-secondary:hover{color:var(--lb-text,#1f2937);background:rgba(0,0,0,0.04)}

/* Reposted-by banner */
.lb-reposted-by{font-size:0.82rem;color:var(--lb-text-secondary,#6b7280);margin-bottom:0.4rem;display:flex;align-items:center;gap:0.35rem}
.lb-reposted-by a{color:inherit;text-decoration:none}
.lb-reposted-by a:hover{text-decoration:underline}

/* Hydrated quote card */
.lb-avatar-sm{width:22px;height:22px;border-radius:50%;object-fit:cover;flex-shrink:0}
.lb-quote-hydrated{padding:0.6rem 0.75rem;background:var(--lb-bg-muted,#fafafa);border:1px solid var(--lb-border,#e5e7eb);border-radius:var(--lb-radius,8px);font-style:normal;color:var(--lb-text,#1f2937)}
.lb-quote-author{display:flex;align-items:center;gap:0.35rem;font-size:0.82rem;margin-bottom:0.3rem}
.lb-quote-text{font-size:0.9rem;line-height:1.45;white-space:pre-wrap;word-wrap:break-word}

/* Interaction bar */
.lb-actions{display:flex;gap:0.25rem;margin-top:0.75rem;padding-top:0.5rem;border-top:1px solid var(--lb-border,#e5e7eb)}
.lb-action{background:none;border:none;padding:0.35rem 0.6rem;border-radius:999px;cursor:pointer;color:var(--lb-text-secondary,#6b7280);display:inline-flex;align-items:center;gap:0.3rem;font-size:0.85rem;font-family:inherit;transition:background 0.12s,color 0.12s}
.lb-action:hover{background:var(--lb-bg-muted,#fafafa);color:var(--lb-text,#1f2937)}
.lb-action.is-active.lb-action-like{color:var(--lb-error,#dc2626)}
.lb-action.is-active.lb-action-repost{color:var(--lb-success,#16a34a)}
.lb-action-count{font-variant-numeric:tabular-nums;font-size:0.82rem;min-width:0.8em}
.lb-action-count:empty,.lb-action-count[data-zero]{color:var(--lb-text-tertiary,#9ca3af)}
</style>
<script>
// Client-side interaction hook — intercepts .lb-action clicks and POSTs to
// /api/interact/*. Idempotent: re-attaches on SPA nav via MutationObserver.
(function(){
  let toastEl;
  function showToast(text){
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.id = 'lb-toast';
      toastEl.style.cssText = 'position:fixed;bottom:1rem;left:50%;transform:translateX(-50%);background:#1f2937;color:#fff;padding:0.5rem 0.9rem;border-radius:8px;font-size:0.85rem;z-index:10000;opacity:0;transition:opacity 0.2s;pointer-events:none;max-width:90vw;box-shadow:0 4px 12px rgba(0,0,0,0.2)';
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.opacity = '1';
    clearTimeout(toastEl._t);
    toastEl._t = setTimeout(() => { toastEl.style.opacity = '0'; }, 3000);
  }
  // Inline compose used for reply + quote. The mode picks the endpoint,
  // placeholder, and button label; the UI shape is identical.
  function openCompose(btn, mode) {
    const bar = btn.closest('.lb-actions');
    if (!bar) return;
    const next = bar.nextElementSibling;
    if (next && next.classList && next.classList.contains('lb-reply-compose') && next.dataset.lbComposeMode === mode) {
      next.querySelector('textarea')?.focus();
      return;
    }
    // Replace any open compose of a different mode.
    if (next && next.classList && next.classList.contains('lb-reply-compose')) next.remove();
    const uri = bar.dataset.lbPostUri;
    const cid = bar.dataset.lbPostCid;
    if (!uri || !cid) { showToast('Cannot ' + mode + ' — missing post identity'); return; }
    const config = mode === 'quote'
      ? { placeholder: 'Add your comment...', button: 'Quote', endpoint: '/api/interact/quote', counter: 'quote count' }
      : { placeholder: 'Post your reply...', button: 'Reply', endpoint: '/api/interact/reply', counter: 'reply count' };
    const wrap = document.createElement('div');
    wrap.className = 'lb-reply-compose';
    wrap.dataset.lbComposeMode = mode;
    wrap.innerHTML = [
      '<textarea placeholder="' + config.placeholder + '" maxlength="300" aria-label="' + config.button + ' text"></textarea>',
      '<div class="lb-reply-actions">',
        '<span class="lb-char-count">0 / 300</span>',
        '<div style="display:flex;gap:0.35rem">',
          '<button type="button" class="lb-btn lb-btn-secondary lb-compose-cancel">Cancel</button>',
          '<button type="button" class="lb-btn lb-btn-primary lb-compose-send" disabled>' + config.button + '</button>',
        '</div>',
      '</div>',
    ].join('');
    bar.parentNode.insertBefore(wrap, bar.nextSibling);
    const ta = wrap.querySelector('textarea');
    const count = wrap.querySelector('.lb-char-count');
    const send = wrap.querySelector('.lb-compose-send');
    ta.focus();
    ta.addEventListener('input', () => {
      const n = ta.value.length;
      count.textContent = n + ' / 300';
      count.classList.toggle('is-over', n > 300);
      send.disabled = !ta.value.trim() || n > 300;
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { wrap.remove(); }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !send.disabled) { send.click(); }
    });
    wrap.querySelector('.lb-compose-cancel').addEventListener('click', () => wrap.remove());
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        const res = await fetch(config.endpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ uri, cid, text: ta.value.trim() }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          showToast(config.button + ' failed: ' + ((data && data.error) || ('HTTP ' + res.status)));
          send.disabled = false;
          return;
        }
        // Replies bump the reply count; quotes become a new top-level post
        // so there's no count to bump locally.
        if (mode === 'reply') {
          const replyBtn = bar.querySelector('.lb-action-reply');
          if (replyBtn) {
            const c = replyBtn.querySelector('.lb-action-count');
            if (c) c.textContent = (parseInt(c.textContent || '0', 10) || 0) + 1;
          }
        }
        wrap.remove();
        showToast(config.button === 'Reply' ? 'Reply posted' : 'Quote posted');
      } catch (err) {
        showToast(config.button + ' failed: ' + err.message);
        send.disabled = false;
      }
    });
  }
  // Inline thread view. Click the reply button's count span (when >0) to
  // expand replies below the post; click again to collapse.
  async function openThread(bar, targetUri) {
    const existing = bar.nextElementSibling;
    if (existing && existing.classList && existing.classList.contains('lb-thread-panel')) {
      existing.remove();
      return;
    }
    const panel = document.createElement('div');
    panel.className = 'lb-thread-panel';
    panel.innerHTML = '<div class="lb-thread-loading">Loading replies...</div>';
    bar.parentNode.insertBefore(panel, bar.nextSibling);
    try {
      const res = await fetch('/api/thread?uri=' + encodeURIComponent(targetUri));
      const data = await res.json().catch(() => ({}));
      if (!data || !data.ok) {
        panel.innerHTML = '<div class="lb-thread-error">' + ((data && data.error) || ('HTTP ' + res.status)) + '</div>';
        return;
      }
      if (!data.posts || data.posts.length === 0) {
        panel.innerHTML = '<div class="lb-thread-empty">No replies yet.</div>';
        return;
      }
      panel.innerHTML = '';
      for (const post of data.posts) panel.appendChild(renderReplyCard(post));
    } catch (err) {
      panel.innerHTML = '<div class="lb-thread-error">Failed: ' + err.message + '</div>';
    }
  }
  function renderReplyCard(post) {
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#x27;'})[c]);
    const parts = [];
    parts.push('<article class="lb-post">');
    if (post.author) {
      parts.push('<header class="lb-post-author">');
      if (post.author.avatarUrl) parts.push('<img class="lb-avatar" src="' + esc(post.author.avatarUrl) + '" alt="">');
      if (post.author.displayName) parts.push('<span class="lb-name">' + esc(post.author.displayName) + '</span>');
      if (post.author.handle) parts.push(' <span class="lb-handle">@' + esc(post.author.handle) + '</span>');
      parts.push('</header>');
    }
    if (post.content) parts.push('<p class="lb-post-content">' + esc(post.content) + '</p>');
    if (post.uri) {
      const likeRkey = esc((post.viewerLikeUri || '').split('/').pop() || '');
      const repostRkey = esc((post.viewerRepostUri || '').split('/').pop() || '');
      const liked = !!post.viewerLikeUri;
      const reposted = !!post.viewerRepostUri;
      parts.push('<div class="lb-actions" data-lb-post-uri="' + esc(post.uri) + '" data-lb-post-cid="' + esc(post.cid || '') + '">');
      parts.push('<button type="button" class="lb-action lb-action-reply" data-lb-act="reply">&#128172; <span class="lb-action-count">' + (post.replyCount || 0) + '</span></button>');
      parts.push('<button type="button" class="lb-action lb-action-repost' + (reposted ? ' is-active' : '') + '" data-lb-act="' + (reposted ? 'unrepost' : 'repost') + '" data-lb-rkey="' + repostRkey + '">&#128257; <span class="lb-action-count">' + (post.repostCount || 0) + '</span></button>');
      parts.push('<button type="button" class="lb-action lb-action-quote" data-lb-act="quote">&#128221;</button>');
      parts.push('<button type="button" class="lb-action lb-action-like' + (liked ? ' is-active' : '') + '" data-lb-act="' + (liked ? 'unlike' : 'like') + '" data-lb-rkey="' + likeRkey + '">' + (liked ? '\u2764' : '\u2661') + ' <span class="lb-action-count">' + (post.likeCount || 0) + '</span></button>');
      parts.push('</div>');
    }
    parts.push('</article>');
    const wrapper = document.createElement('div');
    wrapper.innerHTML = parts.join('');
    return wrapper.firstElementChild;
  }
  async function handle(e){
    const btn = e.target.closest('.lb-action');
    if (!btn) return;
    const act = btn.dataset.lbAct;
    if (!act) return;
    // Reply-count click (when >0) opens the thread inline; icon click opens compose.
    if (act === 'reply') {
      const countEl = e.target.closest('.lb-action-count');
      if (countEl && btn.contains(countEl)) {
        const n = parseInt(countEl.textContent || '0', 10) || 0;
        if (n > 0) {
          e.preventDefault();
          const bar = btn.closest('.lb-actions');
          const uri = bar?.dataset?.lbPostUri;
          if (uri) openThread(bar, uri);
          return;
        }
      }
      e.preventDefault();
      openCompose(btn, 'reply');
      return;
    }
    if (act === 'quote') { e.preventDefault(); openCompose(btn, act); return; }
    e.preventDefault();
    const bar = btn.closest('.lb-actions');
    if (!bar) return;
    const uri = bar.dataset.lbPostUri;
    const cid = bar.dataset.lbPostCid;
    if (!uri) return;
    btn.disabled = true;
    try {
      const body = { uri, cid, rkey: btn.dataset.lbRkey || undefined };
      const res = await fetch('/api/interact/' + act, { method: 'POST', headers: {'content-type':'application/json'}, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        const msg = (data && data.error) || ('HTTP ' + res.status);
        console.warn('[lb-action]', act, 'failed:', msg);
        showToast(act + ' failed: ' + msg);
        btn.disabled = false;
        return;
      }
      // Optimistic UI update: toggle state, bump/decrement count, update rkey.
      const countEl = btn.querySelector('.lb-action-count');
      let n = parseInt(countEl?.textContent || '0', 10) || 0;
      if (act === 'like') { btn.classList.add('is-active'); btn.dataset.lbAct = 'unlike'; btn.dataset.lbRkey = (data.uri||'').split('/').pop()||''; btn.innerHTML = '\u2764 <span class="lb-action-count">' + (n+1) + '</span>'; }
      else if (act === 'unlike') { btn.classList.remove('is-active'); btn.dataset.lbAct = 'like'; btn.dataset.lbRkey = ''; btn.innerHTML = '\u2661 <span class="lb-action-count">' + Math.max(0,n-1) + '</span>'; }
      else if (act === 'repost') { btn.classList.add('is-active'); btn.dataset.lbAct = 'unrepost'; btn.dataset.lbRkey = (data.uri||'').split('/').pop()||''; btn.innerHTML = '\u{1f501} <span class="lb-action-count">' + (n+1) + '</span>'; }
      else if (act === 'unrepost') { btn.classList.remove('is-active'); btn.dataset.lbAct = 'repost'; btn.dataset.lbRkey = ''; btn.innerHTML = '\u{1f501} <span class="lb-action-count">' + Math.max(0,n-1) + '</span>'; }
    } catch {}
    btn.disabled = false;
  }
  document.addEventListener('click', handle);
})();
</script>
<script type="module" src="/runner/app.js"></script>
</head>
<body>
<div id="lb-progress"></div>
${nav}${userScript}
<div id="app-content">${content}</div><!-- /app-content -->
</body>
</html>`;
}

async function getUserData(session) {
  if (!session) return null;
  const manifest = await getUserManifest(session.handle);
  return {
    username: session.handle,
    actors: (manifest.actors || [])
      .filter((a) => (a.visibility || "public") !== "private")
      .map((a) => ({
        id: a.id,
        name: a.name || a.id,
        description: a.description || "",
        tags: a.tags || [],
        size: a.size || 0,
        author: a.author || session.handle,
        class: a.class || "actor",
        emits: a.emits || [],
        consumes: a.consumes || [],
        autonomy: a.autonomy || {},
        requires: a.requires || {},
        renderMode: a.renderMode || "standard",
        // placement: "page" | "workspace" | "both" — see docs/boxes_vs_workspace.md
        // Tells the runtime whether an equipped invocation should surface
        // the actor's HTML in the viewer's workspace tool slot, or run
        // headless with only a text summary flowing back to the agent.
        placement: a.placement || "page",
        skills: a.skills || [],
        state_summary: a.state_summary || "",
      })),
  };
}

// JSON/form bodies are small; uploads stream through handleUpload instead.
// Without a cap a single client could make the server buffer unbounded data.
const MAX_BODY_BYTES = Number(process.env.EDGEBOX_MAX_BODY_BYTES) || 1024 * 1024;

class BodyTooLargeError extends Error {
  constructor() {
    super("Request body too large");
    this.statusCode = 413;
  }
}

// Multipart uploads (images, audio, actor wasm): largest allowed file plus
// form overhead.
const MAX_MULTIPART_BYTES = 21 * 1024 * 1024;

async function readBodyBuffer(req, maxBytes) {
  const declared = Number(req.headers?.["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    req.resume();
    throw new BodyTooLargeError();
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxBytes) {
      req.resume();
      throw new BodyTooLargeError();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers?.["content-length"]);
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume();
      reject(new BodyTooLargeError());
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (c) => {
      if (done) return;
      size += c.length;
      if (size > maxBytes) {
        done = true;
        chunks.length = 0;
        req.resume();
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => { if (!done) { done = true; resolve(Buffer.concat(chunks).toString("utf-8")); } });
    req.on("error", (e) => { if (!done) { done = true; reject(e); } });
  });
}

// Maps a Matter "type" field onto its atproto collection NSID.
function matterTypeToCollection(matterType) {
  switch (matterType) {
    case "track":
    case "music":
      return "com.edgebox.matter.track";
    case "image":
      return "com.edgebox.matter.image";
    case "game":
      return "com.edgebox.matter.game";
    default:
      return "com.edgebox.matter.post";
  }
}

function buildMatterRecord(matterType, { title, content, metadata }) {
  const base = {
    $type: matterTypeToCollection(matterType),
    createdAt: new Date().toISOString(),
  };
  switch (matterTypeToCollection(matterType)) {
    case "com.edgebox.matter.track":
      return { ...base, title, artist: metadata?.artist, description: content, duration: metadata?.duration };
    case "com.edgebox.matter.image":
      return { ...base, caption: content, alt: metadata?.alt };
    case "com.edgebox.matter.game":
      return { ...base, gameType: metadata?.gameType || "unknown", result: title || "played", summary: content, metadata: metadata || {} };
    default:
      return { ...base, title: title || undefined, content };
  }
}

// Generate an atproto TID — a timestamped, sortable rkey. Not cryptographically
// rigorous (real TIDs use a clock component and a random suffix); good enough
// for Phase 13E.
// Given a "target" from the legacy API (either a handle or a username),
// produce its DID. Handles go through the atproto resolver; pure usernames
// (legacy fixtures) have no DID and return null.
async function resolveTargetToDid(target) {
  if (!target) return null;
  if (target.startsWith("did:")) return target;
  if (!target.includes(".")) return null;
  const cached = await getDidForHandle(target);
  if (cached) return cached;
  return await resolveHandle(target);
}

// Resolve a list of DIDs to handles via the AppView profile cache. DIDs
// without a cached profile are dropped rather than shown raw. Cap to 10 for
// display (the FeedBox uses this as a "Following: @a, @b, ..." preview).
async function followsToHandles(follows) {
  if (!Array.isArray(follows) || follows.length === 0) return [];
  const { getProfileView } = await import("./appview/cache.js");
  const out = [];
  for (const item of follows) {
    const did = typeof item === "string" ? item : item?.did;
    if (!did) continue;
    if (!did.startsWith("did:")) { // legacy username path — pass through
      out.push(did);
      continue;
    }
    const profile = await getProfileView(did);
    if (profile?.handle) out.push(profile.handle);
    if (out.length >= 10) break;
  }
  return out;
}

// Drops undefined values and empty nested objects/arrays so the serialized
// layout record doesn't carry stray nulls that might trip strict lexicon
// validation on some PDSes. JSON.stringify already drops undefined on
// objects, but we also strip nulls inside the grid/layout nodes where the
// editor occasionally emits them.
function stripUndefinedAndNulls(value) {
  if (Array.isArray(value)) {
    return value.map(stripUndefinedAndNulls).filter((v) => v !== undefined);
  }
  if (value === null || typeof value !== "object") return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    if (v === undefined || v === null) continue;
    const cleaned = stripUndefinedAndNulls(v);
    if (cleaned === undefined) continue;
    out[k] = cleaned;
  }
  return out;
}

function generateTid() {
  const micros = BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000));
  const ALPHABET = "234567abcdefghijklmnopqrstuvwxyz";
  let n = micros;
  let s = "";
  for (let i = 0; i < 13; i++) {
    s = ALPHABET[Number(n & 31n)] + s;
    n = n >> 5n;
  }
  return s;
}

// --- Auth pages ---

function handleLoginPage(req, res, session) {
  const error = new URL(req.url, "http://localhost").searchParams.get("error");
  const errorLabels = {
    invalid: "Invalid handle or password.",
    handle_not_found: "Could not resolve that handle. Check spelling and try again.",
    invalid_credentials: "Invalid credentials. If you use Bluesky, generate an app-password at bsky.app/settings/app-passwords.",
    pds_unreachable: "Couldn't reach your PDS. Try again in a moment.",
  };
  const errorMsg = error ? `<p style="color:#dc2626">${escapeHtml(errorLabels[error] || "Login failed.")}</p>` : "";
  const nav = renderNav(session, req.url);
  const content = `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:4rem auto;padding:0 1rem">
<style>h1{font-size:1.4rem}input,button{display:block;width:100%;padding:0.5rem;margin:0.5rem 0;border:1px solid #ccc;border-radius:4px;font-size:1rem;box-sizing:border-box}button{background:#2563eb;color:#fff;border:none;cursor:pointer}button:hover{background:#1d4ed8}button:disabled{background:#9ca3af;cursor:not-allowed}a{color:#2563eb}.hint{font-size:0.8rem;color:#9ca3af;margin:-0.25rem 0 0.5rem}</style>
<h1>edgeBox</h1>${errorMsg}
<p class="hint">Log in with any atproto handle (e.g. <code>alice.bsky.social</code>, <code>alice.test</code>).</p>
<form method="POST" action="/auth/login"><input name="handle" placeholder="handle (e.g. you.bsky.social)" required autocomplete="username" autocapitalize="off"><input name="password" type="password" placeholder="Password or app-password" required autocomplete="current-password"><button type="submit">Log in</button></form>
<p>No account yet? <a href="/register">Sign up on an atproto PDS</a> first.</p></div>`;
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Login — edgeBox", nav, content));
}

function handleRegisterPage(req, res, session) {
  const nav = renderNav(session, req.url);
  const content = `<div style="font-family:system-ui,sans-serif;max-width:540px;margin:4rem auto;padding:0 1rem;line-height:1.55">
<style>h1{font-size:1.4rem}a{color:#2563eb}code{background:#f3f4f6;padding:0.1rem 0.35rem;border-radius:4px;font-size:0.9em}.card{border:1px solid #e5e7eb;border-radius:8px;padding:1rem 1.25rem;margin:0.75rem 0;background:#fff}.card h3{margin-top:0;font-size:1rem}</style>
<h1>Create an account</h1>
<p>edgeBox is atproto-native — your identity lives on an atproto PDS, not on our servers. Pick whichever route fits:</p>
<div class="card"><h3>Bluesky (easiest)</h3><p>Sign up at <a href="https://bsky.app" target="_blank" rel="noopener">bsky.app</a>. Once you have a handle, <a href="https://bsky.app/settings/app-passwords" target="_blank" rel="noopener">create an app-password</a> and use it here with your handle.</p></div>
<div class="card"><h3>Self-hosted PDS</h3><p>Run your own atproto PDS (see <a href="https://atproto.com/guides/self-hosting" target="_blank" rel="noopener">atproto.com/guides/self-hosting</a>), then log in with your handle + password.</p></div>
<div class="card"><h3>Local dev</h3><p>Run <code>bash deploy/dev-pds/up.sh</code> then <code>node scripts/seed_dev_pds.js</code>. Log in as <code>alice.test</code> with the password printed by the seed script.</p></div>
<p><a href="/login">← Back to login</a></p></div>`;
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Sign up — edgeBox", nav, content));
}

async function handleAuthLogin(req, res) {
  const body = await readBody(req);
  const params = new URLSearchParams(body);
  const handle = (params.get("handle") || params.get("username") || "").trim().toLowerCase().replace(/^@/, "");
  const password = params.get("password") || "";

  if (!HANDLE_RE.test(handle) || !password) {
    res.writeHead(302, { Location: "/login?error=invalid" });
    res.end();
    return;
  }

  let authed;
  try {
    authed = await loginWithHandle(handle, password);
  } catch (err) {
    const code = err?.message || "invalid";
    res.writeHead(302, { Location: `/login?error=${encodeURIComponent(code)}` });
    res.end();
    return;
  }

  const sessionId = await createSession(authed);
  setSessionCookie(res, sessionId, req);
  res.writeHead(302, { Location: `/@${authed.handle}` });
  res.end();
}

async function handleAuthLogout(req, res, session) {
  if (session) await destroyRequestSession(req);
  clearSessionCookie(res);
  res.writeHead(302, { Location: "/login" });
  res.end();
}

// --- Profile ---

async function handleProfile(req, res, username, session) {
  if (!USERNAME_RE.test(username)) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
    return;
  }

  const profile = await getProfile(username);
  if (!profile) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end(`User @${username} not found`);
    return;
  }

  const pageBox = await getPageBox(username);
  if (!pageBox) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("Box not available");
    return;
  }
  const boxWasm = pageBox.wasm;

  // Pull the page owner's authored agent.context (public, capped at 5 KB
  // by POST /api/agent/context). Visiting viewers' agents consume this as
  // a fenced "About This Page (authored by owner)" section in their
  // reasoning prompt. Absent or empty → skipped entirely. No manifest
  // cross-fetch needed for the owner's own view — this is cheap disk read.
  let ownerAgentContext = "";
  try {
    const ownerManifest = await getUserManifest(username);
    if (ownerManifest && ownerManifest.agent && typeof ownerManifest.agent.context === "string") {
      ownerAgentContext = ownerManifest.agent.context;
    }
  } catch {}

  const inputJson = JSON.stringify({
    _version: "1",
    profile: {
      username: profile.username,
      displayName: profile.displayName,
      bio: profile.bio,
      avatarUrl: profile.avatarUrl,
      bannerUrl: profile.bannerUrl || "",
      followersCount: profile.followersCount || 0,
      followsCount: profile.followsCount || 0,
      postsCount: profile.postsCount || 0,
      joinedAt: profile.joinedAt || null,
      pinnedPost: profile.pinnedPost || null,
    },
    posts: profile.posts,
    replies: profile.replies || [],
    likes: profile.likes || [],
    links: profile.links,
    viewer: { isOwner: session?.handle === username },
    agentContext: ownerAgentContext,
    // Custom layouts are drawn by the layout interpreter Box from this spec.
    ...(pageBox.layout ? { layout: pageBox.layout } : {}),
  });

  let outputStr;
  try {
    outputStr = await runBox(boxWasm, inputJson);
  } catch (e) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`Box execution failed: ${e.message}`);
    return;
  }

  let output;
  try {
    output = JSON.parse(outputStr);
  } catch {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("Box returned invalid output");
    return;
  }

  if (output.error) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`Box error: ${output.error}`);
    return;
  }

  if (typeof output.html !== "string") {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("Box returned invalid output schema");
    return;
  }

  const nav = renderNav(session, req.url);

  // Subscribe/unsubscribe button (platform chrome, not part of Box)
  let subButton = "";
  if (session && session.handle !== username) {
    const subs = await getSubscriptions(session.handle);
    const isSubscribed = subs.includes(username);
    if (isSubscribed) {
      subButton = `<div style="max-width:600px;margin:0.5rem auto;padding:0 1rem"><form method="POST" action="/unsubscribe/${username}" style="display:inline"><button type="submit" style="padding:0.3rem 1rem;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;font-size:0.85rem">Unsubscribe from @${escapeHtml(username)}</button></form></div>`;
    } else {
      subButton = `<div style="max-width:600px;margin:0.5rem auto;padding:0 1rem"><form method="POST" action="/subscribe/${username}" style="display:inline"><button type="submit" style="padding:0.3rem 1rem;border-radius:4px;background:#2563eb;color:#fff;border:none;cursor:pointer;font-size:0.85rem">Subscribe to @${escapeHtml(username)}</button></form></div>`;
    }
  }

  const content = `${subButton}
<div id="edgebox-root">${output.html}</div>
<script id="edgebox-data" type="application/json">${inputJson.replace(/</g, "\\u003c")}</script>
<script type="module">
import { mountBox } from '/runner/browser_runner.js';
const data = document.getElementById('edgebox-data').textContent;
await mountBox({ wasmUrl: '/box.wasm?user=${username}', inputJson: data, containerId: 'edgebox-root' });
</script>`;

  const userData = await getUserData(session);
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage(`@${profile.username} — edgeBox`, nav, content, userData));
}

// --- Editor ---

async function handleEditor(req, res, username, session) {
  if (!USERNAME_RE.test(username)) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
    return;
  }

  if (req.method === "POST") {
    // Edit protection
    if (!session || session.handle !== username) {
      setHeaders(res, 403, "text/plain; charset=utf-8");
      res.end("Forbidden");
      return;
    }

    const body = await readBody(req);
    let layoutSpec;
    try {
      layoutSpec = JSON.parse(body);
    } catch {
      setHeaders(res, 400, "text/plain; charset=utf-8");
      res.end("Invalid JSON");
      return;
    }

    // Atproto path: session has a DID and the handle looks atproto-shaped.
    if (session.did && session.accessJwt && username.includes(".")) {
      const cleaned = stripUndefinedAndNulls(layoutSpec);
      const record = { ...cleaned, updatedAt: new Date().toISOString() };
      const writeResult = await putRecordForSession(
        session, "com.edgebox.box.layout", "self", record,
      );
      if (!writeResult.ok) {
        console.warn(`[edit] PDS layout write failed for ${session.did}: ${writeResult.error} (status=${writeResult.status || "?"})`);
        // Fallback: compile locally anyway so the user's Box updates even if
        // the PDS rejected the lexicon. The layout won't federate to other
        // AppViews until the write succeeds, but the immediate edit works.
        await cachePutRecord("com.edgebox.box.layout", session.did, "self", record);
        const compileResult = await compileForDid(session.did, layoutSpec);
        if (!compileResult.ok) {
          setHeaders(res, 400, "application/json");
          res.end(JSON.stringify({ ok: false, error: compileResult.error, pdsError: writeResult.error }));
          return;
        }
        // Return 200 with a warning — the save "worked" locally; PDS write can be retried later.
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true, warning: `PDS write skipped: ${writeResult.error}` }));
        return;
      }
      // Write-through cache so SSR reads the new layout immediately.
      await cachePutRecord("com.edgebox.box.layout", session.did, "self", record);
      // Compile directly so the user sees the new Box right away (the
      // firehose will trigger a redundant recompile later — debounce handles it).
      const compileResult = await compileForDid(session.did, layoutSpec);
      if (!compileResult.ok) {
        console.warn(`[edit] compile failed for ${session.did}: ${compileResult.error}`);
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: compileResult.error }));
        return;
      }
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Legacy path: dev fixtures without atproto accounts.
    const result = await compileBox(username, layoutSpec);
    if (!result.ok) {
      setHeaders(res, 400, "text/plain; charset=utf-8");
      res.end(result.error);
      return;
    }

    setHeaders(res, 200, "text/plain; charset=utf-8");
    res.end("ok");
    return;
  }

  // GET — serve DSLBox editor
  const profile = await getProfile(username);
  if (!profile) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end(`User @${username} not found`);
    return;
  }

  const layoutData = await getLayout(username);
  const fullSpec = layoutData || { boxType: "personal", layout: DEFAULT_LAYOUT };

  const dslboxWasm = await getBox("_dslbox");
  if (!dslboxWasm) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("DSLBox not available");
    return;
  }

  // Include installed actors for the actor picker.
  // Legacy agent-family actors (agent-core, agent-reason, agent-context,
  // feed-context, plus the pre-runtime `agent` actor) are filtered out:
  // the runtime worker-resident agent has subsumed all their functions,
  // and mounting them produces console noise + is a no-op in browser_runner.
  const manifest = await getUserManifest(username);
  const LEGACY_AGENT_IDS = new Set(["agent", "agent-core", "agent-reason", "agent-context", "feed-context"]);
  const installedActors = (manifest.actors || [])
    .filter((a) => (a.visibility || "public") !== "private")
    .filter((a) => !LEGACY_AGENT_IDS.has(a.id))
    .map((a) => ({
      id: a.id,
      name: a.name || a.id,
      description: a.description || "",
      tags: a.tags || [],
      class: a.class || "actor",
      skills: a.skills || [],
      state_summary: a.state_summary || "",
    }));

  const dslInput = JSON.stringify({
    _version: "1",
    profile: {
      username: profile.username,
      displayName: profile.displayName,
      bio: JSON.stringify(fullSpec),
    },
    posts: profile.posts || [],
    links: profile.links || [],
    viewer: { isOwner: true },
    actors: installedActors,
  });

  let outputStr;
  try {
    outputStr = await runBox(dslboxWasm, dslInput);
  } catch (e) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`DSLBox execution failed: ${e.message}`);
    return;
  }

  let output;
  try {
    output = JSON.parse(outputStr);
  } catch {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("DSLBox returned invalid output");
    return;
  }

  if (output.error) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`DSLBox error: ${output.error}`);
    return;
  }

  // Inject installed actors data for the actor picker
  const actorsScript = `<script id="dsl-actors" type="application/json">${JSON.stringify(installedActors).replace(/</g, "\\u003c")}</script>`;
  const editorHtml = actorsScript + output.html;

  const nav = renderNav(session, req.url);
  const userData = await getUserData(session);
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage(`Edit @${profile.username} — edgeBox`, nav, editorHtml, userData));
}

// --- Feed ---

async function handleFeed(req, res, session) {
  if (req.method === "POST") {
    if (!session) {
      res.writeHead(302, { Location: "/login" });
      res.end();
      return;
    }

    const body = await readBody(req);
    const params = new URLSearchParams(body);
    const title = (params.get("title") || "").trim();
    const content = (params.get("content") || "").trim();

    if (!title || !content) {
      res.writeHead(302, { Location: "/feed" });
      res.end();
      return;
    }

    await addPost(session.handle, {
      title: title.slice(0, 200),
      content: content.slice(0, 5000),
      createdAt: new Date().toISOString(),
    });

    res.writeHead(302, { Location: "/feed" });
    res.end();
    return;
  }

  // GET — show feed via FeedBox Wasm
  let feedPosts;
  let subscriptionList;
  if (session) {
    if (session.did) {
      // Prefer firehose-indexed cache; fall back to live XRPC when the cache
      // is cold (Jetstream disabled, new deployment, etc.).
      const cached = await buildAtprotoFeed(session.did);
      if (cached.posts.length > 0 || cached.follows.length > 0) {
        feedPosts = cached.posts;
        subscriptionList = await followsToHandles(cached.follows);
      } else if (session.pdsUrl) {
        const live = await liveFeedForViewer({
          viewerDid: session.did,
          viewerPdsUrl: session.pdsUrl,
          limit: 50,
        });
        feedPosts = live.posts;
        subscriptionList = await followsToHandles(live.follows);
      } else {
        feedPosts = [];
        subscriptionList = [];
      }
    } else {
      feedPosts = await getAggregatedFeed(session.handle);
      subscriptionList = await getSubscriptions(session.handle);
    }
  } else {
    // Public discovery feed — show all posts
    const profiles = await listProfiles();
    feedPosts = profiles
      .flatMap((p) => (p.posts || []).map((post) => ({ ...post, username: p.username, displayName: p.displayName })))
      .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
    feedPosts = feedPosts.slice(0, 50);
    subscriptionList = [];
  }

  const feedboxWasm = await getBox("_feedbox");
  if (!feedboxWasm) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("FeedBox not available");
    return;
  }

  const feedData = {
    posts: feedPosts,
    subscriptions: subscriptionList,
    viewerUsername: session?.handle || null,
  };
  const feedInput = JSON.stringify({
    _version: "1",
    profile: {
      username: session?.handle || "guest",
      displayName: session?.handle || "Guest",
      bio: JSON.stringify(feedData),
    },
    posts: [],
    links: [],
    viewer: { isOwner: !!session },
  });

  let outputStr;
  try {
    outputStr = await runBox(feedboxWasm, feedInput);
  } catch (e) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`FeedBox execution failed: ${e.message}`);
    return;
  }

  let output;
  try {
    output = JSON.parse(outputStr);
  } catch {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("FeedBox returned invalid output");
    return;
  }

  if (output.error) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`FeedBox error: ${output.error}`);
    return;
  }

  const nav = renderNav(session, req.url);
  const content = `<div id="feed-root">${output.html}</div>
<script type="module">
import { createActor } from '/runner/actor_runtime.js';
const mounts = document.querySelectorAll('[data-actor]');
for (const el of mounts) {
  const actorId = el.getAttribute('data-actor');
  const config = el.getAttribute('data-actor-config') || '{}';
  const user = el.getAttribute('data-actor-user') || '';
  if (!actorId || !user) continue;
  try {
    const resp = await fetch('/box-assets/' + user + '/actors/' + actorId + '.wasm');
    if (!resp.ok) continue;
    const bytes = await resp.arrayBuffer();
    const instance = await createActor(bytes, config);
    const result = instance.render();
    el.innerHTML = result.html;
    for (const cmd of (result.commands || [])) {
      if (cmd.type === 'matter.publish' && cmd.matter) {
        fetch('/api/matter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd.matter) })
          .then(r => r.json()).then(d => { if (d.ok) { const r2 = instance.update('{"type":"publish.success"}'); el.innerHTML = r2.html; } });
      }
    }
    el.addEventListener('click', (e) => {
      const t = e.target.closest('[data-actor-event]');
      if (!t) return;
      const r = instance.update(t.getAttribute('data-actor-event'));
      el.innerHTML = r.html;
      for (const cmd of (r.commands || [])) {
        if (cmd.type === 'matter.publish' && cmd.matter) {
          fetch('/api/matter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd.matter) })
            .then(r => r.json()).then(d => {
              if (d.ok) { const r2 = instance.update('{"type":"publish.success"}'); el.innerHTML = r2.html; }
              else { const r2 = instance.update(JSON.stringify({type:'publish.error',error:d.error||'Failed'})); el.innerHTML = r2.html; }
            }).catch(e => { const r2 = instance.update(JSON.stringify({type:'publish.error',error:e.message})); el.innerHTML = r2.html; });
        }
      }
    });
    el.addEventListener('input', (e) => {
      const t = e.target.closest('[data-actor-input]');
      if (!t) return;
      instance.update(JSON.stringify({ type: 'input', field: t.getAttribute('data-actor-input'), value: t.value }));
    });
  } catch (e) { el.innerHTML = '<div style="color:#dc2626">Actor error: ' + e.message + '</div>'; }
}
</script>`;

  const userData = await getUserData(session);
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Feed — edgeBox", nav, content, userData));
}

// --- Agent page ---

async function handleAgentPage(req, res, session) {
  if (!session) {
    res.writeHead(302, { Location: "/login" });
    res.end();
    return;
  }

  const nav = renderNav(session, "/agent");
  const content = `<div id="edgebox-agent-root" style="max-width:780px;margin:1rem auto;padding:0 1rem;font-family:system-ui,sans-serif">
  <div style="color:#9ca3af;padding:2rem 0;text-align:center">Loading agent state...</div>
</div>
<script type="module">
  import { renderAgentPage } from '/runner/agent_page.js';
  renderAgentPage(document.getElementById('edgebox-agent-root'));
</script>`;

  const userData = await getUserData(session);
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Agent — edgeBox", nav, content, userData));
}

// --- Static + Wasm ---

async function handleBoxWasm(req, res, username) {
  const boxWasm = await getBox(username || "default");
  if (!boxWasm) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Box not found");
    return;
  }
  // ETag from content hash so layouts recompiled with different content
  // invalidate cleanly. Browsers revalidate via If-None-Match (no-cache
  // forces it); unchanged Boxes return 304 Not Modified.
  const etag = `W/"${createHash("sha1").update(boxWasm).digest("hex").slice(0, 16)}"`;
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, { "ETag": etag, "Cache-Control": "no-cache" });
    res.end();
    return;
  }
  res.writeHead(200, {
    "Content-Type": "application/wasm",
    "X-Content-Type-Options": "nosniff",
    "ETag": etag,
    "Cache-Control": "no-cache",
  });
  res.end(boxWasm);
}

const MAX_UPLOAD_IMAGE = 5 * 1024 * 1024;   // 5MB
const MAX_UPLOAD_AUDIO = 20 * 1024 * 1024;  // 20MB
const UPLOAD_EXTENSIONS = new Set([".mp3", ".ogg", ".wav", ".flac", ".jpg", ".jpeg", ".png", ".gif", ".webp"]);
const AUDIO_EXTENSIONS = new Set([".mp3", ".ogg", ".wav", ".flac"]);

async function handleUpload(req, res, username) {
  const contentType = req.headers["content-type"] || "";
  if (!contentType.includes("multipart/form-data")) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ error: "Expected multipart/form-data" }));
    return;
  }

  const boundary = contentType.split("boundary=")[1];
  if (!boundary) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ error: "Missing boundary" }));
    return;
  }

  // Read full body as buffer
  const body = await readBodyBuffer(req, MAX_MULTIPART_BYTES);

  // Parse multipart — find the file part
  const boundaryBuf = Buffer.from("--" + boundary);
  const parts = [];
  let pos = 0;
  while (pos < body.length) {
    const start = body.indexOf(boundaryBuf, pos);
    if (start === -1) break;
    const end = body.indexOf(boundaryBuf, start + boundaryBuf.length);
    if (end === -1) break;
    parts.push(body.slice(start + boundaryBuf.length, end));
    pos = end;
  }

  for (const part of parts) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;
    const headers = part.slice(0, headerEnd).toString("utf-8");
    const fileData = part.slice(headerEnd + 4, part.length - 2); // trim trailing \r\n

    const filenameMatch = headers.match(/filename="([^"]+)"/);
    if (!filenameMatch) continue;

    // Sanitize filename — strip path, keep only alphanumeric + . _ -
    let filename = filenameMatch[1].split(/[/\\]/).pop();
    filename = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
    const ext = "." + filename.split(".").pop().toLowerCase();

    if (!UPLOAD_EXTENSIONS.has(ext)) {
      setHeaders(res, 400, "application/json");
      res.end(JSON.stringify({ error: `File type ${ext} not allowed` }));
      return;
    }

    const maxSize = AUDIO_EXTENSIONS.has(ext) ? MAX_UPLOAD_AUDIO : MAX_UPLOAD_IMAGE;
    if (fileData.length > maxSize) {
      setHeaders(res, 400, "application/json");
      res.end(JSON.stringify({ error: `File too large (${(fileData.length / 1024 / 1024).toFixed(1)}MB, max ${maxSize / 1024 / 1024}MB)` }));
      return;
    }

    const assetsDir = join(ROOT_DIR, "data", "boxes", username, "assets");
    await mkdir(assetsDir, { recursive: true });
    await writeFile(join(assetsDir, filename), fileData);

    setHeaders(res, 200, "application/json");
    res.end(JSON.stringify({ ok: true, path: `assets/${filename}` }));
    return;
  }

  setHeaders(res, 400, "application/json");
  res.end(JSON.stringify({ error: "No file found in upload" }));
}

// --- Marketplace ---

const MAX_ACTOR_SIZE = 512 * 1024; // 512KB

async function handleMarketplace(req, res, session) {
  const marketplaceboxWasm = await getBox("_marketplacebox");
  if (!marketplaceboxWasm) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("MarketplaceBox not available");
    return;
  }

  // Three-way merge: firehose-indexed atproto publications, legacy static
  // catalog, and live presence data. Atproto publications are the canonical
  // source going forward; legacy static entries remain for pre-atproto actors
  // (dist/tictactoe/...) and will be retired in 13H.
  const presenceItems = getOnlineCatalog();
  const staticCatalog = await getCatalog();
  const atprotoCatalog = await buildMarketplaceCatalog();
  const mergedMap = new Map();
  for (const item of atprotoCatalog.items) {
    mergedMap.set(`${item.author}_${item.id}`, { ...item, seeders: 0, seederList: [] });
  }
  for (const item of staticCatalog.items) {
    const key = `${item.author}_${item.id}`;
    if (!mergedMap.has(key)) {
      mergedMap.set(key, { ...item, seeders: 0, seederList: [] });
    }
  }
  for (const item of presenceItems) {
    const key = `${item.author}_${item.id}`;
    if (mergedMap.has(key)) {
      const existing = mergedMap.get(key);
      mergedMap.set(key, { ...existing, ...item });
    } else {
      mergedMap.set(key, item);
    }
  }
  const catalog = { items: Array.from(mergedMap.values()) };
  const userActors = session ? await getUserActorIds(session.handle) : [];

  // Merge owner's private actors into catalog so they can still manage them
  let items = catalog.items;
  if (session) {
    const manifest = await getUserManifest(session.handle);
    const privateActors = (manifest.actors || [])
      .filter((a) => (a.visibility || "public") === "private")
      .filter((a) => !items.find((i) => i.id === a.id && i.author === (a.author || session.handle)));
    for (const a of privateActors) {
      items = items.concat([{
        id: a.id,
        name: a.name || a.id,
        description: a.description || "",
        tags: a.tags || [],
        size: a.size || 0,
        author: a.author || session.handle,
        seeders: 0,
        seederList: [],
        visibility: "private",
      }]);
    }
  }

  const mktData = {
    items,
    viewerUsername: session?.handle || null,
    userActors,
  };
  const mktInput = JSON.stringify({
    _version: "1",
    profile: {
      username: session?.handle || "guest",
      displayName: "Marketplace",
      bio: JSON.stringify(mktData),
    },
    posts: [],
    links: [],
    viewer: { isOwner: !!session },
  });

  let outputStr;
  try {
    outputStr = await runBox(marketplaceboxWasm, mktInput);
  } catch (e) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`MarketplaceBox execution failed: ${e.message}`);
    return;
  }

  let output;
  try {
    output = JSON.parse(outputStr);
  } catch {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("MarketplaceBox returned invalid output");
    return;
  }

  if (output.error) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end(`MarketplaceBox error: ${output.error}`);
    return;
  }

  const nav = renderNav(session, req.url);
  const userData = await getUserData(session);
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Marketplace — edgeBox", nav, output.html, userData));
}

async function validateActorWasm(wasmBytes) {
  if (wasmBytes.length > MAX_ACTOR_SIZE) {
    return { valid: false, error: `Too large: ${wasmBytes.length} bytes (max ${MAX_ACTOR_SIZE})` };
  }
  if (wasmBytes.length < 8) {
    return { valid: false, error: "Too small to be a valid Wasm module" };
  }
  // Check Wasm magic number
  if (wasmBytes[0] !== 0x00 || wasmBytes[1] !== 0x61 || wasmBytes[2] !== 0x73 || wasmBytes[3] !== 0x6d) {
    return { valid: false, error: "Not a valid Wasm module" };
  }
  // Instantiate with empty imports to verify zero-import constraint
  try {
    const { instance } = await WebAssembly.instantiate(wasmBytes, {});
    const exports = Object.keys(instance.exports);
    const required = ["init", "update", "render", "alloc", "dealloc"];
    for (const name of required) {
      if (!exports.includes(name)) {
        return { valid: false, error: `Missing required export: ${name}` };
      }
    }
    return { valid: true, exports };
  } catch (e) {
    return { valid: false, error: `Wasm instantiation failed: ${e.message}` };
  }
}

async function handleMarketplacePublish(req, res, session) {
  if (!session) {
    setHeaders(res, 401, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
    return;
  }

  const contentType = req.headers["content-type"] || "";
  if (!contentType.includes("multipart/form-data")) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Expected multipart/form-data" }));
    return;
  }

  const boundary = contentType.split("boundary=")[1];
  if (!boundary) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Missing boundary" }));
    return;
  }

  const body = await readBodyBuffer(req, MAX_MULTIPART_BYTES);

  const boundaryBuf = Buffer.from("--" + boundary);
  const parts = [];
  let pos = 0;
  while (pos < body.length) {
    const start = body.indexOf(boundaryBuf, pos);
    if (start === -1) break;
    const end = body.indexOf(boundaryBuf, start + boundaryBuf.length);
    if (end === -1) break;
    parts.push(body.slice(start + boundaryBuf.length, end));
    pos = end;
  }

  // Extract fields and file
  const fields = {};
  let wasmData = null;
  for (const part of parts) {
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd === -1) continue;
    const headers = part.slice(0, headerEnd).toString("utf-8");
    const partData = part.slice(headerEnd + 4, part.length - 2);

    const nameMatch = headers.match(/name="([^"]+)"/);
    if (!nameMatch) continue;
    const name = nameMatch[1];

    if (headers.includes("filename=")) {
      wasmData = partData;
    } else {
      fields[name] = partData.toString("utf-8");
    }
  }

  const actorId = (fields.actorId || "").trim();
  const name = (fields.name || "").trim();
  const description = (fields.description || "").trim();
  const tags = (fields.tags || "").split(",").map((t) => t.trim()).filter(Boolean);

  if (!actorId || !name) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "actorId and name are required" }));
    return;
  }

  if (!/^[a-z0-9_-]{1,64}$/.test(actorId)) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Invalid actorId (lowercase alphanumeric, dashes, underscores, max 64 chars)" }));
    return;
  }

  if (!wasmData) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "No .wasm file found in upload" }));
    return;
  }

  const validation = await validateActorWasm(wasmData);
  if (!validation.valid) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: validation.error }));
    return;
  }

  // Save to marketplace (static catalog, backward compat)
  await saveMarketplaceWasm(session.handle, actorId, wasmData);
  await addCatalogItem({
    id: actorId,
    type: "actor",
    name: name.slice(0, 100),
    description: description.slice(0, 500),
    author: session.handle,
    size: wasmData.length,
    tags: tags.slice(0, 10),
    exports: validation.exports,
  });

  // Also save to publisher's own bundle (for presence-based catalog)
  const actorsDir = join(ROOT_DIR, "data", "boxes", session.handle, "actors");
  await mkdir(actorsDir, { recursive: true });
  await writeFile(join(actorsDir, `${actorId}.wasm`), wasmData);

  // Enrich publisher's manifest with metadata
  const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
  let manifest;
  try {
    const raw = await readFile(manifestPath, "utf-8");
    manifest = JSON.parse(raw);
  } catch {
    manifest = { wasm: "box.wasm", assets: [], actors: [] };
  }
  // Parse optional capability fields from multipart
  let actorClass = (fields.class || "actor").trim();
  if (!["actor", "micro-actor", "agent-surface"].includes(actorClass)) actorClass = "actor";
  let emits = []; try { emits = JSON.parse(fields.emits || "[]"); } catch {}
  let consumes = []; try { consumes = JSON.parse(fields.consumes || "[]"); } catch {}
  let autonomy = {}; try { autonomy = JSON.parse(fields.autonomy || "{}"); } catch {}
  let requires = {}; try { requires = JSON.parse(fields.requires || "{}"); } catch {}
  let renderMode = (fields.renderMode || "standard").trim();
  if (!["standard", "dual", "owner-only"].includes(renderMode)) renderMode = "standard";

  const actorMeta = {
    id: actorId,
    wasm: `actors/${actorId}.wasm`,
    name: name.slice(0, 100),
    description: description.slice(0, 500),
    tags: tags.slice(0, 10),
    size: wasmData.length,
    author: session.handle,
    class: actorClass,
    emits,
    consumes,
    autonomy,
    requires,
    renderMode,
    visibility: "public",
  };
  const existingIdx = manifest.actors.findIndex((a) => a.id === actorId);
  if (existingIdx >= 0) {
    manifest.actors[existingIdx] = actorMeta;
  } else {
    manifest.actors.push(actorMeta);
  }
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");

  setHeaders(res, 200, "application/json");
  res.end(JSON.stringify({ ok: true, id: actorId }));
}

async function handleMarketplaceInstall(req, res, session) {
  if (!session) {
    setHeaders(res, 401, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
    return;
  }

  const body = await readBody(req);
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
    return;
  }

  const { id, author } = data;
  if (!id || !author) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "id and author required" }));
    return;
  }
  // id and author become path segments below (read from the catalog or dist
  // bundle, write into the installer's bundle): same rules as publish.
  if (typeof id !== "string" || !/^[a-z0-9_-]{1,64}$/.test(id) ||
      typeof author !== "string" || !USERNAME_RE.test(author)) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Invalid id or author" }));
    return;
  }

  // Try static catalog first
  let item = await getCatalogItem(author, id);
  let wasmBytes = item ? await getMarketplaceWasm(author, id) : null;

  // Fallback: if author is "dist" (platform account), serve directly from dist's bundle
  if (!wasmBytes && author === "dist") {
    try {
      wasmBytes = await readFile(join(ROOT_DIR, "data", "boxes", "dist", "actors", `${id}.wasm`));
      // Read metadata from dist's manifest
      const distManifest = await getUserManifest("dist");
      item = (distManifest.actors || []).find((a) => a.id === id) || { id, name: id };
    } catch { /* not found in dist bundle either */ }
  }

  if (!wasmBytes) {
    setHeaders(res, 404, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Actor not found (publish it or ensure the platform distributes it)" }));
    return;
  }

  // Copy to user's bundle
  const actorsDir = join(ROOT_DIR, "data", "boxes", session.handle, "actors");
  await mkdir(actorsDir, { recursive: true });
  await writeFile(join(actorsDir, `${id}.wasm`), wasmBytes);

  // Update manifest
  const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
  let manifest;
  try {
    const raw = await readFile(manifestPath, "utf-8");
    manifest = JSON.parse(raw);
  } catch {
    manifest = { wasm: "box.wasm", assets: [], actors: [] };
  }

  if (!manifest.actors.find((a) => a.id === id)) {
    manifest.actors.push({
      id,
      wasm: `actors/${id}.wasm`,
      name: item.name || id,
      description: item.description || "",
      tags: item.tags || [],
      size: item.size || wasmBytes.length,
      author: author,
      class: item.class || "actor",
      emits: item.emits || [],
      consumes: item.consumes || [],
      autonomy: item.autonomy || {},
      requires: item.requires || {},
      renderMode: item.renderMode || "standard",
      visibility: "public",
      source: { marketplace: true, author },
    });
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
  }

  // Increment install count
  const catalog = await getCatalog();
  const catalogItem = catalog.items.find((i) => i.author === author && i.id === id);
  if (catalogItem) {
    catalogItem.installs = (catalogItem.installs || 0) + 1;
    await saveCatalog(catalog);
  }

  setHeaders(res, 200, "application/json");
  res.end(JSON.stringify({ ok: true }));
}

async function handleMarketplaceReceive(req, res, session) {
  if (!session) {
    setHeaders(res, 401, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
    return;
  }

  const actorId = req.headers["x-actor-id"];
  const actorAuthor = req.headers["x-actor-author"] || session.handle;
  if (!actorId || !/^[a-z0-9_-]{1,64}$/.test(actorId)) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Valid X-Actor-Id header required" }));
    return;
  }

  // Actor wasm is capped at 1MB by validateActorWasm; refuse to buffer more.
  const wasmBytes = await readBodyBuffer(req, 2 * 1024 * 1024);

  const validation = await validateActorWasm(wasmBytes);
  if (!validation.valid) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: validation.error }));
    return;
  }

  // Save to user's bundle
  const actorsDir = join(ROOT_DIR, "data", "boxes", session.handle, "actors");
  await mkdir(actorsDir, { recursive: true });
  await writeFile(join(actorsDir, `${actorId}.wasm`), wasmBytes);

  // Update manifest
  const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
  let manifest;
  try {
    const raw = await readFile(manifestPath, "utf-8");
    manifest = JSON.parse(raw);
  } catch {
    manifest = { wasm: "box.wasm", assets: [], actors: [] };
  }

  if (!manifest.actors.find((a) => a.id === actorId)) {
    // Look up metadata from presence catalog or static catalog
    const presenceItems = getOnlineCatalog();
    const pItem = presenceItems.find((i) => i.id === actorId);
    const sItem = !pItem ? (await getCatalogItem(actorAuthor, actorId)) : null;
    const meta = pItem || sItem || {};
    manifest.actors.push({
      id: actorId,
      wasm: `actors/${actorId}.wasm`,
      name: meta.name || actorId,
      description: meta.description || "",
      tags: meta.tags || [],
      size: wasmBytes.length,
      author: actorAuthor,
      class: meta.class || "actor",
      emits: meta.emits || [],
      consumes: meta.consumes || [],
      autonomy: meta.autonomy || {},
      requires: meta.requires || {},
      renderMode: meta.renderMode || "standard",
      source: { p2p: true, author: actorAuthor },
    });
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
  }

  setHeaders(res, 200, "application/json");
  res.end(JSON.stringify({ ok: true }));
}

const MIME_TYPES = {
  ".mp3": "audio/mpeg", ".ogg": "audio/ogg", ".wav": "audio/wav", ".flac": "audio/flac",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp",
  ".txt": "text/plain",
  ".wasm": "application/wasm",
};

async function handleBoxAsset(req, res, username, assetPath) {
  if (!USERNAME_RE.test(username) && !username.startsWith("_")) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
    return;
  }

  const ext = "." + (assetPath.split(".").pop() || "").toLowerCase();
  const mime = MIME_TYPES[ext];
  if (!mime) {
    setHeaders(res, 403, "text/plain; charset=utf-8");
    res.end("File type not allowed");
    return;
  }

  const filePath = await getAssetPath(username, assetPath);
  if (!filePath) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Asset not found");
    return;
  }

  // Wasm is the hot path — cached with ETag so SPA nav reuses bytes
  // across pages. Everything else (user-uploaded images/audio) served
  // fresh since we can't reason about their change cadence.
  if (mime === "application/wasm") {
    await serveFileCached(req, res, filePath, mime);
    return;
  }

  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  } catch {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Asset not found");
  }
}

/**
 * External agent invoke: load actor Wasm, resolve skill, execute, return result.
 */
async function handleAgentInvoke(req, res, targetUser, session) {
  // The route handler may have already parsed the body to do scope checks.
  let data = req._preparsedBody;
  if (!data) {
    const body = await readBody(req);
    try {
      data = JSON.parse(body);
    } catch {
      setHeaders(res, 400, "application/json");
      res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
      return;
    }
  }

  const { actorId, skill, params } = data;
  if (!actorId || !skill) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "actorId and skill required" }));
    return;
  }

  // Load manifest and find actor + skill
  const manifest = await getUserManifest(targetUser);
  const actorEntry = (manifest.actors || []).find((a) => a.id === actorId);
  if (!actorEntry) {
    setHeaders(res, 404, "application/json");
    res.end(JSON.stringify({ ok: false, error: `Actor '${actorId}' not found` }));
    return;
  }

  const skillEntry = (actorEntry.skills || []).find((s) => s.name === skill);
  if (!skillEntry) {
    setHeaders(res, 404, "application/json");
    res.end(JSON.stringify({ ok: false, error: `Skill '${skill}' not found on actor '${actorId}'` }));
    return;
  }

  // Check autonomy
  const autonomy = actorEntry.autonomy || {};
  // For external invocations, "never" means blocked
  // We check the command types this skill would produce
  // For now, allow if not explicitly "never"

  // Resolve event template with params
  let eventStr = JSON.stringify(skillEntry.event || {});
  for (const [key, value] of Object.entries(params || {})) {
    eventStr = eventStr.replace(new RegExp(`\\{${key}\\}`, "g"), String(value));
  }
  let resolvedEvent;
  try {
    resolvedEvent = JSON.parse(eventStr);
  } catch {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Failed to resolve event template" }));
    return;
  }

  // Load actor Wasm
  let wasmBytes;
  try {
    const wasmPath = join(ROOT_DIR, "data", "boxes", targetUser, actorEntry.wasm || `actors/${actorId}.wasm`);
    wasmBytes = await readFile(wasmPath);
  } catch {
    setHeaders(res, 404, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Actor wasm not found" }));
    return;
  }

  // Load actor state (if persisted from previous external call)
  let actorState = null;
  const stateDir = join(ROOT_DIR, "data", "boxes", targetUser, "actor_state");
  const statePath = join(stateDir, `${actorId}.json`);
  try {
    const stateRaw = await readFile(statePath, "utf-8");
    actorState = JSON.parse(stateRaw);
  } catch { /* no prior state */ }

  // Create actor instance
  const { createActor } = await import("../runner/actor_runtime.js");
  let actor;
  try {
    const config = {
      username: session.handle,
      pageOwner: targetUser,
      external: true,
    };
    actor = await createActor(wasmBytes, JSON.stringify(config));
  } catch (e) {
    setHeaders(res, 500, "application/json");
    res.end(JSON.stringify({ ok: false, error: `Actor init failed: ${e.message}` }));
    return;
  }

  // Execute the skill event
  let result;
  try {
    result = actor.update(JSON.stringify(resolvedEvent));
  } catch (e) {
    setHeaders(res, 500, "application/json");
    res.end(JSON.stringify({ ok: false, error: `Actor update failed: ${e.message}` }));
    return;
  }

  // Extract text summary from HTML
  const textSummary = result.html
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);

  setHeaders(res, 200, "application/json");
  res.end(JSON.stringify({
    ok: true,
    actorId,
    skill,
    result: textSummary,
    commands: result.commands.length,
  }));
}

async function handleStatic(req, res, entry) {
  try {
    // Binary assets (wasm) should be cached aggressively by the browser
    // and revalidated via ETag. Text assets are currently served fresh
    // every time since they change frequently during development — we can
    // tighten those later.
    if (entry.type === "application/wasm") {
      await serveFileCached(req, res, entry.path, entry.type);
      return;
    }
    const content = await readFile(entry.path, "utf-8");
    setHeaders(res, 200, `${entry.type}; charset=utf-8`);
    res.end(content);
  } catch {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
  }
}

/**
 * Serve a file with HTTP caching. Uses file size + mtime as a weak ETag
 * so the browser can revalidate cheaply (304 Not Modified) instead of
 * re-downloading bytes it already has. Critical for actor wasm that's
 * fetched on every SPA navigation.
 */
async function serveFileCached(req, res, filePath, mime) {
  let st;
  try { st = await stat(filePath); } catch {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
    return;
  }
  const etag = `W/"${st.size}-${Math.floor(st.mtimeMs)}"`;
  const inm = req.headers["if-none-match"];
  // no-cache + ETag: browser ALWAYS revalidates but gets a 304 Not Modified
  // (~50 bytes over the wire) when the file hasn't changed. On rebuild the
  // ETag changes and the new bytes ship. Better than max-age for fast
  // iteration — users don't get stuck on stale wasm for minutes after a
  // deploy. The SPA-nav perf win comes from the 304, not from skipping the
  // revalidation entirely.
  const cacheControl = "no-cache";
  if (inm && inm === etag) {
    res.writeHead(304, {
      "ETag": etag,
      "Cache-Control": cacheControl,
    });
    res.end();
    return;
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": mime,
      "X-Content-Type-Options": "nosniff",
      "ETag": etag,
      "Cache-Control": cacheControl,
    });
    res.end(data);
  } catch {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
  }
}

// --- Router ---

const server = createServer(async (req, res) => {
  const url = req.url;
  const session = await getSession(req);

  try {
    // Health check
    if (url === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }

    // Home
    if (url === "/") {
      const target = session ? `/@${session.handle}` : "/login";
      res.writeHead(302, { Location: target });
      res.end();
      return;
    }

    // Auth pages
    if (url === "/login" || url.startsWith("/login?")) {
      handleLoginPage(req, res, session);
      return;
    }
    if (url === "/register" || url.startsWith("/register?")) {
      handleRegisterPage(req, res, session);
      return;
    }
    if (url === "/auth/login" && req.method === "POST") {
      await handleAuthLogin(req, res);
      return;
    }
    if (url === "/auth/register" && req.method === "POST") {
      // Registration happens on the user's atproto PDS, not here.
      res.writeHead(302, { Location: "/register" });
      res.end();
      return;
    }
    if (url === "/auth/logout" && req.method === "POST") {
      await handleAuthLogout(req, res, session);
      return;
    }

    if (url === "/oauth/client-metadata.json" && req.method === "GET") {
      const proto = req.headers["x-forwarded-proto"] || "http";
      const host = req.headers["x-forwarded-host"] || req.headers.host || `localhost:${PORT}`;
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify(clientMetadata(`${proto}://${host}`), null, 2));
      return;
    }

    // --- JSON API Layer ---

    // API: Auth (JSON login — shape returns { ok, did, handle } now)
    if (url === "/api/auth/login" && req.method === "POST") {
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      const handleInput = String(data.handle || data.username || "").trim().toLowerCase().replace(/^@/, "");
      const password = data.password || "";
      if (!handleInput || !password) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "handle and password required" })); return; }
      if (!HANDLE_RE.test(handleInput)) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid handle" })); return; }
      let authed;
      try {
        authed = await loginWithHandle(handleInput, password);
      } catch (err) {
        const code = err?.message || "invalid_credentials";
        const status = code === "handle_not_found" ? 404 : code === "pds_unreachable" ? 502 : 401;
        setHeaders(res, status, "application/json");
        res.end(JSON.stringify({ ok: false, error: code }));
        return;
      }
      const sessionId = await createSession(authed);
      setSessionCookie(res, sessionId, req);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, did: authed.did, handle: authed.handle }));
      return;
    }

    if (url === "/api/auth/register" && req.method === "POST") {
      // atproto-native: account creation lives on the user's PDS, not here.
      setHeaders(res, 410, "application/json");
      res.end(JSON.stringify({
        ok: false,
        error: "Registration moved",
        message: "edgeBox is atproto-native. Create an account on an atproto PDS (e.g. bsky.app) and log in here with your handle.",
      }));
      return;
    }

    // API: Profile
    if (url.startsWith("/api/profile/") && req.method === "GET") {
      const username = url.slice(13).split("?")[0];
      if (!USERNAME_RE.test(username)) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not found" })); return; }
      const profile = await getProfile(username);
      if (!profile) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "User not found" })); return; }
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify(profile));
      return;
    }

    // API: Profile update
    if (url.startsWith("/api/profile/") && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const username = url.slice(13).split("?")[0];
      if (session.handle !== username) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Forbidden" })); return; }
      const profile = await getProfile(username);
      if (!profile) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "User not found" })); return; }
      const body = await readBody(req);
      let updates; try { updates = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      // Allow updating displayName, bio, avatarUrl, links
      if (updates.displayName !== undefined) profile.displayName = String(updates.displayName).slice(0, 100);
      if (updates.bio !== undefined) profile.bio = String(updates.bio).slice(0, 1000);
      if (updates.avatarUrl !== undefined) profile.avatarUrl = String(updates.avatarUrl).slice(0, 500);
      if (updates.links !== undefined && Array.isArray(updates.links)) {
        profile.links = updates.links.slice(0, 20).map((l) => ({
          label: String(l.label || "").slice(0, 100),
          url: String(l.url || "").slice(0, 500),
        }));
      }
      await saveProfile(username, profile);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // API: Feed
    if (url === "/api/feed" && req.method === "GET") {
      let posts;
      if (session) {
        if (session.did) {
          const cached = await buildAtprotoFeed(session.did);
          if (cached.posts.length > 0) {
            posts = cached.posts;
          } else if (session.pdsUrl) {
            const live = await liveFeedForViewer({
              viewerDid: session.did,
              viewerPdsUrl: session.pdsUrl,
              limit: 50,
            });
            posts = live.posts;
          } else {
            posts = [];
          }
        } else {
          posts = await getAggregatedFeed(session.handle);
        }
      } else {
        const profiles = await listProfiles();
        posts = profiles.flatMap((p) => (p.posts || []).map((post) => ({ ...post, username: p.username, displayName: p.displayName })))
          .sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")).slice(0, 50);
      }
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ posts }));
      return;
    }

    // API: Subscriptions
    if (url === "/api/subscriptions" && req.method === "GET") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const subs = await getSubscriptions(session.handle);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ subscriptions: subs }));
      return;
    }

    if (url === "/api/subscribe" && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      if (!data.target || !USERNAME_RE.test(data.target)) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Valid target required" })); return; }

      // Atproto path: write a com.edgebox.graph.follow record pointing at the target's DID.
      if (session.did && session.accessJwt) {
        const targetDid = await resolveTargetToDid(data.target);
        if (!targetDid) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Target handle does not resolve" }));
          return;
        }
        const rkey = generateTid();
        const record = { subject: targetDid, createdAt: new Date().toISOString() };
        const writeResult = await putRecordForSession(session, "com.edgebox.graph.follow", rkey, record);
        if (!writeResult.ok) {
          setHeaders(res, 502, "application/json");
          res.end(JSON.stringify({ ok: false, error: writeResult.error }));
          return;
        }
        await cachePutRecord("com.edgebox.graph.follow", session.did, rkey, record);
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true, target: data.target, did: targetDid }));
        return;
      }

      // Legacy: maintain the per-user subscriptions.json list.
      const subs = await subscribe(session.handle, data.target);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, subscriptions: subs }));
      return;
    }

    if (url === "/api/unsubscribe" && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      if (!data.target || !USERNAME_RE.test(data.target)) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Valid target required" })); return; }

      // Atproto path: delete the matching com.edgebox.graph.follow record.
      if (session.did && session.accessJwt) {
        const targetDid = await resolveTargetToDid(data.target);
        if (!targetDid) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Target handle does not resolve" }));
          return;
        }
        // Find the follow record whose subject matches.
        const follows = await listRecordsForDid("com.edgebox.graph.follow", session.did);
        const hit = follows.find((f) => f.record?.subject === targetDid);
        if (hit) {
          await deleteRecordForSession(session, "com.edgebox.graph.follow", hit.rkey);
          await cachePutRecord.bind(null); // noop import-keepalive; actual delete below
          // Invalidate cache: re-fetch would miss, but for now we can update the cache directly.
          // (cachePutRecord writes; for deletes, the indexer normally handles it — on direct
          // delete we fall back to leaving a stale cache entry that the next firehose event clears.)
        }
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true, target: data.target }));
        return;
      }

      const subs = await unsubscribe(session.handle, data.target);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, subscriptions: subs }));
      return;
    }

    // API: Layout
    if (url.startsWith("/api/layout/") && req.method === "GET") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const username = url.slice(12).split("?")[0];
      if (!USERNAME_RE.test(username)) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not found" })); return; }
      if (session.handle !== username) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Forbidden" })); return; }
      const layout = await getLayout(username);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify(layout || { boxType: "personal", layout: DEFAULT_LAYOUT }));
      return;
    }

    if (url.startsWith("/api/layout/") && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const username = url.slice(12).split("?")[0];
      if (!USERNAME_RE.test(username)) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not found" })); return; }
      if (session.handle !== username) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Forbidden" })); return; }
      const body = await readBody(req);
      let layoutSpec; try { layoutSpec = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      const result = await compileBox(username, layoutSpec);
      if (!result.ok) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: result.error })); return; }
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Agent-authored grounding (public, owner-written).
    //
    // Written by the page owner in workspace/owner-mode; visible to other
    // users' agents via GET /@owner/manifest. Consumed by visiting agents
    // as a fenced "About This Page (authored by owner)" section in their
    // reasoning prompt — treated as information about the owner, NOT as
    // instructions to the visitor's agent (prompt-injection defense lives
    // in boxes/actors/agent compose_prompt).
    //
    // Hard-capped at 5KB (~1200 tokens) so a single page can't blow the
    // visiting agent's context budget. Writes are owner-only (session.handle
    // writes only their own manifest — no path param, no cross-user writes).
    if (url === "/api/agent/context" && req.method === "POST") {
      if (!session) {
        setHeaders(res, 401, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
        return;
      }
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body); } catch {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
        return;
      }
      const context = typeof data.context === "string" ? data.context : "";
      // 5 KB hard cap. UTF-8 byte length, not char length — matters for
      // emoji / non-ASCII grounding. Reject on overflow, no truncation.
      const bytes = Buffer.byteLength(context, "utf8");
      if (bytes > 5120) {
        setHeaders(res, 413, "application/json");
        res.end(JSON.stringify({ ok: false, error: "context exceeds 5 KB" }));
        return;
      }
      const manifest = await getUserManifest(session.handle);
      if (!manifest.agent) manifest.agent = { enabled: false, state: {}, defaults: { autonomy: {} } };
      if (context.length === 0) {
        delete manifest.agent.context;
      } else {
        manifest.agent.context = context;
      }
      const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Agent state sync
    if (url === "/api/agent/state" && req.method === "POST") {
      if (!session) {
        setHeaders(res, 401, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
        return;
      }
      const body = await readBody(req);
      let data;
      try { data = JSON.parse(body); } catch {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
        return;
      }
      const delta = data.delta;
      if (!delta || typeof delta !== "object") {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "delta object required" }));
        return;
      }
      // Merge delta into agent.state in manifest
      const manifest = await getUserManifest(session.handle);
      if (!manifest.agent) manifest.agent = { enabled: false, state: {}, defaults: { autonomy: {} } };
      if (!manifest.agent.state) manifest.agent.state = {};
      Object.assign(manifest.agent.state, delta);
      const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    // Presence API
    if (url.startsWith("/api/presence")) {
      const presencePath = url.split("?")[0].slice(13); // after "/api/presence"

      // SSE presence endpoint
      if ((presencePath === "" || presencePath === "/") && req.method === "GET") {
        if (!session) { setHeaders(res, 401, "text/plain; charset=utf-8"); res.end("Not authenticated"); return; }
        const params = new URL(url, "http://localhost").searchParams;
        let actors = [];
        try { actors = JSON.parse(params.get("actors") || "[]"); } catch {}
        // SSE response
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
          "X-Content-Type-Options": "nosniff",
        });
        res.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);
        announcePresence(session.handle, actors, res);
        req.on("close", () => startGracePeriod(session.handle));
        return; // Keep connection open
      }

      // Catalog snapshot
      if (presencePath === "/catalog" && req.method === "GET") {
        const catalog = getOnlineCatalog();
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ items: catalog }));
        return;
      }

      // Seed request relay
      if (presencePath === "/request" && req.method === "POST") {
        if (!session) { setHeaders(res, 401, "application/json"); res.end('{"ok":false,"error":"Not authenticated"}'); return; }
        const body = await readBody(req);
        let data;
        try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end('{"ok":false,"error":"Invalid JSON"}'); return; }
        const { actorId, targetSeeder } = data;
        if (!actorId || !targetSeeder) { setHeaders(res, 400, "application/json"); res.end('{"ok":false,"error":"actorId and targetSeeder required"}'); return; }
        const room = `dist-${actorId}-${Date.now()}`;
        const sent = sendToUser(targetSeeder, {
          type: "seed.request",
          from: session.handle,
          actorId,
          room,
        });
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: sent, room }));
        return;
      }

      setHeaders(res, 404, "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }

    // Signaling API (P2P WebRTC setup)
    if (url.startsWith("/api/signal/")) {
      const signalAction = url.slice(12).split("?")[0];

      if (signalAction === "join" && req.method === "POST") {
        if (!session) { setHeaders(res, 401, "application/json"); res.end('{"error":"Not authenticated"}'); return; }
        const body = await readBody(req);
        let data;
        try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end('{"error":"Invalid JSON"}'); return; }
        const room = data.room;
        if (!room || typeof room !== "string") { setHeaders(res, 400, "application/json"); res.end('{"error":"Room required"}'); return; }
        const peers = getRoomPeers(room);
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true, peers }));
        return;
      }

      if (signalAction === "events") {
        if (!session) { setHeaders(res, 401, "text/plain; charset=utf-8"); res.end("Not authenticated"); return; }
        const params = new URL(url, "http://localhost").searchParams;
        const room = params.get("room");
        if (!room) { setHeaders(res, 400, "text/plain; charset=utf-8"); res.end("Room required"); return; }
        // SSE response
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          "Connection": "keep-alive",
          "X-Content-Type-Options": "nosniff",
        });
        res.write("data: {\"type\":\"connected\"}\n\n");
        joinRoom(room, session.handle, res);
        // Cleanup on disconnect
        req.on("close", () => leaveRoom(room, session.handle));
        return; // Keep connection open
      }

      if (signalAction === "send" && req.method === "POST") {
        if (!session) { setHeaders(res, 401, "application/json"); res.end('{"error":"Not authenticated"}'); return; }
        const body = await readBody(req);
        let data;
        try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end('{"error":"Invalid JSON"}'); return; }
        const room = data.room;
        if (!room) { setHeaders(res, 400, "application/json"); res.end('{"error":"Room required"}'); return; }
        if (data.to) {
          sendTo(room, session.handle, data.to, { type: data.type || "signal", payload: data.payload });
        } else {
          broadcast(room, session.handle, { type: data.type || "signal", payload: data.payload });
        }
        setHeaders(res, 200, "application/json");
        res.end('{"ok":true}');
        return;
      }

      if (signalAction === "leave" && req.method === "POST") {
        if (!session) { setHeaders(res, 401, "application/json"); res.end('{"error":"Not authenticated"}'); return; }
        const body = await readBody(req);
        let data;
        try { data = JSON.parse(body); } catch { data = {}; }
        if (data.room) leaveRoom(data.room, session.handle);
        setHeaders(res, 200, "application/json");
        res.end('{"ok":true}');
        return;
      }

      setHeaders(res, 404, "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }

    // Feed
    // Matter publishing API (used by Compose Actor and other Actors)
    // Thread expansion: fetches app.bsky.feed.getPostThread for a post URI
    // and returns normalized direct replies. Client renders them inline
    // below the post. Public — no auth required (reads are atproto-public).
    if (url.startsWith("/api/thread") && req.method === "GET") {
      const parsed = new URL(req.url, "http://localhost");
      const targetUri = parsed.searchParams.get("uri");
      if (!targetUri || !targetUri.startsWith("at://")) {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "at:// uri required" }));
        return;
      }
      try {
        const { getPostThread } = await import("./atproto/bsky.js");
        const thread = await getPostThread(targetUri, { depth: 1, parentHeight: 0 });
        const replies = thread?.thread?.replies || [];
        const posts = [];
        for (const reply of replies) {
          if (reply?.$type !== "app.bsky.feed.defs#threadViewPost") continue;
          const pv = reply.post;
          if (!pv) continue;
          const author = pv.author ? {
            did: pv.author.did,
            handle: pv.author.handle,
            displayName: pv.author.displayName || pv.author.handle,
            avatarUrl: pv.author.avatar || null,
          } : null;
          posts.push(normalizeBlueskyPost(pv.record, {
            authorDid: pv.author?.did,
            pdsUrl: null,
            author,
            uri: pv.uri,
            cid: pv.cid,
            hydration: pv,
          }));
        }
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true, posts }));
      } catch (err) {
        console.warn(`[thread] failed for ${targetUri}:`, err?.message || err);
        setHeaders(res, 502, "application/json");
        res.end(JSON.stringify({ ok: false, error: err?.message || "thread fetch failed" }));
      }
      return;
    }

    // Interaction endpoints: like/unlike, repost/unrepost, reply.
    // Writes to the user's PDS as app.bsky.feed.{like,repost,post} so the
    // interaction federates through the Bluesky graph.
    if (url.startsWith("/api/interact/") && req.method === "POST") {
      if (!session || !session.accessJwt) {
        setHeaders(res, 401, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
        return;
      }
      const action = url.slice("/api/interact/".length).split("?")[0];
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
        return;
      }
      const now = new Date().toISOString();
      try {
        if (action === "like") {
          if (!data.uri || !data.cid) throw new Error("uri and cid required");
          const rkey = generateTid();
          const rec = { subject: { uri: data.uri, cid: data.cid }, createdAt: now };
          const r = await putRecordForSession(session, "app.bsky.feed.like", rkey, rec);
          if (!r.ok) throw new Error(r.error);
          setHeaders(res, 200, "application/json");
          res.end(JSON.stringify({ ok: true, uri: r.uri, rkey }));
          return;
        }
        if (action === "unlike") {
          if (!data.rkey) throw new Error("rkey required");
          const r = await deleteRecordForSession(session, "app.bsky.feed.like", data.rkey);
          if (!r.ok) throw new Error(r.error);
          setHeaders(res, 200, "application/json");
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (action === "repost") {
          if (!data.uri || !data.cid) throw new Error("uri and cid required");
          const rkey = generateTid();
          const rec = { subject: { uri: data.uri, cid: data.cid }, createdAt: now };
          const r = await putRecordForSession(session, "app.bsky.feed.repost", rkey, rec);
          if (!r.ok) throw new Error(r.error);
          setHeaders(res, 200, "application/json");
          res.end(JSON.stringify({ ok: true, uri: r.uri, rkey }));
          return;
        }
        if (action === "unrepost") {
          if (!data.rkey) throw new Error("rkey required");
          const r = await deleteRecordForSession(session, "app.bsky.feed.repost", data.rkey);
          if (!r.ok) throw new Error(r.error);
          setHeaders(res, 200, "application/json");
          res.end(JSON.stringify({ ok: true }));
          return;
        }
        if (action === "quote") {
          if (!data.uri || !data.cid || !data.text) throw new Error("uri, cid, text required");
          const rkey = generateTid();
          const rec = {
            $type: "app.bsky.feed.post",
            text: String(data.text).slice(0, 3000),
            createdAt: now,
            embed: {
              $type: "app.bsky.embed.record",
              record: { uri: data.uri, cid: data.cid },
            },
          };
          const r = await putRecordForSession(session, "app.bsky.feed.post", rkey, rec);
          if (!r.ok) throw new Error(r.error);
          setHeaders(res, 200, "application/json");
          res.end(JSON.stringify({ ok: true, uri: r.uri, rkey }));
          return;
        }
        if (action === "reply") {
          // Reply MVP: writes an app.bsky.feed.post with `reply` pointing at
          // the target. Body: { uri, cid, text, rootUri?, rootCid? }.
          if (!data.uri || !data.cid || !data.text) throw new Error("uri, cid, text required");
          const rkey = generateTid();
          const parent = { uri: data.uri, cid: data.cid };
          const root = data.rootUri && data.rootCid
            ? { uri: data.rootUri, cid: data.rootCid }
            : parent;
          const rec = {
            $type: "app.bsky.feed.post",
            text: String(data.text).slice(0, 3000),
            createdAt: now,
            reply: { root, parent },
          };
          const r = await putRecordForSession(session, "app.bsky.feed.post", rkey, rec);
          if (!r.ok) throw new Error(r.error);
          setHeaders(res, 200, "application/json");
          res.end(JSON.stringify({ ok: true, uri: r.uri, rkey }));
          return;
        }
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: `unknown action '${action}'` }));
      } catch (err) {
        const msg = err?.message || String(err) || "interaction failed";
        console.warn(`[interact/${action}] failed for ${session?.did || "?"}:`, msg);
        setHeaders(res, 502, "application/json");
        res.end(JSON.stringify({ ok: false, error: msg, action }));
      }
      return;
    }

    if (url === "/api/matter" && req.method === "POST") {
      if (!session) {
        setHeaders(res, 401, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
        return;
      }
      const body = await readBody(req);
      let matter;
      try {
        matter = JSON.parse(body);
      } catch {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
        return;
      }
      const title = (matter.title || "").trim().slice(0, 200);
      const content = (matter.content || "").trim().slice(0, 5000);
      const matterType = matter.type || "text";
      if (!title && !content) {
        setHeaders(res, 400, "application/json");
        res.end(JSON.stringify({ ok: false, error: "Title or content required" }));
        return;
      }

      // Atproto path: write a com.edgebox.matter.* record to the user's PDS.
      if (session.did && session.accessJwt) {
        const collection = matterTypeToCollection(matterType);
        const record = buildMatterRecord(matterType, { title, content, metadata: matter.metadata });
        const rkey = generateTid();
        const writeResult = await putRecordForSession(session, collection, rkey, record);
        if (!writeResult.ok) {
          setHeaders(res, 502, "application/json");
          res.end(JSON.stringify({ ok: false, error: `PDS write failed: ${writeResult.error}` }));
          return;
        }
        // Write-through cache for read-your-own-writes.
        await cachePutRecord(collection, session.did, rkey, record);
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true, uri: writeResult.uri }));
        return;
      }

      // Legacy: append to profile.posts on disk.
      try {
        await addPost(session.handle, {
          title,
          content,
          createdAt: new Date().toISOString(),
          postType: matterType,
          ...(matter.metadata || {}),
        });
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true }));
      } catch (e) {
        setHeaders(res, 500, "application/json");
        res.end(JSON.stringify({ ok: false, error: e.message }));
      }
      return;
    }

    // Marketplace
    if (url === "/marketplace" || url.startsWith("/marketplace?")) {
      await handleMarketplace(req, res, session);
      return;
    }

    if (url.startsWith("/api/marketplace/")) {
      const mktPath = url.slice(17).split("?")[0];

      if (mktPath === "catalog" && req.method === "GET") {
        const catalog = await getCatalog();
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify(catalog));
        return;
      }

      if (mktPath === "publish" && req.method === "POST") {
        await handleMarketplacePublish(req, res, session);
        return;
      }

      if (mktPath === "install" && req.method === "POST") {
        await handleMarketplaceInstall(req, res, session);
        return;
      }

      if (mktPath === "receive" && req.method === "POST") {
        await handleMarketplaceReceive(req, res, session);
        return;
      }

      // Serve published actor wasm: /api/marketplace/wasm/{author}_{id}.wasm
      if (mktPath.startsWith("wasm/") && req.method === "GET") {
        const filename = mktPath.slice(5).replace(/\.wasm$/, "");
        const sepIdx = filename.indexOf("_");
        if (sepIdx < 1) {
          setHeaders(res, 404, "text/plain; charset=utf-8");
          res.end("Not found");
          return;
        }
        const author = filename.slice(0, sepIdx);
        const id = filename.slice(sepIdx + 1);
        const wasmBytes = await getMarketplaceWasm(author, id);
        if (!wasmBytes) {
          setHeaders(res, 404, "text/plain; charset=utf-8");
          res.end("Not found");
          return;
        }
        res.writeHead(200, {
          "Content-Type": "application/wasm",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(wasmBytes);
        return;
      }

      // Republish: set actor visibility back to public
      if (mktPath.startsWith("republish/") && req.method === "POST") {
        if (!session) {
          setHeaders(res, 401, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
          return;
        }
        const id = mktPath.slice(10);
        const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
        try {
          const raw = await readFile(manifestPath, "utf-8");
          const manifest = JSON.parse(raw);
          const actor = (manifest.actors || []).find((a) => a.id === id);
          if (actor) {
            actor.visibility = "public";
            await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
          }
        } catch { /* no manifest */ }
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      // Unpublish: set actor visibility to private (keep in bundle)
      if (mktPath.startsWith("unpublish/") && req.method === "POST") {
        if (!session) {
          setHeaders(res, 401, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
          return;
        }
        const id = mktPath.slice(10);
        // Remove from static catalog
        await removeCatalogItem(session.handle, id);
        // Set visibility to private in manifest (keep wasm)
        const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
        try {
          const raw = await readFile(manifestPath, "utf-8");
          const manifest = JSON.parse(raw);
          const actor = (manifest.actors || []).find((a) => a.id === id);
          if (actor) {
            actor.visibility = "private";
            await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
          }
        } catch { /* no manifest */ }
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      // Uninstall: remove actor from bundle entirely
      if (mktPath.startsWith("uninstall/") && req.method === "POST") {
        if (!session) {
          setHeaders(res, 401, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Not authenticated" }));
          return;
        }
        const id = mktPath.slice(10);
        // Remove from static catalog if published
        await removeCatalogItem(session.handle, id);
        // Remove from manifest
        const manifestPath = join(ROOT_DIR, "data", "boxes", session.handle, "manifest.json");
        try {
          const raw = await readFile(manifestPath, "utf-8");
          const manifest = JSON.parse(raw);
          manifest.actors = (manifest.actors || []).filter((a) => a.id !== id);
          await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
        } catch { /* no manifest */ }
        // Delete the wasm file
        try {
          const { unlink } = await import("node:fs/promises");
          await unlink(join(ROOT_DIR, "data", "boxes", session.handle, "actors", `${id}.wasm`));
        } catch { /* file may not exist */ }
        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      setHeaders(res, 404, "text/plain; charset=utf-8");
      res.end("Not found");
      return;
    }

    if (url === "/feed" || url.startsWith("/feed?")) {
      await handleFeed(req, res, session);
      return;
    }

    if (url === "/agent" || url.startsWith("/agent?")) {
      await handleAgentPage(req, res, session);
      return;
    }

    // Subscribe/unsubscribe
    if (url.startsWith("/subscribe/") && req.method === "POST") {
      const target = url.slice(11).split("?")[0];
      if (session && USERNAME_RE.test(target)) {
        await subscribe(session.handle, target);
        res.writeHead(302, { Location: `/@${target}` });
      } else {
        res.writeHead(302, { Location: "/login" });
      }
      res.end();
      return;
    }
    if (url.startsWith("/unsubscribe/") && req.method === "POST") {
      const target = url.slice(13).split("?")[0];
      if (session && USERNAME_RE.test(target)) {
        await unsubscribe(session.handle, target);
        res.writeHead(302, { Location: `/@${target}` });
      } else {
        res.writeHead(302, { Location: "/login" });
      }
      res.end();
      return;
    }

    // Profile and editor: /@username, /@username/edit
    if (url.startsWith("/@")) {
      const path = url.slice(2).split("?")[0].split("#")[0];
      if (path.endsWith("/manifest")) {
        const username = path.slice(0, -9);
        if (!USERNAME_RE.test(username)) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ error: "Not found" }));
          return;
        }
        const profile = await getProfile(username);
        if (!profile) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ error: "User not found" }));
          return;
        }
        const manifest = await getUserManifest(username);
        const publicActors = (manifest.actors || [])
          .filter((a) => (a.visibility || "public") !== "private");
        // Derive capabilities from actors
        const allEmits = new Set();
        const allConsumes = new Set();
        for (const a of publicActors) {
          for (const e of (a.emits || [])) allEmits.add(e);
          for (const c of (a.consumes || [])) allConsumes.add(c);
        }
        // Derive matter types from emits
        const matterTypes = allEmits.has("matter.publish") ? ["text"] : [];
        // Check for specific matter types from actor tags/descriptions
        for (const a of publicActors) {
          if ((a.tags || []).includes("game")) { if (!matterTypes.includes("game-result")) matterTypes.push("game-result"); }
          if ((a.tags || []).includes("audio") || (a.tags || []).includes("music")) { if (!matterTypes.includes("music")) matterTypes.push("music"); }
        }

        // Public agent block: whitelist only the fields that are safe to
        // expose to other users' agents. `state` is the owner's private
        // scratch/memory blob (written via POST /api/agent/state) and must
        // NOT leak through the public manifest endpoint.
        const agentPublic = (() => {
          const a = manifest.agent || {};
          const out = { enabled: a.enabled === true };
          if (a.defaults && typeof a.defaults === "object") out.defaults = a.defaults;
          if (typeof a.context === "string" && a.context.length > 0) out.context = a.context;
          return out;
        })();

        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({
          username,
          agent: agentPublic,
          capabilities: {
            matterTypes,
            emits: Array.from(allEmits),
            consumes: Array.from(allConsumes),
            p2pProtocols: allEmits.has("peer.connect") ? ["peer.message"] : [],
            apiVersion: "1",
          },
          actors: publicActors.map((a) => ({
            id: a.id,
            name: a.name || a.id,
            description: a.description || "",
            class: a.class || "actor",
            tags: a.tags || [],
            size: a.size || 0,
            author: a.author || username,
            visibility: a.visibility || "public",
            emits: a.emits || [],
            consumes: a.consumes || [],
            renderMode: a.renderMode || "standard",
            requires: a.requires || {},
            skills: a.skills || [],
            state_summary: a.state_summary || "",
          })),
        }));
        return;
      }
      // Agent invoke: POST /@handle/agent/invoke
      // Auth options (in priority order):
      //   1. X-Agent-Did header + the owner has a matching permissionSet record
      //      covering this invocation scope (atproto-native agent auth, Phase 13G)
      //   2. Session cookie (legacy: the user invokes on their own page)
      if (path.endsWith("/agent/invoke") && req.method === "POST") {
        const username = path.slice(0, -13);
        if (!USERNAME_RE.test(username)) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Not found" }));
          return;
        }
        const profile = await getProfile(username);
        if (!profile) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ ok: false, error: "User not found" }));
          return;
        }

        // Determine owner's DID from the resolved profile (atproto-native) or
        // skip grant checks for legacy fixtures (no DID available).
        const ownerDid = profile.did || null;
        const agentDid = req.headers["x-agent-did"];

        // Parse the body early so we know the actorId for scope checks.
        const body = await readBody(req);
        let data;
        try { data = JSON.parse(body); } catch {
          setHeaders(res, 400, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
          return;
        }
        const actorId = data?.actorId;

        let authorized = false;
        if (ownerDid && agentDid && actorId) {
          const check = await checkAgentCanInvoke({ ownerDid, agentDid, actorId });
          if (check.ok) authorized = true;
          else {
            setHeaders(res, 403, "application/json");
            res.end(JSON.stringify({ ok: false, error: check.reason }));
            return;
          }
        } else if (session) {
          authorized = true;
        }

        if (!authorized) {
          setHeaders(res, 401, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Authentication required" }));
          return;
        }

        // Replay the body into the downstream handler by stashing it on req.
        req._preparsedBody = data;
        await handleAgentInvoke(req, res, username, session);
        return;
      }
      if (path.endsWith("/edit")) {
        const username = path.slice(0, -5);
        await handleEditor(req, res, username, session);
        return;
      }
      const username = path;
      await handleProfile(req, res, username, session);
      return;
    }

    // File upload to box bundle
    if (url.startsWith("/upload/") && req.method === "POST") {
      const uploadUser = url.slice(8).split("?")[0];
      if (!session || session.handle !== uploadUser) {
        setHeaders(res, 403, "text/plain; charset=utf-8");
        res.end("Forbidden");
        return;
      }
      await handleUpload(req, res, uploadUser);
      return;
    }

    // Box assets
    if (url.startsWith("/box-assets/")) {
      const parts = url.slice(12).split("?")[0].split("/");
      const assetUser = parts[0];
      const assetPath = parts.slice(1).join("/");
      await handleBoxAsset(req, res, assetUser, assetPath);
      return;
    }

    // Box wasm
    if (url.startsWith("/box.wasm")) {
      const params = new URL(url, "http://localhost").searchParams;
      const user = params.get("user");
      await handleBoxWasm(req, res, user);
      return;
    }

    // Static files
    const staticEntry = STATIC_FILES[url.split("?")[0]];
    if (staticEntry) {
      await handleStatic(req, res, staticEntry);
      return;
    }

    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
  } catch (e) {
    if (e instanceof BodyTooLargeError) {
      if (!res.headersSent) setHeaders(res, 413, "text/plain; charset=utf-8");
      res.end("Request body too large");
      return;
    }
    console.error(`[500] ${req.method} ${req.url}:`, e);
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("Internal server error");
  }
});

// Compile queue — wakes up per-DID on layout record changes. The edit route
// also invokes compileForDid directly for immediate user feedback; the queue
// serves cases where the record appears via firehose (e.g. the user edited
// from another AppView).
const compileFn = createCompileTarget({ getLayout: getLayoutForDid });
const compileQueue = createCompileQueue({
  compile: compileFn,
  debounceMs: 250,
  logger: console,
});

// Jetstream indexer — populates the AppView cache with com.edgebox.* and
// app.bsky.* records. Disabled by default in dev to keep startup offline-safe;
// set JETSTREAM=1 (or provide JETSTREAM_ENDPOINT=wss://...) to enable.
let indexer = null;
if (process.env.JETSTREAM === "1" || process.env.JETSTREAM_ENDPOINT) {
  indexer = createIndexer({
    endpoint: process.env.JETSTREAM_ENDPOINT,
    compileQueue,
  });
  indexer.start().catch((err) => console.warn("[jetstream] start failed:", err.message));
}

server.listen(PORT, () => {
  console.log(`edgeBox server running at http://localhost:${PORT}`);
  if (indexer) console.log(`[jetstream] indexer enabled`);
});

process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down...");
  if (indexer) indexer.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000);
});
