// Bluesky AppView helpers. Wraps public app.bsky.* XRPC endpoints we use
// for hydration: counts, viewer state, quoted-record embeds.
//
// Currently points at Bluesky's public AppView (api.bsky.app). When our own
// AppView+indexer lands, this module is the swap point.

import { listRecords } from "./client.js";

const APPVIEW_BASE = "https://public.api.bsky.app";
const GET_POSTS_BATCH = 25; // app.bsky.feed.getPosts cap per call

// Small TTL cache for Bluesky AppView reads. Eliminates duplicate fetches
// on back-to-back SPA navigations where the same profile / feed / post
// hydration is requested repeatedly (e.g. visiting a page, going to /edit,
// coming back). 30s is short enough that new follower counts / post edits
// still surface quickly; long enough to absorb burst traffic.
const BSKY_TTL_MS = 30_000;
const _bskyCache = new Map(); // key → { value, expires }

function bskyCacheGet(key) {
  const e = _bskyCache.get(key);
  if (!e) return undefined;
  if (e.expires < Date.now()) {
    _bskyCache.delete(key);
    return undefined;
  }
  return e.value;
}

function bskyCacheSet(key, value, ttl = BSKY_TTL_MS) {
  _bskyCache.set(key, { value, expires: Date.now() + ttl });
  // Light eviction: keep the map bounded even under handle-change burst.
  if (_bskyCache.size > 500) {
    const cutoff = Date.now();
    for (const [k, v] of _bskyCache) {
      if (v.expires < cutoff) _bskyCache.delete(k);
    }
  }
}

// Exported so tests + /agent reset controls can drop entries if needed.
export function _clearBskyCache() { _bskyCache.clear(); }

// Fetches hydrated postViews for a list of at:// URIs. Returns Map<uri, postView>.
// postView: { uri, cid, author: {did, handle, displayName, avatar}, record,
//             embed?, likeCount, repostCount, replyCount, viewer? }
export async function hydratePostViews(uris) {
  const out = new Map();
  if (!Array.isArray(uris) || uris.length === 0) return out;

  // Dedupe — same URI showing up multiple times (e.g. a repost of a post
  // that's also in the feed) would otherwise bloat requests.
  const unique = [...new Set(uris.filter(Boolean))];

  // Check cache for each URI; only fetch the misses.
  const misses = [];
  for (const uri of unique) {
    const cached = bskyCacheGet(`post:${uri}`);
    if (cached !== undefined) {
      if (cached) out.set(uri, cached);
    } else {
      misses.push(uri);
    }
  }

  for (let i = 0; i < misses.length; i += GET_POSTS_BATCH) {
    const batch = misses.slice(i, i + GET_POSTS_BATCH);
    const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.feed.getPosts`);
    for (const uri of batch) url.searchParams.append("uris", uri);
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      const returned = new Set();
      for (const post of data.posts || []) {
        if (post?.uri) {
          out.set(post.uri, post);
          bskyCacheSet(`post:${post.uri}`, post);
          returned.add(post.uri);
        }
      }
      // Cache negative results too so we don't re-hit the AppView for
      // deleted/unreadable posts every nav.
      for (const uri of batch) {
        if (!returned.has(uri)) bskyCacheSet(`post:${uri}`, null, 10_000);
      }
    } catch {
      // skip failed batch; partial hydration is better than nothing
    }
  }
  return out;
}

// Lists app.bsky.feed.repost records for a DID, normalized to
// { rkey, reposterDid, subjectUri, subjectCid, createdAt }.
export async function listReposts(pdsUrl, did, { limit = 20 } = {}) {
  const { records } = await listRecords(pdsUrl, did, "app.bsky.feed.repost", { limit });
  return records.map((r) => {
    const rkey = rkeyFromUri(r.uri);
    return {
      rkey,
      reposterDid: did,
      subjectUri: r.value?.subject?.uri || "",
      subjectCid: r.value?.subject?.cid || "",
      createdAt: r.value?.createdAt || "",
    };
  }).filter((item) => item.subjectUri);
}

function rkeyFromUri(uri) {
  if (!uri) return "";
  const parts = uri.split("/");
  return parts[parts.length - 1] || "";
}

// Fetches a post thread from Bluesky's AppView (app.bsky.feed.getPostThread).
// Returns the raw thread structure; the caller normalizes the reply posts.
//   depth         — how many levels of replies to include (0 = no replies)
//   parentHeight  — how many parent posts to include (0 = no parents)
export async function getPostThread(uri, { depth = 1, parentHeight = 0 } = {}) {
  if (!uri) return null;
  const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.feed.getPostThread`);
  url.searchParams.set("uri", uri);
  url.searchParams.set("depth", String(depth));
  url.searchParams.set("parentHeight", String(parentHeight));
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

// Fetches a user's author feed via app.bsky.feed.getAuthorFeed (public,
// unauthenticated). Returns the raw FeedViewPost[] — caller decides how to
// filter (e.g. replies-only) and normalize. `filter` controls which subset
// Bluesky surfaces: posts_no_replies, posts_with_replies, posts_with_media.
export async function getAuthorFeed(actor, { limit = 25, filter = "posts_no_replies" } = {}) {
  if (!actor) return [];
  const key = `feed:${actor}:${filter}:${limit}`;
  const cached = bskyCacheGet(key);
  if (cached !== undefined) return cached;
  const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.feed.getAuthorFeed`);
  url.searchParams.set("actor", actor);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("filter", filter);
  try {
    const res = await fetch(url);
    if (!res.ok) {
      bskyCacheSet(key, [], 10_000);
      return [];
    }
    const data = await res.json();
    const feed = Array.isArray(data.feed) ? data.feed : [];
    bskyCacheSet(key, feed);
    return feed;
  } catch {
    return [];
  }
}

// Fetches ProfileViewDetailed via Bluesky's public AppView. Returns a
// flattened shape with counts, pinnedPost, and account creation date —
// everything the default-atproto Box needs to render a rich profile for a
// user who hasn't customized their layout.
export async function getProfileDetails(actor) {
  if (!actor) return null;
  const key = `profile:${actor}`;
  const cached = bskyCacheGet(key);
  if (cached !== undefined) return cached;
  const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.actor.getProfile`);
  url.searchParams.set("actor", actor);
  try {
    const res = await fetch(url);
    if (!res.ok) {
      // Cache the negative briefly so repeated nav doesn't keep pinging
      // the AppView when a handle isn't indexed there.
      bskyCacheSet(key, null, 10_000);
      return null;
    }
    const d = await res.json();
    const result = {
      did: d.did || null,
      handle: d.handle || null,
      displayName: d.displayName || null,
      description: d.description || null,
      avatar: d.avatar || null,
      banner: d.banner || null,
      followersCount: d.followersCount || 0,
      followsCount: d.followsCount || 0,
      postsCount: d.postsCount || 0,
      joinedAt: d.createdAt || null,
      pinnedPost: d.pinnedPost || null,
    };
    bskyCacheSet(key, result);
    return result;
  } catch {
    return null;
  }
}
