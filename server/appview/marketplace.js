// Marketplace view over atproto records. Publications are fan-in-indexed
// across the firehose; the catalog is a query over the resulting cache.

import { readdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  listRecordsForDid,
  getRecord,
  getProfileView,
} from "./cache.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..", "..");

function cacheDir() {
  const data = process.env.DATA_DIR || join(ROOT_DIR, "data");
  return join(data, "appview", "index", "records", "com.linkbox.actor.publication");
}

// All publications under a single DID.
export async function listPublicationsForDid(authorDid) {
  const items = await listRecordsForDid("com.linkbox.actor.publication", authorDid);
  return items.map((i) => ({ ...i.record, rkey: i.rkey, author: authorDid }));
}

// The set of actors installed by a given DID (read from their manifest record).
export async function getInstalledActorsForDid(did) {
  const rec = await getRecord("com.linkbox.actor.manifest", did, "self");
  if (!rec || !Array.isArray(rec.actors)) return [];
  return rec.actors;
}

// Fan out across every DID currently cached under the publication collection.
// Returns { items: [...] } matching the shape the legacy catalog API produced.
export async function buildMarketplaceCatalog() {
  const items = [];

  let dids;
  try {
    dids = await readdir(cacheDir());
  } catch {
    return { items: [] };
  }

  for (const encoded of dids) {
    const did = decodeCachedDid(encoded);
    const pubs = await listPublicationsForDid(did);
    for (const pub of pubs) {
      if ((pub.visibility || "public") === "private") continue;
      const profile = await getProfileView(did);
      items.push({
        id: pub.actorId || pub.rkey,
        actorId: pub.actorId || pub.rkey,
        rkey: pub.rkey,
        name: pub.name,
        description: pub.description,
        tags: pub.tags || [],
        size: pub.size || 0,
        class: pub.class,
        emits: pub.emits || [],
        consumes: pub.consumes || [],
        autonomy: pub.autonomy || {},
        requires: pub.requires || {},
        renderMode: pub.renderMode || "standard",
        skills: pub.skills || [],
        stateSummary: pub.stateSummary || "",
        visibility: pub.visibility || "public",
        version: pub.version || "",
        publishedAt: pub.publishedAt,
        author: did,
        authorHandle: profile?.handle || null,
        authorDisplayName: profile?.displayName || null,
      });
    }
  }

  items.sort((a, b) => (b.publishedAt || "").localeCompare(a.publishedAt || ""));
  return { items };
}

// Reverse of the cache's encodeDid (colon -> underscore) — best-effort.
function decodeCachedDid(encoded) {
  // Fast-path atproto shapes.
  if (encoded.startsWith("did_plc_")) {
    return "did:plc:" + encoded.slice("did_plc_".length);
  }
  if (encoded.startsWith("did_web_")) {
    return "did:web:" + encoded.slice("did_web_".length).replace(/_/g, ":");
  }
  // Generic fallback — replace first two underscores, leave rest as-is.
  const parts = encoded.split("_");
  if (parts.length >= 3 && parts[0] === "did") {
    return `did:${parts[1]}:` + parts.slice(2).join(":");
  }
  return encoded;
}
