// Differential check: the layout interpreter Box (data/boxes/layout.wasm)
// must draw exactly what the old per-user generated Boxes drew.
//
// For each layout spec (the default layout, a few fixed ones and N random
// ones, including hostile values) this builds the reference Box from
// scripts/generate_box.js with cargo and wasm-opt, runs both Boxes on three
// profiles (rich, empty, hostile) and compares the output byte for byte.
//
// Usage: node scripts/diff_layoutbox.mjs [count=30] [seed=1]
// Needs cargo with the wasm32-unknown-unknown target and wasm-opt. This is a
// development and CI check; the server itself never runs cargo.

import { readFile, writeFile, mkdir, rm, cp, mkdtemp } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { generateBoxSource } from "./generate_box.js";
import { sanitizeSpec, validateLayout, DEFAULT_LAYOUT } from "../server/layout_spec.js";
import { runBox } from "../runner/box_runtime.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const COUNT = Number(process.argv[2] ?? 30);
let seed = Number(process.argv[3] ?? 1) >>> 0 || 1;

// Small deterministic PRNG (xorshift32) so a CI failure can be reproduced.
function random() {
  seed ^= seed << 13; seed >>>= 0;
  seed ^= seed >>> 17;
  seed ^= seed << 5; seed >>>= 0;
  return seed / 4294967296;
}
const pick = (a) => a[Math.floor(random() * a.length)];

const post = (n, extra = {}) => ({ title: `T${n}`, content: `Post ${n} by @bob.test see https://ex.com/${n} #tag`, createdAt: "2026-04-0" + (n % 9 + 1),
  facets: [{ byteStart: 13, byteEnd: 22, type: "mention", handle: "bob.test", did: "did:plc:bob" }, { byteStart: 27, byteEnd: 43, type: "link", uri: `https://ex.com/${n}` }, { byteStart: 44, byteEnd: 48, type: "tag", tag: "tag" }],
  embeds: n % 3 === 0 ? [{ type: "image", url: `https://img.ex/${n}.png`, alt: "a\"lt" }] : n % 3 === 1 ? [{ type: "external", url: "https://ex.com/x", title: "Ext <b>", description: "d" }] : [{ type: "quote", uri: "at://q", quotedText: "quoted & text", quotedAuthor: { handle: "q.test", displayName: "Q" } }],
  author: { handle: "alice.test", displayName: "Alice", avatarUrl: "https://img.ex/a.png", did: "did:plc:a" }, uri: `at://did:plc:a/app.bsky.feed.post/${n}`, likeCount: n * 3, repostCount: n, replyCount: 1200 * n,
  ...extra });
const rich = { _version: "1", profile: { username: "alice.test", displayName: "Alice \"J\" <Johnson>", bio: "Bio & more 'quoted'", avatarUrl: "https://img.ex/av.png", bannerUrl: "https://img.ex/banner.jpg", followersCount: 12345, followsCount: 999, postsCount: 1500000, joinedAt: "2023-11-05T00:00:00Z", pinnedPost: post(9) },
  posts: [post(1), post(2), post(3), post(4, { repostedBy: { handle: "r.test", displayName: "R" } })], replies: [post(5), post(6)], likes: [post(7)], links: [{ label: "L", url: "https://ex.com" }], viewer: { isOwner: true } };
const empty = { _version: "1", profile: { username: "bob" }, posts: [], links: [], viewer: { isOwner: false } };
const hostile = { _version: "1", profile: { username: "e\"vil<x>", displayName: "<script>", bio: "", avatarUrl: "javascript:alert(1)", bannerUrl: "https://x/\" onerror=\"a()", joinedAt: "20" }, posts: [post(3)], links: [], viewer: { isOwner: false } };
const inputs = [rich, empty, hostile];
const types = ["text", "image", "posts", "link", "music", "actor", "banner", "identity", "feed"];
const cssVals = ["#fff", "red", "rgb(1, 2, 3)", "2rem", "bold", "italic", "center", "1px solid #ccc", "red\"><img src=x>", "url(x)", "expression(1)", "var(--x)", "Georgia, 'Times', serif"];
const media = ["https://img.ex/p.png", "assets/a.png", "song.mp3", "../etc/passwd", "javascript:alert(1)", "", "https://x/\"q", "a/b/c.jpg"];
function randNode(i, grid) {
  const type = pick(types);
  const n = { type, class: type === "music" && random() < 0.5 ? "micro-actor" : type === "actor" ? pick(["actor", "view"]) : "view" };
  if (random() < 0.1) n.visible = false;
  if (type === "text") { n.content = pick(["Hi", "<b>x</b> & 'y'", "", "multi\nline", "ünïcødé ✓"]); for (const k of ["fontSize", "color", "textAlign", "fontWeight", "fontStyle"]) if (random() < 0.4) n[k] = pick(cssVals); }
  if (type === "image" || type === "music") n.src = pick(media);
  if (type === "music") { if (random() < 0.6) n.title = pick(["Song", "", "<x>"]); if (random() < 0.6) n.artist = pick(["Band", ""]); if (random() < 0.5) n.artUrl = pick(media); }
  if (type === "link") { n.url = pick(["https://ex.com", "javascript:alert(1)", "mailto:a@b", "/rel", "https://x/\"y"]); n.label = pick(["Site", "<i>", ""]); if (random() < 0.5) n.imageUrl = pick(media); }
  if (type === "posts") { if (random() < 0.5) n.limit = pick([1, 2, 3, 10]); if (random() < 0.4) n.maxHeight = pick(["300px", "auto", "0", 200, "20rem", "bad;x"]); }
  if (type === "feed" && random() < 0.6) n.defaultTab = pick(["posts", "replies", "media", "likes", "bogus"]);
  if (type === "actor") { n.class = "actor"; n.actorId = pick(["tictactoe", "audio-player", "chat"]); if (random() < 0.6) n.actorConfig = pick([{ z: 1, a: "b" }, { q: "it's \"x\" <y>" }, {}]); }
  if (random() < 0.4) n.style = { background: pick(cssVals), color: pick(cssVals), padding: pick(cssVals), borderRadius: pick(cssVals), border: pick(cssVals) };
  if (grid) { n.col = 1; n.colSpan = pick([4, 6, 12]); n.row = i * 3 + 1; n.rowSpan = pick([1, 2, 3]); }
  return n;
}
const specs = [];
for (let s = 0; s < COUNT; s++) {
  const grid = random() < 0.7;
  const spec = { boxType: "personal", layout: Array.from({ length: 1 + Math.floor(random() * 7) }, (_, i) => randNode(i, grid)) };
  if (grid) spec.grid = { columns: 12, gap: pick(["1rem", "8px", undefined, "bad;x"]), rowHeight: pick([undefined, "100px", "auto", "0", 120]) };
  if (random() < 0.5) spec.theme = { preset: pick(["light", "dark", "warm", "neon", "minimal", "bogus", undefined]), background: pick([undefined, ...cssVals]), accentColor: pick([undefined, "#f00"]), padding: pick([undefined, "2rem"]), backgroundImage: pick([undefined, ...media]), fontFamily: pick([undefined, "monospace"]) };
  specs.push(spec);
}
// Every type once, in a plain (no grid) layout, and a theme with everything.
specs.push({ boxType: "personal", layout: types.map((t, i) => randNode(i, false)).map((n, i) => ({ ...n, type: types[i], ...(types[i] === "actor" ? { class: "actor", actorId: "chat" } : { class: "view" }) })) });
specs.push({ boxType: "personal", theme: { preset: "dark", backgroundImage: "assets/bg.jpg" }, layout: [{ type: "identity" }, { type: "feed" }, { type: "feed", defaultTab: "likes" }] });
specs.unshift(DEFAULT_LAYOUT);

const work = await mkdtemp(join(tmpdir(), "edgebox-diff-"));
const crate = join(work, "crate");
await mkdir(join(crate, "src"), { recursive: true });
await cp(join(ROOT, "boxes/generated/_staging/Cargo.toml"), join(crate, "Cargo.toml"));
const manifest = (await readFile(join(crate, "Cargo.toml"), "utf8")).replace('name = "box-staging"', 'name = "box-difftest"');
// The staging crate includes the SDK by path; point those paths back at the repo.
await writeFile(join(crate, "Cargo.toml"), manifest);
const target = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(work, "target");
const interp = await readFile(join(ROOT, "data/boxes/layout.wasm"));

let pass = 0, fail = 0, skipped = 0;
try {
  for (const [i, spec] of specs.entries()) {
    const v = validateLayout(spec);
    if (!v.valid) { skipped++; continue; }
    const src = generateBoxSource(spec).replaceAll('#[path = "../../../sdk/', `#[path = "${join(ROOT, "boxes/sdk")}/`);
    await writeFile(join(crate, "src/lib.rs"), src);
    execFileSync("cargo", ["build", "-q", "--release", "--target", "wasm32-unknown-unknown", "--manifest-path", join(crate, "Cargo.toml")],
      { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, CARGO_TARGET_DIR: target, RUSTFLAGS: `${process.env.RUSTFLAGS || ""} -A warnings`.trim() } });
    const genPath = join(work, "gen.wasm");
    execFileSync("wasm-opt", ["-Os", "--enable-bulk-memory", "-o", genPath, join(target, "wasm32-unknown-unknown/release/box_difftest.wasm")]);
    const gen = await readFile(genPath);
    for (const [j, input] of inputs.entries()) {
      const a = await runBox(gen, JSON.stringify(input));
      const b = await runBox(interp, JSON.stringify({ ...input, layout: sanitizeSpec(spec) }));
      if (a === b) { pass++; continue; }
      fail++;
      let k = 0; while (a[k] === b[k]) k++;
      console.log(`spec #${i} input ${j} differs at ${k}\n  generated:   ${a.slice(Math.max(0, k - 80), k + 120)}\n  interpreter: ${b.slice(Math.max(0, k - 80), k + 120)}\n  spec: ${JSON.stringify(spec)}`);
    }
  }
} finally {
  await rm(work, { recursive: true, force: true });
}
console.log(`specs=${specs.length} skipped(invalid)=${skipped} identical=${pass} different=${fail}`);
process.exit(fail ? 1 : 0);
