import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import {
  encodeDid,
  putRecord,
  getRecord,
  deleteRecord,
  listRecordsForDid,
  cacheHandleMapping,
  getDidForHandle,
  invalidateHandle,
  putProfileView,
  getProfileView,
  rebuildProfileView,
} from "../../server/appview/cache.js";

const TEST_DID = "did:plc:abc123xyz";
const TEST_DID_2 = "did:web:example.com";

test("encodeDid is reversible-safe", () => {
  assert.equal(encodeDid(TEST_DID), "did_plc_abc123xyz");
  assert.equal(encodeDid(TEST_DID_2), "did_web_example.com");
  assert.equal(encodeDid("did:plc:a/b\\c"), "did_plc_a_b_c");
});

test("putRecord + getRecord round-trip", async () => {
  await withTempDataDir(async () => {
    const record = { $type: "com.linkbox.matter.post", content: "hi", createdAt: "2026-04-18T00:00:00Z" };
    await putRecord("com.linkbox.matter.post", TEST_DID, "abc123", record);
    const read = await getRecord("com.linkbox.matter.post", TEST_DID, "abc123");
    assert.deepEqual(read, record);
  });
});

test("getRecord returns null on miss", async () => {
  await withTempDataDir(async () => {
    const read = await getRecord("com.linkbox.matter.post", TEST_DID, "missing");
    assert.equal(read, null);
  });
});

test("deleteRecord removes a stored record", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.linkbox.matter.post", TEST_DID, "abc", { x: 1 });
    await deleteRecord("com.linkbox.matter.post", TEST_DID, "abc");
    assert.equal(await getRecord("com.linkbox.matter.post", TEST_DID, "abc"), null);
  });
});

test("listRecordsForDid returns all rkeys under that DID/collection", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.linkbox.matter.post", TEST_DID, "r1", { content: "a" });
    await putRecord("com.linkbox.matter.post", TEST_DID, "r2", { content: "b" });
    await putRecord("com.linkbox.matter.post", TEST_DID_2, "r3", { content: "other" });
    const mine = await listRecordsForDid("com.linkbox.matter.post", TEST_DID);
    const rkeys = mine.map((r) => r.rkey).sort();
    assert.deepEqual(rkeys, ["r1", "r2"]);
  });
});

test("handle mapping persists and can be invalidated", async () => {
  await withTempDataDir(async () => {
    await cacheHandleMapping("alice.test", TEST_DID);
    assert.equal(await getDidForHandle("alice.test"), TEST_DID);

    // overwrite with new DID
    await cacheHandleMapping("alice.test", TEST_DID_2);
    assert.equal(await getDidForHandle("alice.test"), TEST_DID_2);

    await invalidateHandle("alice.test");
    assert.equal(await getDidForHandle("alice.test"), null);
  });
});

test("putProfileView + getProfileView round-trip", async () => {
  await withTempDataDir(async () => {
    const view = { did: TEST_DID, displayName: "Alice", links: [] };
    await putProfileView(TEST_DID, view);
    assert.deepEqual(await getProfileView(TEST_DID), view);
  });
});

test("rebuildProfileView merges bsky and linkbox profile records", async () => {
  await withTempDataDir(async () => {
    await putRecord("app.bsky.actor.profile", TEST_DID, "self", {
      displayName: "Alice J",
      description: "hi there",
      avatar: { $type: "blob", ref: { $link: "bafy..." }, mimeType: "image/png", size: 1234 },
    });
    await putRecord("com.linkbox.profile", TEST_DID, "self", {
      links: [{ label: "Site", url: "https://example.com" }],
      accentColor: "#ff6600",
    });
    const view = await rebuildProfileView(TEST_DID, "alice.test");
    assert.equal(view.displayName, "Alice J");
    assert.equal(view.description, "hi there");
    assert.equal(view.handle, "alice.test");
    assert.deepEqual(view.links, [{ label: "Site", url: "https://example.com" }]);
    assert.equal(view.accentColor, "#ff6600");
    assert.ok(view.avatarRef);
  });
});

test("rebuildProfileView returns null when no records exist", async () => {
  await withTempDataDir(async () => {
    const view = await rebuildProfileView(TEST_DID);
    assert.equal(view, null);
  });
});

test("different DIDs don't collide", async () => {
  await withTempDataDir(async () => {
    await putRecord("c", TEST_DID, "r", { who: 1 });
    await putRecord("c", TEST_DID_2, "r", { who: 2 });
    assert.deepEqual(await getRecord("c", TEST_DID, "r"), { who: 1 });
    assert.deepEqual(await getRecord("c", TEST_DID_2, "r"), { who: 2 });
  });
});
