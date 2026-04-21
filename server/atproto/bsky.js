// Bluesky AppView helpers. Wraps public app.bsky.* XRPC endpoints we use
// for hydration: counts, viewer state, quoted-record embeds.
//
// Currently points at Bluesky's public AppView (api.bsky.app). When our own
// AppView+indexer lands, this module is the swap point.

import { listRecords } from "./client.js";

const APPVIEW_BASE = "https://public.api.bsky.app";
const GET_POSTS_BATCH = 25; // app.bsky.feed.getPosts cap per call

// Fetches hydrated postViews for a list of at:// URIs. Returns Map<uri, postView>.
// postView: { uri, cid, author: {did, handle, displayName, avatar}, record,
//             embed?, likeCount, repostCount, replyCount, viewer? }
export async function hydratePostViews(uris) {
  const out = new Map();
  if (!Array.isArray(uris) || uris.length === 0) return out;

  // Dedupe — same URI showing up multiple times (e.g. a repost of a post
  // that's also in the feed) would otherwise bloat requests.
  const unique = [...new Set(uris.filter(Boolean))];

  for (let i = 0; i < unique.length; i += GET_POSTS_BATCH) {
    const batch = unique.slice(i, i + GET_POSTS_BATCH);
    const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.feed.getPosts`);
    for (const uri of batch) url.searchParams.append("uris", uri);
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const data = await res.json();
      for (const post of data.posts || []) {
        if (post?.uri) out.set(post.uri, post);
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
  const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.feed.getAuthorFeed`);
  url.searchParams.set("actor", actor);
  url.searchParams.set("limit", String(limit));
  url.searchParams.set("filter", filter);
  try {
    const res = await fetch(url);
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.feed) ? data.feed : [];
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
  const url = new URL(`${APPVIEW_BASE}/xrpc/app.bsky.actor.getProfile`);
  url.searchParams.set("actor", actor);
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const d = await res.json();
    return {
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
  } catch {
    return null;
  }
}
