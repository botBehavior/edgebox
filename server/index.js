import { createServer } from "node:http";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getProfile, getBox, getLayout, getUser, saveUser, saveProfile, listProfiles, addPost, getSubscriptions, subscribe, unsubscribe, getAggregatedFeed, saveSubscriptions, getAssetPath, getCatalog, saveCatalog, addCatalogItem, removeCatalogItem, getMarketplaceWasm, saveMarketplaceWasm, getUserActorIds, getCatalogItem, getUserManifest } from "./store.js";
import { compileBox } from "./compiler.js";
import { runBox } from "../runner/box_runtime.js";
import { getSession, createSession, destroySession, hashPassword, setSessionCookie, clearSessionCookie } from "./auth.js";
import { renderNav, escapeHtml } from "./nav.js";
import { joinRoom, leaveRoom, broadcast, sendTo, getRoomPeers } from "./signal.js";
import { announcePresence, startGracePeriod, getOnlineCatalog, sendToUser } from "./presence.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const PORT = parseInt(process.env.PORT || "3000", 10);
const INVITE_CODE = process.env.INVITE_CODE || "";
const USERNAME_RE = /^[a-z0-9_]{1,32}$/;

const STATIC_FILES = {
  "/runner/app.js": { path: join(ROOT_DIR, "runner", "app.js"), type: "text/javascript" },
  "/runner/browser_runner.js": { path: join(ROOT_DIR, "runner", "browser_runner.js"), type: "text/javascript" },
  "/runner/box_runtime.js": { path: join(ROOT_DIR, "runner", "box_runtime.js"), type: "text/javascript" },
  "/runner/actor_runtime.js": { path: join(ROOT_DIR, "runner", "actor_runtime.js"), type: "text/javascript" },
  "/runner/inference_worker.js": { path: join(ROOT_DIR, "runner", "inference_worker.js"), type: "text/javascript" },
  "/runner/inference_bridge.js": { path: join(ROOT_DIR, "runner", "inference_bridge.js"), type: "text/javascript" },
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
    ? `\n<script id="linkbox-user" type="application/json">${JSON.stringify(userData).replace(/</g, "\\u003c")}</script>`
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
#linkbox-nav{display:flex;align-items:center;gap:1rem;padding:0.6rem 1.5rem;background:#1a1a1a;color:#fff;font-family:system-ui,sans-serif;font-size:0.9rem}
#linkbox-nav a{color:#93c5fd;text-decoration:none;padding:0.2rem 0;border-bottom:2px solid transparent;transition:color 0.15s,border-color 0.15s}
#linkbox-nav a:hover{color:#bfdbfe}
#linkbox-nav a.active{border-bottom-color:#93c5fd}
#linkbox-nav a.lb-brand{color:#fff;font-weight:600;border-bottom:none}
#linkbox-nav a.lb-brand:hover{color:#e0e0e0}
#linkbox-nav button{color:#93c5fd;background:none;border:none;cursor:pointer;font-size:0.9rem;padding:0;font-family:inherit;transition:color 0.15s}
#linkbox-nav button:hover{color:#bfdbfe}
.lb-skeleton{background:linear-gradient(90deg,#f3f4f6 25%,#e5e7eb 50%,#f3f4f6 75%);background-size:200% 100%;animation:lb-shimmer 1.5s infinite;border-radius:var(--lb-radius)}
@keyframes lb-shimmer{0%{background-position:200% 0}100%{background-position:-200% 0}}
@keyframes lb-blink{0%,100%{opacity:1}50%{opacity:0}}
</style>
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
  const manifest = await getUserManifest(session.username);
  return {
    username: session.username,
    actors: (manifest.actors || [])
      .filter((a) => (a.visibility || "public") !== "private")
      .map((a) => ({
        id: a.id,
        name: a.name || a.id,
        description: a.description || "",
        tags: a.tags || [],
        size: a.size || 0,
        author: a.author || session.username,
        class: a.class || "actor",
        emits: a.emits || [],
        consumes: a.consumes || [],
        autonomy: a.autonomy || {},
        requires: a.requires || {},
        renderMode: a.renderMode || "standard",
        skills: a.skills || [],
        state_summary: a.state_summary || "",
      })),
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
    req.on("error", reject);
  });
}

// --- Auth pages ---

function handleLoginPage(req, res, session) {
  const error = new URL(req.url, "http://localhost").searchParams.get("error");
  const errorMsg = error ? `<p style="color:#dc2626">Invalid username or password</p>` : "";
  const nav = renderNav(session, req.url);
  const content = `<div style="font-family:system-ui,sans-serif;max-width:400px;margin:4rem auto;padding:0 1rem">
<style>h1{font-size:1.4rem}input,button{display:block;width:100%;padding:0.5rem;margin:0.5rem 0;border:1px solid #ccc;border-radius:4px;font-size:1rem;box-sizing:border-box}button{background:#2563eb;color:#fff;border:none;cursor:pointer}button:hover{background:#1d4ed8}button:disabled{background:#9ca3af;cursor:not-allowed}a{color:#2563eb}.hint{font-size:0.8rem;color:#9ca3af;margin:-0.25rem 0 0.5rem}</style>
<h1>linkBox</h1>${errorMsg}
<form method="POST" action="/auth/login"><input name="username" placeholder="Username" required autocomplete="username"><input name="password" type="password" placeholder="Password" required autocomplete="current-password"><button type="submit">Log in</button></form>
<p>No account? <a href="/register">Register</a></p></div>`;
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Login — linkBox", nav, content));
}

function handleRegisterPage(req, res, session) {
  const error = new URL(req.url, "http://localhost").searchParams.get("error");
  const msgs = { taken: "Username already taken", invalid: "Invalid username (lowercase, numbers, underscore, 1-32 chars)", invite: "Invalid invite code" };
  const errorMsg = error ? `<p style="color:#dc2626">${msgs[error] || "Registration failed"}</p>` : "";
  const nav = renderNav(session, req.url);
  const content = `<div style="font-family:system-ui,sans-serif;max-width:400px;margin:4rem auto;padding:0 1rem">
<style>h1{font-size:1.4rem}input,button{display:block;width:100%;padding:0.5rem;margin:0.5rem 0;border:1px solid #ccc;border-radius:4px;font-size:1rem;box-sizing:border-box}button{background:#2563eb;color:#fff;border:none;cursor:pointer}button:hover{background:#1d4ed8}a{color:#2563eb}</style>
<h1>linkBox</h1>${errorMsg}
<form method="POST" action="/auth/register"><input name="username" placeholder="Username" required autocomplete="username" pattern="[a-z0-9_]{1,32}"><div class="hint">Lowercase letters, numbers, underscore. 1-32 chars.</div><input name="password" type="password" placeholder="Password" required autocomplete="new-password" minlength="1">${INVITE_CODE ? '<input name="invite" placeholder="Invite code" required>' : ""}<button type="submit">Register</button></form>
<p>Already have an account? <a href="/login">Log in</a></p></div>`;
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage("Register — linkBox", nav, content));
}

async function handleAuthLogin(req, res) {
  const body = await readBody(req);
  const params = new URLSearchParams(body);
  const username = params.get("username") || "";
  const password = params.get("password") || "";

  const user = await getUser(username);
  if (!user || user.passwordHash !== hashPassword(password)) {
    res.writeHead(302, { Location: "/login?error=1" });
    res.end();
    return;
  }

  const sessionId = createSession(username);
  setSessionCookie(res, sessionId, req);
  res.writeHead(302, { Location: `/@${username}` });
  res.end();
}

async function handleAuthRegister(req, res) {
  const body = await readBody(req);
  const params = new URLSearchParams(body);
  const username = params.get("username") || "";
  const password = params.get("password") || "";

  if (INVITE_CODE && params.get("invite") !== INVITE_CODE) {
    res.writeHead(302, { Location: "/register?error=invite" });
    res.end();
    return;
  }

  if (!USERNAME_RE.test(username)) {
    res.writeHead(302, { Location: "/register?error=invalid" });
    res.end();
    return;
  }

  const existing = await getUser(username);
  if (existing) {
    res.writeHead(302, { Location: "/register?error=taken" });
    res.end();
    return;
  }

  await saveUser(username, {
    username,
    passwordHash: hashPassword(password),
    createdAt: new Date().toISOString(),
  });

  await saveProfile(username, {
    username,
    displayName: username,
    bio: "",
    avatarUrl: "",
    posts: [],
    links: [],
  });

  await saveSubscriptions(username, [username]);

  const sessionId = createSession(username);
  setSessionCookie(res, sessionId, req);
  res.writeHead(302, { Location: `/@${username}/edit` });
  res.end();
}

function handleAuthLogout(req, res, session) {
  if (session) {
    // Find and destroy the session by parsing cookie
    const cookie = req.headers.cookie || "";
    const entry = cookie.split("; ").find((c) => c.startsWith("session="));
    if (entry) destroySession(entry.slice(8));
  }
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

  const boxWasm = await getBox(username);
  if (!boxWasm) {
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("Box not available");
    return;
  }

  const inputJson = JSON.stringify({
    _version: "1",
    profile: {
      username: profile.username,
      displayName: profile.displayName,
      bio: profile.bio,
      avatarUrl: profile.avatarUrl,
    },
    posts: profile.posts,
    links: profile.links,
    viewer: { isOwner: session?.username === username },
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
  if (session && session.username !== username) {
    const subs = await getSubscriptions(session.username);
    const isSubscribed = subs.includes(username);
    if (isSubscribed) {
      subButton = `<div style="max-width:600px;margin:0.5rem auto;padding:0 1rem"><form method="POST" action="/unsubscribe/${username}" style="display:inline"><button type="submit" style="padding:0.3rem 1rem;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;font-size:0.85rem">Unsubscribe from @${escapeHtml(username)}</button></form></div>`;
    } else {
      subButton = `<div style="max-width:600px;margin:0.5rem auto;padding:0 1rem"><form method="POST" action="/subscribe/${username}" style="display:inline"><button type="submit" style="padding:0.3rem 1rem;border-radius:4px;background:#2563eb;color:#fff;border:none;cursor:pointer;font-size:0.85rem">Subscribe to @${escapeHtml(username)}</button></form></div>`;
    }
  }

  const content = `${subButton}
<div id="linkbox-root">${output.html}</div>
<script id="linkbox-data" type="application/json">${inputJson.replace(/</g, "\\u003c")}</script>
<script type="module">
import { mountBox } from '/runner/browser_runner.js';
const data = document.getElementById('linkbox-data').textContent;
await mountBox({ wasmUrl: '/box.wasm?user=${username}', inputJson: data, containerId: 'linkbox-root' });
</script>`;

  const userData = await getUserData(session);
  setHeaders(res, 200, "text/html; charset=utf-8");
  res.end(buildPage(`@${profile.username} — linkBox`, nav, content, userData));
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
    if (!session || session.username !== username) {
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

  // Include installed actors for the actor picker
  const manifest = await getUserManifest(username);
  const installedActors = (manifest.actors || [])
    .filter((a) => (a.visibility || "public") !== "private")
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
  res.end(buildPage(`Edit @${profile.username} — linkBox`, nav, editorHtml, userData));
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

    await addPost(session.username, {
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
    feedPosts = await getAggregatedFeed(session.username);
    subscriptionList = await getSubscriptions(session.username);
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
    viewerUsername: session?.username || null,
  };
  const feedInput = JSON.stringify({
    _version: "1",
    profile: {
      username: session?.username || "guest",
      displayName: session?.username || "Guest",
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
  res.end(buildPage("Feed — linkBox", nav, content, userData));
}

// --- Static + Wasm ---

async function handleBoxWasm(req, res, username) {
  const boxWasm = await getBox(username || "default");
  if (!boxWasm) {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Box not found");
    return;
  }
  res.writeHead(200, {
    "Content-Type": "application/wasm",
    "X-Content-Type-Options": "nosniff",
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
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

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

  // Merge static catalog with live presence data.
  // Static catalog provides the base set of always-available actors.
  // Presence overlays seeder counts and any additional actors from online users.
  const presenceItems = getOnlineCatalog();
  const staticCatalog = await getCatalog();
  const mergedMap = new Map();
  for (const item of staticCatalog.items) {
    mergedMap.set(`${item.author}_${item.id}`, { ...item, seeders: 0, seederList: [] });
  }
  for (const item of presenceItems) {
    const key = `${item.author}_${item.id}`;
    if (mergedMap.has(key)) {
      // Presence has richer runtime data — overlay it but keep static fields as fallback
      const existing = mergedMap.get(key);
      mergedMap.set(key, { ...existing, ...item });
    } else {
      mergedMap.set(key, item);
    }
  }
  const catalog = { items: Array.from(mergedMap.values()) };
  const userActors = session ? await getUserActorIds(session.username) : [];

  // Merge owner's private actors into catalog so they can still manage them
  let items = catalog.items;
  if (session) {
    const manifest = await getUserManifest(session.username);
    const privateActors = (manifest.actors || [])
      .filter((a) => (a.visibility || "public") === "private")
      .filter((a) => !items.find((i) => i.id === a.id && i.author === (a.author || session.username)));
    for (const a of privateActors) {
      items = items.concat([{
        id: a.id,
        name: a.name || a.id,
        description: a.description || "",
        tags: a.tags || [],
        size: a.size || 0,
        author: a.author || session.username,
        seeders: 0,
        seederList: [],
        visibility: "private",
      }]);
    }
  }

  const mktData = {
    items,
    viewerUsername: session?.username || null,
    userActors,
  };
  const mktInput = JSON.stringify({
    _version: "1",
    profile: {
      username: session?.username || "guest",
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
  res.end(buildPage("Marketplace — linkBox", nav, output.html, userData));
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

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);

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
  await saveMarketplaceWasm(session.username, actorId, wasmData);
  await addCatalogItem({
    id: actorId,
    type: "actor",
    name: name.slice(0, 100),
    description: description.slice(0, 500),
    author: session.username,
    size: wasmData.length,
    tags: tags.slice(0, 10),
    exports: validation.exports,
  });

  // Also save to publisher's own bundle (for presence-based catalog)
  const actorsDir = join(ROOT_DIR, "data", "boxes", session.username, "actors");
  await mkdir(actorsDir, { recursive: true });
  await writeFile(join(actorsDir, `${actorId}.wasm`), wasmData);

  // Enrich publisher's manifest with metadata
  const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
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
    author: session.username,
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
  const actorsDir = join(ROOT_DIR, "data", "boxes", session.username, "actors");
  await mkdir(actorsDir, { recursive: true });
  await writeFile(join(actorsDir, `${id}.wasm`), wasmBytes);

  // Update manifest
  const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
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
  const actorAuthor = req.headers["x-actor-author"] || session.username;
  if (!actorId || !/^[a-z0-9_-]{1,64}$/.test(actorId)) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Valid X-Actor-Id header required" }));
    return;
  }

  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const wasmBytes = Buffer.concat(chunks);

  const validation = await validateActorWasm(wasmBytes);
  if (!validation.valid) {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: validation.error }));
    return;
  }

  // Save to user's bundle
  const actorsDir = join(ROOT_DIR, "data", "boxes", session.username, "actors");
  await mkdir(actorsDir, { recursive: true });
  await writeFile(join(actorsDir, `${actorId}.wasm`), wasmBytes);

  // Update manifest
  const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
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
  const body = await readBody(req);
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    setHeaders(res, 400, "application/json");
    res.end(JSON.stringify({ ok: false, error: "Invalid JSON" }));
    return;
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
      username: session.username,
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
    const content = await readFile(entry.path, "utf-8");
    setHeaders(res, 200, `${entry.type}; charset=utf-8`);
    res.end(content);
  } catch {
    setHeaders(res, 404, "text/plain; charset=utf-8");
    res.end("Not found");
  }
}

// --- Router ---

const server = createServer(async (req, res) => {
  const url = req.url;
  const session = getSession(req);

  try {
    // Health check
    if (url === "/health") {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.end("ok");
      return;
    }

    // Home
    if (url === "/") {
      const target = session ? `/@${session.username}` : "/login";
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
      await handleAuthRegister(req, res);
      return;
    }
    if (url === "/auth/logout" && req.method === "POST") {
      handleAuthLogout(req, res, session);
      return;
    }

    // --- JSON API Layer ---

    // API: Auth
    if (url === "/api/auth/login" && req.method === "POST") {
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      const { username, password } = data;
      if (!username || !password) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "username and password required" })); return; }
      const user = await getUser(username);
      if (!user || user.passwordHash !== hashPassword(password)) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid credentials" })); return; }
      const sessionId = createSession(username);
      setSessionCookie(res, sessionId, req);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, username }));
      return;
    }

    if (url === "/api/auth/register" && req.method === "POST") {
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      const { username, password, invite } = data;
      if (!username || !password) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "username and password required" })); return; }
      if (INVITE_CODE && invite !== INVITE_CODE) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid invite code" })); return; }
      if (!USERNAME_RE.test(username)) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid username" })); return; }
      const existing = await getUser(username);
      if (existing) { setHeaders(res, 409, "application/json"); res.end(JSON.stringify({ ok: false, error: "Username taken" })); return; }
      await saveUser(username, { username, passwordHash: hashPassword(password), createdAt: new Date().toISOString() });
      await saveProfile(username, { username, displayName: username, bio: "", avatarUrl: "", posts: [], links: [] });
      await saveSubscriptions(username, [username]);
      const sessionId = createSession(username);
      setSessionCookie(res, sessionId, req);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, username }));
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
      if (session.username !== username) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Forbidden" })); return; }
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
        posts = await getAggregatedFeed(session.username);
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
      const subs = await getSubscriptions(session.username);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ subscriptions: subs }));
      return;
    }

    if (url === "/api/subscribe" && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      if (!data.target || !USERNAME_RE.test(data.target)) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Valid target required" })); return; }
      const subs = await subscribe(session.username, data.target);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, subscriptions: subs }));
      return;
    }

    if (url === "/api/unsubscribe" && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const body = await readBody(req);
      let data; try { data = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      if (!data.target || !USERNAME_RE.test(data.target)) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Valid target required" })); return; }
      const subs = await unsubscribe(session.username, data.target);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify({ ok: true, subscriptions: subs }));
      return;
    }

    // API: Layout
    if (url.startsWith("/api/layout/") && req.method === "GET") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const username = url.slice(12).split("?")[0];
      if (!USERNAME_RE.test(username)) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not found" })); return; }
      if (session.username !== username) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Forbidden" })); return; }
      const layout = await getLayout(username);
      setHeaders(res, 200, "application/json");
      res.end(JSON.stringify(layout || { boxType: "personal", layout: DEFAULT_LAYOUT }));
      return;
    }

    if (url.startsWith("/api/layout/") && req.method === "POST") {
      if (!session) { setHeaders(res, 401, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not authenticated" })); return; }
      const username = url.slice(12).split("?")[0];
      if (!USERNAME_RE.test(username)) { setHeaders(res, 404, "application/json"); res.end(JSON.stringify({ ok: false, error: "Not found" })); return; }
      if (session.username !== username) { setHeaders(res, 403, "application/json"); res.end(JSON.stringify({ ok: false, error: "Forbidden" })); return; }
      const body = await readBody(req);
      let layoutSpec; try { layoutSpec = JSON.parse(body); } catch { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: "Invalid JSON" })); return; }
      const result = await compileBox(username, layoutSpec);
      if (!result.ok) { setHeaders(res, 400, "application/json"); res.end(JSON.stringify({ ok: false, error: result.error })); return; }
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
      const manifest = await getUserManifest(session.username);
      if (!manifest.agent) manifest.agent = { enabled: false, state: {}, defaults: { autonomy: {} } };
      if (!manifest.agent.state) manifest.agent.state = {};
      Object.assign(manifest.agent.state, delta);
      const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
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
        announcePresence(session.username, actors, res);
        req.on("close", () => startGracePeriod(session.username));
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
          from: session.username,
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
        joinRoom(room, session.username, res);
        // Cleanup on disconnect
        req.on("close", () => leaveRoom(room, session.username));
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
          sendTo(room, session.username, data.to, { type: data.type || "signal", payload: data.payload });
        } else {
          broadcast(room, session.username, { type: data.type || "signal", payload: data.payload });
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
        if (data.room) leaveRoom(data.room, session.username);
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
      try {
        await addPost(session.username, {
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
        const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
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
        await removeCatalogItem(session.username, id);
        // Set visibility to private in manifest (keep wasm)
        const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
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
        await removeCatalogItem(session.username, id);
        // Remove from manifest
        const manifestPath = join(ROOT_DIR, "data", "boxes", session.username, "manifest.json");
        try {
          const raw = await readFile(manifestPath, "utf-8");
          const manifest = JSON.parse(raw);
          manifest.actors = (manifest.actors || []).filter((a) => a.id !== id);
          await writeFile(manifestPath, JSON.stringify(manifest, null, 2), "utf-8");
        } catch { /* no manifest */ }
        // Delete the wasm file
        try {
          const { unlink } = await import("node:fs/promises");
          await unlink(join(ROOT_DIR, "data", "boxes", session.username, "actors", `${id}.wasm`));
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

    // Subscribe/unsubscribe
    if (url.startsWith("/subscribe/") && req.method === "POST") {
      const target = url.slice(11).split("?")[0];
      if (session && USERNAME_RE.test(target)) {
        await subscribe(session.username, target);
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
        await unsubscribe(session.username, target);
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

        setHeaders(res, 200, "application/json");
        res.end(JSON.stringify({
          username,
          agent: manifest.agent || { enabled: false, state: {} },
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
      // Agent invoke: POST /@username/agent/invoke
      if (path.endsWith("/agent/invoke") && req.method === "POST") {
        const username = path.slice(0, -13); // strip "/agent/invoke"
        if (!USERNAME_RE.test(username)) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Not found" }));
          return;
        }
        if (!session) {
          setHeaders(res, 401, "application/json");
          res.end(JSON.stringify({ ok: false, error: "Authentication required" }));
          return;
        }
        const profile = await getProfile(username);
        if (!profile) {
          setHeaders(res, 404, "application/json");
          res.end(JSON.stringify({ ok: false, error: "User not found" }));
          return;
        }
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
      if (!session || session.username !== uploadUser) {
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
    console.error(`[500] ${req.method} ${req.url}:`, e);
    setHeaders(res, 500, "text/plain; charset=utf-8");
    res.end("Internal server error");
  }
});

server.listen(PORT, () => {
  console.log(`linkBox server running at http://localhost:${PORT}`);
});

process.on("SIGTERM", () => {
  console.log("SIGTERM received, shutting down...");
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000);
});
