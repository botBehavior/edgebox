// Compilation pipeline: layout spec -> generated Rust -> compiled .wasm.
//
// Two entry points:
//   compileForDid(did, layoutSpec)   — Phase 13D canonical. Writes output to
//                                       the AppView cache under the DID.
//   compileBox(identifier, layout)   — Back-compat. Routes atproto handles
//                                       (dot-containing + resolvable) through
//                                       compileForDid; other identifiers use
//                                       the legacy per-user bundle path.

import { readFile, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { generateBoxSource, validateLayout } from "../scripts/generate_box.js";
import { saveLayout } from "./store.js";
import { putBoxByDid, boxPath } from "./appview/boxes.js";
import { getDidForHandle } from "./appview/cache.js";

const execAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

const STAGING_DIR = join(ROOT_DIR, "boxes", "generated", "_staging");
const STAGING_SRC = join(STAGING_DIR, "src");
const MAX_SIZE = 1048576; // 1MB

async function run(cmd, args, opts = {}) {
  try {
    const result = await execAsync(cmd, args, { timeout: 120000, ...opts });
    return { ok: true, stdout: result.stdout, stderr: result.stderr };
  } catch (e) {
    return { ok: false, stdout: e.stdout || "", stderr: e.stderr || "", message: e.message };
  }
}

// Shared stage 1-4: validate -> codegen -> cargo -> wasm-opt -> sanity check.
// Returns { ok, rawWasmPath?, error? }.
async function stageBuildArtifact(layoutSpec) {
  const validation = validateLayout(layoutSpec);
  if (!validation.valid) {
    return { ok: false, error: validation.error };
  }

  let source;
  try {
    source = generateBoxSource(layoutSpec);
  } catch (e) {
    return { ok: false, error: `Code generation failed: ${e.message}` };
  }

  await mkdir(STAGING_SRC, { recursive: true });
  const libPath = join(STAGING_SRC, "lib.rs");
  await writeFile(libPath, source, "utf-8");
  const now = new Date();
  const { utimes } = await import("node:fs/promises");
  await utimes(libPath, now, now);

  const cargoResult = await run("cargo", [
    "build",
    "--release",
    "--target", "wasm32-unknown-unknown",
    "--manifest-path", join(STAGING_DIR, "Cargo.toml"),
  ]);
  if (!cargoResult.ok) {
    return { ok: false, error: `Cargo build failed: ${cargoResult.stderr.slice(-500)}` };
  }

  return {
    ok: true,
    // Respect CARGO_TARGET_DIR (cargo puts output there when it is set).
    rawWasmPath: join(
      process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(STAGING_DIR, "target"),
      "wasm32-unknown-unknown", "release", "box_staging.wasm",
    ),
  };
}

async function optimizeAndCheck(rawWasmPath, outputWasm) {
  const optResult = await run("wasm-opt", [
    "-Os", "--enable-bulk-memory",
    "-o", outputWasm,
    rawWasmPath,
  ]);
  if (!optResult.ok) {
    return { ok: false, error: `wasm-opt failed: ${optResult.stderr.slice(-500)}` };
  }

  const fileInfo = await stat(outputWasm);
  if (fileInfo.size > MAX_SIZE) {
    return { ok: false, error: `Binary too large: ${fileInfo.size} bytes (limit: ${MAX_SIZE})` };
  }

  const importCheck = await run("node", [
    "-e",
    `const fs=require('fs');const b=fs.readFileSync(process.argv[1]);WebAssembly.instantiate(b,{}).then(()=>process.exit(0)).catch(()=>process.exit(1))`,
    outputWasm,
  ]);
  if (!importCheck.ok) {
    return { ok: false, error: "Binary has unexpected Wasm imports" };
  }

  return { ok: true, size: fileInfo.size };
}

// Compiles a Box for a DID and writes the artifact into the AppView cache
// (data/appview/boxes/{encoded-did}/box.wasm). No legacy paths touched.
// Every build shares one staging crate (boxes/generated/_staging), so two
// compiles running at once would overwrite each other's lib.rs and one user
// could receive another user's Box. Builds are therefore serialized: each
// stage -> cargo -> wasm-opt -> check sequence runs to completion before the
// next one starts.
let buildChain = Promise.resolve();

function withBuildLock(fn) {
  const run = buildChain.then(fn, fn);
  buildChain = run.catch(() => {});
  return run;
}

// Stages, compiles and optimizes a layout into outputWasm under the build lock.
function buildLayoutTo(layoutSpec, outputWasm) {
  return withBuildLock(async () => {
    const build = await stageBuildArtifact(layoutSpec);
    if (!build.ok) return build;
    await mkdir(dirname(outputWasm), { recursive: true });
    return optimizeAndCheck(build.rawWasmPath, outputWasm);
  });
}

export async function compileForDid(did, layoutSpec) {
  const out = boxPath(did);
  const opt = await buildLayoutTo(layoutSpec, out);
  if (!opt.ok) return opt;

  return { ok: true, did, outputPath: out, size: opt.size };
}

// Back-compat: if the identifier is a resolvable atproto handle, go through
// compileForDid; otherwise run the legacy per-user bundle pipeline (used by
// pre-atproto fixtures like `alice`, `dist`, ...).
export async function compileBox(identifier, layoutSpec) {
  // Prefer atproto path if we have a DID for this identifier.
  if (identifier && identifier.includes(".")) {
    const did = await getDidForHandle(identifier);
    if (did) return compileForDid(did, layoutSpec);
  }
  if (identifier && identifier.startsWith("did:")) {
    return compileForDid(identifier, layoutSpec);
  }

  // Legacy per-user bundle path — writes layout + manifest alongside binary.
  const bundleDir = join(ROOT_DIR, "data", "boxes", identifier);
  const outputWasm = join(bundleDir, "box.wasm");

  const opt = await buildLayoutTo(layoutSpec, outputWasm);
  if (!opt.ok) return opt;
  await mkdir(join(bundleDir, "assets"), { recursive: true });

  await saveLayout(identifier, layoutSpec);
  await updateLegacyManifest(bundleDir);

  return { ok: true, outputPath: outputWasm, size: opt.size };
}

async function updateLegacyManifest(bundleDir) {
  let manifest;
  try {
    const existing = await readFile(join(bundleDir, "manifest.json"), "utf-8");
    manifest = JSON.parse(existing);
  } catch {
    manifest = { wasm: "box.wasm", assets: [], actors: [] };
  }
  manifest.wasm = "box.wasm";

  try {
    const files = await readdir(join(bundleDir, "assets"));
    manifest.assets = files.map((f) => `assets/${f}`);
  } catch { manifest.assets = []; }

  try {
    const files = await readdir(join(bundleDir, "actors"));
    const onDisk = files.filter((f) => f.endsWith(".wasm")).map((f) => f.replace(".wasm", ""));
    const existingActors = manifest.actors || [];
    const merged = [];
    for (const id of onDisk) {
      const hit = existingActors.find((a) => a.id === id);
      merged.push(hit || { id, wasm: `actors/${id}.wasm` });
    }
    manifest.actors = merged;
  } catch { /* no actors dir */ }

  await writeFile(join(bundleDir, "manifest.json"), JSON.stringify(manifest, null, 2), "utf-8");
}

// A compile target wired for the CompileQueue. Returns an async function
// (did) => result that reads the layout from cache and compiles.
export function createCompileTarget({ getLayout }) {
  return async function compileFn(did) {
    const layout = await getLayout(did);
    if (!layout) {
      throw new Error(`no layout for ${did}`);
    }
    const result = await compileForDid(did, layout);
    if (!result.ok) throw new Error(result.error);
    return result;
  };
}
