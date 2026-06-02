// Matter records as stored atproto records. Source of truth is the user's
// PDS; the AppView cache (firehose-populated) is what reads hit.

import { listRecordsForDid } from "./cache.js";

export const MATTER_COLLECTIONS = [
  "com.edgebox.matter.post",
  "com.edgebox.matter.track",
  "com.edgebox.matter.image",
  "com.edgebox.matter.game",
];

// Returns all matter records owned by a DID, across all matter types, sorted
// descending by createdAt. Each entry is:
//   { did, collection, matterType, rkey, record, createdAt }
export async function listMatterForDid(did, { limit = Infinity } = {}) {
  const out = [];
  for (const collection of MATTER_COLLECTIONS) {
    const items = await listRecordsForDid(collection, did);
    for (const item of items) {
      out.push({
        did,
        collection,
        matterType: collection.replace("com.edgebox.matter.", ""),
        rkey: item.rkey,
        record: item.record,
        createdAt: item.record?.createdAt || "",
      });
    }
  }
  out.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  if (limit !== Infinity) return out.slice(0, limit);
  return out;
}
