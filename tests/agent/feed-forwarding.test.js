/**
 * Regression: the agent must see platform.feed events.
 *
 * Without platform.feed forwarded to the agent, compose_prompt reports
 * "Social feed: 0 recent posts" and visitors asking "tell me about my
 * feed" get "I do not have access to your social feed" — even though
 * the data is sitting right there on the page.
 *
 * Fix landed in browser_runner.js (mountBox's /api/feed fetch dispatches
 * to the agent) + app.js (platform.tick forwarded too, for heartbeat
 * cooldown). These tests verify the agent actually consumes the event.
 */

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createActor } from "../../runner/actor_runtime.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const ROOT = join(__dirname, "..", "..");
const AGENT_WASM = join(ROOT, "data", "boxes", "dist", "actors", "agent.wasm");

async function loadAgent(config = {}) {
  const bytes = await readFile(AGENT_WASM);
  const defaults = {
    username: "alice",
    pageOwner: "alice",
    actors: [],
    equippedActors: [],
    pageData: {},
  };
  return createActor(bytes, JSON.stringify({ ...defaults, ...config }));
}

function readState(actor) {
  const memory = actor._exports.memory;
  const ptr = actor._stateHandle;
  const dv = new DataView(memory.buffer, ptr, 4);
  const len = dv.getUint32(0, true);
  const bytes = new Uint8Array(memory.buffer, ptr + 4, len);
  return JSON.parse(new TextDecoder().decode(bytes));
}

test("platform.feed populates state.feed_posts + feed_loaded", async () => {
  const actor = await loadAgent();
  actor.update(JSON.stringify({
    type: "platform.feed",
    posts: [
      { username: "bob", title: "", content: "gm" },
      { username: "carol", title: "new track", content: "out now" },
    ],
  }));
  const state = readState(actor);
  assert.equal(state.feed_loaded, true, "feed_loaded flips after platform.feed");
  assert.equal(state.feed_posts.length, 2, "posts captured");
  assert.equal(state.feed_posts[0].username, "bob");
});

test("prompt reports real feed count once platform.feed arrives", async () => {
  const actor = await loadAgent();
  actor.update(JSON.stringify({ type: "inference.status", status: "ready" }));
  actor.update(JSON.stringify({
    type: "platform.feed",
    posts: [
      { username: "bob", title: "", content: "gm" },
      { username: "carol", title: "new track", content: "out now" },
      { username: "dave", title: "", content: "maintenance window at 3pm" },
    ],
  }));
  const result = actor.update(JSON.stringify({ type: "agent.ask", instruction: "feed?" }));
  const infer = result.commands.find((c) => c.type === "inference.complete");
  assert.ok(infer, "reasoning started");
  const prompt = infer.messages[0].content;
  assert.match(prompt, /Social feed: 3 recent posts/, "count reflects actual posts, not 0");
  assert.match(prompt, /@bob/, "feed content reaches the prompt");
  assert.match(prompt, /@carol/);
});

test("platform.tick increments current_tick for heartbeat cooldown", async () => {
  const actor = await loadAgent();
  const before = readState(actor).current_tick;
  actor.update(JSON.stringify({ type: "platform.tick", timestamp: Date.now() }));
  actor.update(JSON.stringify({ type: "platform.tick", timestamp: Date.now() }));
  const after = readState(actor).current_tick;
  assert.equal(after, before + 2, "tick advances on each platform.tick");
});
