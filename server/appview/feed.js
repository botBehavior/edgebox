// Feed aggregation. The effective follow graph is the union of
// app.bsky.graph.follow + com.edgebox.graph.follow, so a user's Bluesky
// network acts as the baseline edgeBox feed.

import { listRecordsForDid, getProfileView } from "./cache.js";
import { listMatterForDid } from "./matter.js";

const FOLLOW_COLLECTIONS = [
  "app.bsky.graph.follow",
  "com.edgebox.graph.follow",
];

const FEED_LIMIT = 50;

export async function buildAtprotoFeed(viewerDid, { limit = FEED_LIMIT } = {}) {
  if (!viewerDid) return { posts: [], follows: [] };

  // Merge subjects from both follow collections.
  const follows = new Set();
  for (const collection of FOLLOW_COLLECTIONS) {
    const items = await listRecordsForDid(collection, viewerDid);
    for (const { record } of items) {
      if (record?.subject) follows.add(record.subject);
    }
  }

  // Collect matter from every followed DID.
  const posts = [];
  for (const did of follows) {
    const items = await listMatterForDid(did);
    for (const item of items) {
      posts.push(await normalizePost(item));
    }
  }

  posts.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));

  return {
    posts: posts.slice(0, limit),
    follows: [...follows],
  };
}

// Normalizes a matter record into the shape FeedBox (and legacy feed views)
// expect. For non-post matter we use the title/summary as "content" so it
// still shows up as a feed row until dedicated matter renderers ship.
async function normalizePost(item) {
  const profile = await getProfileView(item.did);
  const record = item.record || {};

  let title = record.title || "";
  let content = record.content || "";
  if (item.matterType === "track") {
    title = title || "[track]";
    content = [record.artist, record.description].filter(Boolean).join(" — ");
  } else if (item.matterType === "image") {
    title = title || "[image]";
    content = record.caption || record.alt || "";
  } else if (item.matterType === "game") {
    title = `[game: ${record.gameType || "?"}]`;
    content = record.summary || `${record.result || "played"}`;
  }

  return {
    title,
    content,
    createdAt: record.createdAt || "",
    matterType: item.matterType,
    rkey: item.rkey,
    authorDid: item.did,
    username: profile?.handle || item.did,
    displayName: profile?.displayName || profile?.handle || item.did,
  };
}
