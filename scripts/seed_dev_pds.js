#!/usr/bin/env node
// Seeds the local dev PDS with edgeBox test fixtures.
// Creates DIDs for alice/dist/govspiders/claude_agent, then writes an
// initial app.bsky.actor.profile + com.edgebox.box.layout record for each.
//
// Usage:
//   bash deploy/dev-pds/up.sh          # start PDS first
//   node scripts/seed_dev_pds.js       # defaults to http://localhost:2583
//
// The PDS admin password is read from deploy/dev-pds/.env.

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const PDS_URL = process.env.PDS_URL || 'http://localhost:2583';
const ACCOUNT_PASSWORD = 'edgebox-dev-password';

const FIXTURES = [
  {
    handle: 'alice.test',
    email: 'alice@edgebox.test',
    displayName: 'Alice Johnson',
    description: 'Designer, developer, and digital creator. Building things that matter.',
    links: [
      { label: 'My Portfolio', url: 'https://alicejohnson.dev' },
      { label: 'GitHub', url: 'https://github.com/alice' },
    ],
  },
  {
    handle: 'dist.test',
    email: 'dist@edgebox.test',
    displayName: 'dist',
    description: 'Platform distribution account — seeds built-in actors.',
    links: [],
  },
  {
    handle: 'govspiders.test',
    email: 'govspiders@edgebox.test',
    displayName: 'govspiders',
    description: 'Test fixture account.',
    links: [],
  },
  {
    handle: 'claude-agent.test',
    email: 'claude-agent@edgebox.test',
    displayName: 'claude_agent',
    description: 'External agent fixture.',
    links: [],
  },
];

const DEFAULT_LAYOUT = {
  boxType: 'personal',
  grid: { columns: 12, gap: '1rem' },
  layout: [],
};

async function readDotEnv() {
  try {
    const raw = await readFile(path.resolve(REPO_ROOT, 'deploy/dev-pds/.env'), 'utf8');
    const entries = {};
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) entries[m[1]] = m[2];
    }
    return entries;
  } catch {
    return {};
  }
}

// Minimal XRPC call against the dev PDS. Throws on non-2xx with the PDS's
// error message so callers can log it.
async function xrpc(method, { body, token } = {}) {
  const res = await fetch(`${PDS_URL.replace(/\/$/, '')}/xrpc/${method}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body ?? {}),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) {
    throw new Error(data?.message || data?.error || `HTTP ${res.status}`);
  }
  return data;
}

async function ensureAccount(fixture) {
  try {
    // Try to login first — account may already exist from a prior seed.
    const session = await xrpc('com.atproto.server.createSession', {
      body: { identifier: fixture.handle, password: ACCOUNT_PASSWORD },
    });
    console.log(`  [reuse]   ${fixture.handle} -> ${session.did}`);
    return session;
  } catch {
    // Fall through to create.
  }

  const session = await xrpc('com.atproto.server.createAccount', {
    body: { email: fixture.email, handle: fixture.handle, password: ACCOUNT_PASSWORD },
  });
  console.log(`  [created] ${fixture.handle} -> ${session.did}`);
  return session;
}

function putRecord(session, collection, record, label) {
  return xrpc('com.atproto.repo.putRecord', {
    token: session.accessJwt,
    body: { repo: session.did, collection, rkey: 'self', record: { $type: collection, ...record } },
  }).catch((err) => console.warn(`    ${label} write failed: ${err.message}`));
}

async function seedFixture(fixture) {
  const session = await ensureAccount(fixture);

  // app.bsky.actor.profile — reused for basic profile data.
  await putRecord(session, 'app.bsky.actor.profile', {
    displayName: fixture.displayName,
    description: fixture.description,
  }, 'profile');

  // com.edgebox.profile — link list.
  if (fixture.links && fixture.links.length) {
    await putRecord(session, 'com.edgebox.profile', {
      links: fixture.links,
      updatedAt: new Date().toISOString(),
    }, 'edgebox.profile');
  }

  // com.edgebox.box.layout — empty layout stub.
  await putRecord(session, 'com.edgebox.box.layout', {
    ...DEFAULT_LAYOUT,
    updatedAt: new Date().toISOString(),
  }, 'box.layout');
}

async function main() {
  await readDotEnv(); // loaded but not needed for per-user auth (we have password)

  console.log(`[seed] PDS ${PDS_URL}`);
  console.log(`[seed] seeding ${FIXTURES.length} fixtures...\n`);

  for (const fixture of FIXTURES) {
    try {
      await seedFixture(fixture);
    } catch (err) {
      console.error(`  [fail]    ${fixture.handle}: ${err.message}`);
      if (process.env.DEBUG) console.error(err);
    }
  }

  console.log('\n[seed] done.');
  console.log(`Password for every fixture: ${ACCOUNT_PASSWORD}`);
}

main().catch((err) => {
  console.error('[seed] fatal', err);
  process.exit(1);
});
