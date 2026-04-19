import test from "node:test";
import assert from "node:assert/strict";
import { withFetchStub } from "../helpers/fetch_stub.js";
import {
  resolveHandle,
  resolveDidDocument,
  pdsUrlFromDidDoc,
  resolveIdentity,
  getRecord,
  listRecords,
} from "../../server/atproto/client.js";

const PLC_DID = "did:plc:abc123xyz";
const SAMPLE_DID_DOC = {
  "@context": ["https://www.w3.org/ns/did/v1"],
  id: PLC_DID,
  alsoKnownAs: ["at://alice.test"],
  verificationMethod: [],
  service: [
    {
      id: "#atproto_pds",
      type: "AtprotoPersonalDataServer",
      serviceEndpoint: "https://example-pds.tld",
    },
  ],
};

test("resolveHandle: invalid handle shapes return null", async () => {
  assert.equal(await resolveHandle(""), null);
  assert.equal(await resolveHandle("no-dot"), null);
  assert.equal(await resolveHandle(null), null);
  assert.equal(await resolveHandle(123), null);
});

test("resolveHandle: DNS TXT success returns DID", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": {
        status: 200,
        body: { Answer: [{ type: 16, data: `"did=${PLC_DID}"` }] },
      },
    },
    async () => {
      const did = await resolveHandle("alice.test");
      assert.equal(did, PLC_DID);
    },
  );
});

test("resolveHandle: DNS fail + well-known success returns DID", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": { status: 200, body: { Answer: [] } },
      "https://alice.test/.well-known/atproto-did": { status: 200, body: PLC_DID },
    },
    async () => {
      const did = await resolveHandle("alice.test");
      assert.equal(did, PLC_DID);
    },
  );
});

test("resolveHandle: both DNS and well-known fail returns null", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": { status: 200, body: { Answer: [] } },
      "https://alice.test/.well-known/atproto-did": { status: 404, body: "" },
    },
    async () => {
      assert.equal(await resolveHandle("alice.test"), null);
    },
  );
});

test("resolveHandle normalizes leading @ and upper-case", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": {
        status: 200,
        body: { Answer: [{ type: 16, data: `did=${PLC_DID}` }] },
      },
    },
    async (calls) => {
      await resolveHandle("@Alice.Test");
      // The fetch URL should reference lowercase alice.test.
      const called = calls.find((c) => c.url.includes("dns-query"));
      assert.ok(called.url.includes("alice.test"));
    },
  );
});

test("resolveDidDocument: did:plc fetches from PLC directory", async () => {
  await withFetchStub(
    {
      "https://plc.directory/": { status: 200, body: SAMPLE_DID_DOC },
    },
    async () => {
      const doc = await resolveDidDocument(PLC_DID);
      assert.equal(doc.id, PLC_DID);
    },
  );
});

test("resolveDidDocument: did:web resolves well-known", async () => {
  const webDoc = { ...SAMPLE_DID_DOC, id: "did:web:example.com" };
  await withFetchStub(
    {
      "https://example.com/.well-known/did.json": { status: 200, body: webDoc },
    },
    async () => {
      const doc = await resolveDidDocument("did:web:example.com");
      assert.equal(doc.id, "did:web:example.com");
    },
  );
});

test("resolveDidDocument: did:web with path uses path-based did.json", async () => {
  const webDoc = { ...SAMPLE_DID_DOC, id: "did:web:example.com:users:alice" };
  await withFetchStub(
    {
      "https://example.com/users/alice/did.json": { status: 200, body: webDoc },
    },
    async () => {
      const doc = await resolveDidDocument("did:web:example.com:users:alice");
      assert.equal(doc.id, "did:web:example.com:users:alice");
    },
  );
});

test("pdsUrlFromDidDoc extracts atproto_pds service endpoint", () => {
  assert.equal(pdsUrlFromDidDoc(SAMPLE_DID_DOC), "https://example-pds.tld");
});

test("pdsUrlFromDidDoc returns null without service", () => {
  assert.equal(pdsUrlFromDidDoc({}), null);
  assert.equal(pdsUrlFromDidDoc({ service: [] }), null);
  assert.equal(pdsUrlFromDidDoc({ service: [{ id: "#other" }] }), null);
});

test("resolveIdentity chains handle -> DID -> PDS", async () => {
  await withFetchStub(
    {
      "https://cloudflare-dns.com/dns-query": {
        status: 200,
        body: { Answer: [{ type: 16, data: `did=${PLC_DID}` }] },
      },
      "https://plc.directory/": { status: 200, body: SAMPLE_DID_DOC },
    },
    async () => {
      const ident = await resolveIdentity("alice.test");
      assert.deepEqual(ident, {
        did: PLC_DID,
        handle: "alice.test",
        pdsUrl: "https://example-pds.tld",
      });
    },
  );
});

test("getRecord returns record.value on 200", async () => {
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.getRecord": {
        status: 200,
        body: { uri: "at://foo", cid: "bafy...", value: { text: "hi" } },
      },
    },
    async () => {
      const rec = await getRecord("https://pds.example", PLC_DID, "app.bsky.feed.post", "3abc");
      assert.deepEqual(rec, { text: "hi" });
    },
  );
});

test("getRecord returns null on 404", async () => {
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.getRecord": { status: 404, body: "" },
    },
    async () => {
      const rec = await getRecord("https://pds.example", PLC_DID, "c", "r");
      assert.equal(rec, null);
    },
  );
});

test("listRecords returns records array + cursor", async () => {
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.listRecords": {
        status: 200,
        body: {
          records: [
            { uri: "at://foo/1", cid: "c1", value: { n: 1 } },
            { uri: "at://foo/2", cid: "c2", value: { n: 2 } },
          ],
          cursor: "next-page-token",
        },
      },
    },
    async () => {
      const { records, cursor } = await listRecords(
        "https://pds.example",
        PLC_DID,
        "com.linkbox.matter.post",
      );
      assert.equal(records.length, 2);
      assert.equal(cursor, "next-page-token");
    },
  );
});
