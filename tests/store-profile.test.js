import test from "node:test";
import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { withTempDataDir } from "./helpers/tempdir.js";
import { withFetchStub } from "./helpers/fetch_stub.js";
import { getProfile } from "../server/store.js";

const PLC_DID = "did:plc:abc";
const SAMPLE_DID_DOC = {
  id: PLC_DID,
  service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: "https://pds.example" }],
};

test("getProfile returns null for unknown identifier", async () => {
  await withTempDataDir(async () => {
    await withFetchStub(
      {
        "https://cloudflare-dns.com/dns-query": { status: 200, body: { Answer: [] } },
        "https://nobody.invalid/.well-known/atproto-did": { status: 404, body: "" },
      },
      async () => {
        const p = await getProfile("nobody.invalid");
        assert.equal(p, null);
      },
    );
  });
});

test("getProfile falls back to legacy fixture file", async () => {
  await withTempDataDir(async (dir) => {
    await mkdir(join(dir, "profiles"), { recursive: true });
    await writeFile(
      join(dir, "profiles", "legacy.json"),
      JSON.stringify({
        username: "legacy",
        displayName: "Legacy User",
        bio: "test",
        avatarUrl: "",
        posts: [],
        links: [],
      }),
    );
    // "legacy" doesn't contain a dot, so atproto path is skipped entirely.
    const p = await getProfile("legacy");
    assert.equal(p.displayName, "Legacy User");
    assert.equal(p.username, "legacy");
  });
});

test("getProfile via atproto path returns merged shape", async () => {
  await withTempDataDir(async () => {
    await withFetchStub(
      {
        "https://cloudflare-dns.com/dns-query": {
          status: 200, body: { Answer: [{ type: 16, data: `did=${PLC_DID}` }] },
        },
        "https://plc.directory/": { status: 200, body: SAMPLE_DID_DOC },
        "fn:getRecord": (url) => {
          if (url.includes("com.atproto.repo.getRecord")) {
            if (url.includes("app.bsky.actor.profile")) {
              return {
                status: 200,
                body: { uri: "at://x", cid: "c1", value: { displayName: "Alice J", description: "hi" } },
              };
            }
            if (url.includes("com.edgebox.profile")) {
              return {
                status: 200,
                body: { uri: "at://y", cid: "c2", value: { links: [{ label: "Site", url: "https://x" }] } },
              };
            }
          }
          return null;
        },
      },
      async () => {
        const p = await getProfile("alice.test");
        assert.ok(p);
        assert.equal(p.did, PLC_DID);
        assert.equal(p.displayName, "Alice J");
        assert.equal(p.bio, "hi");
        assert.equal(p.links.length, 1);
      },
    );
  });
});

test("getProfile caches handle -> DID after first resolve", async () => {
  await withTempDataDir(async () => {
    let dnsCalls = 0;
    await withFetchStub(
      {
        "fn:dns": (url) => {
          if (url.includes("dns-query")) {
            dnsCalls++;
            return { status: 200, body: { Answer: [{ type: 16, data: `did=${PLC_DID}` }] } };
          }
          return null;
        },
        "https://plc.directory/": { status: 200, body: SAMPLE_DID_DOC },
        "fn:getRecord": (url) => {
          if (url.includes("com.atproto.repo.getRecord")) {
            if (url.includes("app.bsky.actor.profile")) {
              return { status: 200, body: { value: { displayName: "X" } } };
            }
            return { status: 404 };
          }
          return null;
        },
      },
      async () => {
        await getProfile("alice.test"); // populates handle cache
        await getProfile("alice.test"); // should hit cache
        assert.equal(dnsCalls, 1, "second call should not re-DNS-resolve");
      },
    );
  });
});
