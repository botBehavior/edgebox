import test from "node:test";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { withTempDataDir } from "../helpers/tempdir.js";
import {
  boxPath,
  getBoxByDid,
  putBoxByDid,
  getBoxForIdentifier,
} from "../../server/appview/boxes.js";

const DID = "did:plc:abc123";
const WASM_BYTES = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]); // wasm magic

test("boxPath encodes DID into a filesystem-safe folder", () => {
  const p = boxPath(DID);
  assert.ok(p.includes("did_plc_abc123"));
  assert.ok(p.endsWith("box.wasm"));
  assert.ok(p.includes("appview"), "should live under appview cache");
});

test("putBoxByDid + getBoxByDid round-trip", async () => {
  await withTempDataDir(async () => {
    await putBoxByDid(DID, WASM_BYTES);
    const read = await getBoxByDid(DID);
    assert.ok(Buffer.isBuffer(read));
    assert.deepEqual([...read], [...WASM_BYTES]);
  });
});

test("getBoxByDid returns null when no box exists", async () => {
  await withTempDataDir(async () => {
    const read = await getBoxByDid(DID);
    assert.equal(read, null);
  });
});

test("getBoxForIdentifier prefers appview path when DID is resolvable", async () => {
  await withTempDataDir(async (dir) => {
    // Prime the handle -> DID mapping via the cache layer.
    await mkdir(join(dir, "appview", "index"), { recursive: true });
    await writeFile(
      join(dir, "appview", "index", "handles.json"),
      JSON.stringify({ "alice.test": DID }),
    );
    await putBoxByDid(DID, WASM_BYTES);

    const read = await getBoxForIdentifier("alice.test");
    assert.ok(read);
    assert.deepEqual([...read], [...WASM_BYTES]);
  });
});

test("getBoxForIdentifier falls back to legacy username path", async () => {
  await withTempDataDir(async (dir) => {
    const legacyDir = join(dir, "boxes", "legacy");
    await mkdir(legacyDir, { recursive: true });
    await writeFile(join(legacyDir, "box.wasm"), WASM_BYTES);

    const read = await getBoxForIdentifier("legacy");
    assert.ok(read);
    assert.deepEqual([...read], [...WASM_BYTES]);
  });
});

test("getBoxForIdentifier falls back to default box when nothing else matches", async () => {
  await withTempDataDir(async (dir) => {
    const defaultDir = join(dir, "boxes", "default");
    await mkdir(defaultDir, { recursive: true });
    await writeFile(join(defaultDir, "box.wasm"), WASM_BYTES);

    const read = await getBoxForIdentifier("ghost");
    assert.ok(read, "should fall back to default");
  });
});

test("getBoxForIdentifier returns null when nothing exists", async () => {
  await withTempDataDir(async () => {
    const read = await getBoxForIdentifier("nobody.test");
    assert.equal(read, null);
  });
});

test("getBoxByDid accepts did with colons and slashes safely", async () => {
  await withTempDataDir(async () => {
    const exotic = "did:web:example.com:users:alice";
    await putBoxByDid(exotic, WASM_BYTES);
    assert.ok(await getBoxByDid(exotic));
  });
});

test("getBoxAndLayout serves the layout interpreter for a stored DID layout", async () => {
  const { getBoxAndLayout, layoutPath, LAYOUT_WASM_PATH } = await import("../../server/appview/boxes.js");
  await withTempDataDir(async () => {
    const spec = { boxType: "personal", layout: [{ type: "text", content: "hi" }] };
    await mkdir(join(layoutPath(DID), ".."), { recursive: true });
    await writeFile(layoutPath(DID), JSON.stringify(spec));
    await putBoxByDid(DID, WASM_BYTES); // older per-DID Box loses to the stored layout
    const hit = await getBoxAndLayout(DID);
    assert.deepEqual(hit.layout, spec);
    assert.deepEqual(hit.wasm, await readFile(LAYOUT_WASM_PATH));
    assert.deepEqual(await getBoxForIdentifier(DID), hit.wasm);
  });
});

test("getBoxAndLayout returns no layout for fixed Boxes", async () => {
  const { getBoxAndLayout } = await import("../../server/appview/boxes.js");
  await withTempDataDir(async () => {
    await putBoxByDid(DID, WASM_BYTES);
    const hit = await getBoxAndLayout(DID);
    assert.equal(hit.layout, null);
    assert.deepEqual([...hit.wasm], [...WASM_BYTES]);
  });
});

test("getBoxAndLayout ignores a corrupt layout file", async () => {
  const { getBoxAndLayout, layoutPath } = await import("../../server/appview/boxes.js");
  await withTempDataDir(async () => {
    await mkdir(join(layoutPath(DID), ".."), { recursive: true });
    await writeFile(layoutPath(DID), "{not json");
    await putBoxByDid(DID, WASM_BYTES);
    const hit = await getBoxAndLayout(DID);
    assert.equal(hit.layout, null);
  });
});
