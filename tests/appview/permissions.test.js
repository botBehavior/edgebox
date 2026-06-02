import test from "node:test";
import assert from "node:assert/strict";
import { withTempDataDir } from "../helpers/tempdir.js";
import { putRecord } from "../../server/appview/cache.js";
import {
  listGrantsForOwner,
  findGrantForAgent,
  isGrantValid,
  scopeCovers,
  checkAgentCanInvoke,
} from "../../server/appview/permissions.js";

const OWNER = "did:plc:alice";
const AGENT = "did:plc:claudebot";
const OTHER_AGENT = "did:plc:randobot";

test("listGrantsForOwner returns com.edgebox.agent.permissionSet records", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.agent.permissionSet", OWNER, AGENT, {
      agentDid: AGENT,
      scopes: ["rpc:com.edgebox.agent.invoke?actorId=ai-chat"],
      grantedAt: "2026-04-01T00:00:00Z",
    });
    const grants = await listGrantsForOwner(OWNER);
    assert.equal(grants.length, 1);
    assert.equal(grants[0].record.agentDid, AGENT);
  });
});

test("findGrantForAgent returns the matching grant or null", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.agent.permissionSet", OWNER, AGENT, {
      agentDid: AGENT,
      scopes: ["rpc:com.edgebox.agent.invoke"],
      grantedAt: "2026-04-01T00:00:00Z",
    });
    const hit = await findGrantForAgent(OWNER, AGENT);
    assert.ok(hit);
    assert.equal(hit.agentDid, AGENT);
    const miss = await findGrantForAgent(OWNER, OTHER_AGENT);
    assert.equal(miss, null);
  });
});

test("isGrantValid rejects grants past expiresAt", () => {
  const grant = {
    agentDid: AGENT,
    scopes: ["rpc:*"],
    grantedAt: "2026-04-01T00:00:00Z",
    expiresAt: "2026-04-15T00:00:00Z",
  };
  assert.equal(isGrantValid(grant, new Date("2026-04-10T00:00:00Z")), true);
  assert.equal(isGrantValid(grant, new Date("2026-04-20T00:00:00Z")), false);
});

test("isGrantValid without expiresAt is always valid", () => {
  const grant = { agentDid: AGENT, scopes: ["rpc:*"], grantedAt: "2026-04-01T00:00:00Z" };
  assert.equal(isGrantValid(grant, new Date("2030-01-01T00:00:00Z")), true);
});

test("scopeCovers: exact match", () => {
  assert.equal(
    scopeCovers("rpc:com.edgebox.agent.invoke?actorId=ai-chat", "rpc:com.edgebox.agent.invoke?actorId=ai-chat"),
    true,
  );
});

test("scopeCovers: wildcard actor matches any actorId", () => {
  assert.equal(
    scopeCovers("rpc:com.edgebox.agent.invoke", "rpc:com.edgebox.agent.invoke?actorId=anything"),
    true,
  );
});

test("scopeCovers: * wildcard covers everything", () => {
  assert.equal(scopeCovers("*", "rpc:com.edgebox.agent.invoke?actorId=whatever"), true);
});

test("scopeCovers: mismatched actorId is not covered", () => {
  assert.equal(
    scopeCovers("rpc:com.edgebox.agent.invoke?actorId=ai-chat", "rpc:com.edgebox.agent.invoke?actorId=tictactoe"),
    false,
  );
});

test("scopeCovers: different RPC methods don't match", () => {
  assert.equal(
    scopeCovers("rpc:com.edgebox.agent.invoke", "rpc:com.edgebox.other.method"),
    false,
  );
});

test("checkAgentCanInvoke: grant with matching scope passes", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.agent.permissionSet", OWNER, AGENT, {
      agentDid: AGENT,
      scopes: ["rpc:com.edgebox.agent.invoke?actorId=ai-chat"],
      grantedAt: "2026-04-01T00:00:00Z",
    });
    const result = await checkAgentCanInvoke({ ownerDid: OWNER, agentDid: AGENT, actorId: "ai-chat" });
    assert.equal(result.ok, true);
  });
});

test("checkAgentCanInvoke: no grant for this agent denies", async () => {
  await withTempDataDir(async () => {
    const result = await checkAgentCanInvoke({ ownerDid: OWNER, agentDid: AGENT, actorId: "ai-chat" });
    assert.equal(result.ok, false);
    assert.match(result.reason, /no grant|not authorized/i);
  });
});

test("checkAgentCanInvoke: grant for a different actorId denies", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.agent.permissionSet", OWNER, AGENT, {
      agentDid: AGENT,
      scopes: ["rpc:com.edgebox.agent.invoke?actorId=tictactoe"],
      grantedAt: "2026-04-01T00:00:00Z",
    });
    const result = await checkAgentCanInvoke({ ownerDid: OWNER, agentDid: AGENT, actorId: "ai-chat" });
    assert.equal(result.ok, false);
    assert.match(result.reason, /scope|not authorized/i);
  });
});

test("checkAgentCanInvoke: expired grant denies", async () => {
  await withTempDataDir(async () => {
    await putRecord("com.edgebox.agent.permissionSet", OWNER, AGENT, {
      agentDid: AGENT,
      scopes: ["rpc:*"],
      grantedAt: "2026-01-01T00:00:00Z",
      expiresAt: "2026-02-01T00:00:00Z",
    });
    const result = await checkAgentCanInvoke({
      ownerDid: OWNER, agentDid: AGENT, actorId: "ai-chat",
      now: new Date("2026-04-01T00:00:00Z"),
    });
    assert.equal(result.ok, false);
    assert.match(result.reason, /expired/i);
  });
});
