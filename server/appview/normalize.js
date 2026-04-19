// Translate atproto records into the linkBox Host API v1 Post shape.
// Extends v1 additively with optional `facets`, `embeds`, `author` fields.
//
// The server normalizes at the ingestion boundary so atproto schemas never
// leak into Box code; Boxes read a stable schema regardless of source.

const BSKY_BLOB_XRPC = "com.atproto.sync.getBlob";

// Convert an app.bsky.feed.post record to the linkBox post shape.
// Options:
//   authorDid    — required for resolving image blob URLs
//   pdsUrl       — the author's PDS, for building blob URLs
//   author       — { did, handle, displayName, avatarUrl } for the AuthorRef
export function normalizeBlueskyPost(record, { authorDid, pdsUrl, author } = {}) {
  const content = record?.text || "";
  const createdAt = record?.createdAt || "";

  const facets = [];
  for (const raw of Array.isArray(record?.facets) ? record.facets : []) {
    const translated = translateFacet(raw);
    if (translated) facets.push(translated);
  }

  const embeds = translateEmbed(record?.embed, { authorDid, pdsUrl });

  return {
    title: "",
    content,
    createdAt,
    facets,
    embeds,
    author: author || null,
    postType: "bsky-post",
  };
}

// Convert a com.linkbox.matter.post record into the Post shape. If the
// record already carries structured facets/embeds (future), preserves them.
export function normalizeLinkboxPost(record, { author } = {}) {
  return {
    title: record?.title || "",
    content: record?.content || "",
    createdAt: record?.createdAt || "",
    facets: Array.isArray(record?.facets) ? record.facets : [],
    embeds: Array.isArray(record?.embeds) ? record.embeds : [],
    author: author || null,
    postType: "post",
    tags: Array.isArray(record?.tags) ? record.tags : [],
  };
}

// --- helpers ---------------------------------------------------------------

function translateFacet(raw) {
  const start = raw?.index?.byteStart;
  const end = raw?.index?.byteEnd;
  if (typeof start !== "number" || typeof end !== "number") return null;

  // A facet can carry multiple features; first recognized wins.
  for (const feature of Array.isArray(raw.features) ? raw.features : []) {
    const t = feature?.$type;
    if (t === "app.bsky.richtext.facet#link") {
      return { byteStart: start, byteEnd: end, type: "link", uri: feature.uri };
    }
    if (t === "app.bsky.richtext.facet#mention") {
      return { byteStart: start, byteEnd: end, type: "mention", did: feature.did };
    }
    if (t === "app.bsky.richtext.facet#tag") {
      return { byteStart: start, byteEnd: end, type: "tag", tag: feature.tag };
    }
  }
  return null;
}

function translateEmbed(embed, { authorDid, pdsUrl }) {
  if (!embed) return [];
  const type = embed.$type;

  if (type === "app.bsky.embed.images") {
    const images = Array.isArray(embed.images) ? embed.images : [];
    return images.map((img) => ({
      type: "image",
      url: blobUrl(pdsUrl, authorDid, img.image),
      alt: img.alt || "",
    }));
  }

  if (type === "app.bsky.embed.external") {
    const ext = embed.external || {};
    return [{
      type: "external",
      url: ext.uri || "",
      title: ext.title || "",
      description: ext.description || "",
    }];
  }

  if (type === "app.bsky.embed.record") {
    const rec = embed.record || {};
    return [{
      type: "quote",
      uri: rec.uri || "",
      cid: rec.cid || "",
    }];
  }

  if (type === "app.bsky.embed.recordWithMedia") {
    // Combine the quoted record + inner media.
    const out = [];
    if (embed.record?.record?.uri) {
      out.push({ type: "quote", uri: embed.record.record.uri, cid: embed.record.record.cid });
    }
    out.push(...translateEmbed(embed.media, { authorDid, pdsUrl }));
    return out;
  }

  return [];
}

// Build a URL the Box will fetch to load a Bluesky image blob. Uses atproto's
// public getBlob XRPC against the author's PDS.
function blobUrl(pdsUrl, did, blobRef) {
  if (!pdsUrl || !did || !blobRef) return "";
  const link = blobRef?.ref?.$link || blobRef?.ref || blobRef?.cid || "";
  if (!link) return "";
  return `${pdsUrl.replace(/\/$/, "")}/xrpc/${BSKY_BLOB_XRPC}?did=${encodeURIComponent(did)}&cid=${encodeURIComponent(link)}`;
}
