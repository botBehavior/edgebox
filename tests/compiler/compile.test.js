// Saving a layout validates it, stores the sanitized spec and needs no Rust
// toolchain. The stored spec is drawn by the layout interpreter Box.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, stat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withTempDataDir } from "../helpers/tempdir.js";
import { compileBox, compileForDid } from "../../server/compiler.js";
import { getBoxAndLayout, boxPath, layoutPath, LAYOUT_WASM_PATH } from "../../server/appview/boxes.js";
import { runBox } from "../../runner/box_runtime.js";

const INPUT = JSON.parse(await readFile(new URL("../../inputs/sample_input.json", import.meta.url), "utf-8"));
const DID = "did:plc:layouttest";

async function drawPage(identifier) {
  const hit = await getBoxAndLayout(identifier);
  assert.ok(hit, `no Box for ${identifier}`);
  const input = hit.layout ? { ...INPUT, layout: hit.layout } : INPUT;
  return JSON.parse(await runBox(hit.wasm, JSON.stringify(input))).html;
}

test("compileForDid stores the sanitized layout and the page draws it", async () => {
  await withTempDataDir(async () => {
    const r = await compileForDid(DID, {
      boxType: "personal",
      theme: { background: "red;}</style><script>alert(1)</script>" },
      layout: [{ type: "text", class: "view", content: "DID_MARK" }],
    });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.outputPath, layoutPath(DID));
    const stored = JSON.parse(await readFile(r.outputPath, "utf-8"));
    assert.equal(stored.theme.background, undefined, "unsafe CSS is dropped before storing");
    const html = await drawPage(DID);
    assert.ok(html.includes("DID_MARK"));
    assert.ok(!html.includes("<script>alert"));
  });
});

test("compileForDid replaces a per-DID Box from an older build", async () => {
  await withTempDataDir(async () => {
    await mkdir(join(boxPath(DID), ".."), { recursive: true });
    await writeFile(boxPath(DID), Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]));
    const r = await compileForDid(DID, { boxType: "personal", layout: [{ type: "posts", class: "view" }] });
    assert.equal(r.ok, true, r.error);
    await assert.rejects(stat(boxPath(DID)), "old box.wasm is removed");
    const hit = await getBoxAndLayout(DID);
    assert.deepEqual(hit.wasm, await readFile(LAYOUT_WASM_PATH));
  });
});

test("invalid layouts are refused and nothing is stored", async () => {
  await withTempDataDir(async () => {
    const r = await compileForDid(DID, { boxType: "personal", layout: [{ type: "posts", limit: "3; evil" }] });
    assert.equal(r.ok, false);
    assert.match(r.error, /limit/);
    await assert.rejects(stat(layoutPath(DID)));
  });
});

test("concurrent saves each keep their own layout", async () => {
  await withTempDataDir(async () => {
    const words = ["ALPHA_MARK", "BRAVO_MARK", "CHARLIE_MARK"];
    const ids = words.map((_, i) => `_test_lock_${i}`);
    const results = await Promise.all(words.map((w, i) =>
      compileBox(ids[i], { boxType: "personal", layout: [{ type: "text", class: "view", content: w }] })));
    for (const [i, w] of words.entries()) {
      assert.equal(results[i].ok, true, results[i].error);
      const html = await drawPage(ids[i]);
      assert.ok(html.includes(w), `${ids[i]} should contain ${w}`);
      for (const other of words.filter((x) => x !== w)) {
        assert.ok(!html.includes(other), `${ids[i]} must not contain ${other}`);
      }
    }
  });
});

test("legacy bundle gets layout.json, box.wasm and a manifest", async () => {
  await withTempDataDir(async (dir) => {
    const r = await compileBox("_test_bundle", { boxType: "personal", layout: [{ type: "text", content: "B" }] });
    assert.equal(r.ok, true, r.error);
    const bundle = join(dir, "boxes", "_test_bundle");
    const manifest = JSON.parse(await readFile(join(bundle, "manifest.json"), "utf-8"));
    assert.equal(manifest.wasm, "box.wasm");
    assert.equal(manifest.layout, "layout.json");
    assert.ok((await stat(join(bundle, "box.wasm"))).size > 1000);
    assert.ok((await stat(join(bundle, "layout.json"))).size > 10);
  });
});
