// Record writes against a user's PDS, authenticated with a session's access
// token. Phase 13B tokens are bearer JWTs from com.atproto.server.createSession.
// Phase 13G will swap this for DPoP-bound OAuth access tokens — the call-site
// shape doesn't change.

export async function putRecordForSession(session, collection, rkey, record) {
  if (!session?.accessJwt) {
    return { ok: false, error: "no session token (unauthenticated)" };
  }
  if (!session.pdsUrl || !session.did) {
    return { ok: false, error: "session missing pdsUrl or did" };
  }

  const stamped = { ...record };
  if (!stamped.$type) stamped.$type = collection;

  const url = `${session.pdsUrl.replace(/\/$/, "")}/xrpc/com.atproto.repo.putRecord`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${session.accessJwt}`,
      },
      body: JSON.stringify({
        repo: session.did,
        collection,
        rkey,
        record: stamped,
      }),
    });
  } catch (err) {
    return { ok: false, error: `network error: ${err.message}` };
  }

  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }

  if (!res.ok) {
    const msg = data?.message || data?.error || `HTTP ${res.status}`;
    return { ok: false, status: res.status, error: msg };
  }

  return { ok: true, uri: data?.uri, cid: data?.cid };
}

// Delete a record. Same auth requirements; used for unpublish / uninstall flows.
export async function deleteRecordForSession(session, collection, rkey) {
  if (!session?.accessJwt) {
    return { ok: false, error: "no session token (unauthenticated)" };
  }
  if (!session.pdsUrl || !session.did) {
    return { ok: false, error: "session missing pdsUrl or did" };
  }

  const url = `${session.pdsUrl.replace(/\/$/, "")}/xrpc/com.atproto.repo.deleteRecord`;
  let res;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${session.accessJwt}`,
      },
      body: JSON.stringify({ repo: session.did, collection, rkey }),
    });
  } catch (err) {
    return { ok: false, error: `network error: ${err.message}` };
  }

  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch {}
    return { ok: false, status: res.status, error: data?.message || data?.error || `HTTP ${res.status}` };
  }
  return { ok: true };
}
