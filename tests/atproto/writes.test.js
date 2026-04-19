import test from "node:test";
import assert from "node:assert/strict";
import { withFetchStub } from "../helpers/fetch_stub.js";
import { putRecordForSession } from "../../server/atproto/writes.js";

const SESSION = {
  did: "did:plc:abc",
  handle: "alice.test",
  pdsUrl: "https://pds.example",
  accessJwt: "ACCESS",
  refreshJwt: "REFRESH",
};

test("putRecordForSession issues a putRecord XRPC call", async () => {
  let capturedInit;
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.putRecord": {
        status: 200,
        body: { uri: "at://did:plc:abc/com.linkbox.box.layout/self", cid: "bafy..." },
      },
    },
    async (calls) => {
      const result = await putRecordForSession(SESSION, "com.linkbox.box.layout", "self", {
        boxType: "personal", layout: [],
      });
      assert.equal(result.ok, true);
      assert.equal(result.uri, "at://did:plc:abc/com.linkbox.box.layout/self");
      assert.equal(calls.length, 1);
      capturedInit = calls[0].init;
    },
  );
  assert.equal(capturedInit.method, "POST");
  assert.match(capturedInit.headers.authorization || capturedInit.headers.Authorization, /Bearer ACCESS/);
  const body = JSON.parse(capturedInit.body);
  assert.equal(body.repo, SESSION.did);
  assert.equal(body.collection, "com.linkbox.box.layout");
  assert.equal(body.rkey, "self");
  assert.equal(body.record.$type, "com.linkbox.box.layout");
});

test("putRecordForSession returns ok:false with error on non-2xx", async () => {
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.putRecord": {
        status: 400,
        body: { error: "InvalidRequest", message: "bad rkey" },
      },
    },
    async () => {
      const result = await putRecordForSession(SESSION, "c", "r", {});
      assert.equal(result.ok, false);
      assert.match(result.error, /bad rkey|InvalidRequest/);
    },
  );
});

test("putRecordForSession rejects when session lacks accessJwt", async () => {
  const result = await putRecordForSession(
    { ...SESSION, accessJwt: null },
    "c", "r", {},
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /no session token|unauthenticated/i);
});

test("putRecordForSession stamps $type onto the record if missing", async () => {
  let seenBody;
  await withFetchStub(
    {
      "https://pds.example/xrpc/com.atproto.repo.putRecord": {
        status: 200,
        body: { uri: "at://x", cid: "c" },
      },
    },
    async (calls) => {
      await putRecordForSession(SESSION, "com.linkbox.box.layout", "self", {
        boxType: "personal",
      });
      seenBody = JSON.parse(calls[0].init.body);
    },
  );
  assert.equal(seenBody.record.$type, "com.linkbox.box.layout");
});
