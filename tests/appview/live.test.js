import test from "node:test";
import assert from "node:assert/strict";
import { withFetchStub } from "../helpers/fetch_stub.js";
import {
  liveMatterForDid,
  liveBlueskyPostsForDid,
  liveFollowsForDid,
  liveFeedForViewer,
  liveProfilePostsForDid,
} from "../../server/appview/live.js";

const DID = "did:plc:abc";
const BOB = "did:plc:bob";
const PDS = "https://pds.example";

function stubListRecords(records, cursor = null) {
  return { status: 200, body: { records, cursor } };
}

test("liveMatterForDid fetches com.linkbox.matter.* and tags with type", async () => {
  await withFetchStub(
    {
      "fn:list": (url) => {
        if (!url.includes("listRecords")) return null;
        if (url.includes("com.linkbox.matter.post")) {
          return stubListRecords([
            { uri: `at://${DID}/com.linkbox.matter.post/r1`, cid: "c1",
              value: { content: "hello", createdAt: "2026-04-10T00:00:00Z" } },
          ]);
        }
        return stubListRecords([]);
      },
    },
    async () => {
      const items = await liveMatterForDid(PDS, DID);
      assert.equal(items.length, 1);
      assert.equal(items[0].matterType, "post");
      assert.equal(items[0].record.content, "hello");
    },
  );
});

test("liveBlueskyPostsForDid normalizes app.bsky.feed.post into matter-ish shape", async () => {
  await withFetchStub(
    {
      "fn:list": (url) => {
        if (!url.includes("listRecords")) return null;
        if (url.includes("app.bsky.feed.post")) {
          return stubListRecords([
            { uri: `at://${DID}/app.bsky.feed.post/r1`, cid: "c1",
              value: { text: "hello bluesky", createdAt: "2026-04-10T00:00:00Z" } },
          ]);
        }
        return stubListRecords([]);
      },
    },
    async () => {
      const items = await liveBlueskyPostsForDid(PDS, DID);
      assert.equal(items.length, 1);
      assert.equal(items[0].matterType, "bsky-post");
      assert.equal(items[0].record.content, "hello bluesky");
    },
  );
});

test("liveFollowsForDid returns subject DIDs from both follow collections", async () => {
  await withFetchStub(
    {
      "fn:list": (url) => {
        if (!url.includes("listRecords")) return null;
        if (url.includes("app.bsky.graph.follow")) {
          return stubListRecords([
            { value: { subject: BOB, createdAt: "2026-04-01T00:00:00Z" } },
          ]);
        }
        if (url.includes("com.linkbox.graph.follow")) {
          return stubListRecords([
            { value: { subject: "did:plc:carol", createdAt: "2026-04-02T00:00:00Z" } },
          ]);
        }
        return stubListRecords([]);
      },
    },
    async () => {
      const subjects = await liveFollowsForDid(PDS, DID);
      assert.deepEqual([...subjects].sort(), [BOB, "did:plc:carol"].sort());
    },
  );
});

test("liveProfilePostsForDid merges matter + bsky posts sorted descending", async () => {
  await withFetchStub(
    {
      "fn:list": (url) => {
        if (!url.includes("listRecords")) return null;
        if (url.includes("com.linkbox.matter.post")) {
          return stubListRecords([
            { value: { content: "newer linkbox", createdAt: "2026-04-20T00:00:00Z" } },
          ]);
        }
        if (url.includes("app.bsky.feed.post")) {
          return stubListRecords([
            { value: { text: "older bluesky", createdAt: "2026-04-05T00:00:00Z" } },
          ]);
        }
        return stubListRecords([]);
      },
    },
    async () => {
      const posts = await liveProfilePostsForDid(PDS, DID);
      assert.equal(posts.length, 2);
      assert.ok(posts[0].createdAt > posts[1].createdAt);
    },
  );
});

test("liveFeedForViewer fans out across follows and merges their posts", async () => {
  await withFetchStub(
    {
      "fn:list": (url) => {
        if (!url.includes("listRecords")) return null;
        if (url.includes(`repo=${encodeURIComponent(DID)}`) && url.includes("graph.follow")) {
          if (url.includes("app.bsky.graph.follow")) {
            return stubListRecords([{ value: { subject: BOB, createdAt: "2026-04-01T00:00:00Z" } }]);
          }
          return stubListRecords([]);
        }
        if (url.includes(`repo=${encodeURIComponent(BOB)}`)) {
          if (url.includes("app.bsky.feed.post")) {
            return stubListRecords([
              { value: { text: "bob's bluesky post", createdAt: "2026-04-15T00:00:00Z" } },
            ]);
          }
          return stubListRecords([]);
        }
        return stubListRecords([]);
      },
    },
    async () => {
      const feed = await liveFeedForViewer({
        viewerDid: DID, viewerPdsUrl: PDS,
        pdsResolver: async () => PDS,
      });
      assert.equal(feed.posts.length, 1);
      assert.equal(feed.posts[0].authorDid, BOB);
      assert.match(feed.posts[0].content, /bluesky/);
    },
  );
});

test("liveFeedForViewer returns empty feed when viewer follows nobody", async () => {
  await withFetchStub(
    {
      "fn:list": () => stubListRecords([]),
    },
    async () => {
      const feed = await liveFeedForViewer({ viewerDid: DID, viewerPdsUrl: PDS });
      assert.deepEqual(feed.posts, []);
      assert.deepEqual(feed.follows, []);
    },
  );
});
