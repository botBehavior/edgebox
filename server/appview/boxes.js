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
// or a legacy username. Fallback order: appview/boxes/{did} -> legacy
// data/boxes/{id}/box.wasm -> data/boxes/{id}.wasm -> default.
export async function getBoxForIdentifier(identifier) {
  if (!identifier) return null;

  // 1. Atproto path — resolve handle to DID, read from AppView cache.
  if (identifier.includes(".")) {
    const did = await getDidForHandle(identifier);
    if (did) {
      const appviewHit = await getBoxByDid(did);
      if (appviewHit) return appviewHit;
    }
  }

  // 2. DID directly.
  if (identifier.startsWith("did:")) {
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

  // 5. Platform defaults.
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
