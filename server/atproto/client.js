// AtpAgent + handle/DID resolution wrapper. All @atproto/api imports are isolated
// to this module so the rest of the codebase sees a small, stable surface.

import { AtpAgent } from '@atproto/api';

// --- handle/DID resolution --------------------------------------------------

// Best-effort handle -> DID resolver. Tries DNS TXT (_atproto.<handle>) via
// Cloudflare DoH first, then falls back to https://<handle>/.well-known/atproto-did.
// Returns a did string (e.g. "did:plc:abc...") or null.
export async function resolveHandle(handle) {
  if (!handle || typeof handle !== 'string') return null;
  const normalized = handle.replace(/^@/, '').toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*\.[a-z][a-z0-9.-]*$/.test(normalized)) return null;

  const dns = await tryDnsResolve(normalized);
  if (dns) return dns;
  return tryWellKnownResolve(normalized);
}

async function tryDnsResolve(handle) {
  try {
    const url = `https://cloudflare-dns.com/dns-query?name=_atproto.${encodeURIComponent(handle)}&type=TXT`;
    const res = await fetch(url, { headers: { accept: 'application/dns-json' } });
    if (!res.ok) return null;
    const data = await res.json();
    for (const answer of data.Answer || []) {
      if (answer.type !== 16) continue;
      const raw = String(answer.data).replace(/^"/, '').replace(/"$/, '');
      const match = raw.match(/did=([a-z0-9:._-]+)/i);
      if (match) return match[1];
    }
  } catch {
    // fall through
  }
  return null;
}

async function tryWellKnownResolve(handle) {
  try {
    const res = await fetch(`https://${handle}/.well-known/atproto-did`, {
      headers: { accept: 'text/plain' },
    });
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    if (text.startsWith('did:')) return text;
  } catch {
    // fall through
  }
  return null;
}

// --- DID document resolution ------------------------------------------------

// Returns the DID document JSON for a did:plc or did:web, or null.
export async function resolveDidDocument(did) {
  if (!did || typeof did !== 'string') return null;
  try {
    if (did.startsWith('did:plc:')) {
      const res = await fetch(`https://plc.directory/${encodeURIComponent(did)}`);
      if (!res.ok) return null;
      return res.json();
    }
    if (did.startsWith('did:web:')) {
      // did:web:example.com  -> https://example.com/.well-known/did.json
      // did:web:example.com:users:alice -> https://example.com/users/alice/did.json
      const rest = did.slice('did:web:'.length);
      const parts = rest.split(':').map(decodeURIComponent);
      const host = parts.shift();
      const path = parts.length ? `/${parts.join('/')}/did.json` : '/.well-known/did.json';
      const res = await fetch(`https://${host}${path}`);
      if (!res.ok) return null;
      return res.json();
    }
  } catch {
    return null;
  }
  return null;
}

// Extracts the user's PDS URL from a DID document.
// Looks for service with id "#atproto_pds" and type "AtprotoPersonalDataServer".
export function pdsUrlFromDidDoc(doc) {
  if (!doc || !Array.isArray(doc.service)) return null;
  for (const svc of doc.service) {
    if (!svc) continue;
    const id = String(svc.id || '');
    if (id === '#atproto_pds' || id.endsWith('#atproto_pds')) {
      return svc.serviceEndpoint || null;
    }
    if (svc.type === 'AtprotoPersonalDataServer') {
      return svc.serviceEndpoint || null;
    }
  }
  return null;
}

// Convenience: handle -> { did, handle, pdsUrl } or null.
export async function resolveIdentity(handle) {
  const did = await resolveHandle(handle);
  if (!did) return null;
  const doc = await resolveDidDocument(did);
  if (!doc) return null;
  const pdsUrl = pdsUrlFromDidDoc(doc);
  if (!pdsUrl) return null;
  return { did, handle, pdsUrl };
}

// --- agent factory ----------------------------------------------------------

// Returns a read-only AtpAgent pointed at the given PDS (no authentication).
// Use for public record reads, bluesky.actor.profile, etc.
export function createPublicAgent(pdsUrl) {
  return new AtpAgent({ service: pdsUrl });
}

// Placeholder for an authenticated agent. Full OAuth/DPoP wiring arrives in Phase 13B.
export function createAuthenticatedAgent(session) {
  const agent = new AtpAgent({ service: session.pdsUrl });
  if (session.accessJwt && session.refreshJwt) {
    agent.resumeSession({
      did: session.did,
      handle: session.handle,
      accessJwt: session.accessJwt,
      refreshJwt: session.refreshJwt,
      active: true,
    });
  }
  return agent;
}

// --- XRPC fetch helpers -----------------------------------------------------

// Fetches a single record from a user's PDS by (did, collection, rkey).
// Returns the record value, or null on error.
export async function getRecord(pdsUrl, did, collection, rkey) {
  const url = new URL(`${pdsUrl.replace(/\/$/, '')}/xrpc/com.atproto.repo.getRecord`);
  url.searchParams.set('repo', did);
  url.searchParams.set('collection', collection);
  url.searchParams.set('rkey', rkey);
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = await res.json();
    return data.value || null;
  } catch {
    return null;
  }
}

// Lists all records in a collection for a repo. Returns array of { uri, cid, value }.
export async function listRecords(pdsUrl, did, collection, { limit = 100, cursor } = {}) {
  const url = new URL(`${pdsUrl.replace(/\/$/, '')}/xrpc/com.atproto.repo.listRecords`);
  url.searchParams.set('repo', did);
  url.searchParams.set('collection', collection);
  url.searchParams.set('limit', String(Math.min(100, Math.max(1, limit))));
  if (cursor) url.searchParams.set('cursor', cursor);
  try {
    const res = await fetch(url);
    if (!res.ok) return { records: [], cursor: null };
    const data = await res.json();
    return { records: data.records || [], cursor: data.cursor || null };
  } catch {
    return { records: [], cursor: null };
  }
}
