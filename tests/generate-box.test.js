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

test("generateBoxSource: validateLayout passes for spec with rowHeight", () => {
  const v = validateLayout({
    boxType: "personal",
    grid: { columns: 12, rowHeight: "100px" },
    layout: [{ type: "text", col: 1, colSpan: 12, row: 1, rowSpan: 1, content: "hi" }],
  });
  assert.equal(v.valid, true, v.error);
});
