// Draws a layout spec with the layout interpreter Box, the way the server
// does for a page with a custom layout, and prints the HTML.
//
// Usage: node scripts/render_layout.js <layout_spec.json> <input.json>
//
// The spec is validated and sanitized first (server/layout_spec.js). An
// invalid spec prints the validation error and exits with status 1.

import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateLayout, sanitizeSpec } from "../server/layout_spec.js";
import { runBox } from "../runner/box_runtime.js";

const ROOT_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const [specPath, inputPath] = process.argv.slice(2);
if (!specPath || !inputPath) {
  console.error("Usage: node scripts/render_layout.js <layout_spec.json> <input.json>");
  process.exit(1);
}

try {
  const spec = JSON.parse(await readFile(specPath, "utf-8"));
  const v = validateLayout(spec);
  if (!v.valid) {
    console.error(`Invalid layout: ${v.error}`);
    process.exit(1);
  }
  const input = JSON.parse(await readFile(inputPath, "utf-8"));
  input.layout = sanitizeSpec(spec);
  const wasm = await readFile(join(ROOT_DIR, "data", "boxes", "layout.wasm"));
  const out = JSON.parse(await runBox(wasm, JSON.stringify(input)));
  if (typeof out.html !== "string") {
    console.error(out.error || "Box returned no html");
    process.exit(1);
  }
  process.stdout.write(out.html);
} catch (e) {
  console.error(`Error: ${e.message}`);
  process.exit(1);
}
