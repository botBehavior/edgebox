import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(__dirname, "..");

// The runtime agent lives in the browser; we can't instantiate it in Node
// without Worker + IndexedDB shims. These tests just verify that the
// surface-level contracts are intact: agent_client exports what browsers
// expect, the worker knows the agent message types, and the wasm binary
// is present at the path the worker fetches.

test("agent_client exports the main-thread API surface", async () => {
  const src = await readFile(join(ROOT, "runner", "agent_client.js"), "utf8");
  for (const name of [
    "export function init",
    "export function sendEvent",
    "export function sendConfig",
    "export function ask",
    "export function sendToolResult",
    "export function consent",
    "export function reset",
    "export function requestSnapshot",
    "export function onTell",
    "export function onStatus",
    "export function onToolRequest",
    "export function getStatus",
  ]) {
    assert.match(src, new RegExp(name.replace(/\s+/g, "\\s+")), `missing ${name}`);
  }
});

test("inference_worker handles every agent.* message type", async () => {
  const src = await readFile(join(ROOT, "runner", "inference_worker.js"), "utf8");
  for (const msgType of [
    "agent.init", "agent.config", "agent.event", "agent.ask",
    "agent.tool_result", "agent.consent", "agent.reset", "agent.snapshot",
  ]) {
    assert.match(src, new RegExp(`"${msgType.replace(/\./g, "\\.")}"`), `worker missing case for ${msgType}`);
  }
});

test("inference_worker posts every expected agent.* outbound type", async () => {
  const src = await readFile(join(ROOT, "runner", "inference_worker.js"), "utf8");
  for (const outType of [
    "agent.tell", "agent.status", "agent.tool_request", "agent.state_snapshot",
  ]) {
    assert.match(src, new RegExp(`type:\\s*"${outType.replace(/\./g, "\\.")}"`), `worker missing outbound ${outType}`);
  }
});

test("inference_worker re-instantiates agent on agent.config", async () => {
  const src = await readFile(join(ROOT, "runner", "inference_worker.js"), "utf8");
  // Per-nav path must read current state, destroy, and re-create with
  // restoredState so scratch/history survive while owner context refreshes.
  assert.match(src, /handleAgentConfig/);
  assert.match(src, /readAgentStateJson/);
  assert.match(src, /instantiateAgent/);
});

test("inference_worker routes agent-driven inference results internally", async () => {
  const src = await readFile(join(ROOT, "runner", "inference_worker.js"), "utf8");
  // Agent-driven requestIds should NOT postMessage their tokens/results
  // to the main thread — they route back into handleAgentUpdate.
  assert.match(src, /_agentDrivenRequests/);
  assert.match(src, /isAgentDriven/);
});

test("agent wasm binary exists at the worker's fetch URL", async () => {
  const path = join(ROOT, "data", "boxes", "dist", "actors", "agent.wasm");
  const stat = await readFile(path).catch(() => null);
  assert.ok(stat, "data/boxes/dist/actors/agent.wasm must exist (served at /runner/agent.wasm)");
  assert.ok(stat.byteLength > 10_000, "agent.wasm seems too small");
});

test("server registers /runner/agent.wasm + agent_client.js + agent_page.js static routes", async () => {
  const src = await readFile(join(ROOT, "server", "index.js"), "utf8");
  assert.match(src, /"\/runner\/agent\.wasm"/);
  assert.match(src, /"\/runner\/agent_client\.js"/);
  assert.match(src, /"\/runner\/agent_page\.js"/);
});

test("server exposes /agent route for the deep-view page", async () => {
  const src = await readFile(join(ROOT, "server", "index.js"), "utf8");
  assert.match(src, /handleAgentPage/);
  assert.match(src, /url === "\/agent"/);
});

test("nav bar renders the agent-status dot for logged-in sessions", async () => {
  const src = await readFile(join(ROOT, "server", "nav.js"), "utf8");
  assert.match(src, /id="edgebox-agent-status"/);
  assert.match(src, /href="\/agent"/);
});

test("ai-chat manifest declares the new surface contract", async () => {
  const manifestPath = join(ROOT, "data", "boxes", "dist", "manifest.json");
  const m = JSON.parse(await readFile(manifestPath, "utf8"));
  const aiChat = (m.actors || []).find((a) => a.id === "ai-chat");
  assert.ok(aiChat, "ai-chat entry missing");
  assert.ok(aiChat.emits.includes("agent.ask"), "ai-chat must emit agent.ask");
  assert.ok(aiChat.emits.includes("agent.consent"), "ai-chat must emit agent.consent");
  assert.ok(aiChat.consumes.includes("agent.tell"), "ai-chat must consume agent.tell");
  assert.ok(aiChat.consumes.includes("agent.status"), "ai-chat must consume agent.status");
});

test("old `agent` page actor is off the dist manifest", async () => {
  const manifestPath = join(ROOT, "data", "boxes", "dist", "manifest.json");
  const m = JSON.parse(await readFile(manifestPath, "utf8"));
  const agentEntry = (m.actors || []).find((a) => a.id === "agent");
  assert.equal(agentEntry, undefined, "agent is worker-resident; it should not be in the dist actor list");
});

test("browser_runner treats data-actor=\"agent\" as a no-op", async () => {
  const src = await readFile(join(ROOT, "runner", "browser_runner.js"), "utf8");
  // The no-op path preserves backward compat for any saved layout that
  // still references the old agent actor. Worker agent owns the brain.
  assert.match(src, /actorId === "agent"/);
  assert.match(src, /runtime agent is worker-resident/);
});
