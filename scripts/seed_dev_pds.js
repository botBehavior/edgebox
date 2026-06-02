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
import { AtpAgent } from '@atproto/api';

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

async function ensureAccount(agent, fixture) {
  try {
    // Try to login first — account may already exist from a prior seed.
    await agent.login({ identifier: fixture.handle, password: ACCOUNT_PASSWORD });
    console.log(`  [reuse]   ${fixture.handle} -> ${agent.session.did}`);
    return agent.session;
  } catch {
    // Fall through to create.
  }

  const res = await agent.api.com.atproto.server.createAccount({
    email: fixture.email,
    handle: fixture.handle,
    password: ACCOUNT_PASSWORD,
  });
  const session = {
    did: res.data.did,
    handle: res.data.handle,
    accessJwt: res.data.accessJwt,
    refreshJwt: res.data.refreshJwt,
  };
  await agent.resumeSession(session);
  console.log(`  [created] ${fixture.handle} -> ${session.did}`);
  return session;
}

async function seedFixture(fixture) {
  const agent = new AtpAgent({ service: PDS_URL });
  await ensureAccount(agent, fixture);

  // app.bsky.actor.profile — reused for basic profile data.
  await agent.api.com.atproto.repo.putRecord({
    repo: agent.session.did,
    collection: 'app.bsky.actor.profile',
    rkey: 'self',
    record: {
      $type: 'app.bsky.actor.profile',
      displayName: fixture.displayName,
      description: fixture.description,
    },
  }).catch((err) => console.warn(`    profile write failed: ${err.message}`));

  // com.edgebox.profile — link list.
  if (fixture.links && fixture.links.length) {
    await agent.api.com.atproto.repo.putRecord({
      repo: agent.session.did,
      collection: 'com.edgebox.profile',
      rkey: 'self',
      record: {
        $type: 'com.edgebox.profile',
        links: fixture.links,
        updatedAt: new Date().toISOString(),
      },
    }).catch((err) => console.warn(`    edgebox.profile write failed: ${err.message}`));
  }

  // com.edgebox.box.layout — empty layout stub.
  await agent.api.com.atproto.repo.putRecord({
    repo: agent.session.did,
    collection: 'com.edgebox.box.layout',
    rkey: 'self',
    record: {
      $type: 'com.edgebox.box.layout',
      ...DEFAULT_LAYOUT,
      updatedAt: new Date().toISOString(),
    },
  }).catch((err) => console.warn(`    box.layout write failed: ${err.message}`));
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
