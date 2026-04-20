// Compiled Box binaries live in the AppView cache, keyed by DID. This is a
// derived artifact (function of layout + manifest + SDK version), not user
// data — users in other AppViews would recompile from the layout record.
//
// Layout on disk:
//   data/appview/boxes/{encoded-did}/box.wasm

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
// or a legacy username. Fallback order:
//   1. appview/boxes/{did}/box.wasm             — user compiled their own layout
//   2. legacy data/boxes/{id}/box.wasm          — pre-atproto bundle
//   3. legacy data/boxes/{id}.wasm              — pre-atproto single file
//   4. data/boxes/default-atproto.wasm          — if handle resolves to a DID
//                                                 (rich view derived from their
//                                                 Bluesky profile)
//   5. data/boxes/default/box.wasm              — platform generic default
//   6. data/boxes/default.wasm                  — legacy platform default
export async function getBoxForIdentifier(identifier) {
  if (!identifier) return null;

  // 1. Atproto path — resolve handle to DID, read from AppView cache.
  let resolvedDid = null;
  if (identifier.includes(".")) {
    resolvedDid = await getDidForHandle(identifier);
    if (resolvedDid) {
      const appviewHit = await getBoxByDid(resolvedDid);
      if (appviewHit) return appviewHit;
    }
  }

  // 2. DID directly.
  if (identifier.startsWith("did:")) {
    resolvedDid = identifier;
    const hit = await getBoxByDid(identifier);
    if (hit) return hit;
  }

  // 3. Legacy per-user bundle.
  try {
    return await readFile(join(dataDir(), "boxes", identifier, "box.wasm"));
  } catch {
    // fall through
  }

  // 4. Legacy single-file format.
  try {
    return await readFile(join(dataDir(), "boxes", `${identifier}.wasm`));
  } catch {
    // fall through
  }

  // 5. Atproto-aware default — only for identifiers that resolved to a DID.
  // Gives Bluesky users a rich derived view without any customization.
  if (resolvedDid) {
    try {
      return await readFile(join(dataDir(), "boxes", "default-atproto.wasm"));
    } catch {
      // fall through to generic default
    }
  }

  // 6. Platform generic defaults.
  try {
    return await readFile(join(dataDir(), "boxes", "default", "box.wasm"));
  } catch {
    // fall through
  }
  try {
    return await readFile(join(dataDir(), "boxes", "default.wasm"));
  } catch {
    return null;
  }
}
