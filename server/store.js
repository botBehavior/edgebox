import { readFile, writeFile, mkdir, readdir, stat, access } from "node:fs/promises";
import { resolve } from "node:path";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveIdentity, resolveDidDocument, pdsUrlFromDidDoc, getRecord as fetchRecord } from "./atproto/client.js";
import {
  getProfileView,
  getDidForHandle,
  cacheHandleMapping,
  putRecord as cachePut,
  rebuildProfileView,
} from "./appview/cache.js";
import { getBoxForIdentifier, getBoxAndLayout } from "./appview/boxes.js";
import { getLayoutForIdentifier } from "./appview/layout.js";
import { liveProfilePostsForDid, liveAuthorRepliesForDid, liveAuthorLikesForDid } from "./appview/live.js";
import { getProfileDetails, hydratePostViews } from "./atproto/bsky.js";
import { normalizeBlueskyPost } from "./appview/normalize.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Resolved lazily so tests can override via DATA_DIR.
function dataDir() {
  return process.env.DATA_DIR || join(__dirname, "..", "data");
}

// Reads a user's profile, preferring the atproto AppView cache and falling
// back to a live PDS fetch, then finally to the legacy data/profiles/*.json
// fixture (still present for pre-atproto test accounts).
//
// Returns the Box-host shape: { username, displayName, bio, avatarUrl, posts, links }
// so downstream consumers (SSR, FeedBox) don't need to change in 13C.
export async function getProfile(identifier) {
  // Phase 13C path: treat identifier as an atproto handle.
  const atprotoProfile = await fetchProfileFromAtproto(identifier);
  if (atprotoProfile) return atprotoProfile;

  // Legacy fallback for pre-atproto fixtures (alice, dist, govspiders, ...).
  try {
    const raw = await readFile(join(dataDir(), "profiles", `${identifier}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function fetchProfileFromAtproto(handle) {
  if (!handle || !handle.includes(".")) return null; // not a handle, skip atproto path

  let did = await getDidForHandle(handle);
  let pdsUrl = null;
  if (!did) {
    const ident = await resolveIdentity(handle);
    if (!ident) return null;
    did = ident.did;
    pdsUrl = ident.pdsUrl;
    await cacheHandleMapping(handle, did);
  }

  // Prefer the AppView's merged profile view (firehose-populated).
  let view = await getProfileView(did);

  if (!view) {
    // Not indexed yet — live fetch from PDS, populate cache.
    if (!pdsUrl) {
      const ident = await resolveIdentity(handle);
      if (!ident) return null;
      pdsUrl = ident.pdsUrl;
    }
    const bsky = await fetchRecord(pdsUrl, did, "app.bsky.actor.profile", "self");
    const edgebox = await fetchRecord(pdsUrl, did, "com.edgebox.profile", "self");
    if (!bsky && !edgebox) return null;
    if (bsky) await cachePut("app.bsky.actor.profile", did, "self", bsky);
    if (edgebox) await cachePut("com.edgebox.profile", did, "self", edgebox);
    view = await rebuildProfileView(did, handle);
    if (!view) return null;
  }

  // Posts: union of com.edgebox.matter.post + app.bsky.feed.post from the
  // user's PDS (live XRPC, no cache needed). If pdsUrl wasn't already
  // resolved (profile view was a cache hit), resolve it directly via the
  // DID doc — we already have the DID, no need to re-hit DNS.
  if (!pdsUrl) {
    const doc = await resolveDidDocument(did);
    pdsUrl = doc ? pdsUrlFromDidDoc(doc) : null;
  }
  let posts = [];
  let replies = [];
  let likes = [];
  if (pdsUrl) {
    const [postsRes, repliesRes, likesRes] = await Promise.all([
      liveProfilePostsForDid(pdsUrl, did, { limit: 20 }).catch(() => []),
      liveAuthorRepliesForDid(did, { limit: 20 }).catch(() => []),
      liveAuthorLikesForDid(pdsUrl, did, { limit: 20 }).catch(() => []),
    ]);
    posts = postsRes;
    replies = repliesRes;
    likes = likesRes;
  }
  if (posts.length === 0) {
    try {
      const legacy = await readFile(join(dataDir(), "profiles", `${handle}.json`), "utf-8");
      const parsed = JSON.parse(legacy);
      posts = parsed.posts || [];
    } catch {
      // no legacy posts; leave empty
    }
  }

  // Enrich with Bluesky AppView details (counts, joined date, pinned post).
  // One XRPC call; wrapped so failure degrades silently to the old shape.
  const details = await getProfileDetails(handle).catch(() => null);

  // Pinned post: hydrate via getPosts if present.
  let pinnedPost = null;
  if (details?.pinnedPost?.uri) {
    const hydrations = await hydratePostViews([details.pinnedPost.uri]);
    const h = hydrations.get(details.pinnedPost.uri);
    if (h) {
      pinnedPost = normalizeBlueskyPost(h.record, {
        authorDid: h.author?.did,
        pdsUrl,
        author: h.author ? {
          did: h.author.did,
          handle: h.author.handle,
          displayName: h.author.displayName || h.author.handle,
          avatarUrl: h.author.avatar || null,
        } : null,
        uri: h.uri,
        cid: h.cid,
        hydration: h,
        hydrations,
      });
    }
  }

  return {
    username: handle,
    did,
    displayName: view.displayName || details?.displayName || handle,
    bio: view.description || details?.description || "",
    avatarUrl: details?.avatar || blobRefToUrl(pdsUrl, did, view.avatarRef),
    bannerUrl: details?.banner || blobRefToUrl(pdsUrl, did, view.bannerRef),
    followersCount: details?.followersCount || 0,
    followsCount: details?.followsCount || 0,
    postsCount: details?.postsCount || 0,
    joinedAt: details?.joinedAt || null,
    pinnedPost,
    posts,
    replies,
    likes,
    links: view.links || [],
  };
}

// Turn a BlobRef (app.bsky.actor.profile.avatar/banner) into a public URL
// that hits the author's PDS sync.getBlob XRPC. Returns empty string when
// there's no blob to serve.
function blobRefToUrl(pdsUrl, did, blobRef) {
  if (!pdsUrl || !did || !blobRef) return "";
  const link = blobRef?.ref?.$link || blobRef?.ref || blobRef?.cid;
  if (!link) return "";
  return `${pdsUrl.replace(/\/$/, "")}/xrpc/com.atproto.sync.getBlob?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(link)}`;
}

/**
 * Read a user's compiled Box wasm from disk.
 * Falls back to default.wasm if the user doesn't have a per-user box.
 * @param {string} username
 * @returns {Promise<Buffer|null>} Wasm bytes, or null if neither user nor default box exists
 */
/**
 * Read a user's layout spec from disk.
 * @param {string} username
 * @returns {Promise<Object|null>} Parsed layout object, or null if not found
 */
// Reads the layout for an identifier. Prefers the atproto-sourced cache
// (com.edgebox.box.layout record) and falls back to legacy data/layouts/*.json.
export async function getLayout(identifier) {
  return getLayoutForIdentifier(identifier);
}

/**
 * Save a user's layout spec to disk.
 * @param {string} username
 * @param {Object} layoutSpec
 */
export async function saveLayout(username, layoutSpec) {
  await mkdir(join(dataDir(), "layouts"), { recursive: true });
  await writeFile(
    join(dataDir(), "layouts", `${username}.json`),
    JSON.stringify(layoutSpec, null, 2),
    "utf-8"
  );
}

export async function saveProfile(username, profileData) {
  await mkdir(join(dataDir(), "profiles"), { recursive: true });
  await writeFile(
    join(dataDir(), "profiles", `${username}.json`),
    JSON.stringify(profileData, null, 2),
    "utf-8"
  );
}

export async function getUser(username) {
  try {
    const raw = await readFile(join(dataDir(), "users", `${username}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function saveUser(username, userData) {
  await mkdir(join(dataDir(), "users"), { recursive: true });
  await writeFile(
    join(dataDir(), "users", `${username}.json`),
    JSON.stringify(userData, null, 2),
    "utf-8"
  );
}

export async function listProfiles() {
  try {
    const dir = join(dataDir(), "profiles");
    const files = await readdir(dir);
    const profiles = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(dir, file), "utf-8");
        profiles.push(JSON.parse(raw));
      } catch { /* skip malformed */ }
    }
    return profiles;
  } catch {
    return [];
  }
}

export async function addPost(username, post) {
  const profile = await getProfile(username);
  if (!profile) throw new Error(`Profile not found: ${username}`);
  profile.posts.push(post);
  await saveProfile(username, profile);
  return profile;
}

export async function getSubscriptions(username) {
  try {
    const raw = await readFile(join(dataDir(), "subscriptions", `${username}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export async function saveSubscriptions(username, list) {
  await mkdir(join(dataDir(), "subscriptions"), { recursive: true });
  await writeFile(
    join(dataDir(), "subscriptions", `${username}.json`),
    JSON.stringify(list, null, 2),
    "utf-8"
  );
}

export async function subscribe(username, target) {
  const subs = await getSubscriptions(username);
  if (!subs.includes(target)) {
    subs.push(target);
    await saveSubscriptions(username, subs);
  }
  return subs;
}

export async function unsubscribe(username, target) {
  const subs = await getSubscriptions(username);
  const filtered = subs.filter((s) => s !== target);
  await saveSubscriptions(username, filtered);
  return filtered;
}

export async function getAggregatedFeed(username) {
  const subs = await getSubscriptions(username);
  const posts = [];
  for (const sub of subs) {
    const profile = await getProfile(sub);
    if (!profile) continue;
    for (const post of profile.posts || []) {
      posts.push({
        ...post,
        username: profile.username,
        displayName: profile.displayName,
      });
    }
  }
  posts.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return posts.slice(0, 50);
}

// Resolves to the Box binary for an identifier, preferring the atproto AppView
// cache (keyed by DID) and falling back through legacy paths and the default.
export async function getBox(identifier) {
  return getBoxForIdentifier(identifier);
}

// The Box for a page plus the sanitized layout spec to pass as input.layout
// (null when the Box draws a fixed page). See appview/boxes.js.
export async function getPageBox(identifier) {
  return getBoxAndLayout(identifier);
}

// --- Marketplace ---

function marketplaceDir() {
  return join(dataDir(), "marketplace");
}

export async function getCatalog() {
  try {
    const raw = await readFile(join(marketplaceDir(), "_catalog.json"), "utf-8");
    const parsed = JSON.parse(raw);
    // Handle both array format and {items:[]} format
    if (Array.isArray(parsed)) return { items: parsed };
    return parsed.items ? parsed : { items: [], ...parsed };
  } catch {
    return { items: [] };
  }
}

export async function saveCatalog(catalog) {
  await mkdir(marketplaceDir(), { recursive: true });
  await writeFile(
    join(marketplaceDir(), "_catalog.json"),
    JSON.stringify(catalog, null, 2),
    "utf-8"
  );
}

export async function getCatalogItem(author, id) {
  const catalog = await getCatalog();
  return catalog.items.find((i) => i.author === author && i.id === id) || null;
}

export async function addCatalogItem(item) {
  const catalog = await getCatalog();
  const idx = catalog.items.findIndex((i) => i.author === item.author && i.id === item.id);
  if (idx >= 0) {
    catalog.items[idx] = { ...catalog.items[idx], ...item, updatedAt: new Date().toISOString(), version: (catalog.items[idx].version || 0) + 1 };
  } else {
    catalog.items.push({ ...item, publishedAt: new Date().toISOString(), version: 1, installs: 0 });
  }
  await saveCatalog(catalog);
  return catalog;
}

export async function removeCatalogItem(author, id) {
  const catalog = await getCatalog();
  catalog.items = catalog.items.filter((i) => !(i.author === author && i.id === id));
  await saveCatalog(catalog);
  // Also delete the wasm file
  try {
    const { unlink } = await import("node:fs/promises");
    await unlink(join(marketplaceDir(), "actors", `${author}_${id}.wasm`));
  } catch { /* file may not exist */ }
  return catalog;
}

export async function getMarketplaceWasm(author, id) {
  try {
    return await readFile(join(marketplaceDir(), "actors", `${author}_${id}.wasm`));
  } catch {
    return null;
  }
}

export async function saveMarketplaceWasm(author, id, buffer) {
  await mkdir(join(marketplaceDir(), "actors"), { recursive: true });
  await writeFile(join(marketplaceDir(), "actors", `${author}_${id}.wasm`), buffer);
}

export async function getUserActorIds(username) {
  try {
    const raw = await readFile(join(dataDir(), "boxes", username, "manifest.json"), "utf-8");
    const manifest = JSON.parse(raw);
    return (manifest.actors || []).map((a) => a.id);
  } catch {
    return [];
  }
}

export async function getUserManifest(username) {
  try {
    const raw = await readFile(join(dataDir(), "boxes", username, "manifest.json"), "utf-8");
    return JSON.parse(raw);
  } catch {
    return { wasm: "box.wasm", assets: [], actors: [] };
  }
}

export async function getAssetPath(username, assetPath) {
  // Prevent path traversal
  if (!assetPath || assetPath.includes("..")) return null;
  const boxDir = join(dataDir(), "boxes", username);
  const fullPath = resolve(boxDir, assetPath);
  // Ensure resolved path is within the box directory
  if (!fullPath.startsWith(resolve(boxDir))) return null;
  try {
    await access(fullPath);
    return fullPath;
  } catch {
    // fall through to shared-actor fallback
  }

  // Fallback for actor wasms: atproto users (e.g. codes.bsky.mk) have no
  // per-user actors/ directory yet — Phase 13F's install-writes-to-PDS
  // isn't wired. Serve platform actors from the dist bundle so the actor
  // mounts in a user's compiled Box resolve instead of 404ing.
  if (assetPath.startsWith("actors/") && assetPath.endsWith(".wasm")) {
    const distDir = join(dataDir(), "boxes", "dist");
    const distPath = resolve(distDir, assetPath);
    if (distPath.startsWith(resolve(distDir))) {
      try {
        await access(distPath);
        return distPath;
      } catch {
        // fall through
      }
    }
  }
  return null;
}
