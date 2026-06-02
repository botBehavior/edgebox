import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import { putRecord, putProfileView } from "../../server/appview/cache.js";
import {
  listPublicationsForDid,
  getInstalledActorsForDid,
  buildMarketplaceCatalog,
} from "../../server/appview/marketplace.js";

const DIST = "did:web:edgebox.com";
const ALICE = "did:plc:alice";
const BOB = "did:plc:bob";

test("listPublicationsForDid returns all com.edgebox.actor.publication records", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.actor.publication", DIST, "tictactoe", {
      actorId: "tictactoe", name: "Tic-Tac-Toe", class: "actor", wasm: { ref: { $link: "bafy..." } }, publishedAt: "2026-04-01T00:00:00Z",
    });
    await putRecord("com.edgebox.actor.publication", DIST, "ai-chat", {
      actorId: "ai-chat", name: "AI Chat", class: "agent-surface", wasm: {}, publishedAt: "2026-04-02T00:00:00Z",
    });
    const items = await listPublicationsForDid(DIST);
    assert.equal(items.length, 2);
    assert.ok(items.find((i) => i.actorId === "tictactoe"));
    assert.ok(items.find((i) => i.actorId === "ai-chat"));
  });
});

test("getInstalledActorsForDid reads the com.edgebox.actor.manifest record", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.actor.manifest", ALICE, "self", {
      actors: [
        { actorId: "tictactoe", author: DIST },
        { actorId: "ai-chat", author: DIST },
      ],
    });
    const installed = await getInstalledActorsForDid(ALICE);
    assert.equal(installed.length, 2);
    assert.deepEqual(installed.map((a) => a.actorId).sort(), ["ai-chat", "tictactoe"]);
  });
});

test("getInstalledActorsForDid returns [] when no manifest exists", async () => {
  await withTempDataDir(async () => {
    const installed = await getInstalledActorsForDid(ALICE);
    assert.deepEqual(installed, []);
  });
});

test("buildMarketplaceCatalog aggregates publications across all indexed DIDs", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.actor.publication", DIST, "tictactoe", {
      actorId: "tictactoe", name: "Tic-Tac-Toe", class: "actor", wasm: {}, publishedAt: "2026-04-01T00:00:00Z",
    });
    await putRecord("com.edgebox.actor.publication", BOB, "myactor", {
      actorId: "myactor", name: "Bob's Actor", class: "actor", wasm: {}, publishedAt: "2026-04-02T00:00:00Z",
    });

    const catalog = await buildMarketplaceCatalog();
    assert.equal(catalog.items.length, 2);
    assert.ok(catalog.items.find((i) => i.author === DIST && i.actorId === "tictactoe"));
    assert.ok(catalog.items.find((i) => i.author === BOB && i.actorId === "myactor"));
  });
});

test("buildMarketplaceCatalog skips publications with visibility=private", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.actor.publication", DIST, "pub", {
      actorId: "pub", name: "Public", class: "actor", wasm: {}, visibility: "public", publishedAt: "2026-04-01T00:00:00Z",
    });
    await putRecord("com.edgebox.actor.publication", DIST, "priv", {
      actorId: "priv", name: "Private", class: "actor", wasm: {}, visibility: "private", publishedAt: "2026-04-01T00:00:00Z",
    });
    const catalog = await buildMarketplaceCatalog();
    const ids = catalog.items.map((i) => i.actorId);
    assert.ok(ids.includes("pub"));
    assert.ok(!ids.includes("priv"));
  });
});

test("buildMarketplaceCatalog enriches items with author handle/displayName when cached", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.actor.publication", BOB, "foo", {
      actorId: "foo", name: "Foo", class: "actor", wasm: {}, publishedAt: "2026-04-01T00:00:00Z",
    });
    await putProfileView(BOB, { did: BOB, handle: "bob.test", displayName: "Bob", links: [] });
    const catalog = await buildMarketplaceCatalog();
    const item = catalog.items.find((i) => i.actorId === "foo");
    assert.equal(item.authorHandle, "bob.test");
    assert.equal(item.authorDisplayName, "Bob");
  });
});
