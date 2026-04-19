// Permission checks for external agent API calls. Grants are records of type
// com.linkbox.agent.permissionSet published by the page owner — each points
// to an agent's DID and declares the scopes that agent may invoke.
//
// Phase 13G uses a simplified transport (X-Agent-Did header). Phase 14 will
// upgrade to DPoP-bound OAuth access tokens; the permission logic here is
// unchanged when that happens.

import { listRecordsForDid } from "./cache.js";

const AGENT_INVOKE_RPC = "rpc:com.linkbox.agent.invoke";

export async function listGrantsForOwner(ownerDid) {
  return await listRecordsForDid("com.linkbox.agent.permissionSet", ownerDid);
}

// Finds the record whose record.agentDid matches the calling agent.
export async function findGrantForAgent(ownerDid, agentDid) {
  const grants = await listGrantsForOwner(ownerDid);
  for (const { record } of grants) {
    if (record?.agentDid === agentDid) return record;
  }
  return null;
}

export function isGrantValid(grant, now = new Date()) {
  if (!grant) return false;
  if (grant.expiresAt) {
    const expiry = new Date(grant.expiresAt);
    if (now > expiry) return false;
  }
  return true;
}

// Does a granted scope string cover a requested scope string?
// Exact match, wildcard ("*"), or scope-without-query-params covering
// scope-with-query-params for the same base are all accepted.
export function scopeCovers(granted, requested) {
  if (!granted) return false;
  if (granted === "*") return true;
  if (granted === requested) return true;

  const [gBase, gQuery] = granted.split("?");
  const [rBase, rQuery] = requested.split("?");
  if (gBase !== rBase) return false;

  // Granted has no query → covers any query for same base.
  if (!gQuery) return true;
  // Both have queries — require all granted query params to match.
  if (!rQuery) return false;
  const gParams = new URLSearchParams(gQuery);
  const rParams = new URLSearchParams(rQuery);
  for (const [k, v] of gParams) {
    if (rParams.get(k) !== v) return false;
  }
  return true;
}

// Full authorization check for an agent invoking a skill on the owner's Box.
// Returns { ok: true } or { ok: false, reason }.
export async function checkAgentCanInvoke({ ownerDid, agentDid, actorId, now = new Date() }) {
  if (!ownerDid || !agentDid) {
    return { ok: false, reason: "missing ownerDid or agentDid" };
  }
  const grant = await findGrantForAgent(ownerDid, agentDid);
  if (!grant) return { ok: false, reason: "no grant: agent is not authorized" };
  if (!isGrantValid(grant, now)) return { ok: false, reason: "grant expired" };

  const requested = actorId
    ? `${AGENT_INVOKE_RPC}?actorId=${actorId}`
    : AGENT_INVOKE_RPC;
  for (const scope of grant.scopes || []) {
    if (scopeCovers(scope, requested)) return { ok: true, grant };
  }
  return { ok: false, reason: "scope not authorized" };
}
