import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import { putRecord } from "../../server/appview/cache.js";
import {
  listMatterForDid,
  MATTER_COLLECTIONS,
} from "../../server/appview/matter.js";

const DID = "did:plc:abc";

test("MATTER_COLLECTIONS includes the four matter lexicons", () => {
  assert.ok(MATTER_COLLECTIONS.includes("com.linkbox.matter.post"));
  assert.ok(MATTER_COLLECTIONS.includes("com.linkbox.matter.track"));
  assert.ok(MATTER_COLLECTIONS.includes("com.linkbox.matter.image"));
  assert.ok(MATTER_COLLECTIONS.includes("com.linkbox.matter.game"));
});

test("listMatterForDid returns records across all matter collections", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.linkbox.matter.post", DID, "r1", { content: "hi", createdAt: "2026-04-10T00:00:00Z" });
    await putRecord("com.linkbox.matter.track", DID, "r2", { title: "song", audio: {}, createdAt: "2026-04-11T00:00:00Z" });
    await putRecord("com.linkbox.matter.image", DID, "r3", { image: {}, createdAt: "2026-04-12T00:00:00Z" });
    await putRecord("com.linkbox.matter.game", DID, "r4", { gameType: "tictactoe", result: "win", createdAt: "2026-04-09T00:00:00Z" });

    const items = await listMatterForDid(DID);
    assert.equal(items.length, 4);
  });
});

test("listMatterForDid sorts descending by createdAt", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.linkbox.matter.post", DID, "old", { content: "a", createdAt: "2026-04-01T00:00:00Z" });
    await putRecord("com.linkbox.matter.post", DID, "new", { content: "b", createdAt: "2026-04-20T00:00:00Z" });
    await putRecord("com.linkbox.matter.post", DID, "mid", { content: "c", createdAt: "2026-04-10T00:00:00Z" });

    const items = await listMatterForDid(DID);
    assert.deepEqual(items.map((i) => i.rkey), ["new", "mid", "old"]);
  });
});

test("listMatterForDid respects limit option", async () => {
  await withTempDataDir(async () => {
    for (let i = 0; i < 5; i++) {
      await putRecord("com.linkbox.matter.post", DID, `r${i}`, {
        content: String(i),
        createdAt: `2026-04-${String(10 + i).padStart(2, "0")}T00:00:00Z`,
      });
    }
    const limited = await listMatterForDid(DID, { limit: 3 });
    assert.equal(limited.length, 3);
  });
});

test("listMatterForDid tags each item with type and did", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.linkbox.matter.post", DID, "r1", { content: "hi", createdAt: "2026-04-10T00:00:00Z" });
    const [item] = await listMatterForDid(DID);
    assert.equal(item.did, DID);
    assert.equal(item.collection, "com.linkbox.matter.post");
    assert.equal(item.matterType, "post");
    assert.equal(item.rkey, "r1");
  });
});

test("listMatterForDid returns [] for a DID with no matter", async () => {
  await withTempDataDir(async () => {
    const items = await listMatterForDid(DID);
    assert.deepEqual(items, []);
  });
});
