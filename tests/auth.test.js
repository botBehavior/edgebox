import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "./helpers/tempdir.js";
import {
  createSession,
  getSession,
  destroySession,
  destroyRequestSession,
  setSessionCookie,
  clearSessionCookie,
} from "../server/auth.js";

function mockReq(cookie) {
  return { headers: cookie ? { cookie } : {} };
}

function mockRes() {
  const headers = {};
  return {
    headers,
    setHeader(k, v) { headers[k] = v; },
  };
}

test("createSession persists a file and returns a sessionId", async () => {
  await withTempDataDir(async () => {
    const id = await createSession({
      did: "did:plc:abc",
      handle: "alice.test",
      pdsUrl: "https://example",
      accessJwt: "a",
      refreshJwt: "r",
    });
    assert.match(id, /^[0-9a-f-]{36}$/);
  });
});

test("getSession returns data for a valid cookie", async () => {
  await withTempDataDir(async () => {
    const id = await createSession({ did: "did:plc:abc", handle: "alice.test", pdsUrl: "x", accessJwt: "a", refreshJwt: "r" });
    const session = await getSession(mockReq(`session=${id}; other=1`));
    assert.ok(session);
    assert.equal(session.did, "did:plc:abc");
    assert.equal(session.handle, "alice.test");
    assert.equal(session.accessJwt, "a");
  });
});

test("getSession returns null without cookie", async () => {
  await withTempDataDir(async () => {
    const session = await getSession(mockReq(null));
    assert.equal(session, null);
  });
});

test("getSession returns null for unknown session id", async () => {
  await withTempDataDir(async () => {
    const session = await getSession(mockReq("session=00000000-0000-0000-0000-000000000000"));
    assert.equal(session, null);
  });
});

test("destroySession removes the file", async () => {
  await withTempDataDir(async () => {
    const id = await createSession({ did: "did:plc:x", handle: "x.test", pdsUrl: "", accessJwt: "", refreshJwt: "" });
    assert.ok(await getSession(mockReq(`session=${id}`)));
    await destroySession(id);
    assert.equal(await getSession(mockReq(`session=${id}`)), null);
  });
});

test("destroyRequestSession removes session keyed by cookie", async () => {
  await withTempDataDir(async () => {
    const id = await createSession({ did: "did:plc:x", handle: "x.test", pdsUrl: "", accessJwt: "", refreshJwt: "" });
    await destroyRequestSession(mockReq(`session=${id}`));
    assert.equal(await getSession(mockReq(`session=${id}`)), null);
  });
});

test("setSessionCookie emits HttpOnly SameSite=Lax; Secure when proxied https", () => {
  const res = mockRes();
  setSessionCookie(res, "abc", { headers: { "x-forwarded-proto": "https" } });
  assert.match(res.headers["Set-Cookie"], /session=abc/);
  assert.match(res.headers["Set-Cookie"], /HttpOnly/);
  assert.match(res.headers["Set-Cookie"], /SameSite=Lax/);
  assert.match(res.headers["Set-Cookie"], /Secure/);
});

test("setSessionCookie omits Secure on plain http", () => {
  const res = mockRes();
  setSessionCookie(res, "abc", { headers: {} });
  assert.match(res.headers["Set-Cookie"], /session=abc/);
  assert.doesNotMatch(res.headers["Set-Cookie"], /Secure/);
});

test("clearSessionCookie expires the cookie", () => {
  const res = mockRes();
  clearSessionCookie(res);
  assert.match(res.headers["Set-Cookie"], /session=;/);
  assert.match(res.headers["Set-Cookie"], /Max-Age=0/);
});

test("session survives across calls (no in-memory state)", async () => {
  await withTempDataDir(async () => {
    const id = await createSession({ did: "did:plc:a", handle: "a.test", pdsUrl: "", accessJwt: "", refreshJwt: "" });
    // Simulate a second "process" by just calling getSession again — since
    // the store is file-backed, it should still return the session.
    for (let i = 0; i < 3; i++) {
      const s = await getSession(mockReq(`session=${id}`));
      assert.ok(s);
    }
  });
});
