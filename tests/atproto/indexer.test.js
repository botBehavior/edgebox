import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import { createIndexer } from "../../server/atproto/indexer.js";
import { getRecord, getProfileView, getDidForHandle } from "../../server/appview/cache.js";

const DID = "did:plc:xyz";

function silent() {
  return { log() {}, warn() {}, error() {} };
}

test("indexer writes matter record to cache on commit event", async () => {
  await withTempDataDir(async () => {
    const indexer = createIndexer({ endpoint: "wss://nope", logger: silent() });
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      time_us: 1,
      commit: {
        collection: "com.edgebox.matter.post",
        rkey: "tid-abc",
        operation: "create",
        record: { content: "hello", createdAt: "2026-04-18T00:00:00Z" },
      },
    });
    const cached = await getRecord("com.edgebox.matter.post", DID, "tid-abc");
    assert.ok(cached);
    assert.equal(cached.content, "hello");
  });
});

test("indexer rebuilds profile view when app.bsky.actor.profile commits", async () => {
  await withTempDataDir(async () => {
    const indexer = createIndexer({ endpoint: "wss://nope", logger: silent() });
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      time_us: 2,
      commit: {
        collection: "app.bsky.actor.profile",
        rkey: "self",
        operation: "create",
        record: { displayName: "Alice", description: "hi" },
      },
    });
    const view = await getProfileView(DID);
    assert.ok(view);
    assert.equal(view.displayName, "Alice");
    assert.equal(view.description, "hi");
  });
});

test("indexer rebuilds profile view when com.edgebox.profile commits", async () => {
  await withTempDataDir(async () => {
    const indexer = createIndexer({ endpoint: "wss://nope", logger: silent() });
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      time_us: 3,
      commit: {
        collection: "com.edgebox.profile",
        rkey: "self",
        operation: "create",
        record: { links: [{ label: "hi", url: "https://x" }] },
      },
    });
    const view = await getProfileView(DID);
    assert.ok(view);
    assert.equal(view.links.length, 1);
  });
});

test("indexer deletes cached record on delete op", async () => {
  await withTempDataDir(async () => {
    const indexer = createIndexer({ endpoint: "wss://nope", logger: silent() });
    // First create.
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      commit: {
        collection: "com.edgebox.matter.post",
        rkey: "tid-x",
        operation: "create",
        record: { content: "a" },
      },
    });
    assert.ok(await getRecord("com.edgebox.matter.post", DID, "tid-x"));
    // Then delete.
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      commit: {
        collection: "com.edgebox.matter.post",
        rkey: "tid-x",
        operation: "delete",
      },
    });
    assert.equal(await getRecord("com.edgebox.matter.post", DID, "tid-x"), null);
  });
});

test("indexer triggers compile queue on com.edgebox.box.layout event", async () => {
  await withTempDataDir(async () => {
    const enqueued = [];
    const fakeQueue = { enqueue: (did) => enqueued.push(did) };
    const indexer = createIndexer({
      endpoint: "wss://nope",
      logger: silent(),
      compileQueue: fakeQueue,
    });
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      commit: {
        collection: "com.edgebox.box.layout",
        rkey: "self",
        operation: "create",
        record: { boxType: "personal", layout: [] },
      },
    });
    assert.deepEqual(enqueued, [DID]);
  });
});

test("indexer does not enqueue compile for unrelated collections", async () => {
  await withTempDataDir(async () => {
    const enqueued = [];
    const fakeQueue = { enqueue: (did) => enqueued.push(did) };
    const indexer = createIndexer({
      endpoint: "wss://nope",
      logger: silent(),
      compileQueue: fakeQueue,
    });
    await indexer._dispatch({
      kind: "commit",
      did: DID,
      commit: {
        collection: "com.edgebox.matter.post",
        rkey: "x",
        operation: "create",
        record: { content: "hi" },
      },
    });
    assert.equal(enqueued.length, 0);
  });
});

test("indexer caches handle -> did mapping from identity events", async () => {
  await withTempDataDir(async () => {
    const indexer = createIndexer({ endpoint: "wss://nope", logger: silent() });
    await indexer._dispatch({
      kind: "identity",
      identity: { did: DID, handle: "alice.test" },
    });
    assert.equal(await getDidForHandle("alice.test"), DID);
  });
});
