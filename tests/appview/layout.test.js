import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import { putRecord } from "../../server/appview/cache.js";
import {
  getLayoutForDid,
  getLayoutForIdentifier,
} from "../../server/appview/layout.js";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";

const DID = "did:plc:abc";

const SAMPLE_LAYOUT = {
  boxType: "personal",
  grid: { columns: 12, gap: "1rem" },
  layout: [
    { type: "text", col: 1, colSpan: 12, row: 1, content: "hello" },
  ],
};

test("getLayoutForDid reads the cached com.edgebox.box.layout record", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.box.layout", DID, "self", SAMPLE_LAYOUT);
    const layout = await getLayoutForDid(DID);
    assert.deepEqual(layout, SAMPLE_LAYOUT);
  });
});

test("getLayoutForDid returns null when nothing cached", async () => {
  await withTempDataDir(async () => {
    const layout = await getLayoutForDid(DID);
    assert.equal(layout, null);
  });
});

test("getLayoutForIdentifier resolves handle via handle cache", async () => {
  await withTempDataDir(async (dir) => {
    await mkdir(join(dir, "appview", "index"), { recursive: true });
    await writeFile(
      join(dir, "appview", "index", "handles.json"),
      JSON.stringify({ "alice.test": DID }),
    );
    await putRecord("com.edgebox.box.layout", DID, "self", SAMPLE_LAYOUT);

    const layout = await getLayoutForIdentifier("alice.test");
    assert.deepEqual(layout, SAMPLE_LAYOUT);
  });
});

test("getLayoutForIdentifier falls back to legacy data/layouts/{id}.json", async () => {
  await withTempDataDir(async (dir) => {
    await mkdir(join(dir, "layouts"), { recursive: true });
    await writeFile(
      join(dir, "layouts", "legacy.json"),
      JSON.stringify(SAMPLE_LAYOUT),
    );
    const layout = await getLayoutForIdentifier("legacy");
    assert.deepEqual(layout, SAMPLE_LAYOUT);
  });
});

test("getLayoutForIdentifier returns null when nothing exists", async () => {
  await withTempDataDir(async () => {
    const layout = await getLayoutForIdentifier("ghost.test");
    assert.equal(layout, null);
  });
});
