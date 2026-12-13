import test from "node:test";
import assert from "node:assert/strict";
import { generateBoxSource, validateLayout } from "../scripts/generate_box.js";

// --- Container ---

test("generateBoxSource: grid layout emits .lb-layout container", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /class=\\"lb-layout\\"/);
  assert.match(src, /position:relative/);
});

test("generateBoxSource: container exposes CSS vars (--cols, --row-h, --gap, --col-w)", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /--cols:12/);
  assert.match(src, /--row-h:80px/);
  assert.match(src, /--gap:1rem/);
  assert.match(src, /--col-w:calc\(\(100% - \(var\(--cols\) - 1\) \* var\(--gap\)\) \/ var\(--cols\)\)/);
});

test("generateBoxSource: container height derives from max(row + rowSpan - 1)", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [
      { type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" },
      { type: "posts", col: 1, colSpan: 12, row: 2, rowSpan: 4 }, // extent = 5
      { type: "text", col: 1, colSpan: 6, row: 6, rowSpan: 1, content: "b" }, // extent = 6
    ],
  });
  assert.match(src, /height:calc\(6 \* var\(--row-h\) \+ \(6 - 1\) \* var\(--gap\)\)/);
});

test("generateBoxSource: spec without grid emits no container at all", () => {
  const src = generateBoxSource({
    boxType: "personal",
    layout: [{ type: "text", content: "hi" }],
  });
  assert.doesNotMatch(src, /lb-layout/);
  assert.doesNotMatch(src, /--col-w/);
});

// --- Cells ---

test("generateBoxSource: cells use position:absolute with calc positioning", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "text", col: 3, colSpan: 6, row: 2, rowSpan: 2, content: "a" }],
  });
  assert.match(src, /position:absolute/);
  assert.match(src, /data-lb-cell/);
  assert.match(src, /left:calc\(\(3 - 1\) \* \(var\(--col-w\) \+ var\(--gap\)\)\)/);
  assert.match(src, /top:calc\(\(2 - 1\) \* \(var\(--row-h\) \+ var\(--gap\)\)\)/);
  assert.match(src, /width:calc\(6 \* var\(--col-w\) \+ \(6 - 1\) \* var\(--gap\)\)/);
  assert.match(src, /height:calc\(2 \* var\(--row-h\) \+ \(2 - 1\) \* var\(--gap\)\)/);
});

test("generateBoxSource: every cell carries overflow:auto", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [
      { type: "text", col: 1, colSpan: 6, row: 1, rowSpan: 1, content: "a" },
      { type: "actor", col: 7, colSpan: 6, row: 1, rowSpan: 1, actorId: "tictactoe" },
      { type: "posts", col: 1, colSpan: 12, row: 2, rowSpan: 4 },
    ],
  });
  const overflowCount = (src.match(/overflow:auto/g) || []).length;
  assert.ok(overflowCount >= 3, `expected 3 cells with overflow:auto, got ${overflowCount}`);
});

test("generateBoxSource: no remnants of the old grid model", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.doesNotMatch(src, /grid-template-columns/);
  assert.doesNotMatch(src, /grid-auto-rows/);
  assert.doesNotMatch(src, /grid-column:/);
  assert.doesNotMatch(src, /grid-row:/);
  assert.doesNotMatch(src, /min-height:0;overflow:hidden;/);
});

// --- Mobile ---

test("generateBoxSource: mobile media query stacks cells vertically", () => {
  const src = generateBoxSource({
    boxType: "personal",
    theme: { preset: "light" },
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /@media\(max-width:640px\)/);
  assert.match(src, /\.lb-layout>\[data-lb-cell\]\{position:static!important/);
  assert.doesNotMatch(src, /\[style\*=grid\]/); // old selector should be gone
});

// --- Configuration ---

test("generateBoxSource: custom rowHeight flows into --row-h", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, rowHeight: "120px" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /--row-h:120px/);
  assert.doesNotMatch(src, /--row-h:80px/);
});

test("generateBoxSource: rowHeight='auto' falls back to 80px (absolute layout needs a concrete value)", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, rowHeight: "auto" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /--row-h:80px/);
});

test("generateBoxSource: custom gap flows into --gap", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "0.5rem" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /--gap:0\.5rem/);
});

// --- Posts View ---

test("generateBoxSource: posts with no maxHeight has no internal scroll wrapper", () => {
  // The CELL handles overflow now; posts only needs internal scroll when the
  // author wants a TIGHTER limit than the cell provides.
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "posts", col: 1, colSpan: 12, row: 1, rowSpan: 3 }],
  });
  assert.doesNotMatch(src, /--lb-posts-max/);
  assert.doesNotMatch(src, /lb-posts-scroll/);
});

test("generateBoxSource: posts with explicit maxHeight emits scroll wrapper", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "posts", col: 1, colSpan: 12, row: 1, rowSpan: 3, maxHeight: "200px" }],
  });
  assert.match(src, /--lb-posts-max:200px/);
  assert.match(src, /lb-posts-scroll/);
});

test("generateBoxSource: posts with maxHeight='auto' does not wrap in scroll", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "posts", col: 1, colSpan: 12, row: 1, rowSpan: 4, maxHeight: "auto" }],
  });
  assert.doesNotMatch(src, /lb-posts-scroll/);
});

// --- Defaults / breathing room ---

test("generateBoxSource: always emits box-sizing:border-box reset", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /box-sizing:border-box/);
});

test("generateBoxSource: always emits body margin reset + padding for breathing room", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /body\{margin:0;padding:0\.75rem 1rem 2rem 1rem/);
});

test("generateBoxSource: base defaults apply even without a theme", () => {
  const src = generateBoxSource({
    boxType: "personal",
    // no theme — should still get the base style block
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /box-sizing:border-box/);
  assert.match(src, /padding:0\.75rem 1rem 2rem 1rem/);
});

test("generateBoxSource: narrow-viewport override tightens body padding", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.match(src, /@media\(max-width:640px\)\{body\{padding:0\.5rem 0\.5rem 1\.5rem 0\.5rem/);
});

// --- Validation ---

test("generateBoxSource: validateLayout accepts spec with rowHeight", () => {
  const v = validateLayout({
    boxType: "personal",
    grid: { columns: 12, rowHeight: "100px" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "a" }],
  });
  assert.equal(v.valid, true, v.error);
});

// --- Identity view ---

test("generateBoxSource: identity fragment emits .lb-identity section", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "identity", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /<section class=\\"lb-identity\\">/);
  assert.match(src, /<div class=\\"lb-identity-banner\\">/);
  assert.match(src, /<div class=\\"lb-identity-body\\">/);
});

test("generateBoxSource: identity renders counts through format_count", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "identity", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /format_count\(input\.profile\.followers_count\)/);
  assert.match(src, /format_count\(input\.profile\.follows_count\)/);
  assert.match(src, /format_count\(input\.profile\.posts_count\)/);
});

test("generateBoxSource: identity renders join month from ISO date", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "identity", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  // Month lookup table + "Joined {} {}" template present.
  assert.match(src, /"01" => "Jan"/);
  assert.match(src, /"12" => "Dec"/);
  assert.match(src, /Joined \{\} \{\}/);
});

test("generateBoxSource: identity guards banner/avatar/pinned behind Option checks", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "identity", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  // Banner, avatar, pinned_post each only render when their field is present.
  assert.match(src, /if let Some\(ref banner\) = input\.profile\.banner_url/);
  assert.match(src, /if let Some\(ref avatar\) = input\.profile\.avatar_url/);
  assert.match(src, /if let Some\(ref pinned\) = input\.profile\.pinned_post/);
});

test("generateBoxSource: identity imports format_count from rich", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "identity", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /format_count/);
  assert.match(src, /use rich::\{[^}]*format_count[^}]*\}/);
});

test("generateBoxSource: validateLayout accepts identity type", () => {
  const v = validateLayout({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "identity", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.equal(v.valid, true, v.error);
});

// --- Feed view ---

test("generateBoxSource: feed fragment emits four radio inputs + four panels", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /id=\\"lb-feed-0-posts\\"/);
  assert.match(src, /id=\\"lb-feed-0-replies\\"/);
  assert.match(src, /id=\\"lb-feed-0-media\\"/);
  assert.match(src, /id=\\"lb-feed-0-likes\\"/);
  assert.match(src, /class=\\"lb-feed-panel lb-feed-panel-posts\\"/);
  assert.match(src, /class=\\"lb-feed-panel lb-feed-panel-replies\\"/);
  assert.match(src, /class=\\"lb-feed-panel lb-feed-panel-media\\"/);
  assert.match(src, /class=\\"lb-feed-panel lb-feed-panel-likes\\"/);
});

test("generateBoxSource: feed defaults to posts tab when defaultTab absent", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /id=\\"lb-feed-0-posts\\" checked/);
  assert.doesNotMatch(src, /id=\\"lb-feed-0-replies\\" checked/);
});

test("generateBoxSource: feed defaultTab=replies marks replies radio checked", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5, defaultTab: "replies" }],
  });
  assert.match(src, /id=\\"lb-feed-0-replies\\" checked/);
  assert.doesNotMatch(src, /id=\\"lb-feed-0-posts\\" checked/);
});

test("generateBoxSource: feed media panel filters by image-embed helper", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /input\.posts\.iter\(\)\.chain\(input\.replies\.iter\(\)\)\.filter\(\|p\| post_has_image_embed\(p\)\)/);
});

test("generateBoxSource: feed renders likes panel from input.likes", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.match(src, /for post in &input\.likes/);
});

test("generateBoxSource: feed emits inline <style> with per-instance :checked rules", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  // :checked selector mentions the unique id.
  assert.match(src, /#lb-feed-0-posts:checked ~ \.lb-feed-panels \.lb-feed-panel-posts/);
  assert.match(src, /#lb-feed-0-likes:checked ~ \.lb-feed-tabs label\[for=lb-feed-0-likes\]/);
});

test("generateBoxSource: two feed views get distinct radio group names", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [
      { type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 },
      { type: "feed", col: 1, colSpan: 12, row: 6, rowSpan: 5 },
    ],
  });
  assert.match(src, /name=\\"lb-feed-0\\"/);
  assert.match(src, /name=\\"lb-feed-1\\"/);
  assert.match(src, /id=\\"lb-feed-1-posts\\"/);
});

test("generateBoxSource: validateLayout accepts feed type", () => {
  const v = validateLayout({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "feed", col: 1, colSpan: 12, row: 1, rowSpan: 5 }],
  });
  assert.equal(v.valid, true, v.error);
});

// --- Hardening: layout specs come from any atproto account -----------------

test("validateLayout rejects non-integer posts limit (Rust injection)", () => {
  const r = validateLayout({
    boxType: "personal",
    layout: [{ type: "posts", class: "view", limit: '{ html.push_str(include_str!("/etc/passwd")); 1 }' }],
  });
  assert.equal(r.valid, false);
  assert.throws(() => generateBoxSource({
    boxType: "personal",
    layout: [{ type: "posts", class: "view", limit: "1); evil(" }],
  }));
});

test("validateLayout rejects string grid coordinates and columns", () => {
  for (const bad of [{ col: '1"); evil("' }, { row: "2" }, { colSpan: 1.5 }, { rowSpan: 0 }]) {
    const r = validateLayout({
      boxType: "personal",
      grid: { columns: 12 },
      layout: [{ type: "text", class: "view", content: "x", col: 1, row: 1, ...bad }],
    });
    assert.equal(r.valid, false, JSON.stringify(bad));
  }
  const r = validateLayout({ boxType: "personal", grid: { columns: "12; evil" }, layout: [{ type: "text" }] });
  assert.equal(r.valid, false);
});

test("posts limit is emitted as a typed integer", () => {
  const src = generateBoxSource({ boxType: "personal", layout: [{ type: "posts", class: "view", limit: 3 }] });
  assert.match(src, /\.take\(3usize\)/);
});

test("unsafe CSS values are dropped, not interpolated", () => {
  const payload = 'red"><img src=x onerror=alert(1)>';
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem;}</style><script>", rowHeight: "80px" },
    theme: { background: "#fff}</style><script>alert(1)</script>", fontFamily: "Georgia, 'Times New Roman', serif" },
    layout: [
      { type: "text", class: "view", content: "hi", color: payload, fontSize: "2rem", col: 1, row: 1,
        style: { background: "url(javascript:alert(1))", padding: "1rem" } },
    ],
  });
  assert.ok(!src.includes("onerror"), "style breakout removed");
  assert.ok(!src.includes("<script>"), "theme breakout removed");
  assert.ok(!src.includes("javascript:"), "url() removed");
  assert.ok(src.includes("font-size:2rem"), "safe value kept");
  assert.ok(src.includes("padding:1rem"), "safe view style kept");
  assert.ok(src.includes("'Times New Roman'"), "font lists keep single quotes");
});

test("asset paths with traversal or quotes are dropped", () => {
  const src = generateBoxSource({
    boxType: "personal",
    layout: [
      { type: "image", class: "view", src: '../../etc/passwd' },
      { type: "music", class: "micro-actor", src: 'a.mp3" onmouseover="alert(1)', artUrl: "art/cover.jpg" },
      { type: "link", class: "view", url: "https://a.example", label: "a", imageUrl: 'https://x.example/"onerror="x' },
    ],
  });
  assert.ok(!src.includes("etc/passwd"));
  assert.ok(!src.includes("onmouseover"));
  assert.ok(!src.includes("onerror"));
  assert.ok(src.includes("/art/cover.jpg"), "safe bundled path kept");
});

test("actor config JSON is HTML-escaped for its single-quoted attribute", () => {
  const src = generateBoxSource({
    boxType: "personal",
    layout: [{ type: "actor", class: "actor", actorId: "chat", actorConfig: { title: "it's <b>" } }],
  });
  assert.ok(src.includes("it&#x27;s &lt;b&gt;"));
  assert.ok(!src.includes("it's"));
  assert.equal(validateLayout({ boxType: "personal", layout: [{ type: "actor", class: "actor", actorId: 'x" onclick="y' }] }).valid, false);
});

test("escaped strings cannot end the Rust literal", () => {
  const src = generateBoxSource({
    boxType: "personal",
    layout: [{ type: "text", class: "view", content: 'a"); std::process::exit(1); (" \u0007\\' }],
  });
  assert.ok(src.includes('a\\"); std::process::exit(1); (\\"\\u{2028}\\u{7}\\\\'));
});
