import test from "node:test";
import assert from "node:assert/strict";
import { generateBoxSource, validateLayout } from "../scripts/generate_box.js";

test("generateBoxSource: default grid emits grid-auto-rows:minmax(80px,auto)", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "hi" }],
  });
  assert.match(src, /grid-auto-rows:minmax\(80px,auto\)/);
});

test("generateBoxSource: explicit rowHeight overrides the default", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem", rowHeight: "120px" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "hi" }],
  });
  assert.match(src, /grid-auto-rows:minmax\(120px,auto\)/);
  assert.doesNotMatch(src, /grid-auto-rows:minmax\(80px,auto\)/);
});

test("generateBoxSource: rowHeight='auto' opts out of grid-auto-rows", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem", rowHeight: "auto" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "hi" }],
  });
  assert.doesNotMatch(src, /grid-auto-rows/);
});

test("generateBoxSource: rowHeight='' opts out of grid-auto-rows", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12, gap: "1rem", rowHeight: "" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "hi" }],
  });
  assert.doesNotMatch(src, /grid-auto-rows/);
});

test("generateBoxSource: spec without grid emits no container at all", () => {
  const src = generateBoxSource({
    boxType: "personal",
    layout: [{ type: "text", content: "hi" }],
  });
  assert.doesNotMatch(src, /grid-auto-rows/);
  assert.doesNotMatch(src, /grid-template-columns/);
});

test("generateBoxSource: grid cell wrapper sets min-height:0 + overflow:hidden", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [
      { type: "text", col: 1, colSpan: 6, row: 1, rowSpan: 1, content: "a" },
      { type: "actor", col: 7, colSpan: 6, row: 1, rowSpan: 1, actorId: "tictactoe" },
    ],
  });
  // Both per-cell wrappers should carry the overflow constraints, so neither
  // can push the row taller than its rowSpan allocation.
  const matches = src.match(/min-height:0;overflow:hidden;/g) || [];
  assert.ok(matches.length >= 2, `expected at least 2 cell wrappers with overflow constraint, got ${matches.length}`);
});

test("generateBoxSource: posts with rowSpan derives a maxHeight when none set", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "posts", col: 1, colSpan: 12, row: 1, rowSpan: 3 }],
  });
  // rowSpan 3 → 3*80 - 16 = 224px
  assert.match(src, /--lb-posts-max:224px/);
  assert.match(src, /lb-posts-scroll/);
});

test("generateBoxSource: posts with explicit maxHeight wins over derived value", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "posts", col: 1, colSpan: 12, row: 1, rowSpan: 6, maxHeight: "300px" }],
  });
  assert.match(src, /--lb-posts-max:300px/);
  assert.doesNotMatch(src, /--lb-posts-max:464px/);
});

test("generateBoxSource: posts with maxHeight='auto' opts out of scroll wrapper", () => {
  const src = generateBoxSource({
    boxType: "personal",
    grid: { columns: 12 },
    layout: [{ type: "posts", col: 1, colSpan: 12, row: 1, rowSpan: 4, maxHeight: "auto" }],
  });
  assert.doesNotMatch(src, /lb-posts-scroll/);
});

test("generateBoxSource: validateLayout passes for spec with rowHeight", () => {
  const v = validateLayout({
    boxType: "personal",
    grid: { columns: 12, rowHeight: "100px" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "hi" }],
  });
  assert.equal(v.valid, true, v.error);
});
