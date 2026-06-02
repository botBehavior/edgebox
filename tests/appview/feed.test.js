import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import { putRecord, putProfileView } from "../../server/appview/cache.js";
import { buildAtprotoFeed } from "../../server/appview/feed.js";

const ALICE = "did:plc:alice";
const BOB = "did:plc:bob";
const CAROL = "did:plc:carol";

test("buildAtprotoFeed returns empty when no follows", async () => {
  await withTempDataDir(async () => {
    const feed = await buildAtprotoFeed(ALICE);
    assert.deepEqual(feed.posts, []);
    assert.deepEqual(feed.follows, []);
  });
});

test("buildAtprotoFeed aggregates matter across com.edgebox.graph.follow subjects", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.graph.follow", ALICE, "f1", { subject: BOB, createdAt: "2026-04-01T00:00:00Z" });
    await putRecord("com.edgebox.matter.post", BOB, "p1", { content: "bob post", createdAt: "2026-04-10T00:00:00Z" });

    const feed = await buildAtprotoFeed(ALICE);
    assert.equal(feed.posts.length, 1);
    assert.equal(feed.posts[0].content, "bob post");
  });
});

test("buildAtprotoFeed merges app.bsky.graph.follow + com.edgebox.graph.follow", async () => {
  await withTempDataDir(async () => {
    await putRecord("app.bsky.graph.follow", ALICE, "bf", { subject: BOB, createdAt: "2026-04-01T00:00:00Z" });
    await putRecord("com.edgebox.graph.follow", ALICE, "cf", { subject: CAROL, createdAt: "2026-04-02T00:00:00Z" });

    await putRecord("com.edgebox.matter.post", BOB, "p1", { content: "from bob", createdAt: "2026-04-10T00:00:00Z" });
    await putRecord("com.edgebox.matter.post", CAROL, "p2", { content: "from carol", createdAt: "2026-04-11T00:00:00Z" });

    const feed = await buildAtprotoFeed(ALICE);
    assert.equal(feed.posts.length, 2);
    // Most recent first.
    assert.equal(feed.posts[0].content, "from carol");
    assert.equal(feed.posts[1].content, "from bob");
  });
});

test("buildAtprotoFeed annotates each post with author handle/displayName", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.graph.follow", ALICE, "f", { subject: BOB, createdAt: "2026-04-01T00:00:00Z" });
    await putRecord("com.edgebox.matter.post", BOB, "p", { content: "hi", createdAt: "2026-04-10T00:00:00Z" });
    await putProfileView(BOB, {
      did: BOB, handle: "bob.test", displayName: "Bob R.", description: "", links: [],
    });

    const feed = await buildAtprotoFeed(ALICE);
    assert.equal(feed.posts[0].username, "bob.test");
    assert.equal(feed.posts[0].displayName, "Bob R.");
    assert.equal(feed.posts[0].authorDid, BOB);
  });
});

test("buildAtprotoFeed caps posts at default limit of 50", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.graph.follow", ALICE, "f", { subject: BOB, createdAt: "2026-04-01T00:00:00Z" });
    for (let i = 0; i < 80; i++) {
      await putRecord("com.edgebox.matter.post", BOB, `r${i}`, {
        content: String(i),
        createdAt: `2026-04-${String(10 + (i % 20)).padStart(2, "0")}T00:${String(i % 60).padStart(2, "0")}:00Z`,
      });
    }
    const feed = await buildAtprotoFeed(ALICE);
    assert.equal(feed.posts.length, 50);
  });
});

test("buildAtprotoFeed deduplicates follow subjects across both graphs", async () => {
  await withTempDataDir(async () => {
    // Alice follows Bob on both Bluesky and edgeBox graphs — should only count once.
    await putRecord("app.bsky.graph.follow", ALICE, "bf", { subject: BOB, createdAt: "2026-04-01T00:00:00Z" });
    await putRecord("com.edgebox.graph.follow", ALICE, "cf", { subject: BOB, createdAt: "2026-04-02T00:00:00Z" });

    await putRecord("com.edgebox.matter.post", BOB, "p1", { content: "solo", createdAt: "2026-04-10T00:00:00Z" });

    const feed = await buildAtprotoFeed(ALICE);
    assert.equal(feed.posts.length, 1, "duplicate follows shouldn't duplicate posts");
    assert.equal(feed.follows.length, 1);
  });
});

test("buildAtprotoFeed excludes deleted-follow posts (by leaving their DID out of follow list)", async () => {
  await withTempDataDir(async () => {
    // Only Carol is followed — Bob's posts should not appear.
    await putRecord("com.edgebox.graph.follow", ALICE, "f", { subject: CAROL, createdAt: "2026-04-01T00:00:00Z" });
    await putRecord("com.edgebox.matter.post", BOB, "p1", { content: "bob", createdAt: "2026-04-10T00:00:00Z" });
    await putRecord("com.edgebox.matter.post", CAROL, "p2", { content: "carol", createdAt: "2026-04-11T00:00:00Z" });

    const feed = await buildAtprotoFeed(ALICE);
    assert.equal(feed.posts.length, 1);
    assert.equal(feed.posts[0].content, "carol");
  });
});
