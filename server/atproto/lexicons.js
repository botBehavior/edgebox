// Serves the edgeBox lexicon JSON documents. Lets tools discover schemas by
// NSID (e.g. curl https://edgebox.com/xrpc/com.edgebox.matter.post).
//
// Lexicon authority for com.edgebox.* is published via DNS TXT on
// _lexicon.com.edgebox.* — these files are the schema sources.

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LEXICONS_ROOT = path.resolve(__dirname, '..', '..', 'lexicons');

let cache = null;

// Loads all lexicon documents from disk and returns a Map<nsid, doc>.
// Cached after first call; pass { reload: true } to invalidate.
export async function loadLexicons({ reload = false } = {}) {
  if (cache && !reload) return cache;
  const map = new Map();
  await walk(LEXICONS_ROOT, map);
  cache = map;
  return map;
}

async function walk(dir, map) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      await walk(full, map);
    } else if (entry.isFile() && entry.name.endsWith('.json')) {
      try {
        const doc = JSON.parse(await readFile(full, 'utf8'));
        if (doc && typeof doc.id === 'string') map.set(doc.id, doc);
      } catch {
        // skip invalid JSON
      }
    }
  }
}

// List all known edgeBox NSIDs.
export async function listLexiconIds() {
  const map = await loadLexicons();
  return Array.from(map.keys()).sort();
}

// Fetch a single lexicon document by NSID.
export async function getLexicon(nsid) {
  const map = await loadLexicons();
  return map.get(nsid) || null;
}

// Simple structural sanity check — every lexicon must declare lexicon:1, id, and defs.main.
export function validateLexicon(doc) {
  if (!doc || typeof doc !== 'object') return 'not an object';
  if (doc.lexicon !== 1) return 'lexicon field must be 1';
  if (typeof doc.id !== 'string' || !doc.id.includes('.')) return 'id must be an NSID';
  if (!doc.defs || typeof doc.defs !== 'object') return 'missing defs';
  if (!doc.defs.main) return 'missing defs.main';
  return null;
}
