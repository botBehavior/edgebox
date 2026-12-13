// Concurrent compiles share one staging crate; they must not swap output.
// Runs a real cargo + wasm-opt build, so it is skipped when either is missing.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { rm } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const has = (cmd) => spawnSync(cmd, ["--version"]).status === 0;
const wasmTarget = () =>
  spawnSync("rustup", ["target", "list", "--installed"]).stdout?.toString().includes("wasm32-unknown-unknown");
const skip = !(has("cargo") && has("wasm-opt") && wasmTarget()) && "needs cargo, wasm-opt and the wasm32 target";

test("concurrent compiles each get their own layout", { skip, timeout: 600_000 }, async () => {
  const { compileBox } = await import("../../server/compiler.js");
  const words = ["ALPHA_MARK", "BRAVO_MARK", "CHARLIE_MARK"];
  const ids = words.map((_, i) => `_test_lock_${i}`);
  try {
    const results = await Promise.all(words.map((w, i) =>
      compileBox(ids[i], { boxType: "personal", layout: [{ type: "text", class: "view", content: w }] })));
    for (const [i, w] of words.entries()) {
      assert.equal(results[i].ok, true, results[i].error);
      const html = execFileSync("node", [join(ROOT, "runner/run_box.js"), results[i].outputPath,
        join(ROOT, "inputs/sample_input.json")]).toString();
      assert.ok(html.includes(w), `${ids[i]} should contain ${w}`);
      for (const other of words.filter((x) => x !== w)) {
        assert.ok(!html.includes(other), `${ids[i]} must not contain ${other}`);
      }
    }
  } finally {
    for (const id of ids) {
      await rm(join(ROOT, "data/boxes", id), { recursive: true, force: true });
      await rm(join(ROOT, "data/layouts", `${id}.json`), { force: true });
    }
  }
});
