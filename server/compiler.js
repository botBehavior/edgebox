// Layout "compilation": validate a layout spec and store it for the layout
// interpreter Box.
//
// Earlier versions generated Rust for every layout and built a Box per user
// with cargo and wasm-opt. Every custom page is now drawn by one prebuilt Box
// (data/boxes/layout.wasm, built from boxes/layoutbox) that reads the spec at
// render time, so saving a layout needs no Rust toolchain on the server: it
// validates the spec, sanitizes it and writes it as JSON.
//
// Two entry points:
//   compileForDid(did, layoutSpec)   — canonical. Writes the spec to the
//                                       AppView cache under the DID.
//   compileBox(identifier, layout)   — back-compat. Routes atproto handles
//                                       (dot-containing + resolvable) through
//                                       compileForDid; other identifiers use
//                                       the legacy per-user bundle path.

import { readFile, writeFile, mkdir, readdir, rm, rename } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { validateLayout, sanitizeSpec } from "./layout_spec.js";
import { saveLayout } from "./store.js";
import { boxPath, layoutPath, bundleLayoutPath, getLayoutWasm } from "./appview/boxes.js";
import { getDidForHandle } from "./appview/cache.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");

function dataDir() {
  return process.env.DATA_DIR || join(ROOT_DIR, "data");
}

// Validates and sanitizes a spec. Returns { ok, layout?, error? }.
function prepareLayout(layoutSpec) {
  const validation = validateLayout(layoutSpec);
  if (!validation.valid) return { ok: false, error: validation.error };
  try {
    return { ok: true, layout: sanitizeSpec(layoutSpec) };
  } catch (e) {
    return { ok: false, error: `Layout could not be prepared: ${e.message}` };
  }
}

// Writes JSON through a temporary file and a rename, so a reader never sees
// a half-written layout.
async function writeJsonAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const text = JSON.stringify(value);
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmp, text, "utf-8");
  await rename(tmp, path);
  return Buffer.byteLength(text);
}

// Stores a DID's layout in the AppView cache
// (data/appview/boxes/{encoded-did}/layout.json) and removes any per-DID Box
// an older version built, so the new layout is what gets drawn.
export async function compileForDid(did, layoutSpec) {
  const prepared = prepareLayout(layoutSpec);
  if (!prepared.ok) return prepared;

  const out = layoutPath(did);
  const size = await writeJsonAtomic(out, prepared.layout);
  await rm(boxPath(did), { force: true });

  return { ok: true, did, outputPath: out, size };
}

// Back-compat: if the identifier is a resolvable atproto handle, go through
// compileForDid; otherwise use the legacy per-user bundle (pre-atproto
// fixtures like `alice`, `dist`, ...). A bundle holds layout.json, a copy of
// the interpreter as box.wasm (so the bundle is self-contained) and a manifest.
export async function compileBox(identifier, layoutSpec) {
  // Prefer atproto path if we have a DID for this identifier.
  if (identifier && identifier.includes(".")) {
    const did = await getDidForHandle(identifier);
    if (did) return compileForDid(did, layoutSpec);
  }
  if (identifier && identifier.startsWith("did:")) {
    return compileForDid(identifier, layoutSpec);
  }

  const prepared = prepareLayout(layoutSpec);
  if (!prepared.ok) return prepared;

  const bundleDir = join(dataDir(), "boxes", identifier);
  const outputPath = bundleLayoutPath(identifier);
  const size = await writeJsonAtomic(outputPath, prepared.layout);
  await writeFile(join(bundleDir, "box.wasm"), await getLayoutWasm());
  await mkdir(join(bundleDir, "assets"), { recursive: true });

  await saveLayout(identifier, layoutSpec);
  await updateLegacyManifest(bundleDir);

  return { ok: true, outputPath, size };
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
  manifest.layout = "layout.json";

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
// (did) => result that reads the layout from cache and stores it.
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
