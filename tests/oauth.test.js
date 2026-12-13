import test from "node:test";
import assert from "node:assert/strict";
import { withFetchStub } from "./helpers/fetch_stub.js";
import { loginWithHandle, clientMetadata } from "../server/oauth.js";

const PLC_DID = "did:plc:abc";
const SAMPLE_DID_DOC = {
  id: PLC_DID,
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.example" }],
};

test("loginWithHandle rejects unresolvable handles", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": { status: 200, body: { Answer: [] } },
      "https://nobody.invalid/.well-known/atproto-did": { status: 404, body: "" },
    },
    async () => {
      await assert.rejects(
        () => loginWithHandle("nobody.invalid", "pw"),
        /handle_not_found/,
      );
    },
  );
});

test("loginWithHandle maps 401 from PDS to invalid_credentials", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": {
        status: 200, body: { Answer: [{ type: 16, data: `did=${PLC_DID}` }] },
      },
      "https://plc.directory/": { status: 200, body: SAMPLE_DID_DOC },
      // createSession returning 401 maps to invalid_credentials.
      "https://pds.example/xrpc/com.atproto.server.createSession": { status: 401, body: { error: "AuthenticationRequired" } },
    },
    async () => {
      await assert.rejects(
        () => loginWithHandle("alice.test", "wrong"),
        /invalid_credentials/,
      );
    },
  );
});

test("clientMetadata produces a shape with required OAuth fields", () => {
  const md = clientMetadata("http://localhost:3000");
  assert.equal(md.client_id, "http://localhost:3000/oauth/client-metadata.json");
  assert.equal(md.client_uri, "http://localhost:3000");
  assert.ok(Array.isArray(md.redirect_uris));
  assert.equal(md.redirect_uris[0], "http://localhost:3000/oauth/callback");
  assert.ok(md.grant_types.includes("authorization_code"));
  assert.equal(md.dpop_bound_access_tokens, true);
});

test("clientMetadata strips trailing slash", () => {
  const md = clientMetadata("http://localhost:3000/");
  assert.equal(md.client_id, "http://localhost:3000/oauth/client-metadata.json");
});

const PLC_ROUTES = {
  "https://cloudflare-dns.com/dns-query": {
    status: 200, body: { Answer: [{ type: 16, data: `did=${PLC_DID}` }] },
  },
  "https://plc.directory/": { status: 200, body: SAMPLE_DID_DOC },
};

test("loginWithHandle returns a session and display name on success", async () => {
  await withFetchStub(
    {
      ...PLC_ROUTES,
      "https://pds.example/xrpc/com.atproto.server.createSession": {
        status: 200,
        body: { did: PLC_DID, handle: "alice.test", accessJwt: "acc", refreshJwt: "ref" },
      },
      "https://pds.example/xrpc/com.atproto.repo.getRecord": {
        status: 200, body: { value: { displayName: "Alice" } },
      },
    },
    async () => {
      const s = await loginWithHandle("alice.test", "pw");
      assert.deepEqual(s, {
        did: PLC_DID, handle: "alice.test", pdsUrl: "https://pds.example",
        accessJwt: "acc", refreshJwt: "ref", displayName: "Alice",
      });
    },
  );
});

test("loginWithHandle sends credentials as JSON to createSession", async () => {
  let sent = null;
  await withFetchStub(
    {
      ...PLC_ROUTES,
      "fn:createSession": (url, init) => {
        if (!url.includes("com.atproto.server.createSession")) return null;
        sent = { method: init?.method, body: JSON.parse(init?.body) };
        return { status: 200, body: { did: PLC_DID, accessJwt: "a", refreshJwt: "r" } };
      },
      "https://pds.example/xrpc/com.atproto.repo.getRecord": { status: 404, body: {} },
    },
    async () => {
      const s = await loginWithHandle("alice.test", "pw");
      assert.equal(s.displayName, null);
      assert.equal(s.handle, "alice.test");
    },
  );
  assert.deepEqual(sent, { method: "POST", body: { identifier: "alice.test", password: "pw" } });
});

test("loginWithHandle rejects a session whose DID differs from the resolved DID", async () => {
  await withFetchStub(
    {
      ...PLC_ROUTES,
      "https://pds.example/xrpc/com.atproto.server.createSession": {
        status: 200, body: { did: "did:plc:someoneelse", accessJwt: "a", refreshJwt: "r" },
      },
    },
    async () => {
      await assert.rejects(() => loginWithHandle("alice.test", "pw"), /invalid_credentials/);
    },
  );
});

test("loginWithHandle maps PDS 5xx and malformed sessions to pds_unreachable", async () => {
  for (const resp of [{ status: 503, body: {} }, { status: 200, body: { did: PLC_DID } }]) {
    await withFetchStub(
      { ...PLC_ROUTES, "https://pds.example/xrpc/com.atproto.server.createSession": resp },
      async () => {
        await assert.rejects(() => loginWithHandle("alice.test", "pw"), /pds_unreachable/);
      },
    );
  }
});
