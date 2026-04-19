// File-backed AppView cache for atproto records. The Jetstream indexer writes
// here; read paths (SSR, feed aggregation) read from here. Keyed by DID +
// collection + rkey.
//
// Layout on disk:
//   data/appview/index/profiles/{did-encoded}.json       — merged profile view
//   data/appview/index/records/{collection}/{did-encoded}/{rkey}.json
//   data/appview/index/handles.json                      — handle -> did map
//
// DIDs are encoded for filesystem safety: colons and slashes become dashes.

import { readFile, writeFile, unlink, mkdir, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..", "..");

// Resolved lazily so tests can override via DATA_DIR env var after module load.
function cacheDir() {
  const data = process.env.DATA_DIR || join(ROOT_DIR, "data");
  return join(data, "appview", "index");
}
// Back-compat export for callers that want the path.
export function getCacheDir() {
  return cacheDir();
}

// Encode a DID for use as a filesystem component. Keeps it reversibly readable.
export function encodeDid(did) {
  return String(did).replace(/[:/\\]/g, "_");
}

async function ensureDir(dir) {
  if (!existsSync(dir)) await mkdir(dir, { recursive: true });
}

// --- records (raw atproto record cache) -------------------------------------

function recordPath(collection, did, rkey) {
  const safeCollection = collection.replace(/[^a-zA-Z0-9.]/g, "_");
  const safeRkey = String(rkey).replace(/[^a-zA-Z0-9.-]/g, "_");
  return join(cacheDir(), "records", safeCollection, encodeDid(did), `${safeRkey}.json`);
}

export async function putRecord(collection, did, rkey, record) {
  const path = recordPath(collection, did, rkey);
  await ensureDir(dirname(path));
  await writeFile(path, JSON.stringify({ did, rkey, indexedAt: new Date().toISOString(), record }, null, 2));
}

export async function getRecord(collection, did, rkey) {
  try {
    const raw = await readFile(recordPath(collection, did, rkey), "utf8");
    return JSON.parse(raw).record;
  } catch {
    return null;
  }
}

export async function deleteRecord(collection, did, rkey) {
  try {
    await unlink(recordPath(collection, did, rkey));
  } catch {
    // already gone
  }
}

export async function listRecordsForDid(collection, did) {
  const safeCollection = collection.replace(/[^a-zA-Z0-9.]/g, "_");
  const dir = join(cacheDir(), "records", safeCollection, encodeDid(did));
  try {
    const files = await readdir(dir);
    const out = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(dir, file), "utf8");
        const parsed = JSON.parse(raw);
        out.push({ rkey: file.slice(0, -5), record: parsed.record, indexedAt: parsed.indexedAt });
      } catch {
        // skip malformed
      }
    }
    return out;
  } catch {
    return [];
  }
}

// --- handles (handle -> did resolution cache) -------------------------------
//
// Read/written fresh from disk each call. The map is small (O(users)) and
// called only on cache-miss paths, so the on-disk round-trip cost is noise.

async function loadHandles() {
  try {
    const raw = await readFile(join(cacheDir(), "handles.json"), "utf8");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

async function persistHandles(map) {
  await ensureDir(cacheDir());
  await writeFile(join(cacheDir(), "handles.json"), JSON.stringify(map, null, 2));
}

export async function cacheHandleMapping(handle, did) {
  const map = await loadHandles();
  if (map[handle] !== did) {
    map[handle] = did;
    await persistHandles(map);
  }
}

export async function getDidForHandle(handle) {
  const map = await loadHandles();
  return map[handle] || null;
}

export async function invalidateHandle(handle) {
  const map = await loadHandles();
  if (map[handle]) {
    delete map[handle];
    await persistHandles(map);
  }
}

// --- profile (merged view of app.bsky.actor.profile + com.linkbox.profile) --

function profileViewPath(did) {
  return join(cacheDir(), "profiles", `${encodeDid(did)}.json`);
}

export async function putProfileView(did, view) {
  const path = profileViewPath(did);
  await ensureDir(dirname(path));
  await writeFile(path, JSON.stringify(view, null, 2));
}

export async function getProfileView(did) {
  try {
    const raw = await readFile(profileViewPath(did), "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

// Rebuilds the merged profile view from the two source records.
export async function rebuildProfileView(did, handle = null) {
  const bsky = await getRecord("app.bsky.actor.profile", did, "self");
  const linkbox = await getRecord("com.linkbox.profile", did, "self");
  if (!bsky && !linkbox) return null;
  const view = {
    did,
    handle,
    displayName: bsky?.displayName || null,
    description: bsky?.description || null,
    avatarRef: bsky?.avatar || null,
    bannerRef: bsky?.banner || null,
    links: linkbox?.links || [],
    accentColor: linkbox?.accentColor || null,
    themePreset: linkbox?.themePreset || null,
    updatedAt: new Date().toISOString(),
  };
  await putProfileView(did, view);
  return view;
}
