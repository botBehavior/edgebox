// The layout interpreter Box (boxes/layoutbox → data/boxes/layout.wasm)
// draws every custom page from input.layout. These tests run the shipped
// binary. scripts/diff_layoutbox.mjs separately checks that it draws exactly
// what the old per-user generated Boxes drew.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { sanitizeSpec, validateLayout } from "../server/layout_spec.js";
import { runBox } from "../runner/box_runtime.js";

const WASM = await readFile(new URL("../data/boxes/layout.wasm", import.meta.url));
const SAMPLE = JSON.parse(await readFile(new URL("../inputs/sample_input.json", import.meta.url), "utf-8"));
const INPUT = {
  ...SAMPLE,
  profile: { ...SAMPLE.profile, bannerUrl: "https://cdn.example/b.jpg", followersCount: 1234, followsCount: 5, postsCount: 2, joinedAt: "2023-03-14T00:00:00Z" },
  replies: [{ title: "r", content: "a reply", createdAt: "2024-01-01" }],
  likes: [{ title: "l", content: "liked post", createdAt: "2024-01-02" }],
};

// Draws a spec the way the server does: validate, sanitize, pass as input.layout.
async function draw(spec, input = INPUT) {
  const v = validateLayout(spec);
  assert.equal(v.valid, true, v.error);
  return drawRaw(sanitizeSpec(spec), input);
}

// Passes a layout straight to the Box, skipping the server's checks.
async function drawRaw(layout, input = INPUT) {
  const out = JSON.parse(await runBox(WASM, JSON.stringify({ ...input, layout })));
  assert.equal(typeof out.html, "string", out.error);
  return out.html;
}

const cell = (o) => ({ class: "view", col: 1, colSpan: 12, row: 1, rowSpan: 1, ...o });

test("the Box has no imports and fits the size limit", async () => {
  const m = await WebAssembly.compile(WASM);
  assert.equal(WebAssembly.Module.imports(m).length, 0);
  assert.ok(WASM.length < 1048576);
});

test("grid layout draws a positioned container with the CSS variables", async () => {
  const html = await draw({ boxType: "personal", grid: { columns: 12, gap: "0.5rem", rowHeight: "120px" },
    layout: [cell({ type: "text", content: "A", col: 3, colSpan: 6, row: 2, rowSpan: 2 })] });
  assert.match(html, /class="lb-layout"/);
  assert.match(html, /--cols:12/);
  assert.match(html, /--row-h:120px/);
  assert.match(html, /--gap:0\.5rem/);
  assert.match(html, /left:calc\(\(3 - 1\) \* \(var\(--col-w\) \+ var\(--gap\)\)\)/);
  assert.match(html, /width:calc\(6 \* var\(--col-w\) \+ \(6 - 1\) \* var\(--gap\)\)/);
  assert.match(html, /height:calc\(3 \* var\(--row-h\) \+ \(3 - 1\) \* var\(--gap\)\)/);
  assert.match(html, /@media\(max-width:640px\)/);
});

test("a spec without a grid draws no container", async () => {
  const html = await draw({ boxType: "personal", layout: [{ type: "text", content: "plain" }] });
  assert.doesNotMatch(html, /lb-layout"/);
  assert.match(html, /plain/);
});

test("posts limit and scroll height apply", async () => {
  const one = await draw({ boxType: "personal", layout: [{ type: "posts", class: "view", limit: 1 }] });
  const all = await draw({ boxType: "personal", layout: [{ type: "posts", class: "view" }] });
  const count = (h) => (h.match(/<article/g) || []).length;
  assert.equal(count(one), 1);
  assert.equal(count(all), SAMPLE.posts.length);
  const scroll = await draw({ boxType: "personal", layout: [{ type: "posts", class: "view", maxHeight: "200px" }] });
  assert.match(scroll, /--lb-posts-max:200px/);
  assert.match(scroll, /lb-posts-scroll/);
});

test("hidden nodes are not drawn", async () => {
  const html = await draw({ boxType: "personal", layout: [
    { type: "text", content: "SHOWN" }, { type: "text", content: "HIDDEN", visible: false }] });
  assert.match(html, /SHOWN/);
  assert.doesNotMatch(html, /HIDDEN/);
});

test("identity draws counts and join month", async () => {
  const html = await draw({ boxType: "personal", layout: [{ type: "identity", class: "view" }] });
  assert.match(html, /<section class="lb-identity">/);
  assert.match(html, /1\.2K/);
  assert.match(html, /Joined Mar 2023/);
});

test("feed draws tabs, honours defaultTab and keeps two feeds apart", async () => {
  const html = await draw({ boxType: "personal", layout: [
    { type: "feed", class: "view", defaultTab: "replies" }, { type: "feed", class: "view" }] });
  for (const tab of ["posts", "replies", "media", "likes"]) assert.match(html, new RegExp(`id="lb-feed-0-${tab}"`));
  assert.match(html, /id="lb-feed-0-replies" checked/);
  assert.match(html, /id="lb-feed-1-posts" checked/);
  assert.match(html, /name="lb-feed-1"/);
  assert.match(html, /liked post/);
});

test("themes and presets set the page colours", async () => {
  const html = await draw({ boxType: "personal", theme: { preset: "neon", backgroundImage: "assets/bg.jpg" }, layout: [{ type: "text", content: "x" }] });
  assert.match(html, /#0a0a0a/);
  assert.match(html, /#00ff88/);
  assert.match(html, /bg\.jpg/);
});

test("hostile values that skip the server's checks are still dropped", async () => {
  const html = await drawRaw({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem;}</style><script>", rowHeight: "80px" },
    theme: { background: "#fff}</style><script>alert(1)</script>", fontFamily: "Georgia, 'Times New Roman', serif" },
    layout: [
      { type: "text", class: "view", content: "<b>hi</b>", color: 'red"><img src=x onerror=alert(1)>', fontSize: "2rem", col: 1, row: 1,
        style: { background: "url(javascript:alert(1))", padding: "1rem" } },
      { type: "image", class: "view", src: "../../etc/passwd" },
      { type: "music", class: "micro-actor", src: 'a.mp3" onmouseover="alert(1)' },
      { type: "link", class: "view", url: "javascript:alert(1)", label: "a" },
      { type: "actor", class: "actor", actorId: 'x" onclick="y', actorConfig: { title: "it's <b>" } },
    ],
  });
  for (const bad of ["onerror", "<script>", "javascript:", "etc/passwd", "onmouseover", "onclick", "<b>hi"]) {
    assert.ok(!html.includes(bad), `must not contain ${bad}`);
  }
  assert.ok(html.includes("font-size:2rem"), "safe value kept");
  assert.ok(html.includes("padding:1rem"), "safe view style kept");
  assert.ok(html.includes("&lt;b&gt;hi"), "text is escaped");
});

test("a malformed layout is reported on the page, not drawn", async () => {
  for (const layout of [
    { boxType: "personal", layout: [] },
    { boxType: "personal", layout: "nope" },
    { boxType: "personal", grid: { columns: 999 }, layout: [{ type: "text" }] },
    { boxType: "personal", layout: [{ type: "posts", limit: "3; evil" }] },
  ]) {
    const html = await drawRaw(layout);
    assert.match(html, /lb-layout-error/, JSON.stringify(layout));
  }
});
