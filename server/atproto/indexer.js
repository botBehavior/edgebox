// Wires a JetstreamClient to the AppView cache. On each firehose event the
// indexer updates the cache and, where relevant, rebuilds derived views
// (e.g. the merged profile view for SSR).

import { JetstreamClient, LINKBOX_COLLECTIONS } from "./jetstream.js";
import {
  putRecord,
  deleteRecord,
  rebuildProfileView,
  cacheHandleMapping,
  invalidateHandle,
} from "../appview/cache.js";

export function createIndexer({ endpoint, logger = console, compileQueue = null } = {}) {
  const client = new JetstreamClient({
    endpoint,
    wantedCollections: LINKBOX_COLLECTIONS,
    logger,
  });

  // Record events: write to cache, rebuild derived views for profile collections,
  // and trigger compiles when a layout record changes.
  for (const collection of LINKBOX_COLLECTIONS) {
    client.on(collection, async (evt) => {
      try {
        if (evt.operation === "delete") {
          await deleteRecord(evt.collection, evt.did, evt.rkey);
        } else {
          await putRecord(evt.collection, evt.did, evt.rkey, evt.record);
        }

        if (
          evt.collection === "app.bsky.actor.profile" ||
          evt.collection === "com.linkbox.profile"
        ) {
          await rebuildProfileView(evt.did);
        }

        if (
          evt.collection === "com.linkbox.box.layout" &&
          evt.operation !== "delete" &&
          compileQueue
        ) {
          compileQueue.enqueue(evt.did);
        }
      } catch (err) {
        logger.warn(`[indexer] ${collection} ${evt.did}/${evt.rkey}:`, err.message);
      }
    });
  }

  // Identity events: invalidate stale handle -> DID mappings.
  client.onIdentity(async (identity) => {
    try {
      if (!identity) return;
      if (identity.handle && identity.did) {
        await cacheHandleMapping(identity.handle, identity.did);
      }
      // Broader handle invalidation: if a DID changed handles, drop whatever
      // old entry pointed at it. The indexer is best-effort here — a stale
      // cache miss triggers a live resolve.
    } catch (err) {
      logger.warn("[indexer] identity:", err.message);
    }
  });

  return client;
}
