// Layout reader. Source of truth is a com.edgebox.box.layout record in the
// user's PDS; the AppView cache is the hot read path. Falls back to the
// legacy data/layouts/{id}.json fixture for pre-atproto accounts.

import { readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { getRecord, getDidForHandle } from "./cache.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..", "..");

function dataDir() {
  return process.env.DATA_DIR || join(ROOT_DIR, "data");
}

// Reads the layout spec record from the AppView cache for a given DID.
// Strips out atproto metadata (if any) and returns the layout shape the
// codegen expects. Returns null on miss.
export async function getLayoutForDid(did) {
  const rec = await getRecord("com.edgebox.box.layout", did, "self");
  if (!rec) return null;
  return sanitizeLayout(rec);
}

// Resolves an identifier to a layout. Accepts:
//   - an atproto handle (alice.test) — resolved via handle cache
//   - a DID (did:plc:...) — direct cache lookup
//   - a legacy username (alice) — reads data/layouts/alice.json
export async function getLayoutForIdentifier(identifier) {
  if (!identifier) return null;

  if (identifier.startsWith("did:")) {
    return await getLayoutForDid(identifier);
  }

  if (identifier.includes(".")) {
    const did = await getDidForHandle(identifier);
    if (did) {
      const viaAtproto = await getLayoutForDid(did);
      if (viaAtproto) return viaAtproto;
    }
  }

  // Legacy fallback.
  try {
    const raw = await readFile(
      join(dataDir(), "layouts", `${identifier}.json`),
      "utf-8",
    );
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function sanitizeLayout(rec) {
  // The record shape already matches what the codegen expects; drop $type
  // and atproto bookkeeping fields the compiler doesn't read.
  const { $type, updatedAt, ...rest } = rec;
  return rest;
}
