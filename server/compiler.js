/**
 * Compilation pipeline: layout JSON → generated Rust → compiled .wasm
 * Calls cargo and wasm-opt directly — no bash dependency.
 */

import { writeFile, mkdir, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateBoxSource, validateLayout } from "../scripts/generate_box.js";
import { saveLayout } from "./store.js";

const execAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const STAGING_DIR = join(ROOT_DIR, "boxes", "generated", "_staging");
const STAGING_SRC = join(STAGING_DIR, "src");
const MAX_SIZE = 1048576; // 1MB

/**
 * Run a command and return { ok, stdout, stderr }.
 */
async function run(cmd, args, opts = {}) {
  try {
    const result = await execAsync(cmd, args, { timeout: 120000, ...opts });
    return { ok: true, stdout: result.stdout, stderr: result.stderr };
  } catch (e) {
    return { ok: false, stdout: e.stdout || "", stderr: e.stderr || "", message: e.message };
  }
}

/**
 * Compile a new Box from a layout spec.
 * @param {string} username
 * @param {Object} layoutSpec - The layout JSON spec
 * @returns {Promise<{ok: boolean, error?: string}>}
 */
export async function compileBox(username, layoutSpec) {
  // Validate
  const validation = validateLayout(layoutSpec);
  if (!validation.valid) {
    return { ok: false, error: validation.error };
  }

  // Generate Rust source
  let source;
  try {
    source = generateBoxSource(layoutSpec);
  } catch (e) {
    return { ok: false, error: `Code generation failed: ${e.message}` };
  }

  // Write to staging directory
  await mkdir(STAGING_SRC, { recursive: true });
  const libPath = join(STAGING_SRC, "lib.rs");
  await writeFile(libPath, source, "utf-8");
  const now = new Date();
  const { utimes } = await import("node:fs/promises");
  await utimes(libPath, now, now);

  // Step 1: cargo build
  const cargoResult = await run("cargo", [
    "build",
    "--release",
    "--target", "wasm32-unknown-unknown",
    "--manifest-path", join(STAGING_DIR, "Cargo.toml"),
  ]);
  if (!cargoResult.ok) {
    return { ok: false, error: `Cargo build failed: ${cargoResult.stderr.slice(-500)}` };
  }

  // Step 2: wasm-opt (output to bundle directory)
  const rawWasm = join(STAGING_DIR, "target", "wasm32-unknown-unknown", "release", "box_staging.wasm");
  const bundleDir = join(ROOT_DIR, "data", "boxes", username);
  const outputWasm = join(bundleDir, "box.wasm");
  await mkdir(join(bundleDir, "assets"), { recursive: true });

  const optResult = await run("wasm-opt", [
    "-Os", "--enable-bulk-memory",
    "-o", outputWasm,
    rawWasm,
  ]);
  if (!optResult.ok) {
    return { ok: false, error: `wasm-opt failed: ${optResult.stderr.slice(-500)}` };
  }

  // Step 3: Size gate
  const fileInfo = await stat(outputWasm);
  if (fileInfo.size > MAX_SIZE) {
    return { ok: false, error: `Binary too large: ${fileInfo.size} bytes (limit: ${MAX_SIZE})` };
  }

  // Step 4: Import check
  const importCheck = await run("node", [
    "-e",
    `const fs=require('fs');const b=fs.readFileSync(process.argv[1]);WebAssembly.instantiate(b,{}).then(()=>process.exit(0)).catch(()=>process.exit(1))`,
    outputWasm,
  ]);
  if (!importCheck.ok) {
    return { ok: false, error: "Binary has unexpected Wasm imports" };
  }

  // Save the layout spec
  await saveLayout(username, layoutSpec);

  // Update bundle manifest — preserve existing actor metadata
  let manifest;
  try {
    const { readFile: rf } = await import("node:fs/promises");
    const existing = await rf(join(bundleDir, "manifest.json"), "utf-8");
    manifest = JSON.parse(existing);
  } catch {
    manifest = { wasm: "box.wasm", assets: [], actors: [] };
  }
  manifest.wasm = "box.wasm";
  // Refresh assets list from disk
  try {
    const { readdir } = await import("node:fs/promises");
    const assetsDir = join(bundleDir, "assets");
    const files = await readdir(assetsDir);
    manifest.assets = files.map((f) => `assets/${f}`);
  } catch { manifest.assets = []; }
  // Merge actors: preserve metadata for existing actors, add bare entries for new ones on disk
  try {
    const { readdir } = await import("node:fs/promises");
    const actorsDir = join(bundleDir, "actors");
    const files = await readdir(actorsDir);
    const onDisk = files.filter((f) => f.endsWith(".wasm")).map((f) => f.replace(".wasm", ""));
    const existingActors = manifest.actors || [];
    const merged = [];
    for (const id of onDisk) {
      const existing = existingActors.find((a) => a.id === id);
      if (existing) {
        merged.push(existing); // preserve all metadata
      } else {
        merged.push({ id, wasm: `actors/${id}.wasm` }); // bare entry for new actor
      }
    }
    manifest.actors = merged;
  } catch { /* no actors dir */ }
  await writeFile(join(bundleDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");

  return { ok: true };
}
