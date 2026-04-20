import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeBlueskyPost,
  normalizeLinkboxPost,
} from "../../server/appview/normalize.js";

const CREATED = "2026-04-10T00:00:00Z";

test("normalizeBlueskyPost: plain text becomes content", () => {
  const p = normalizeBlueskyPost({
    $type: "app.bsky.feed.post",
    text: "hello world",
    createdAt: CREATED,
  });
  assert.equal(p.content, "hello world");
  assert.equal(p.createdAt, CREATED);
  assert.deepEqual(p.facets, []);
  assert.deepEqual(p.embeds, []);
});

test("normalizeBlueskyPost: link facet is flattened", () => {
  const p = normalizeBlueskyPost({
    text: "check out example",
    createdAt: CREATED,
    facets: [{
      index: { byteStart: 10, byteEnd: 17 },
      features: [{ $type: "app.bsky.richtext.facet#link", uri: "https://example.com" }],
    }],
  });
  assert.equal(p.facets.length, 1);
  assert.equal(p.facets[0].type, "link");
  assert.equal(p.facets[0].byteStart, 10);
  assert.equal(p.facets[0].byteEnd, 17);
  assert.equal(p.facets[0].uri, "https://example.com");
});

test("normalizeBlueskyPost: mention facet carries did", () => {
  const p = normalizeBlueskyPost({
    text: "hi @alice.test",
    createdAt: CREATED,
    facets: [{
      index: { byteStart: 3, byteEnd: 14 },
      features: [{ $type: "app.bsky.richtext.facet#mention", did: "did:plc:alice" }],
    }],
  });
  assert.equal(p.facets[0].type, "mention");
  assert.equal(p.facets[0].did, "did:plc:alice");
});

test("normalizeBlueskyPost: tag facet carries tag", () => {
  const p = normalizeBlueskyPost({
    text: "about #linkbox today",
    createdAt: CREATED,
    facets: [{
      index: { byteStart: 6, byteEnd: 14 },
      features: [{ $type: "app.bsky.richtext.facet#tag", tag: "linkbox" }],
    }],
  });
  assert.equal(p.facets[0].type, "tag");
  assert.equal(p.facets[0].tag, "linkbox");
});

test("normalizeBlueskyPost: image embed is unpacked", () => {
  const p = normalizeBlueskyPost({
    text: "look at this",
    createdAt: CREATED,
    embed: {
      $type: "app.bsky.embed.images",
      images: [
        { alt: "a cat",  image: { ref: { $link: "bafy1" }, mimeType: "image/jpeg" }},
        { alt: "a dog",  image: { ref: { $link: "bafy2" }, mimeType: "image/png" }},
      ],
    },
  }, { pdsUrl: "https://pds.example", authorDid: "did:plc:me" });
  assert.equal(p.embeds.length, 2);
  assert.equal(p.embeds[0].type, "image");
  assert.equal(p.embeds[0].alt, "a cat");
  assert.ok(p.embeds[0].url.includes("bafy1"));
  assert.ok(p.embeds[0].url.includes("did:plc:me") || p.embeds[0].url.includes("pds.example"));
});

test("normalizeBlueskyPost: external embed (link card) flattens", () => {
  const p = normalizeBlueskyPost({
    text: "read this",
    createdAt: CREATED,
    embed: {
      $type: "app.bsky.embed.external",
      external: {
        uri: "https://example.com/article",
        title: "Important Article",
        description: "Something worth reading",
      },
    },
  });
  assert.equal(p.embeds.length, 1);
  assert.equal(p.embeds[0].type, "external");
  assert.equal(p.embeds[0].url, "https://example.com/article");
  assert.equal(p.embeds[0].title, "Important Article");
});

test("normalizeBlueskyPost: accepts optional author info", () => {
  const p = normalizeBlueskyPost(
    { text: "hi", createdAt: CREATED },
    { author: { did: "did:plc:bob", handle: "bob.test", displayName: "Bob" } },
  );
  assert.equal(p.author.handle, "bob.test");
  assert.equal(p.author.displayName, "Bob");
});

test("normalizeBlueskyPost: ignores unknown facet feature types", () => {
  const p = normalizeBlueskyPost({
    text: "hi",
    createdAt: CREATED,
    facets: [{
      index: { byteStart: 0, byteEnd: 2 },
      features: [{ $type: "app.bsky.richtext.facet#unknown" }],
    }],
  });
  assert.deepEqual(p.facets, []);
});

test("normalizeBlueskyPost: hydration supplies counts + viewer state + uri", () => {
  const p = normalizeBlueskyPost(
    { text: "hi", createdAt: CREATED },
    {
      uri: "at://did:plc:me/app.bsky.feed.post/abc",
      cid: "c1",
      hydration: {
        likeCount: 42,
        repostCount: 3,
        replyCount: 7,
        viewer: { like: "at://did:plc:you/app.bsky.feed.like/rkey1" },
        author: { did: "did:plc:me", handle: "alice.test", displayName: "Alice", avatar: "https://x/a.jpg" },
      },
    },
  );
  assert.equal(p.likeCount, 42);
  assert.equal(p.repostCount, 3);
  assert.equal(p.replyCount, 7);
  assert.equal(p.viewerLikeUri, "at://did:plc:you/app.bsky.feed.like/rkey1");
  assert.equal(p.uri, "at://did:plc:me/app.bsky.feed.post/abc");
  assert.equal(p.author.handle, "alice.test");
  assert.equal(p.author.avatarUrl, "https://x/a.jpg");
});

test("normalizeBlueskyPost: hydration inlines quoted record embed", () => {
  const p = normalizeBlueskyPost(
    {
      text: "look at this",
      createdAt: CREATED,
      embed: { $type: "app.bsky.embed.record", record: { uri: "at://x", cid: "c" } },
    },
    {
      hydration: {
        embed: {
          $type: "app.bsky.embed.record#view",
          record: {
            uri: "at://did:plc:bob/app.bsky.feed.post/xyz",
            cid: "c2",
            author: { did: "did:plc:bob", handle: "bob.test", displayName: "Bob" },
            value: { text: "the quoted thing" },
          },
        },
      },
    },
  );
  const quote = p.embeds.find((e) => e.type === "quote");
  assert.ok(quote);
  assert.equal(quote.quotedText, "the quoted thing");
  assert.equal(quote.quotedAuthor.handle, "bob.test");
});

test("normalizeBlueskyPost: no hydration keeps counts at zero and no uri", () => {
  const p = normalizeBlueskyPost({ text: "hi", createdAt: CREATED });
  assert.equal(p.likeCount, 0);
  assert.equal(p.repostCount, 0);
  assert.equal(p.viewerLikeUri, null);
  assert.equal(p.uri, null);
});

test("normalizeLinkboxPost: passes through structured fields", () => {
  const p = normalizeLinkboxPost({
    $type: "com.linkbox.matter.post",
    title: "My Post",
    content: "The body",
    createdAt: CREATED,
    tags: ["foo", "bar"],
  });
  assert.equal(p.title, "My Post");
  assert.equal(p.content, "The body");
  assert.deepEqual(p.facets, []);
  assert.deepEqual(p.embeds, []);
});
