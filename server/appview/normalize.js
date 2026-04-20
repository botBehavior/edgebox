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
//   uri          — the at:// uri of this post (needed for interaction writes)
//   hydration    — optional postView from app.bsky.feed.getPosts, adds counts
//                  + viewer state + inline-hydrated quoted records
//   hydrations   — optional Map<uri, postView>. Used as a fallback when
//                  hydration.embed doesn't fully carry the quoted post —
//                  the quote's own URI may still be hydrated separately.
export function normalizeBlueskyPost(record, { authorDid, pdsUrl, author, uri, cid, hydration, hydrations } = {}) {
  const content = record?.text || "";
  const createdAt = record?.createdAt || "";

  const facets = [];
  for (const raw of Array.isArray(record?.facets) ? record.facets : []) {
    const translated = translateFacet(raw);
    if (translated) facets.push(translated);
  }

  const embeds = translateEmbed(record?.embed, { authorDid, pdsUrl });

  // Hydration overlay: enrich embeds with hydrated quoted post content; attach
  // counts + viewer state. Hydration data comes from app.bsky.feed.getPosts.
  let likeCount = 0, repostCount = 0, replyCount = 0;
  let viewerLikeUri = null, viewerRepostUri = null;
  let hydratedAuthor = null;
  if (hydration) {
    likeCount = hydration.likeCount || 0;
    repostCount = hydration.repostCount || 0;
    replyCount = hydration.replyCount || 0;
    viewerLikeUri = hydration.viewer?.like || null;
    viewerRepostUri = hydration.viewer?.repost || null;
    if (hydration.author) {
      hydratedAuthor = {
        did: hydration.author.did,
        handle: hydration.author.handle,
        displayName: hydration.author.displayName || null,
        avatarUrl: hydration.author.avatar || null,
      };
    }
    // Inline hydration for quoted records — replace the bare quote embed with
    // a fuller one containing the quoted post's author + text.
    for (let i = 0; i < embeds.length; i++) {
      if (embeds[i].type === "quote") {
        const q = hydratedQuoteFrom(hydration.embed);
        if (q && q.quotedText) {
          embeds[i] = q;
        } else if (process.env.LB_DEBUG_HYDRATION) {
          const shape = hydration.embed ? hydration.embed.$type : "<no embed>";
          console.warn(`[hydrate-quote] ${uri}: no hydrated quote from embed.$type=${shape}`);
        }
      }
    }
    // If the raw record didn't have an embed but hydration does (happens with
    // quote+media embeds unwrapping), add from hydration.
    if (embeds.length === 0 && hydration.embed) {
      const q = hydratedQuoteFrom(hydration.embed);
      if (q) embeds.push(q);
    }
  }

  // Fallback: any quote embed still without hydrated text — try looking up
  // its URI directly in the broader hydrations Map. Handles the case where
  // the outer post's hydration.embed didn't fully populate the quoted post.
  if (hydrations && hydrations.size > 0) {
    for (let i = 0; i < embeds.length; i++) {
      const e = embeds[i];
      if (e.type !== "quote" || e.quotedText) continue;
      const quoteHydration = hydrations.get(e.uri);
      if (!quoteHydration) continue;
      const val = quoteHydration.record || {};
      embeds[i] = {
        ...e,
        quotedText: val.text || "",
        quotedAuthor: quoteHydration.author
          ? {
              did: quoteHydration.author.did,
              handle: quoteHydration.author.handle,
              displayName: quoteHydration.author.displayName || null,
              avatarUrl: quoteHydration.author.avatar || null,
            }
          : null,
      };
    }
  }

  return {
    title: "",
    content,
    createdAt,
    facets,
    embeds,
    author: hydratedAuthor || author || null,
    postType: "bsky-post",
    uri: uri || null,
    cid: cid || null,
    likeCount,
    repostCount,
    replyCount,
    viewerLikeUri,
    viewerRepostUri,
  };
}

function hydratedQuoteFrom(embed) {
  if (!embed) return null;
  // Single record embed — the quote IS the embed.
  if (embed.$type === "app.bsky.embed.record#view") {
    const rec = embed.record;
    if (!rec) return null;
    return quoteFromEmbedRecord(rec);
  }
  // Record-with-media — quoted post plus attached images.
  if (embed.$type === "app.bsky.embed.recordWithMedia#view") {
    const rec = embed.record?.record;
    if (!rec) return null;
    return quoteFromEmbedRecord(rec);
  }
  return null;
}

function quoteFromEmbedRecord(rec) {
  // Not a post (could be a feed gen, list, etc.) — skip inline render.
  if (!rec.value && !rec.record) {
    return {
      type: "quote",
      uri: rec.uri || "",
      cid: rec.cid || "",
      quotedText: "",
      quotedAuthor: null,
    };
  }
  const value = rec.value || rec.record?.value || rec.record || {};
  const author = rec.author
    ? {
        did: rec.author.did,
        handle: rec.author.handle,
        displayName: rec.author.displayName || null,
        avatarUrl: rec.author.avatar || null,
      }
    : null;
  return {
    type: "quote",
    uri: rec.uri || "",
    cid: rec.cid || "",
    quotedText: value.text || "",
    quotedAuthor: author,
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
