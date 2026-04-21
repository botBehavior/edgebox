// Live XRPC reads against PDSes, used when the AppView cache is cold (e.g.
// Jetstream consumer not running, or records newer than the current cursor).
// These do un-authenticated public reads — every record we fetch here is
// atproto-public by nature (profile/feed/graph/linkbox-matter).
//
// The feed path is O(follows) XRPC calls which is fine at small scale; the
// Jetstream-backed cache (server/atproto/indexer.js) is what eventually
// absorbs this read load.

import { listRecords, resolveIdentity, getRecord } from "../atproto/client.js";
import { hydratePostViews, listReposts, getAuthorFeed } from "../atproto/bsky.js";
import { MATTER_COLLECTIONS } from "./matter.js";
import { normalizeBlueskyPost, normalizeLinkboxPost } from "./normalize.js";
import { getProfileView, putProfileView } from "./cache.js";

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
// renderers treat them uniformly with linkBox posts. Preserves facets and
// embeds so rich rendering works in the Wasm Views. When `hydrations` is
// supplied (Map<uri, postView>) counts/viewer-state/inline-quotes are applied.
export async function liveBlueskyPostsForDid(pdsUrl, did, { limit = 25, author = null, hydrations = null } = {}) {
  const { records } = await listRecords(pdsUrl, did, BSKY_FEED_POST, { limit });
  return records.map((r) => {
    const hydration = hydrations?.get?.(r.uri) || null;
    const post = normalizeBlueskyPost(r.value, {
      authorDid: did, pdsUrl, author, uri: r.uri, cid: r.cid, hydration,
    });
    return {
      did,
      collection: BSKY_FEED_POST,
      matterType: "bsky-post",
      rkey: rkeyFromUri(r.uri),
      record: post,
      createdAt: post.createdAt,
    };
  });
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
// Preserves structured fields (facets, embeds, author), hydrates
// Bluesky posts with counts + inline quotes via the AppView.
export async function liveProfilePostsForDid(pdsUrl, did, { limit = 20, author = null } = {}) {
  // First pass: fetch matter + raw Bluesky posts.
  const [matter, rawBsky] = await Promise.all([
    liveMatterForDid(pdsUrl, did, { limit }),
    listRecords(pdsUrl, did, BSKY_FEED_POST, { limit }),
  ]);
  // Hydrate Bluesky post URIs + any quote-embed URIs in one batch.
  const uris = [];
  for (const r of rawBsky.records) {
    if (r.uri) uris.push(r.uri);
    const qu = extractQuoteUri(r.value);
    if (qu) uris.push(qu);
  }
  const hydrations = await hydratePostViews(uris);

  const merged = [
    ...matter.map((m) =>
      m.collection === "com.linkbox.matter.post"
        ? normalizeLinkboxPost(m.record, { author })
        : {
            title: m.record?.title || `[${m.matterType}]`,
            content: m.record?.content || m.record?.description || m.record?.summary || "",
            createdAt: m.createdAt,
            postType: m.matterType,
            facets: [],
            embeds: [],
            author: author || null,
          },
    ),
    ...rawBsky.records.map((r) => normalizeBlueskyPost(r.value, {
      authorDid: did,
      pdsUrl,
      author,
      uri: r.uri,
      cid: r.cid,
      hydration: hydrations.get(r.uri) || null,
      hydrations,
    })),
  ];
  merged.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return merged.slice(0, limit);
}

// Replies authored by a DID. Uses Bluesky's public AppView getAuthorFeed
// with filter=posts_with_replies, then keeps only items whose record has a
// `reply` field (the "with_replies" filter also includes non-reply posts).
// Over-fetches to account for the post/reply mix, then trims to `limit`.
export async function liveAuthorRepliesForDid(did, { limit = 20 } = {}) {
  if (!did) return [];
  const feed = await getAuthorFeed(did, { limit: limit * 3, filter: "posts_with_replies" });
  const out = [];
  for (const item of feed) {
    const p = item?.post;
    if (!p || !p.record?.reply) continue; // replies only
    const post = normalizeBlueskyPost(p.record, {
      authorDid: p.author?.did,
      pdsUrl: null,
      author: p.author ? {
        did: p.author.did,
        handle: p.author.handle,
        displayName: p.author.displayName || p.author.handle,
        avatarUrl: p.author.avatar || null,
      } : null,
      uri: p.uri,
      cid: p.cid,
      hydration: p, // full postView carries counts, embed, viewer state
      hydrations: null,
    });
    out.push(post);
    if (out.length >= limit) break;
  }
  return out;
}

// Posts liked by a DID. `app.bsky.feed.getActorLikes` requires auth (only
// readable by the owner), so we list the public `app.bsky.feed.like`
// records from the user's PDS instead, collect subject URIs, and batch-
// hydrate each liked post via the AppView. The returned post carries the
// ORIGINAL post's author and createdAt — the liking action's timestamp is
// moved onto createdAt so the likes tab sorts by when the user liked.
export async function liveAuthorLikesForDid(pdsUrl, did, { limit = 20 } = {}) {
  if (!pdsUrl || !did) return [];
  const { records } = await listRecords(pdsUrl, did, "app.bsky.feed.like", { limit });
  const uris = records.map((r) => r.value?.subject?.uri).filter(Boolean);
  if (uris.length === 0) return [];
  const hydrations = await hydratePostViews(uris);
  const out = [];
  for (const r of records) {
    const uri = r.value?.subject?.uri;
    if (!uri) continue;
    const h = hydrations.get(uri);
    if (!h) continue;
    const post = normalizeBlueskyPost(h.record, {
      authorDid: h.author?.did,
      pdsUrl: null,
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
    // Sort by WHEN the user liked it, not when the post was authored.
    post.createdAt = r.value?.createdAt || post.createdAt;
    out.push(post);
  }
  return out;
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
      if (!pdsUrl) return { posts: [], reposts: [] };
      // Author info: try cache, else live-fetch app.bsky.actor.profile and
      // cache a minimal profile view so subsequent feed loads are cheaper.
      let profile = await getProfileView(followedDid);
      if (!profile) {
        const bsky = await getRecord(pdsUrl, followedDid, "app.bsky.actor.profile", "self");
        if (bsky) {
          profile = {
            did: followedDid,
            handle: null,
            displayName: bsky.displayName || null,
            description: bsky.description || null,
            avatarRef: bsky.avatar || null,
            links: [],
            updatedAt: new Date().toISOString(),
          };
          await putProfileView(followedDid, profile);
        }
      }
      const author = profile
        ? {
            did: followedDid,
            handle: profile.handle || followedDid,
            displayName: profile.displayName || profile.handle || followedDid,
          }
        : { did: followedDid, handle: followedDid, displayName: followedDid };
      const [matter, rawBsky, reposts] = await Promise.all([
        liveMatterForDid(pdsUrl, followedDid, { limit: 10 }),
        listRecords(pdsUrl, followedDid, BSKY_FEED_POST, { limit: 10 }),
        listReposts(pdsUrl, followedDid, { limit: 10 }),
      ]);
      return {
        matter: matter.map((m) => toFeedPost(m, followedDid, author)),
        rawBsky: rawBsky.records.map((r) => ({ record: r, author, followedDid, pdsUrl })),
        reposts: reposts.map((r) => ({ ...r, reposterAuthor: author })),
      };
    }));

    // Collect URIs from Bluesky posts we fetched, the subjects of reposts,
    // and any quote-embed URIs inside raw post records. One batch hydrates
    // counts on the outer posts AND content on quoted posts.
    const urisToHydrate = [];
    for (const r of results) {
      if (!r || !r.rawBsky) continue;
      for (const b of r.rawBsky) {
        if (b.record?.uri) urisToHydrate.push(b.record.uri);
        const quoteUri = extractQuoteUri(b.record?.value);
        if (quoteUri) urisToHydrate.push(quoteUri);
      }
      for (const rep of r.reposts) {
        if (rep.subjectUri) urisToHydrate.push(rep.subjectUri);
      }
      if (r.matter) all.push(...r.matter);
    }

    const hydrations = await hydratePostViews(urisToHydrate);

    // Now normalize Bluesky posts and reposts using hydration data.
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!r) continue;
      for (const b of r.rawBsky) {
        const hydration = hydrations.get(b.record.uri) || null;
        const post = normalizeBlueskyPost(b.record.value, {
          authorDid: b.followedDid,
          pdsUrl: b.pdsUrl,
          author: b.author,
          uri: b.record.uri,
          cid: b.record.cid,
          hydration,
          hydrations,
        });
        all.push({
          ...post,
          matterType: "bsky-post",
          rkey: rkeyFromUri(b.record.uri),
          authorDid: b.followedDid,
          username: b.author.handle,
          displayName: b.author.displayName,
        });
      }
      for (const rep of r.reposts) {
        const hydration = hydrations.get(rep.subjectUri);
        if (!hydration) continue; // skip reposts we couldn't hydrate
        const post = normalizeBlueskyPost(hydration.record, {
          authorDid: hydration.author?.did,
          pdsUrl: null,
          author: hydration.author ? {
            did: hydration.author.did,
            handle: hydration.author.handle,
            displayName: hydration.author.displayName || hydration.author.handle,
            avatarUrl: hydration.author.avatar || null,
          } : null,
          uri: hydration.uri,
          cid: hydration.cid,
          hydration,
          hydrations,
        });
        all.push({
          ...post,
          matterType: "bsky-repost",
          rkey: rep.rkey,
          authorDid: hydration.author?.did,
          username: hydration.author?.handle || hydration.author?.did,
          displayName: hydration.author?.displayName || hydration.author?.handle,
          createdAt: rep.createdAt, // sort reposts by the repost time, not original
          repostedBy: {
            did: rep.reposterDid,
            handle: rep.reposterAuthor?.handle,
            displayName: rep.reposterAuthor?.displayName,
          },
        });
      }
    }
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

// Inspects a raw app.bsky.feed.post record and returns the at:// uri of any
// quoted record, or null. Covers both record embeds and recordWithMedia.
function extractQuoteUri(record) {
  if (!record) return null;
  const embed = record.embed;
  if (!embed) return null;
  if (embed.$type === "app.bsky.embed.record") return embed.record?.uri || null;
  if (embed.$type === "app.bsky.embed.recordWithMedia") return embed.record?.record?.uri || null;
  return null;
}

function toFeedPost(item, authorDid, author = null) {
  const r = item.record || {};
  return {
    title: r.title || "",
    content: r.content || "",
    createdAt: item.createdAt || r.createdAt || "",
    matterType: item.matterType,
    rkey: item.rkey,
    authorDid,
    username: author?.handle || authorDid,
    displayName: author?.displayName || author?.handle || authorDid,
    facets: Array.isArray(r.facets) ? r.facets : [],
    embeds: Array.isArray(r.embeds) ? r.embeds : [],
    author: author || r.author || null,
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
