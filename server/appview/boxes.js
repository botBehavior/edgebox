// Box resolution for a page. A user's custom layout is not compiled: the
// server stores the sanitized layout spec and every such page is drawn by one
// prebuilt Box, the layout interpreter (data/boxes/layout.wasm, built from
// boxes/layoutbox), which reads the spec from input.layout.
//
// Layout on disk:
//   data/appview/boxes/{encoded-did}/layout.json   sanitized spec for a DID
//   data/appview/boxes/{encoded-did}/box.wasm      per-DID Box built by older
//                                                  versions (still served)
//   data/boxes/{id}/layout.json                    legacy bundle spec

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeDid, getDidForHandle } from "./cache.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..", "..");

function dataDir() {
  return process.env.DATA_DIR || join(ROOT_DIR, "data");
}

export function boxPath(did) {
  return join(dataDir(), "appview", "boxes", encodeDid(did), "box.wasm");
}

export function layoutPath(did) {
  return join(dataDir(), "appview", "boxes", encodeDid(did), "layout.json");
}

export function bundleLayoutPath(identifier) {
  return join(dataDir(), "boxes", identifier, "layout.json");
}

// The interpreter is code that ships with the server, so it is read from the
// repository, not from DATA_DIR, and kept in memory after the first read.
export const LAYOUT_WASM_PATH = join(ROOT_DIR, "data", "boxes", "layout.wasm");
let layoutWasm = null;

export async function getLayoutWasm() {
  if (!layoutWasm) layoutWasm = await readFile(LAYOUT_WASM_PATH);
  return layoutWasm;
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, "utf-8"));
  } catch {
    return null;
  }
}

async function interpreterFor(path) {
  const layout = await readJson(path);
  if (!layout) return null;
  return { wasm: await getLayoutWasm(), layout };
}

export async function getBoxByDid(did) {
  try {
    return await readFile(boxPath(did));
  } catch {
    return null;
  }
}

export async function putBoxByDid(did, wasm) {
  const path = boxPath(did);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, wasm);
  return path;
}

// Fetch a Box by either a DID, an atproto handle (resolved via handle cache),
// or a legacy username. Returns { wasm, layout } where layout is the sanitized
// spec to pass as input.layout, or null for Boxes that need none. Order:
//   1. appview/boxes/{did}/layout.json          — user's own layout, drawn by
//                                                 the layout interpreter
//   2. appview/boxes/{did}/box.wasm             — per-DID Box from older builds
//   3. legacy data/boxes/{id}/layout.json       — legacy bundle layout
//   4. legacy data/boxes/{id}/box.wasm          — pre-atproto bundle
//   5. legacy data/boxes/{id}.wasm              — pre-atproto single file
//   6. data/boxes/default-atproto.wasm          — if handle resolves to a DID
//                                                 (rich view derived from their
//                                                 Bluesky profile)
//   7. data/boxes/default/box.wasm              — platform generic default
//   8. data/boxes/default.wasm                  — legacy platform default
export async function getBoxAndLayout(identifier) {
  if (!identifier) return null;
  const plain = (wasm) => (wasm ? { wasm, layout: null } : null);

  // Atproto path: a handle resolved to a DID, or a DID directly.
  let resolvedDid = null;
  if (identifier.startsWith("did:")) {
    resolvedDid = identifier;
  } else if (identifier.includes(".")) {
    resolvedDid = await getDidForHandle(identifier);
  }
  if (resolvedDid) {
    const custom = await interpreterFor(layoutPath(resolvedDid));
    if (custom) return custom;
    const old = await getBoxByDid(resolvedDid);
    if (old) return plain(old);
  }

  // Legacy per-user bundle, then single file. A DID never names a bundle.
  if (!identifier.startsWith("did:")) {
    const bundle = await interpreterFor(bundleLayoutPath(identifier));
    if (bundle) return bundle;
    for (const p of [join(dataDir(), "boxes", identifier, "box.wasm"), join(dataDir(), "boxes", `${identifier}.wasm`)]) {
      try {
        return plain(await readFile(p));
      } catch {
        // fall through
      }
    }
  }

  // Atproto-aware default — only for identifiers that resolved to a DID.
  // Gives Bluesky users a rich derived view without any customization.
  if (resolvedDid) {
    try {
      return plain(await readFile(join(dataDir(), "boxes", "default-atproto.wasm")));
    } catch {
      // fall through to generic default
    }
  }

  // Platform generic defaults.
  for (const p of [join(dataDir(), "boxes", "default", "box.wasm"), join(dataDir(), "boxes", "default.wasm")]) {
    try {
      return plain(await readFile(p));
    } catch {
      // fall through
    }
  }
  return null;
}

// The Box binary alone, for callers that only serve bytes (GET /box.wasm).
export async function getBoxForIdentifier(identifier) {
  const hit = await getBoxAndLayout(identifier);
  return hit ? hit.wasm : null;
}
