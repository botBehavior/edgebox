// Record writes against a user's PDS, authenticated with a session's access
// token. Phase 13B tokens are bearer JWTs from com.atproto.server.createSession.
// Phase 13G will swap this for DPoP-bound OAuth access tokens — the call-site
// shape doesn't change.
//
// Access tokens are short-lived (~10 minutes on bsky.social). On an
// "expired token" response we transparently refresh via refreshSession and
// retry once; the call-site never sees the expiration.

import { refreshAtprotoSession } from "../oauth.js";

function isTokenExpired(status, msg) {
  const m = String(msg || "").toLowerCase();
  return (status === 400 || status === 401) &&
    (m.includes("expired") || m.includes("invalidtoken") || m.includes("invalid_token"));
}

async function xrpcWrite(session, endpoint, body) {
  const url = `${session.pdsUrl.replace(/\/$/, "")}/xrpc/${endpoint}`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${session.accessJwt}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    return { ok: false, error: `network error: ${err.message}` };
  }
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg, _data: data };
  }
  return { ok: true, _data: data };
}

async function withRefresh(session, fn) {
  if (!session?.accessJwt) return { ok: false, error: "no session token (unauthenticated)" };
  if (!session.pdsUrl || !session.did) return { ok: false, error: "session missing pdsUrl or did" };
  let result = await fn(session);
  if (!result.ok && isTokenExpired(result.status, result.error)) {
    const refreshed = await refreshAtprotoSession(session);
    if (refreshed) {
      // Retry once with the fresh token.
      result = await fn(refreshed);
    }
  }
  return result;
}

export async function putRecordForSession(session, collection, rkey, record) {
  const stamped = { ...record };
  if (!stamped.$type) stamped.$type = collection;
  const res = await withRefresh(session, (s) => xrpcWrite(s, "com.atproto.repo.putRecord", {
    repo: s.did, collection, rkey, record: stamped,
  }));
  if (!res.ok) return { ok: false, status: res.status, error: res.error };
  return { ok: true, uri: res._data?.uri, cid: res._data?.cid };
}

// Delete a record. Same auth requirements; used for unpublish / uninstall flows.
export async function deleteRecordForSession(session, collection, rkey) {
  const res = await withRefresh(session, (s) => xrpcWrite(s, "com.atproto.repo.deleteRecord", {
    repo: s.did, collection, rkey,
  }));
  if (!res.ok) return { ok: false, status: res.status, error: res.error };
  return { ok: true };
}
