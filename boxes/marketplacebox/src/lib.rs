// MarketplaceBox — Actor/Component Catalog (Class B)
// Renders a browsable catalog of community-shared Actors.
// Supports search, filtering, install, publish, and P2P sharing.

#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/box_sdk.rs"]
mod sdk;
#[allow(dead_code)] // shared SDK file: each crate uses only part of it
#[path = "../../../boxes/sdk/escape.rs"]
mod escape;

use escape::escape_html;
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MarketplaceData {
    items: Vec<CatalogItem>,
    viewer_username: Option<String>,
    #[serde(default)]
    user_actors: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogItem {
    id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    author: String,
    #[serde(default)]
    #[allow(dead_code)] // part of the record schema, not rendered yet
    published_at: Option<String>,
    #[serde(default)]
    version: u32,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    installs: u32,
    #[serde(default)]
    seeders: u32,
    #[serde(default)]
    seeder_list: Vec<String>,
    #[serde(default)]
    visibility: Option<String>,
}

fn render_page(input: sdk::Input) -> String {
    let data: MarketplaceData = serde_json::from_str(&input.profile.bio).unwrap_or_else(|_| {
        MarketplaceData { items: vec![], viewer_username: None, user_actors: vec![] }
    });

    let is_logged_in = input.viewer.is_owner;
    let viewer = data.viewer_username.as_deref().unwrap_or("");

    let mut html = String::with_capacity(16384);

    // --- CSS ---
    html.push_str("<style>");
    html.push_str(r#"
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,sans-serif;color:#1a1a1a;background:#f5f5f5}
.mkt-wrap{max-width:900px;margin:0 auto;padding:1.5rem 1rem}
.mkt-header{display:flex;align-items:center;justify-content:space-between;margin-bottom:1.5rem;flex-wrap:wrap;gap:0.75rem}
.mkt-header h1{font-size:1.4rem}
.mkt-search{display:flex;gap:0.5rem;flex:1;max-width:400px}
.mkt-search input{flex:1;padding:0.5rem 0.75rem;border:1px solid #ccc;border-radius:6px;font-size:0.95rem}
.mkt-tags{display:flex;gap:0.5rem;flex-wrap:wrap;margin-bottom:1rem}
.mkt-tag{padding:0.3rem 0.75rem;border:1px solid #ddd;border-radius:20px;background:#fff;cursor:pointer;font-size:0.85rem;transition:all 0.15s}
.mkt-tag:hover,.mkt-tag.active{background:#2563eb;color:#fff;border-color:#2563eb}
.mkt-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:1rem}
.mkt-card{background:#fff;border:1px solid #e0e0e0;border-radius:10px;padding:1.25rem;transition:box-shadow 0.15s;display:flex;flex-direction:column}
.mkt-card:hover{box-shadow:0 2px 12px rgba(0,0,0,0.08)}
.mkt-card-top{flex:1}
.mkt-card h3{font-size:1.05rem;margin-bottom:0.25rem}
.mkt-card .mkt-author{font-size:0.85rem;color:#666;margin-bottom:0.5rem}
.mkt-card .mkt-desc{font-size:0.9rem;color:#444;line-height:1.4;margin-bottom:0.75rem}
.mkt-card .mkt-meta{display:flex;gap:0.75rem;font-size:0.8rem;color:#888;margin-bottom:0.75rem;flex-wrap:wrap}
.mkt-card .mkt-card-tags{display:flex;gap:0.35rem;flex-wrap:wrap;margin-bottom:0.75rem}
.mkt-card .mkt-card-tag{padding:0.15rem 0.5rem;background:#f0f0f0;border-radius:10px;font-size:0.75rem;color:#555}
.mkt-card-actions{display:flex;gap:0.5rem;align-items:center;flex-wrap:wrap}
.btn{padding:0.4rem 1rem;border:none;border-radius:6px;cursor:pointer;font-size:0.85rem;font-family:inherit;transition:background 0.15s}
.btn-primary{background:#2563eb;color:#fff}
.btn-primary:hover{background:#1d4ed8}
.btn-installed{background:#d1fae5;color:#065f46;cursor:default}
.btn-secondary{background:#f3f4f6;color:#374151;border:1px solid #d1d5db}
.btn-secondary:hover{background:#e5e7eb}
.btn-danger{background:#fee2e2;color:#991b1b}
.btn-danger:hover{background:#fecaca}
.badge-private{display:inline-block;padding:0.15rem 0.5rem;background:#f3f4f6;color:#6b7280;border:1px solid #d1d5db;border-radius:10px;font-size:0.75rem;margin-left:0.5rem}
.mkt-empty{text-align:center;color:#888;padding:3rem 1rem}
.modal-overlay{display:none;position:fixed;top:0;left:0;right:0;bottom:0;background:rgba(0,0,0,0.5);z-index:100;justify-content:center;align-items:center}
.modal-overlay.active{display:flex}
.modal{background:#fff;border-radius:12px;padding:1.5rem;max-width:500px;width:90%;max-height:85vh;overflow-y:auto}
.modal h2{font-size:1.2rem;margin-bottom:1rem}
.modal label{display:block;margin-bottom:0.25rem;font-size:0.9rem;font-weight:500;margin-top:0.75rem}
.modal input,.modal textarea,.modal select{display:block;width:100%;padding:0.5rem;border:1px solid #ccc;border-radius:6px;font-size:0.95rem;font-family:inherit;box-sizing:border-box}
.modal textarea{resize:vertical;min-height:80px}
.modal-actions{display:flex;gap:0.5rem;margin-top:1rem;justify-content:flex-end}
.toast{position:fixed;bottom:1.5rem;right:1.5rem;padding:0.75rem 1.25rem;border-radius:8px;color:#fff;font-size:0.9rem;z-index:200;opacity:0;transition:opacity 0.3s}
.toast.show{opacity:1}
.toast.success{background:#059669}
.toast.error{background:#dc2626}
.p2p-progress{margin-top:0.5rem}
.p2p-bar{height:6px;background:#e5e7eb;border-radius:3px;overflow:hidden}
.p2p-bar-fill{height:100%;background:#2563eb;transition:width 0.2s}
@media(max-width:640px){.mkt-grid{grid-template-columns:1fr}.mkt-header{flex-direction:column;align-items:stretch}.mkt-search{max-width:none}}
"#);
    html.push_str("</style>");

    // --- HTML ---
    html.push_str("<div class=\"mkt-wrap\">");

    // Header
    html.push_str("<div class=\"mkt-header\">");
    html.push_str("<h1>Explore</h1>");
    html.push_str(r#"<div class="mkt-search"><input id="mkt-q" placeholder="Search actors..." oninput="filterCards()"></div>"#);
    if is_logged_in {
        html.push_str(r#"<button class="btn btn-primary" onclick="openPublish()">Publish Actor</button>"#);
    }
    html.push_str("</div>");

    // Tag filters
    let mut all_tags: Vec<String> = Vec::new();
    for item in &data.items {
        for tag in &item.tags {
            let t = tag.to_lowercase();
            if !all_tags.contains(&t) { all_tags.push(t); }
        }
    }
    if !all_tags.is_empty() {
        html.push_str("<div class=\"mkt-tags\" id=\"mkt-tags\">");
        html.push_str(r#"<span class="mkt-tag active" onclick="filterTag('')">All</span>"#);
        for tag in &all_tags {
            html.push_str(&format!(
                r#"<span class="mkt-tag" onclick="filterTag('{}')">{}</span>"#,
                escape_html(tag), escape_html(tag)
            ));
        }
        html.push_str("</div>");
    }

    // Card grid
    html.push_str("<div class=\"mkt-grid\" id=\"mkt-grid\">");

    if data.items.is_empty() {
        html.push_str("<div class=\"mkt-empty\">");
        html.push_str("<div style=\"font-size:1.5rem;margin-bottom:0.5rem\">&#x1F50D;</div>");
        html.push_str("<p style=\"font-weight:500\">No actors found</p>");
        if is_logged_in {
            html.push_str("<p>Be the first to <strong>publish</strong> an Actor, or check back when more users are online.</p>");
        } else {
            html.push_str("<p><a href=\"/login\" style=\"color:#2563eb\">Log in</a> to publish and install actors.</p>");
        }
        html.push_str("</div>");
    } else {
        for item in &data.items {
            let installed = data.user_actors.contains(&item.id);
            let is_own = viewer == item.author;
            let size_kb = item.size / 1024;
            let tags_lower: Vec<String> = item.tags.iter().map(|t| t.to_lowercase()).collect();
            let tags_attr = escape_html(&tags_lower.join(","));

            html.push_str(&format!(
                r#"<div class="mkt-card" data-name="{}" data-tags="{}" data-author="{}">"#,
                escape_html(&item.name.to_lowercase()),
                tags_attr,
                escape_html(&item.author)
            ));

            let is_private = item.visibility.as_deref() == Some("private");

            html.push_str("<div class=\"mkt-card-top\">");
            if is_private {
                html.push_str(&format!("<h3>{}<span class=\"badge-private\">Private</span></h3>", escape_html(&item.name)));
            } else {
                html.push_str(&format!("<h3>{}</h3>", escape_html(&item.name)));
            }
            html.push_str(&format!(
                r#"<div class="mkt-author">by <a href="/@{}" style="color:#2563eb;text-decoration:none">@{}</a></div>"#,
                escape_html(&item.author), escape_html(&item.author)
            ));

            if !item.description.is_empty() {
                html.push_str(&format!(r#"<div class="mkt-desc">{}</div>"#, escape_html(&item.description)));
            }

            // Tags
            if !item.tags.is_empty() {
                html.push_str("<div class=\"mkt-card-tags\">");
                for tag in &item.tags {
                    html.push_str(&format!(r#"<span class="mkt-card-tag">{}</span>"#, escape_html(tag)));
                }
                html.push_str("</div>");
            }

            // Meta
            html.push_str("<div class=\"mkt-meta\">");
            html.push_str(&format!("<span>{}KB</span>", size_kb));
            html.push_str(&format!("<span>v{}</span>", item.version));
            if item.seeders > 0 {
                html.push_str(&format!("<span>{} seeder{}</span>", item.seeders, if item.seeders == 1 { "" } else { "s" }));
            }
            if item.installs > 0 {
                html.push_str(&format!("<span>{} installs</span>", item.installs));
            }
            html.push_str("</div>");

            html.push_str("</div>"); // card-top

            // Actions
            html.push_str("<div class=\"mkt-card-actions\">");
            if installed {
                html.push_str(r#"<span class="btn btn-installed">Installed</span>"#);
            } else if is_logged_in {
                // Encode seeder list as data attribute to avoid quote conflicts in onclick
                let seeders_json = serde_json::to_string(&item.seeder_list).unwrap_or_else(|_| "[]".to_string());
                html.push_str(&format!(
                    r#"<button class="btn btn-primary" data-seeders="{}" onclick="installActor('{}','{}',JSON.parse(this.dataset.seeders),this)">Install</button>"#,
                    escape_html(&seeders_json),
                    escape_html(&item.id), escape_html(&item.author)
                ));
            }
            if is_own {
                if is_private {
                    html.push_str(&format!(
                        r#"<button class="btn btn-primary" onclick="republishActor('{}')">Republish</button>"#,
                        escape_html(&item.id)
                    ));
                } else {
                    html.push_str(&format!(
                        r#"<button class="btn btn-secondary" onclick="unpublishActor('{}')">Unpublish</button>"#,
                        escape_html(&item.id)
                    ));
                }
            }
            if installed {
                html.push_str(&format!(
                    r#"<button class="btn btn-danger" onclick="uninstallActor('{}')">Uninstall</button>"#,
                    escape_html(&item.id)
                ));
            }
            html.push_str("</div>");

            html.push_str("</div>"); // card
        }
    }
    html.push_str("</div>"); // grid

    // Publish modal
    if is_logged_in {
        html.push_str(r#"<div class="modal-overlay" id="publish-modal"><div class="modal">"#);
        html.push_str("<h2>Publish an Actor</h2>");
        html.push_str(r#"<form id="publish-form" onsubmit="submitPublish(event)">"#);
        html.push_str(r#"<label>Actor ID</label><input name="actorId" required pattern="[a-z0-9_-]{1,64}" placeholder="my-actor">"#);
        html.push_str(r#"<label>Name</label><input name="name" required maxlength="100" placeholder="My Actor">"#);
        html.push_str(r#"<label>Description</label><textarea name="description" maxlength="500" placeholder="What does this actor do?"></textarea>"#);
        html.push_str(r#"<label>Tags (comma-separated)</label><input name="tags" placeholder="game, multiplayer">"#);
        html.push_str(r#"<label>Wasm File (.wasm)</label><input type="file" name="wasm" accept=".wasm" required>"#);
        html.push_str(r#"<div class="modal-actions"><button type="button" class="btn btn-secondary" onclick="closePublish()">Cancel</button><button type="submit" class="btn btn-primary">Publish</button></div>"#);
        html.push_str("</form></div></div>");

        // P2P receive modal
        html.push_str(r#"<div class="modal-overlay" id="p2p-receive-modal"><div class="modal">"#);
        html.push_str("<h2>Incoming Actor Transfer</h2>");
        html.push_str(r#"<p id="p2p-receive-info"></p>"#);
        html.push_str(r#"<div class="p2p-progress" id="p2p-progress" style="display:none"><div class="p2p-bar"><div class="p2p-bar-fill" id="p2p-bar-fill" style="width:0%"></div></div><div id="p2p-progress-text" style="font-size:0.85rem;color:#666;margin-top:0.25rem"></div></div>"#);
        html.push_str(r#"<div class="modal-actions" id="p2p-receive-actions"><button class="btn btn-secondary" onclick="rejectTransfer()">Reject</button><button class="btn btn-primary" onclick="acceptTransfer()">Accept</button></div>"#);
        html.push_str("</div></div>");
    }

    // Toast
    html.push_str(r#"<div class="toast" id="toast"></div>"#);

    html.push_str("</div>"); // mkt-wrap

    // --- Embedded state ---
    let state_json = serde_json::to_string(&serde_json::json!({
        "items": data.items.iter().map(|i| serde_json::json!({
            "id": i.id,
            "name": i.name,
            "author": i.author,
            "size": i.size,
        })).collect::<Vec<_>>(),
        "viewer": viewer,
        "isLoggedIn": is_logged_in,
    })).unwrap_or_else(|_| "{}".to_string());

    html.push_str(&format!(
        r#"<script id="mkt-state" type="application/json">{}</script>"#,
        state_json.replace('<', "\\u003c")
    ));

    // --- JavaScript ---
    html.push_str("<script>");
    html.push_str(r#"
let activeTag = '';

function filterCards() {
  const q = document.getElementById('mkt-q').value.toLowerCase();
  const cards = document.querySelectorAll('.mkt-card');
  cards.forEach(c => {
    const name = c.dataset.name || '';
    const tags = c.dataset.tags || '';
    const author = c.dataset.author || '';
    const matchQ = !q || name.includes(q) || author.includes(q) || tags.includes(q);
    const matchTag = !activeTag || tags.split(',').includes(activeTag);
    c.style.display = (matchQ && matchTag) ? '' : 'none';
  });
}

function filterTag(tag) {
  activeTag = tag;
  document.querySelectorAll('.mkt-tag').forEach(t => {
    t.classList.toggle('active', t.textContent.toLowerCase() === tag || (!tag && t.textContent === 'All'));
  });
  filterCards();
}

// Listen for live catalog updates from presence system
let _catalogDebounce = null;
let _lastCatalogHash = '';
window.addEventListener('edgebox-catalog-update', (e) => {
  // Only refresh if the catalog actually changed
  const newHash = JSON.stringify((e.detail || []).map(i => i.id + ':' + i.seeders).sort());
  if (newHash === _lastCatalogHash) return;
  _lastCatalogHash = newHash;
  if (_catalogDebounce) clearTimeout(_catalogDebounce);
  _catalogDebounce = setTimeout(() => {
    if (location.pathname === '/marketplace') {
      const link = document.createElement('a');
      link.href = '/marketplace';
      link.click();
    }
  }, 2000);
});
// Set initial hash to prevent immediate reload on first catalog.update
try {
  const state = JSON.parse(document.getElementById('mkt-state').textContent);
  _lastCatalogHash = JSON.stringify((state.items || []).map(i => i.id + ':' + (i.seeders||0)).sort());
} catch {}

function showToast(msg, type) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show ' + type;
  setTimeout(() => t.className = 'toast', 3000);
}

function openPublish() { document.getElementById('publish-modal').classList.add('active'); }
function closePublish() { document.getElementById('publish-modal').classList.remove('active'); }

async function submitPublish(e) {
  e.preventDefault();
  const form = e.target;
  const fd = new FormData(form);
  try {
    const resp = await fetch('/api/marketplace/publish', { method: 'POST', body: fd });
    const data = await resp.json();
    if (data.ok) {
      showToast('Actor published!', 'success');
      closePublish();
      setTimeout(() => location.reload(), 800);
    } else {
      showToast(data.error || 'Publish failed', 'error');
    }
  } catch (err) {
    showToast('Network error', 'error');
  }
}

async function installActor(id, author, seeders, btn) {
  btn.disabled = true;
  btn.textContent = 'Installing...';
  try {
    let result;
    // Try P2P first if seeders available and pool exists
    if (seeders && seeders.length > 0 && window.__edgebox && window.__edgebox.requestActor) {
      btn.textContent = 'P2P transfer...';
      result = await window.__edgebox.requestActor(id, author, seeders);
    }
    // Fall back to server install if P2P failed or unavailable
    if (!result || !result.ok) {
      btn.textContent = 'Installing...';
      const resp = await fetch('/api/marketplace/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, author }),
      });
      result = await resp.json();
    }
    if (result.ok) {
      btn.className = 'btn btn-installed';
      btn.textContent = 'Installed';
      btn.onclick = null;
      showToast('Actor installed!', 'success');
    } else {
      btn.disabled = false;
      btn.textContent = 'Install';
      showToast(result.error || 'Install failed', 'error');
    }
  } catch (err) {
    btn.disabled = false;
    btn.textContent = 'Install';
    showToast('Network error', 'error');
  }
}

async function unpublishActor(id) {
  if (!confirm('Stop sharing this actor? It will stay installed but won\'t appear in Explore for others.')) return;
  try {
    const resp = await fetch('/api/marketplace/unpublish/' + id, { method: 'POST' });
    const data = await resp.json();
    if (data.ok) {
      showToast('Actor unpublished (still installed)', 'success');
      setTimeout(() => { const a = document.createElement('a'); a.href = '/marketplace'; a.click(); }, 800);
    } else {
      showToast(data.error || 'Failed', 'error');
    }
  } catch (err) {
    showToast('Network error', 'error');
  }
}

async function republishActor(id) {
  if (!confirm('Make this actor public again? It will appear in Explore for others.')) return;
  try {
    const resp = await fetch('/api/marketplace/republish/' + id, { method: 'POST' });
    const data = await resp.json();
    if (data.ok) {
      showToast('Actor republished!', 'success');
      setTimeout(() => { const a = document.createElement('a'); a.href = '/marketplace'; a.click(); }, 800);
    } else {
      showToast(data.error || 'Failed', 'error');
    }
  } catch (err) {
    showToast('Network error', 'error');
  }
}

async function uninstallActor(id) {
  if (!confirm('Uninstall this actor? It will be removed from your box completely.')) return;
  try {
    const resp = await fetch('/api/marketplace/uninstall/' + id, { method: 'POST' });
    const data = await resp.json();
    if (data.ok) {
      showToast('Actor uninstalled', 'success');
      setTimeout(() => { const a = document.createElement('a'); a.href = '/marketplace'; a.click(); }, 800);
    } else {
      showToast(data.error || 'Failed', 'error');
    }
  } catch (err) {
    showToast('Network error', 'error');
  }
}

// --- P2P Wasm Transfer ---

let p2pState = { pc: null, dc: null, es: null, sending: false, receiving: false, chunks: [], offer: null };
const CHUNK_SIZE = 12288; // 12KB

async function shareP2P(actorId, author, name, size) {
  const room = 'mkt-' + author + '-' + actorId + '-' + Date.now();
  const shareUrl = location.origin + '/marketplace?p2p=' + encodeURIComponent(room) + '&actor=' + encodeURIComponent(actorId) + '&author=' + encodeURIComponent(author) + '&name=' + encodeURIComponent(name) + '&size=' + size;
  try {
    await navigator.clipboard.writeText(shareUrl);
    showToast('Share link copied! Send it to a friend.', 'success');
  } catch {
    prompt('Share this link:', shareUrl);
  }
  // Join the signaling room as sender
  const resp = await fetch('/api/signal/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room }) });
  if (!resp.ok) { showToast('Could not start sharing', 'error'); return; }
  // Open SSE for signaling
  p2pState.es = new EventSource('/api/signal/events?room=' + encodeURIComponent(room));
  p2pState.es.onmessage = (e) => handleSignal(JSON.parse(e.data), room, actorId, author, name, size);
  p2pState.sending = true;
  showToast('Waiting for peer to connect...', 'success');
}

async function handleSignal(msg, room, actorId, author, name, size) {
  if (msg.type === 'connected') return;
  if (msg.type === 'peer.joined' && p2pState.sending) {
    // Create offer
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    p2pState.pc = pc;
    const dc = pc.createDataChannel('wasm-transfer');
    p2pState.dc = dc;
    dc.onopen = () => sendWasm(actorId, author, name, size);
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        fetch('/api/signal/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room, type: 'ice-candidate', payload: e.candidate }) });
      }
    };
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    fetch('/api/signal/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, type: 'offer', payload: offer }) });
  }
  if (msg.type === 'answer' && p2pState.pc) {
    await p2pState.pc.setRemoteDescription(msg.payload);
  }
  if (msg.type === 'ice-candidate' && p2pState.pc) {
    await p2pState.pc.addIceCandidate(msg.payload);
  }
  // Receiver side
  if (msg.type === 'offer' && p2pState.receiving) {
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    p2pState.pc = pc;
    pc.ondatachannel = (e) => {
      p2pState.dc = e.channel;
      e.channel.onmessage = (m) => handleP2PMessage(JSON.parse(m.data));
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) {
        fetch('/api/signal/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ room, type: 'ice-candidate', payload: e.candidate }) });
      }
    };
    await pc.setRemoteDescription(msg.payload);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    fetch('/api/signal/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room, type: 'answer', payload: answer }) });
  }
}

async function sendWasm(actorId, author, name, size) {
  const resp = await fetch('/api/marketplace/wasm/' + author + '_' + actorId + '.wasm');
  if (!resp.ok) { showToast('Could not load actor binary', 'error'); return; }
  const buf = await resp.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const totalChunks = Math.ceil(bytes.length / CHUNK_SIZE);
  // Send offer
  p2pState.dc.send(JSON.stringify({ type: 'wasm.offer', id: actorId, author, name, size: bytes.length, chunks: totalChunks }));
  // Wait for accept (handled in receiver's handleP2PMessage)
  p2pState._wasmBytes = bytes;
  p2pState._totalChunks = totalChunks;
}

function handleP2PMessage(msg) {
  if (msg.type === 'wasm.offer') {
    p2pState.offer = msg;
    p2pState.chunks = [];
    const info = document.getElementById('p2p-receive-info');
    info.textContent = '"' + msg.name + '" from @' + msg.author + ' (' + Math.round(msg.size / 1024) + 'KB)';
    document.getElementById('p2p-receive-modal').classList.add('active');
    document.getElementById('p2p-progress').style.display = 'none';
    document.getElementById('p2p-receive-actions').style.display = '';
  }
  if (msg.type === 'wasm.chunk') {
    p2pState.chunks[msg.index] = Uint8Array.from(atob(msg.data), c => c.charCodeAt(0));
    const total = p2pState.offer.chunks;
    const pct = Math.round(((msg.index + 1) / total) * 100);
    document.getElementById('p2p-bar-fill').style.width = pct + '%';
    document.getElementById('p2p-progress-text').textContent = (msg.index + 1) + ' / ' + total + ' chunks';
    if (msg.index + 1 === total) finishReceive();
  }
  if (msg.type === 'wasm.accept' && p2pState.sending) {
    // Send chunks
    const bytes = p2pState._wasmBytes;
    const totalChunks = p2pState._totalChunks;
    for (let i = 0; i < totalChunks; i++) {
      const start = i * CHUNK_SIZE;
      const chunk = bytes.slice(start, start + CHUNK_SIZE);
      const b64 = btoa(String.fromCharCode(...chunk));
      p2pState.dc.send(JSON.stringify({ type: 'wasm.chunk', index: i, data: b64 }));
    }
    showToast('Sending...', 'success');
  }
  if (msg.type === 'wasm.reject') {
    showToast('Peer rejected the transfer', 'error');
    cleanupP2P();
  }
  if (msg.type === 'wasm.complete') {
    showToast('Transfer complete!', 'success');
    cleanupP2P();
  }
  if (msg.type === 'wasm.error') {
    showToast('Transfer error: ' + msg.reason, 'error');
    cleanupP2P();
  }
}

function acceptTransfer() {
  document.getElementById('p2p-receive-actions').style.display = 'none';
  document.getElementById('p2p-progress').style.display = '';
  p2pState.dc.send(JSON.stringify({ type: 'wasm.accept' }));
}

function rejectTransfer() {
  p2pState.dc.send(JSON.stringify({ type: 'wasm.reject' }));
  document.getElementById('p2p-receive-modal').classList.remove('active');
  cleanupP2P();
}

async function finishReceive() {
  const total = p2pState.offer.chunks;
  let len = 0;
  for (let i = 0; i < total; i++) len += p2pState.chunks[i].length;
  const assembled = new Uint8Array(len);
  let offset = 0;
  for (let i = 0; i < total; i++) {
    assembled.set(p2pState.chunks[i], offset);
    offset += p2pState.chunks[i].length;
  }
  // Validate
  try {
    if (assembled[0] !== 0x00 || assembled[1] !== 0x61 || assembled[2] !== 0x73 || assembled[3] !== 0x6d) throw new Error('Not a Wasm module');
    const { instance } = await WebAssembly.instantiate(assembled, {});
    const exp = Object.keys(instance.exports);
    for (const r of ['init','update','render','alloc','dealloc']) {
      if (!exp.includes(r)) throw new Error('Missing export: ' + r);
    }
  } catch (err) {
    p2pState.dc.send(JSON.stringify({ type: 'wasm.error', reason: err.message }));
    showToast('Validation failed: ' + err.message, 'error');
    document.getElementById('p2p-receive-modal').classList.remove('active');
    cleanupP2P();
    return;
  }
  // Save via server
  try {
    const resp = await fetch('/api/marketplace/receive', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-Actor-Id': p2pState.offer.id, 'X-Actor-Author': p2pState.offer.author },
      body: assembled,
    });
    const data = await resp.json();
    if (data.ok) {
      p2pState.dc.send(JSON.stringify({ type: 'wasm.complete' }));
      showToast('Actor received and installed!', 'success');
    } else {
      p2pState.dc.send(JSON.stringify({ type: 'wasm.error', reason: data.error }));
      showToast(data.error, 'error');
    }
  } catch (err) {
    showToast('Save failed: ' + err.message, 'error');
  }
  document.getElementById('p2p-receive-modal').classList.remove('active');
  cleanupP2P();
}

function cleanupP2P() {
  if (p2pState.dc) try { p2pState.dc.close(); } catch {}
  if (p2pState.pc) try { p2pState.pc.close(); } catch {}
  if (p2pState.es) try { p2pState.es.close(); } catch {}
  p2pState = { pc: null, dc: null, es: null, sending: false, receiving: false, chunks: [], offer: null };
}

// Check URL for P2P join
(function() {
  const params = new URLSearchParams(location.search);
  const room = params.get('p2p');
  if (!room) return;
  const actorId = params.get('actor');
  const author = params.get('author');
  const name = params.get('name');
  const size = parseInt(params.get('size') || '0');
  p2pState.receiving = true;
  // Join signaling room
  fetch('/api/signal/join', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ room }) });
  p2pState.es = new EventSource('/api/signal/events?room=' + encodeURIComponent(room));
  p2pState.es.onmessage = (e) => handleSignal(JSON.parse(e.data), room, actorId, author, name, size);
  showToast('Connecting to peer...', 'success');
})();
"#);
    html.push_str("</script>");

    html
}
