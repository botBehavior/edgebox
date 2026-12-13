// atproto authentication. Phase 13B uses com.atproto.server.createSession
// (handle + password/app-password) for simplicity. Phase 13G upgrades the
// user-facing flow to full OAuth 2.1 + DPoP and makes this module the
// OAuth-client host.
//
// The agent API always uses the richer OAuth+DPoP path (added in 13G), so the
// "legacy" session API here is only for first-party interactive logins.

import { resolveIdentity } from "./atproto/client.js";

// Network timeout for PDS calls made during an interactive login.
const LOGIN_TIMEOUT_MS = 15_000;

async function xrpc(pdsUrl, method, { query, body, token } = {}) {
  const url = new URL(`${pdsUrl.replace(/\/$/, "")}/xrpc/${method}`);
  for (const [k, v] of Object.entries(query || {})) url.searchParams.set(k, v);
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(url.href, {
    method: body !== undefined ? "POST" : "GET",
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON body */ }
  return { status: res.status, ok: res.ok, data };
}

// Attempts an atproto login given a handle and password (or app-password).
// Talks XRPC directly (com.atproto.server.createSession) — no SDK needed.
// Returns a session-ready object on success, or throws with a coded error:
//   'handle_not_found'     — DID/PDS could not be resolved from the handle
//   'invalid_credentials'  — PDS rejected the credentials
//   'pds_unreachable'      — network error reaching the PDS
export async function loginWithHandle(handle, password) {
  const identity = await resolveIdentity(handle);
  if (!identity) {
    throw new Error("handle_not_found");
  }

  let result;
  try {
    result = await xrpc(identity.pdsUrl, "com.atproto.server.createSession", {
      body: { identifier: handle, password },
    });
  } catch {
    throw new Error("pds_unreachable");
  }
  if (result.status === 400 || result.status === 401) throw new Error("invalid_credentials");
  const session = result.data;
  if (!result.ok || !session?.did || !session?.accessJwt || !session?.refreshJwt) {
    throw new Error("pds_unreachable");
  }
  // The PDS must agree with the DID we resolved from the handle; otherwise a
  // hostile or misconfigured PDS could mint a session for someone else's DID.
  if (session.did !== identity.did) {
    throw new Error("invalid_credentials");
  }

  // Optionally enrich with display name from app.bsky.actor.profile.
  let displayName = null;
  try {
    const profile = await xrpc(identity.pdsUrl, "com.atproto.repo.getRecord", {
      query: { repo: session.did, collection: "app.bsky.actor.profile", rkey: "self" },
      token: session.accessJwt,
    });
    if (profile.ok) displayName = profile.data?.value?.displayName || null;
  } catch {
    // no profile record yet; leave displayName null
  }

  return {
    did: session.did,
    handle: session.handle || handle,
    pdsUrl: identity.pdsUrl,
    accessJwt: session.accessJwt,
    refreshJwt: session.refreshJwt,
    displayName,
  };
}

// Exchanges a session's refreshJwt for a fresh accessJwt via the PDS's
// com.atproto.server.refreshSession endpoint, updates the persisted
// session file, and returns the refreshed session object. Returns null
// on failure (e.g. refresh token itself expired — user must re-login).
export async function refreshAtprotoSession(session) {
  if (!session?.refreshJwt || !session?.pdsUrl) return null;
  const url = `${session.pdsUrl.replace(/\/$/, "")}/xrpc/com.atproto.server.refreshSession`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${session.refreshJwt}` },
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let data = null;
  try { data = await res.json(); } catch { return null; }
  if (!data?.accessJwt || !data?.refreshJwt) return null;
  const { updateSession } = await import("./auth.js");
  const refreshed = {
    ...session,
    did: data.did || session.did,
    handle: data.handle || session.handle,
    accessJwt: data.accessJwt,
    refreshJwt: data.refreshJwt,
  };
  if (session.sessionId) {
    await updateSession(session.sessionId, refreshed);
  }
  return refreshed;
}

// A minimal stub of our OAuth client metadata document. Served at
// /oauth/client-metadata.json. Phase 13G fills in scopes/keys/redirects.
export function clientMetadata(origin) {
  const base = origin.replace(/\/$/, "");
  return {
    client_id: `${base}/oauth/client-metadata.json`,
    client_name: "edgeBox",
    client_uri: base,
    redirect_uris: [`${base}/oauth/callback`],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    scope: "atproto transition:generic",
    token_endpoint_auth_method: "none",
    application_type: "web",
    dpop_bound_access_tokens: true,
    // Placeholder until Phase 13G wires the real OAuth flow.
    _status: "phase-13G-pending",
  };
}
