import test, { beforeEach } from "node:test";
import assert from "node:assert/strict";
import { withFetchStub } from "../helpers/fetch_stub.js";
import { hydratePostViews, listReposts, getProfileDetails, _clearBskyCache } from "../../server/atproto/bsky.js";

// The bsky module has a TTL cache shared across all callers (by design —
// it's what makes SPA nav fast). Tests must be independent of each other,
// so clear it between every test.
beforeEach(() => _clearBskyCache());

const ALICE_POST_URI = "at://did:plc:alice/app.bsky.feed.post/abc";
const BOB_POST_URI = "at://did:plc:bob/app.bsky.feed.post/xyz";

test("hydratePostViews returns a Map<uri, postView>", async () => {
  await withFetchStub(
    {
      "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts": {
        status: 200,
        body: {
          posts: [
            {
              uri: ALICE_POST_URI, cid: "c1",
              author: { did: "did:plc:alice", handle: "alice.test", displayName: "Alice" },
              record: { text: "hi", createdAt: "2026-04-10T00:00:00Z" },
              likeCount: 5, repostCount: 2, replyCount: 1,
            },
          ],
        },
      },
    },
    async () => {
      const map = await hydratePostViews([ALICE_POST_URI]);
      assert.equal(map.size, 1);
      const v = map.get(ALICE_POST_URI);
      assert.equal(v.likeCount, 5);
      assert.equal(v.author.handle, "alice.test");
    },
  );
});

test("hydratePostViews batches in chunks of 25 and unions the results", async () => {
  const uris = Array.from({ length: 60 }, (_, i) => `at://did:plc:x/app.bsky.feed.post/${i}`);
  let calls = 0;
  await withFetchStub(
    {
      "fn:getPosts": (url) => {
        if (!url.includes("app.bsky.feed.getPosts")) return null;
        calls++;
        const u = new URL(url);
        const batch = u.searchParams.getAll("uris");
        return {
          status: 200,
          body: { posts: batch.map((uri) => ({ uri, cid: "c", author: { did: "x", handle: "h" }, record: {}, likeCount: 0, repostCount: 0, replyCount: 0 })) },
        };
      },
    },
    async () => {
      const map = await hydratePostViews(uris);
      assert.equal(map.size, 60);
      assert.equal(calls, 3, "60 URIs should be 3 batches of 25/25/10");
    },
  );
});

test("hydratePostViews tolerates partial failures", async () => {
  await withFetchStub(
    {
      "https://public.api.bsky.app/xrpc/app.bsky.feed.getPosts": { status: 500, body: "nope" },
    },
    async () => {
      const map = await hydratePostViews([ALICE_POST_URI]);
      assert.equal(map.size, 0);
    },
  );
});

test("hydratePostViews returns empty Map when given no URIs", async () => {
  const map = await hydratePostViews([]);
  assert.equal(map.size, 0);
});

test("listReposts fetches app.bsky.feed.repost records with subject refs", async () => {
  const DID = "did:plc:alice";
  const PDS = "https://pds.example";
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.listRecords": {
        status: 200,
        body: {
          records: [
            {
              uri: `at://${DID}/app.bsky.feed.repost/r1`,
              cid: "c1",
              value: {
                subject: { uri: BOB_POST_URI, cid: "bobcid" },
                createdAt: "2026-04-15T00:00:00Z",
              },
            },
          ],
        },
      },
    },
    async () => {
      const items = await listReposts(PDS, DID);
      assert.equal(items.length, 1);
      assert.equal(items[0].subjectUri, BOB_POST_URI);
      assert.equal(items[0].createdAt, "2026-04-15T00:00:00Z");
      assert.equal(items[0].reposterDid, DID);
    },
  );
});

test("getProfileDetails returns hydrated profile with counts + pinned post", async () => {
  await withFetchStub(
    {
      "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile": {
        status: 200,
        body: {
          did: "did:plc:alice",
          handle: "alice.test",
          displayName: "Alice",
          description: "bio text",
          avatar: "https://cdn/avatar.jpg",
          banner: "https://cdn/banner.jpg",
          followersCount: 120,
          followsCount: 45,
          postsCount: 300,
          createdAt: "2025-01-10T00:00:00Z",
          pinnedPost: { uri: "at://did:plc:alice/app.bsky.feed.post/abc", cid: "c1" },
        },
      },
    },
    async () => {
      const p = await getProfileDetails("alice.test");
      assert.equal(p.did, "did:plc:alice");
      assert.equal(p.handle, "alice.test");
      assert.equal(p.followersCount, 120);
      assert.equal(p.postsCount, 300);
      assert.equal(p.joinedAt, "2025-01-10T00:00:00Z");
      assert.equal(p.pinnedPost.uri, "at://did:plc:alice/app.bsky.feed.post/abc");
    },
  );
});

test("getProfileDetails returns null on 404", async () => {
  await withFetchStub(
    { "https://public.api.bsky.app/xrpc/app.bsky.actor.getProfile": { status: 404 } },
    async () => {
      const p = await getProfileDetails("nobody.invalid");
      assert.equal(p, null);
    },
  );
});

test("listReposts returns [] on PDS error", async () => {
  await withFetchStub(
    { "https://pds.example/xrpc/com.atproto.repo.listRecords": { status: 500 } },
    async () => {
      const items = await listReposts("https://pds.example", "did:plc:x");
      assert.deepEqual(items, []);
    },
  );
});
