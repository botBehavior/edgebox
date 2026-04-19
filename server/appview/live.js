// Live XRPC reads against PDSes, used when the AppView cache is cold (e.g.
// Jetstream consumer not running, or records newer than the current cursor).
// These do un-authenticated public reads — every record we fetch here is
// atproto-public by nature (profile/feed/graph/linkbox-matter).
//
// The feed path is O(follows) XRPC calls which is fine at small scale; the
// Jetstream-backed cache (server/atproto/indexer.js) is what eventually
// absorbs this read load.

import { listRecords, resolveIdentity } from "../atproto/client.js";
import { MATTER_COLLECTIONS } from "./matter.js";

// Collections we pull for a user's own profile timeline.
const LINKBOX_MATTER_POST = "com.linkbox.matter.post";
const BSKY_FEED_POST = "app.bsky.feed.post";
const BSKY_FOLLOW = "app.bsky.graph.follow";
const LINKBOX_FOLLOW = "com.linkbox.graph.follow";

// --- low-level fetchers ------------------------------------------------------

// Fetch linkBox matter records for a DID, across all matter types.
// Tagged items: { did, collection, matterType, rkey, record, createdAt }
export async function liveMatterForDid(pdsUrl, did, { limit = 50 } = {}) {
  const out = [];
  for (const collection of MATTER_COLLECTIONS) {
    const { records } = await listRecords(pdsUrl, did, collection, { limit });
    for (const r of records) {
      out.push({
        did,
        collection,
        matterType: collection.replace("com.linkbox.matter.", ""),
        rkey: rkeyFromUri(r.uri),
        record: r.value,
        createdAt: r.value?.createdAt || "",
      });
    }
  }
  out.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return out.slice(0, limit);
}

// Bluesky posts normalized into the matter-ish shape so downstream
// renderers treat them uniformly with linkBox posts.
export async function liveBlueskyPostsForDid(pdsUrl, did, { limit = 25 } = {}) {
  const { records } = await listRecords(pdsUrl, did, BSKY_FEED_POST, { limit });
  return records.map((r) => ({
    did,
    collection: BSKY_FEED_POST,
    matterType: "bsky-post",
    rkey: rkeyFromUri(r.uri),
    record: { content: r.value?.text || "", createdAt: r.value?.createdAt || "" },
    createdAt: r.value?.createdAt || "",
  }));
}

// Returns a Set of DIDs the user follows (union of both graphs).
export async function liveFollowsForDid(pdsUrl, did, { limit = 100 } = {}) {
  const subjects = new Set();
  for (const collection of [BSKY_FOLLOW, LINKBOX_FOLLOW]) {
    const { records } = await listRecords(pdsUrl, did, collection, { limit });
    for (const r of records) {
      const subject = r.value?.subject;
      if (subject) subjects.add(subject);
    }
  }
  return subjects;
}

// --- higher-level composers -------------------------------------------------

// All posts (linkBox + Bluesky) authored by a DID, ready to drop into
// the FeedBox/Box input as `posts`. Sorted descending by createdAt.
export async function liveProfilePostsForDid(pdsUrl, did, { limit = 20 } = {}) {
  const [matter, bskyPosts] = await Promise.all([
    liveMatterForDid(pdsUrl, did, { limit }),
    liveBlueskyPostsForDid(pdsUrl, did, { limit }),
  ]);
  const merged = [
    ...matter.map((m) => ({
      title: m.record?.title || "",
      content: m.record?.content || "",
      createdAt: m.createdAt,
      postType: m.matterType,
    })),
    ...bskyPosts.map((b) => ({
      title: "",
      content: b.record.content,
      createdAt: b.createdAt,
      postType: "bsky-post",
    })),
  ];
  merged.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return merged.slice(0, limit);
}

// Aggregate feed for a viewer. Fetches follows then fans out to each
// followed DID's posts. In tests inject `pdsResolver` to bypass PLC lookups;
// in production the default resolves via did:plc/did:web directory.
//
// Optimization shortcut: if `assumeSameHostForFollows` is true, skip per-DID
// resolution and use the viewer's PDS URL for all lookups. Useful when all
// follows share the same PDS (dev / small deployments).
export async function liveFeedForViewer({
  viewerDid,
  viewerPdsUrl,
  limit = 50,
  pdsResolver = pdsUrlForDid,
  assumeSameHostForFollows = false,
}) {
  if (!viewerDid || !viewerPdsUrl) return { posts: [], follows: [] };

  const follows = await liveFollowsForDid(viewerPdsUrl, viewerDid);
  if (follows.size === 0) return { posts: [], follows: [] };

  const all = [];
  const followArr = [...follows];
  const CHUNK = 6;
  for (let i = 0; i < followArr.length; i += CHUNK) {
    const chunk = followArr.slice(i, i + CHUNK);
    const results = await Promise.all(chunk.map(async (followedDid) => {
      const pdsUrl = assumeSameHostForFollows
        ? viewerPdsUrl
        : await pdsResolver(followedDid);
      if (!pdsUrl) return [];
      const [matter, bsky] = await Promise.all([
        liveMatterForDid(pdsUrl, followedDid, { limit: 10 }),
        liveBlueskyPostsForDid(pdsUrl, followedDid, { limit: 10 }),
      ]);
      return [
        ...matter.map((m) => toFeedPost(m, followedDid)),
        ...bsky.map((b) => toFeedPost(b, followedDid)),
      ];
    }));
    for (const r of results) all.push(...r);
  }

  all.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return { posts: all.slice(0, limit), follows: followArr };
}

// --- helpers ---------------------------------------------------------------

function rkeyFromUri(uri) {
  if (!uri) return "";
  const parts = uri.split("/");
  return parts[parts.length - 1] || "";
}

function toFeedPost(item, authorDid) {
  const r = item.record || {};
  return {
    title: r.title || "",
    content: r.content || "",
    createdAt: item.createdAt || r.createdAt || "",
    matterType: item.matterType,
    rkey: item.rkey,
    authorDid,
    username: authorDid,
    displayName: authorDid,
  };
}

// Look up a DID's PDS endpoint. For did:web the path is cheap; for did:plc
// it costs one PLC directory hit per new DID. Caching TBD.
const pdsCache = new Map();
async function pdsUrlForDid(did) {
  if (pdsCache.has(did)) return pdsCache.get(did);
  // resolveIdentity only takes a handle; we already have a DID, so lookup
  // directly via the DID document.
  const { resolveDidDocument, pdsUrlFromDidDoc } = await import("../atproto/client.js");
  const doc = await resolveDidDocument(did);
  const pdsUrl = doc ? pdsUrlFromDidDoc(doc) : null;
  pdsCache.set(did, pdsUrl);
  return pdsUrl;
}

// Exported so tests/debug can clear it.
export function _clearPdsCacheForTests() {
  pdsCache.clear();
}
