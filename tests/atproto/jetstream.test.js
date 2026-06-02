import test from "node:test";
import assert from "node:assert/strict";
import { JetstreamClient, EDGEBOX_COLLECTIONS } from "../../server/atproto/jetstream.js";

test("EDGEBOX_COLLECTIONS covers our lexicons + reused bsky ones", () => {
  // Sanity: contains all com.edgebox.* we care about.
  const required = [
    "com.edgebox.profile",
    "com.edgebox.box.layout",
    "com.edgebox.actor.manifest",
    "com.edgebox.actor.publication",
    "com.edgebox.matter.post",
    "com.edgebox.matter.track",
    "com.edgebox.matter.image",
    "com.edgebox.matter.game",
    "com.edgebox.graph.follow",
    "com.edgebox.agent.permissionSet",
    "app.bsky.actor.profile",
    "app.bsky.graph.follow",
  ];
  for (const nsid of required) {
    assert.ok(EDGEBOX_COLLECTIONS.includes(nsid), `missing ${nsid}`);
  }
});

test("JetstreamClient: instantiation + config", () => {
  const client = new JetstreamClient({
    endpoint: "wss://example/subscribe",
    wantedCollections: ["com.edgebox.matter.post"],
  });
  assert.equal(client.endpoint, "wss://example/subscribe");
  assert.deepEqual(client.wantedCollections, ["com.edgebox.matter.post"]);
  assert.equal(client.stopped, false);
});

test("JetstreamClient.on registers and returns an unsubscribe function", () => {
  const client = new JetstreamClient();
  const handler = () => {};
  const unsub = client.on("com.edgebox.matter.post", handler);
  assert.equal(client.handlers.get("com.edgebox.matter.post").size, 1);
  unsub();
  assert.equal(client.handlers.get("com.edgebox.matter.post").size, 0);
});

test("_dispatch routes commit events to the right handler", () => {
  const client = new JetstreamClient();
  let received = null;
  client.on("com.edgebox.matter.post", (evt) => { received = evt; });
  client._dispatch({
    kind: "commit",
    did: "did:plc:abc",
    time_us: 12345,
    commit: {
      collection: "com.edgebox.matter.post",
      rkey: "tid-xyz",
      operation: "create",
      record: { text: "hi" },
      cid: "bafy...",
    },
  });
  assert.ok(received);
  assert.equal(received.did, "did:plc:abc");
  assert.equal(received.rkey, "tid-xyz");
  assert.equal(received.operation, "create");
  assert.deepEqual(received.record, { text: "hi" });
  assert.equal(client.cursor, 12345);
});

test("_dispatch does NOT call handlers for other collections", () => {
  const client = new JetstreamClient();
  let called = false;
  client.on("com.edgebox.matter.post", () => { called = true; });
  client._dispatch({
    kind: "commit",
    did: "did:plc:abc",
    commit: { collection: "app.bsky.feed.post", rkey: "x", operation: "create", record: {} },
  });
  assert.equal(called, false);
});

test("_dispatch routes identity events to onIdentity handlers", () => {
  const client = new JetstreamClient();
  let ident = null;
  client.onIdentity((i) => { ident = i; });
  client._dispatch({
    kind: "identity",
    identity: { did: "did:plc:abc", handle: "alice.test" },
  });
  assert.deepEqual(ident, { did: "did:plc:abc", handle: "alice.test" });
});

test("_dispatch handles malformed events gracefully", () => {
  const client = new JetstreamClient();
  // Should not throw.
  client._dispatch(null);
  client._dispatch({});
  client._dispatch({ kind: "commit" });
  client._dispatch({ kind: "commit", commit: null });
  assert.ok(true);
});

test("multiple handlers for same collection all fire", () => {
  const client = new JetstreamClient();
  let a = 0, b = 0;
  client.on("c", () => a++);
  client.on("c", () => b++);
  client._dispatch({
    kind: "commit",
    did: "did:plc:x",
    commit: { collection: "c", rkey: "r", operation: "create", record: {} },
  });
  assert.equal(a, 1);
  assert.equal(b, 1);
});
