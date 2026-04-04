import { readFile, writeFile, mkdir, readdir, stat, access } from "node:fs/promises";
import { resolve } from "node:path";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || join(__dirname, "..", "data");

/**
 * Read a user's profile data from disk.
 * @param {string} username
 * @returns {Promise<Object|null>} Parsed profile object, or null if not found
 */
export async function getProfile(username) {
  try {
    const raw = await readFile(join(DATA_DIR, "profiles", `${username}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Read a user's compiled Box wasm from disk.
 * Falls back to default.wasm if the user doesn't have a per-user box.
 * @param {string} username
 * @returns {Promise<Buffer|null>} Wasm bytes, or null if neither user nor default box exists
 */
/**
 * Read a user's layout spec from disk.
 * @param {string} username
 * @returns {Promise<Object|null>} Parsed layout object, or null if not found
 */
export async function getLayout(username) {
  try {
    const raw = await readFile(join(DATA_DIR, "layouts", `${username}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * Save a user's layout spec to disk.
 * @param {string} username
 * @param {Object} layoutSpec
 */
export async function saveLayout(username, layoutSpec) {
  await mkdir(join(DATA_DIR, "layouts"), { recursive: true });
  await writeFile(
    join(DATA_DIR, "layouts", `${username}.json`),
    JSON.stringify(layoutSpec, null, 2),
    "utf-8"
  );
}

export async function saveProfile(username, profileData) {
  await mkdir(join(DATA_DIR, "profiles"), { recursive: true });
  await writeFile(
    join(DATA_DIR, "profiles", `${username}.json`),
    JSON.stringify(profileData, null, 2),
    "utf-8"
  );
}

export async function getUser(username) {
  try {
    const raw = await readFile(join(DATA_DIR, "users", `${username}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function saveUser(username, userData) {
  await mkdir(join(DATA_DIR, "users"), { recursive: true });
  await writeFile(
    join(DATA_DIR, "users", `${username}.json`),
    JSON.stringify(userData, null, 2),
    "utf-8"
  );
}

export async function listProfiles() {
  try {
    const dir = join(DATA_DIR, "profiles");
    const files = await readdir(dir);
    const profiles = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      try {
        const raw = await readFile(join(dir, file), "utf-8");
        profiles.push(JSON.parse(raw));
      } catch { /* skip malformed */ }
    }
    return profiles;
  } catch {
    return [];
  }
}

export async function addPost(username, post) {
  const profile = await getProfile(username);
  if (!profile) throw new Error(`Profile not found: ${username}`);
  profile.posts.push(post);
  await saveProfile(username, profile);
  return profile;
}

export async function getSubscriptions(username) {
  try {
    const raw = await readFile(join(DATA_DIR, "subscriptions", `${username}.json`), "utf-8");
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

export async function saveSubscriptions(username, list) {
  await mkdir(join(DATA_DIR, "subscriptions"), { recursive: true });
  await writeFile(
    join(DATA_DIR, "subscriptions", `${username}.json`),
    JSON.stringify(list, null, 2),
    "utf-8"
  );
}

export async function subscribe(username, target) {
  const subs = await getSubscriptions(username);
  if (!subs.includes(target)) {
    subs.push(target);
    await saveSubscriptions(username, subs);
  }
  return subs;
}

export async function unsubscribe(username, target) {
  const subs = await getSubscriptions(username);
  const filtered = subs.filter((s) => s !== target);
  await saveSubscriptions(username, filtered);
  return filtered;
}

export async function getAggregatedFeed(username) {
  const subs = await getSubscriptions(username);
  const posts = [];
  for (const sub of subs) {
    const profile = await getProfile(sub);
    if (!profile) continue;
    for (const post of profile.posts || []) {
      posts.push({
        ...post,
        username: profile.username,
        displayName: profile.displayName,
      });
    }
  }
  posts.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return posts.slice(0, 50);
}

export async function getBox(username) {
  // Try bundle format first (directory with box.wasm)
  try {
    return await readFile(join(DATA_DIR, "boxes", username, "box.wasm"));
  } catch { /* not a bundle */ }
  // Fall back to single file format
  try {
    return await readFile(join(DATA_DIR, "boxes", `${username}.wasm`));
  } catch { /* not found */ }
  // Fall back to default (bundle then single file)
  try {
    return await readFile(join(DATA_DIR, "boxes", "default", "box.wasm"));
  } catch { /* no default bundle */ }
  try {
    return await readFile(join(DATA_DIR, "boxes", "default.wasm"));
  } catch {
    return null;
  }
}

// --- Marketplace ---

const MARKETPLACE_DIR = join(DATA_DIR, "marketplace");

export async function getCatalog() {
  try {
    const raw = await readFile(join(MARKETPLACE_DIR, "_catalog.json"), "utf-8");
    const parsed = JSON.parse(raw);
    // Handle both array format and {items:[]} format
    if (Array.isArray(parsed)) return { items: parsed };
    return parsed.items ? parsed : { items: [], ...parsed };
  } catch {
    return { items: [] };
  }
}

export async function saveCatalog(catalog) {
  await mkdir(MARKETPLACE_DIR, { recursive: true });
  await writeFile(
    join(MARKETPLACE_DIR, "_catalog.json"),
    JSON.stringify(catalog, null, 2),
    "utf-8"
  );
}

export async function getCatalogItem(author, id) {
  const catalog = await getCatalog();
  return catalog.items.find((i) => i.author === author && i.id === id) || null;
}

export async function addCatalogItem(item) {
  const catalog = await getCatalog();
  const idx = catalog.items.findIndex((i) => i.author === item.author && i.id === item.id);
  if (idx >= 0) {
    catalog.items[idx] = { ...catalog.items[idx], ...item, updatedAt: new Date().toISOString(), version: (catalog.items[idx].version || 0) + 1 };
  } else {
    catalog.items.push({ ...item, publishedAt: new Date().toISOString(), version: 1, installs: 0 });
  }
  await saveCatalog(catalog);
  return catalog;
}

export async function removeCatalogItem(author, id) {
  const catalog = await getCatalog();
  catalog.items = catalog.items.filter((i) => !(i.author === author && i.id === id));
  await saveCatalog(catalog);
  // Also delete the wasm file
  try {
    const { unlink } = await import("node:fs/promises");
    await unlink(join(MARKETPLACE_DIR, "actors", `${author}_${id}.wasm`));
  } catch { /* file may not exist */ }
  return catalog;
}

export async function getMarketplaceWasm(author, id) {
  try {
    return await readFile(join(MARKETPLACE_DIR, "actors", `${author}_${id}.wasm`));
  } catch {
    return null;
  }
}

export async function saveMarketplaceWasm(author, id, buffer) {
  await mkdir(join(MARKETPLACE_DIR, "actors"), { recursive: true });
  await writeFile(join(MARKETPLACE_DIR, "actors", `${author}_${id}.wasm`), buffer);
}

export async function getUserActorIds(username) {
  try {
    const raw = await readFile(join(DATA_DIR, "boxes", username, "manifest.json"), "utf-8");
    const manifest = JSON.parse(raw);
    return (manifest.actors || []).map((a) => a.id);
  } catch {
    return [];
  }
}

export async function getUserManifest(username) {
  try {
    const raw = await readFile(join(DATA_DIR, "boxes", username, "manifest.json"), "utf-8");
    return JSON.parse(raw);
  } catch {
    return { wasm: "box.wasm", assets: [], actors: [] };
  }
}

export async function getAssetPath(username, assetPath) {
  // Prevent path traversal
  if (!assetPath || assetPath.includes("..")) return null;
  const boxDir = join(DATA_DIR, "boxes", username);
  const fullPath = resolve(boxDir, assetPath);
  // Ensure resolved path is within the box directory
  if (!fullPath.startsWith(resolve(boxDir))) return null;
  try {
    await access(fullPath);
    return fullPath;
  } catch {
    return null;
  }
}
